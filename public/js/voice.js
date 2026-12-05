// Voice chat: WebRTC mesh (audio is peer-to-peer, Socket.io only carries signaling).
// FALLBACK: if the WebRTC connection to a particular person cannot be established (strict NAT / firewall / no TURN),
// audio to/from that person is relayed through the server over the same Socket.io WebSocket ("voice:audio").
// Peers that work over WebRTC are untouched. To force the fallback for testing: localStorage.setItem('voiceTransport','ws').
// It is a singleton that lives OUTSIDE the pages, so voice keeps running while you move between lobby / room / profile.
// Reloading the browser tab or closing it still ends the call (a web page cannot survive that).

// Opus settings for speech: mono, ~32 kbps, DTX (almost no traffic during silence), in-band FEC.
// These are the *receiver's* preferences, so we apply them to our own offer/answer.
function tuneOpus(sdp) {
  const m = sdp.match(/a=rtpmap:(\d+) opus\/48000\/2/);
  if (!m) return sdp;
  const pt = m[1];
  const add = ['minptime=10', 'useinbandfec=1', 'usedtx=1', 'stereo=0', 'sprop-stereo=0', 'maxaveragebitrate=32000'];
  const drop = /^(minptime|useinbandfec|usedtx|stereo|sprop-stereo|maxaveragebitrate)=/;
  const re = new RegExp('a=fmtp:' + pt + ' (.*)');
  if (re.test(sdp)) {
    return sdp.replace(re, (_, p) => 'a=fmtp:' + pt + ' ' + p.split(';').map((x) => x.trim()).filter((x) => x && !drop.test(x)).concat(add).join(';'));
  }
  return sdp.replace(m[0], m[0] + '\r\na=fmtp:' + pt + ' ' + add.join(';'));
}

async function limitBitrate(pc) {
  for (const s of pc.getSenders()) {
    if (!s.track || s.track.kind !== 'audio') continue;
    try {
      const p = s.getParameters();
      if (!p.encodings || !p.encodings.length) p.encodings = [{}];
      p.encodings[0].maxBitrate = 32000;
      await s.setParameters(p);
    } catch { /* not supported: SDP limits still apply */ }
  }
}

// ---- WebSocket fallback codecs. Frame = 1 byte codec id + payload.
const WS_OPUS = 1;   // WebCodecs Opus, mono, 32 kbps, 20 ms frames (~4 KB/s)
const WS_PCM = 2;    // 16 kHz mono, 8-bit mu-law (~16 KB/s) when WebCodecs is not available
const WS_OPUS_BATCH = 3; // several Opus frames in one message: [3][count] then per frame [len hi][len lo][bytes]
const BATCH_FRAMES = 2;  // 2 x 20 ms = one message every 40 ms (half the messages, +20 ms delay): steadier over TCP/WebSocket
const MU_RATE = 16000;
function muEncode(x) {
  const v = Math.max(-1, Math.min(1, x));
  const m = Math.log1p(255 * Math.abs(v)) / Math.log1p(255);
  return ((v < 0 ? 0 : 0x80) | Math.round(m * 127)) & 0xff;
}
function muDecode(b) {
  const neg = !(b & 0x80);
  const x = (Math.pow(256, (b & 0x7f) / 127) - 1) / 255;
  return neg ? -x : x;
}
const wsSupported = () => !!(window.AudioWorkletNode && window.AudioContext);

const Voice = (() => {
  // Replaced at join time by the server's config (/api/voice/ice), which includes the TURN relay when one is configured.
  let ice = { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }], turn: false };
  const subs = { change: new Set(), speaking: new Set(), mix: new Set() };
  const emit = (ev, ...a) => subs[ev].forEach((f) => { try { f(...a); } catch (e) { console.error(e); } });
  const state = { active: false, roomId: null, roomName: '', muted: false, forced: false, problem: '' };
  const names = new Map();      // userId -> username (to say WHO we could not connect to)
  const problems = new Map();   // sid -> message, for peers we failed to connect to
  const config = { peerTimeoutMs: 15000, joinTimeoutMs: 8000 };
  // Room-wide voice settings chosen by the room owner (from the server): volume 0..1 and transport
  // 'auto' = WebRTC with WebSocket fallback, 'webrtc' = WebRTC only, 'websocket' = audio always relayed through the server.
  let roomCfg = { volume: 1, transport: 'auto' };
  const personalWs = () => { try { return localStorage.getItem('voiceTransport') === 'ws'; } catch { return false; } }; // test switch
  const forceWs = () => roomCfg.transport === 'websocket' || (roomCfg.transport === 'auto' && personalWs());
  const refreshProblem = () => setState({ problem: [...problems.values()][0] || '' });
  const micError = (err) => {
    const n = err && err.name;
    if (n === 'NotAllowedError' || n === 'SecurityError' || n === 'PermissionDeniedError') return 'دسترسی به میکروفون داده نشد. در تنظیمات مرورگر برای این سایت اجازه بده.';
    if (n === 'NotFoundError' || n === 'DevicesNotFoundError') return 'میکروفونی پیدا نشد. یک میکروفون وصل کن.';
    if (n === 'NotReadableError' || n === 'TrackStartError') return 'میکروفون در برنامه‌ی دیگری در حال استفاده است.';
    return 'میکروفون راه‌اندازی نشد.';
  };
  const speaking = new Set();   // userIds currently talking
  const peers = new Map();      // sid -> { pc, audio, q, userId }
  const watchers = new Map();   // key -> stop function
  let socket = null, meId = null, local = null, ac = null;
  let resume = null; // set while the server connection is down: { roomId, roomName, timer }
  const box = document.createElement('div');
  box.hidden = true;
  document.body.append(box);

  // ---- Personal mixer: volume / mute of other people, only for YOU (remembered in this browser, per user id)
  const mixKey = 'voiceMix';
  let mix = {};
  try { mix = JSON.parse(localStorage.getItem(mixKey) || '{}') || {}; } catch { mix = {}; }
  const mixOf = (uid) => mix[uid] || { v: 1, m: false };
  const saveMix = () => { try { localStorage.setItem(mixKey, JSON.stringify(mix)); } catch { /* ignore */ } };
  function applyMix(peer) {
    const { v, m } = mixOf(peer.userId);
    const level = (m ? 0 : v) * roomCfg.volume;
    if (peer.audio) { peer.audio.volume = level; peer.audio.muted = m || roomCfg.volume === 0; }
    if (peer.gain) peer.gain.gain.value = level;
  }
  function setMix(uid, patch) {
    mix[uid] = Object.assign({}, mixOf(uid), patch);
    if (mix[uid].v === 1 && !mix[uid].m) delete mix[uid];
    saveMix();
    for (const p of peers.values()) if (p.userId === uid) applyMix(p);
    emit('mix', uid);
  }

  const setState = (patch) => { Object.assign(state, patch); emit('change'); };
  const onSpeaking = (uid, on) => { if (on) speaking.add(uid); else speaking.delete(uid); emit('speaking', uid, on); };

  function watch(key, stream, userId, node) {
    unwatch(key);
    if (!ac) return;
    const src = node || ac.createMediaStreamSource(stream);
    const an = ac.createAnalyser();
    an.fftSize = 512;
    src.connect(an);
    const buf = new Uint8Array(an.fftSize);
    let on = false, hold = 0;
    const iv = setInterval(() => {
      if (document.hidden) { if (on) { on = false; onSpeaking(userId, false); } return; } // nobody sees the icon: skip the work
      an.getByteTimeDomainData(buf);
      let sum = 0;
      for (let i = 0; i < buf.length; i++) { const x = (buf[i] - 128) / 128; sum += x * x; }
      const now = Date.now();
      if (Math.sqrt(sum / buf.length) > 0.035) hold = now + 300;
      const s = now < hold;
      if (s !== on) { on = s; onSpeaking(userId, s); }
    }, 100);
    watchers.set(key, () => { clearInterval(iv); try { if (node) src.disconnect(an); else src.disconnect(); } catch { /* ignore */ } if (on) onSpeaking(userId, false); });
  }
  function unwatch(key) { const f = watchers.get(key); if (f) { f(); watchers.delete(key); } }

  function makePeer(sid, userId) {
    const pc = new RTCPeerConnection({ iceServers: ice.iceServers });
    local.getTracks().forEach((t) => pc.addTrack(t, local));
    const peer = { pc, audio: null, q: Promise.resolve(), userId, pending: [], warned: false };
    pc.onicecandidate = (e) => e.candidate && socket.emit('voice:signal', { to: sid, data: { candidate: e.candidate } });
    // Tell the user clearly when a connection to someone does not come up (failed, or still not connected after a while)
    const fail = () => {
      if (peer.ws || peer.warned) return;
      if (fallbackToWs(sid, true)) {
        socket.emit('voice:report', { kind: 'fallback', peerUser: userId });
        toast('اتصال مستقیم برقرار نشد؛ صدا از طریق سرور (WebSocket) منتقل می‌شود.', 'info');
        return;
      }
      if (roomCfg.transport === 'webrtc') socket.emit('voice:report', { kind: 'webrtc-failed', peerUser: userId });
      peer.warned = true;
      const who = names.get(userId) || 'یکی از اعضا';
      const text = `اتصال صوتی با ${who} برقرار نشد`;
      problems.set(sid, text);
      refreshProblem();
      toast(text + '. ' + (ice.turn
        ? 'پورت‌های سرور TURN یا فایروال را بررسی کن.'
        : 'برای دو اینترنت متفاوت سرور TURN لازم است و روی سایت تنظیم نشده.'), 'error');
    };
    pc.oniceconnectionstatechange = () => {
      const st = pc.iceConnectionState;
      console.info('[voice] ice', names.get(userId) || sid, st);
      if (st === 'connected' || st === 'completed') {
        clearTimeout(peer.timer);
        peer.warned = false;
        if (problems.delete(sid)) refreshProblem();
      } else if (st === 'failed') fail();
    };
    peer.timer = setTimeout(() => {
      const st = pc.iceConnectionState;
      if (st !== 'connected' && st !== 'completed') fail();
    }, config.peerTimeoutMs);
    pc.ontrack = (e) => {
      if (!peer.audio) { peer.audio = document.createElement('audio'); peer.audio.autoplay = true; box.append(peer.audio); }
      peer.audio.srcObject = e.streams[0];
      applyMix(peer);
      watch(sid, e.streams[0], userId);
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'connected') limitBitrate(pc);
      if (['failed', 'closed'].includes(pc.connectionState)) drop(sid);
    };
    peers.set(sid, peer);
    return peer;
  }

  function drop(sid) {
    const p = peers.get(sid);
    if (!p) return;
    clearTimeout(p.timer);
    unwatch(sid);
    p.pc.close();
    if (p.audio) p.audio.remove();
    if (p.gain) { try { p.gain.disconnect(); } catch { /* ignore */ } }
    if (p.dec) { try { p.dec.close(); } catch { /* ignore */ } }
    peers.delete(sid);
    if (!wsPeers().length) stopTx();
  }

  // ================= Keep voice alive on phones =================
  // Mobile browsers pause pages that go to the background (another app, locked screen). A web page cannot fully prevent that,
  // but these help a lot, mostly on Android/Chrome: a silent looping <audio> + Media Session make the OS treat the tab as
  // "playing media", Wake Lock keeps the screen on, and when the page becomes visible again everything is resumed.
  let keepEl = null, wake = null;
  async function takeWake() {
    try { if (navigator.wakeLock && !wake && document.visibilityState === 'visible') { wake = await navigator.wakeLock.request('screen'); wake.addEventListener('release', () => { wake = null; }); } } catch { wake = null; }
  }
  function keepAliveOn(roomName) {
    try {
      if (!keepEl) { keepEl = new Audio('/js/silence.wav'); keepEl.loop = true; }
      keepEl.play().catch(() => {});
    } catch { /* ignore */ }
    try {
      if ('mediaSession' in navigator) {
        navigator.mediaSession.metadata = new MediaMetadata({ title: 'ویس: ' + (roomName || ''), artist: 'SQuaD RooM' });
        navigator.mediaSession.playbackState = 'playing';
        navigator.mediaSession.setActionHandler('pause', () => toggleMute());
        navigator.mediaSession.setActionHandler('play', () => toggleMute());
        navigator.mediaSession.setActionHandler('stop', () => leave());
      }
    } catch { /* ignore */ }
    takeWake();
  }
  function keepAliveOff() {
    try { if (keepEl) keepEl.pause(); } catch { /* ignore */ }
    try { if ('mediaSession' in navigator) { navigator.mediaSession.playbackState = 'none'; navigator.mediaSession.metadata = null; } } catch { /* ignore */ }
    try { if (wake) wake.release(); } catch { /* ignore */ }
    wake = null;
  }
  // Called whenever the page becomes visible/active again: wake up everything the browser may have paused.
  function resumeAudio() {
    if (!state.active) return;
    if (ac && ac.state !== 'running') ac.resume().catch(() => {});
    for (const p of peers.values()) if (p.audio && p.audio.paused) p.audio.play().catch(() => {});
    if (keepEl && keepEl.paused) keepEl.play().catch(() => {});
    takeWake();
  }

  // ================= WebSocket audio fallback =================
  const wsPeers = () => [...peers.entries()].filter(([, p]) => p.ws).map(([sid]) => sid);
  let tx = null; // { node, src, mute, enc, hold, ts }
  let workletReady = null;

  // Switch ONE peer from WebRTC to relayed audio. `announce`: tell the other side to do the same.
  function fallbackToWs(sid, announce) {
    const peer = peers.get(sid);
    if (!peer || !local || !ac || !wsSupported() || roomCfg.transport === 'webrtc') return false;
    if (peer.ws) return true;
    peer.ws = true;
    clearTimeout(peer.timer);
    const pc = peer.pc;
    pc.onicecandidate = pc.oniceconnectionstatechange = pc.onconnectionstatechange = pc.ontrack = null;
    try { pc.close(); } catch { /* ignore */ }
    if (peer.audio) { peer.audio.remove(); peer.audio = null; }
    unwatch(sid);
    if (problems.delete(sid)) refreshProblem();
    peer.gain = ac.createGain();
    peer.gain.connect(ac.destination);
    applyMix(peer);
    peer.next = 0;
    peer.ts = 0;
    watch(sid, null, peer.userId, peer.gain);
    if (announce) socket.emit('voice:signal', { to: sid, data: { ws: true } });
    startTx();
    return true;
  }

  async function startTx() {
    if (tx || !ac || !local) return;
    const mine = (tx = { node: null, src: null, mute: null, enc: null, hold: 0, ts: 0, q: [], timer: null }); // claim now: no double start
    try {
      if (!workletReady) workletReady = ac.audioWorklet.addModule('/js/ws-audio-worklet.js').catch((e) => { workletReady = null; throw e; });
      await workletReady;
      if (tx !== mine || !local || !ac) return; // stopped while loading
      // Prefer real Opus (about 4 KB/s); fall back to mu-law PCM
      if (window.AudioEncoder && window.EncodedAudioChunk && window.AudioData && [48000, 24000, 16000, 12000, 8000].includes(ac.sampleRate)) {
        const cfg = { codec: 'opus', sampleRate: ac.sampleRate, numberOfChannels: 1, bitrate: 32000 };
        try {
          const sup = await AudioEncoder.isConfigSupported(cfg);
          if (sup && sup.supported) {
            mine.enc = new AudioEncoder({
              output: (chunk) => { const f = new Uint8Array(chunk.byteLength); chunk.copyTo(f); queueFrame(mine, f, true); },
              error: () => { mine.enc = null; },
            });
            mine.enc.configure(cfg);
          }
        } catch { mine.enc = null; }
      }
      if (tx !== mine || !local || !ac) { try { mine.enc && mine.enc.close(); } catch { /* ignore */ } return; }
      mine.src = ac.createMediaStreamSource(local);
      mine.node = new AudioWorkletNode(ac, 'ws-capture', { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1 });
      mine.mute = ac.createGain();
      mine.mute.gain.value = 0; // keeps the graph running without playing the mic back
      mine.src.connect(mine.node);
      mine.node.connect(mine.mute);
      mine.mute.connect(ac.destination);
      mine.node.port.onmessage = (e) => onFrame(mine, e.data);
    } catch (err) {
      console.error('ws voice capture failed', err);
      if (tx === mine) stopTx();
      toast('ارسال صدا از طریق WebSocket راه‌اندازی نشد.', 'error');
    }
  }

  function stopTx() {
    const t = tx;
    if (!t) return;
    tx = null;
    try { if (t.node) t.node.port.onmessage = null; if (t.src) t.src.disconnect(); if (t.node) t.node.disconnect(); if (t.mute) t.mute.disconnect(); } catch { /* ignore */ }
    try { if (t.enc) t.enc.close(); } catch { /* ignore */ }
    clearTimeout(t.timer); t.q = [];
  }

  // Collect frames and send BATCH_FRAMES of them per message. A timer flushes a half-full batch when speech stops.
  function queueFrame(t, frame, opus) {
    if (t.q.length && t.qOpus !== opus) flushBatch(t); // never mix codecs in one message
    t.qOpus = opus;
    t.q.push(frame);
    if (t.q.length >= BATCH_FRAMES) return flushBatch(t);
    if (!t.timer) t.timer = setTimeout(() => flushBatch(t), 30);
  }
  function flushBatch(t) {
    clearTimeout(t.timer); t.timer = null;
    if (!t.q.length || tx !== t) { t.q = []; return; }
    const frames = t.q; t.q = [];
    if (t.qOpus) {
      let size = 2;
      for (const f of frames) size += 2 + f.length;
      const out = new Uint8Array(size);
      out[0] = WS_OPUS_BATCH; out[1] = frames.length;
      let o = 2;
      for (const f of frames) { out[o++] = f.length >> 8; out[o++] = f.length & 255; out.set(f, o); o += f.length; }
      sendAudio(out);
    } else { // PCM: frames are mu-law bytes, just concatenate them behind one header byte
      let size = 1;
      for (const f of frames) size += f.length;
      const out = new Uint8Array(size);
      out[0] = WS_PCM;
      let o = 1;
      for (const f of frames) { out.set(f, o); o += f.length; }
      sendAudio(out);
    }
  }

  function sendAudio(u8) {
    const to = wsPeers();
    if (to.length && socket.connected) socket.volatile.emit('voice:audio', { to, d: u8 });
  }

  function onFrame(t, f) {
    if (tx !== t || state.muted) return;
    // simple voice gate: do not send silence, keep a 300 ms tail
    let sum = 0;
    for (let i = 0; i < f.length; i++) sum += f[i] * f[i];
    const now = Date.now();
    if (Math.sqrt(sum / f.length) > 0.012) t.hold = now + 300;
    if (now > t.hold) return;
    if (t.enc) {
      try {
        const ad = new AudioData({ format: 'f32-planar', sampleRate: ac.sampleRate, numberOfFrames: f.length, numberOfChannels: 1, timestamp: t.ts, data: f });
        try { t.enc.encode(ad); } finally { ad.close(); }
        t.ts += Math.round(f.length * 1e6 / ac.sampleRate);
        return;
      } catch { t.enc = null; }
    }
    const n = Math.round(f.length * MU_RATE / ac.sampleRate);
    const out = new Uint8Array(n);
    const step = ac.sampleRate / MU_RATE;
    for (let i = 0; i < n; i++) {
      const a = Math.floor(i * step), b = Math.max(a + 1, Math.min(f.length, Math.floor((i + 1) * step)));
      let s = 0;
      for (let k = a; k < b; k++) s += f[k];
      out[i] = muEncode(s / (b - a));
    }
    queueFrame(t, out, false);
  }

  function playFrame(peer, f32, rate) {
    if (!ac || !peer.gain) return;
    const buf = ac.createBuffer(1, f32.length, rate);
    buf.copyToChannel(f32, 0);
    const s = ac.createBufferSource();
    s.buffer = buf;
    s.connect(peer.gain);
    const now = ac.currentTime;
    // small jitter buffer: (re)start 100 ms ahead after an underrun. If we are already > 600 ms ahead (the page was stalled and a
    // pile of old frames arrived at once) skip the frame: scheduling it would only add delay or overlap other frames.
    if (peer.next > now + 0.6) return;
    if (!peer.next || peer.next < now + 0.01) peer.next = now + 0.1;
    s.start(peer.next);
    peer.next += buf.duration;
  }

  function decodeOpus(peer, bytes) {
    try {
      if (!peer.dec) {
        peer.dec = new AudioDecoder({
          output: (ad) => {
            const f = new Float32Array(ad.numberOfFrames);
            const rate = ad.sampleRate;
            try { ad.copyTo(f, { planeIndex: 0, format: 'f32-planar' }); } finally { ad.close(); }
            playFrame(peer, f, rate);
          },
          error: () => { peer.dec = null; },
        });
        peer.dec.configure({ codec: 'opus', sampleRate: 48000, numberOfChannels: 1 });
      }
      peer.dec.decode(new EncodedAudioChunk({ type: 'key', timestamp: (peer.ts += 20000), data: bytes }));
    } catch { peer.dec = null; }
  }

  function onAudio({ from, d }) {
    const peer = peers.get(from);
    if (!peer || !peer.ws || !d) return;
    const u8 = new Uint8Array(d);
    if (u8.length < 2) return;
    if (u8[0] === WS_PCM) {
      const f = new Float32Array(u8.length - 1);
      for (let i = 1; i < u8.length; i++) f[i - 1] = muDecode(u8[i]);
      playFrame(peer, f, MU_RATE);
    } else if (u8[0] === WS_OPUS_BATCH && window.AudioDecoder && window.EncodedAudioChunk) {
      let o = 2;
      for (let k = 0; k < u8[1] && o + 2 <= u8.length; k++) {
        const len = (u8[o] << 8) | u8[o + 1];
        o += 2;
        if (o + len > u8.length) break;
        decodeOpus(peer, u8.subarray(o, o + len));
        o += len;
      }
    } else if (u8[0] === WS_OPUS && window.AudioDecoder && window.EncodedAudioChunk) {
      decodeOpus(peer, u8.subarray(1)); // single-frame format (older clients)
    }
  }

  // Voice quality report for the status page: every 10 s while in voice we send round-trip time, packet loss and transport
  let qTimer = null;
  const qPrev = new Map();
  function qualityOff() { clearInterval(qTimer); qTimer = null; qPrev.clear(); }
  function qualityOn() { qualityOff(); qTimer = setInterval(sendQuality, 10000); }
  async function sendQuality() {
    if (!state.active) return;
    try {
      const t0 = Date.now();
      const rtt = await new Promise((res) => socket.timeout(4000).emit('net:ping', (err) => res(err ? null : Date.now() - t0)));
      let lost = 0, recv = 0, ws = 0, rtc = 0;
      for (const [sid, p] of peers) {
        if (p.ws) { ws++; continue; }
        rtc++;
        if (!p.pc || p.pc.connectionState !== 'connected') continue;
        (await p.pc.getStats()).forEach((r) => {
          if (r.type !== 'inbound-rtp' || r.kind !== 'audio') return;
          const key = sid + r.id, prev = qPrev.get(key) || { l: 0, r: 0 };
          lost += Math.max(0, (r.packetsLost || 0) - prev.l); recv += Math.max(0, (r.packetsReceived || 0) - prev.r);
          qPrev.set(key, { l: r.packetsLost || 0, r: r.packetsReceived || 0 });
        });
      }
      const total = lost + recv;
      socket.emit('voice:quality', { rtt, loss: total >= 20 ? Math.round((lost / total) * 1000) / 10 : null, transport: ws && rtc ? 'mixed' : ws ? 'ws' : 'webrtc' });
    } catch { /* quality reports are optional */ }
  }

  // Local clean-up only (no message to the server)
  function teardown() {
    qualityOff();
    for (const sid of [...peers.keys()]) drop(sid);
    stopTx();
    keepAliveOff();
    if (resume) { clearTimeout(resume.timer); resume = null; }
    unwatch('local');
    if (local) local.getTracks().forEach((t) => t.stop());
    local = null;
    if (ac) { ac.close().catch(() => {}); ac = null; }
    workletReady = null; // the worklet module belongs to the AudioContext that loaded it
    speaking.clear();
    problems.clear();
    roomCfg = { volume: 1, transport: 'auto' };
    setState({ active: false, roomId: null, roomName: '', muted: false, forced: false, problem: '' });
  }

  function leave() {
    if (!state.active && !local) return;
    socket.emit('voice:leave');
    teardown();
  }

  // Ask the server to put us in the voice room and connect to everyone already there (used by join and by auto-rejoin)
  async function enterRoom(roomId, roomName, fresh) {
    // give up after a few seconds instead of hanging silently
    const r = await new Promise((resolve) => {
      socket.timeout(config.joinTimeoutMs).emit('voice:join', roomId, (err, res) => {
        resolve(err ? { ok: false, error: 'سرور جواب نداد. دوباره امتحان کن.' } : res);
      });
    });
    if (!r || !r.ok) throw new Error((r && r.error) || 'خطا در اتصال به ویس');
    if (r.settings) roomCfg = { volume: Number(r.settings.volume), transport: r.settings.transport };
    if (!local) { socket.emit('voice:leave'); return false; } // cancelled meanwhile: undo the join
    const t = local.getAudioTracks()[0];
    const muted = !fresh && !!t && !t.enabled && !state.forced;
    if (muted) socket.emit('voice:mute', true);
    setState({ active: true, roomId, roomName, muted, forced: fresh ? false : state.forced, problem: '' });
    if (fresh) watch('local', local, meId);
    keepAliveOn(roomName);
    qualityOn();
    for (const p of r.peers) { // the newcomer sends an offer to everyone already in voice
      names.set(p.userId, p.username);
      const peer = makePeer(p.sid, p.userId);
      if (forceWs() && fallbackToWs(p.sid, true)) continue; // skip WebRTC entirely
      const offer = await peer.pc.createOffer();
      offer.sdp = tuneOpus(offer.sdp);
      await peer.pc.setLocalDescription(offer);
      socket.emit('voice:signal', { to: p.sid, data: { sdp: peer.pc.localDescription } });
    }
    return true;
  }

  async function join(roomId, roomName) {
    if (state.active) leave(); // switching rooms
    if (!navigator.mediaDevices || !window.isSecureContext) {
      toast('مرورگر روی آدرس HTTP میکروفون را قبول نمی‌کند.\nبا localhost یا HTTPS باز کن (راهنما در README).', 'error');
      return;
    }
    if (!socket.connected) {
      toast('اتصال به سرور برقرار نیست. چند لحظه بعد دوباره امتحان کن.', 'error');
      return;
    }
    keepAliveOn(roomName); // inside the click: browsers only allow audio to start from a user action
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      ac = new AC();
      ac.resume().catch(() => {});
      ac.onstatechange = () => { if (ac && ac.state !== 'running' && document.visibilityState === 'visible') resumeAudio(); };
      try {
        local = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 } });
      } catch (err) { throw new Error(micError(err)); }
      if (!local) return; // the user pressed "leave" while the browser was asking for the microphone
      try { ice = await api('/voice/ice'); } catch { /* keep the default STUN-only config */ }

      if (!(await enterRoom(roomId, roomName, true))) return;
    } catch (err) {
      const was = state.active || local;
      if (was) { socket.emit('voice:leave'); teardown(); }
      else teardown();
      toast((err && err.message) || 'اتصال به ویس برقرار نشد.', 'error');
    }
  }

  function toggleMute() {
    const t = local && local.getAudioTracks()[0];
    if (!t || !state.active) return;
    if (state.forced) { toast('سازنده‌ی روم تو را میوت کرده است.', 'error'); return; }
    t.enabled = !t.enabled;
    socket.emit('voice:mute', !t.enabled);
    setState({ muted: !t.enabled });
  }

  function init(sock, userId) {
    socket = sock;
    meId = userId;
    socket.on('voice:signal', ({ from, userId: uid, data }) => {
      if (!local) return;
      const peer = peers.get(from) || makePeer(from, uid);
      if (data.ws) { fallbackToWs(from, false); return; } // the other side switched this link to the WebSocket relay
      if (peer.ws) return;                                // late WebRTC signaling for a link already on the relay
      if (forceWs() && fallbackToWs(from, true)) return;
      peer.q = peer.q.then(async () => {
        if (data.sdp) {
          await peer.pc.setRemoteDescription(data.sdp);
          // candidates that arrived before the description were held back: add them now
          for (const c of peer.pending.splice(0)) { try { await peer.pc.addIceCandidate(c); } catch { /* ignore */ } }
          if (data.sdp.type === 'offer') {
            const ans = await peer.pc.createAnswer();
            ans.sdp = tuneOpus(ans.sdp);
            await peer.pc.setLocalDescription(ans);
            socket.emit('voice:signal', { to: from, data: { sdp: peer.pc.localDescription } });
          }
        } else if (data.candidate) {
          // A candidate can arrive before the offer/answer. Adding it too early throws and the candidate is lost
          // (that breaks connections between different networks), so hold it until the remote description is set.
          if (peer.pc.remoteDescription) { try { await peer.pc.addIceCandidate(data.candidate); } catch { /* ignore */ } }
          else peer.pending.push(data.candidate);
        }
      }).catch(console.error);
    });
    socket.on('voice:audio', onAudio);
    socket.on('voice:closed', (d) => { if (state.active && d.roomId === state.roomId) { leave(); toast('ویس این روم توسط مدیر سایت بسته شد.', 'error'); } });
    // The room owner changed the room's voice volume / transport: volume applies at once, a new transport reconnects everybody
    let reconnecting = false;
    socket.on('voice:settings', async (d) => {
      if (!state.active || !local || d.roomId !== state.roomId) return;
      const was = roomCfg.transport;
      roomCfg = { volume: Number(d.volume), transport: d.transport };
      for (const p of peers.values()) applyMix(p);
      emit('mix', null);
      if (was === roomCfg.transport || reconnecting) return;
      reconnecting = true;
      toast('نوع انتقال ویس توسط سازنده عوض شد؛ در حال اتصال مجدد…', 'info');
      try {
        const { roomId, roomName } = state;
        for (const sid of [...peers.keys()]) drop(sid);
        stopTx();
        await new Promise((r) => setTimeout(r, Math.random() * 700)); // everybody reconnects at slightly different moments
        if (state.active && local) await enterRoom(roomId, roomName, false);
      } catch (err) { toast((err && err.message) || 'اتصال مجدد ویس ناموفق بود.', 'error'); }
      finally { reconnecting = false; }
    });
    // The room owner muted / unmuted me for everybody
    socket.on('voice:forced', ({ on }) => {
      const t = local && local.getAudioTracks()[0];
      if (!t) return;
      t.enabled = !on;
      setState({ forced: !!on, muted: !!on });
      toast(on ? 'سازنده‌ی روم تو را برای همه میوت کرد.' : 'سازنده‌ی روم میوتت را برداشت.', on ? 'error' : 'info');
    });
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') resumeAudio(); });
    window.addEventListener('pageshow', resumeAudio);
    window.addEventListener('focus', resumeAudio);
    socket.on('voice:peer-joined', ({ userId: uid, username }) => names.set(uid, username));
    socket.on('voice:peer-left', ({ sid }) => { drop(sid); if (problems.delete(sid)) refreshProblem(); });
    // Server connection lost (network blip, proxy timeout, server restart...). Keep the microphone and, when the socket
    // comes back, rejoin the same voice room automatically instead of making the user press the button again.
    const giveUp = (msg) => { if (resume) { clearTimeout(resume.timer); resume = null; } teardown(); toast(msg, 'error'); };
    socket.on('disconnect', (reason) => {
      console.warn('[voice] socket disconnected:', reason);
      if (!state.active || !local) { if (!state.active && !local) return; return giveUp('اتصال به سرور قطع شد (' + reason + ') و ویس هم قطع شد. دوباره وصل شو.'); }
      if (reason === 'io client disconnect' || reason === 'io server disconnect') return giveUp('اتصال به سرور قطع شد (' + reason + ') و ویس هم قطع شد. دوباره وصل شو.');
      if (resume) return;
      for (const sid of [...peers.keys()]) drop(sid); // peer ids are per-connection: they are all invalid now
      problems.set('socket', 'اتصال به سرور قطع شد؛ در حال اتصال مجدد…');
      refreshProblem();
      resume = { roomId: state.roomId, roomName: state.roomName, timer: setTimeout(() => giveUp('اتصال به سرور برنگشت و ویس قطع شد. دوباره وصل شو.'), 30000) };
    });
    socket.on('connect', async () => {
      if (!resume) return;
      const { roomId, roomName } = resume;
      clearTimeout(resume.timer);
      resume = null;
      problems.delete('socket');
      try { await enterRoom(roomId, roomName, false); toast('اتصال برقرار شد؛ ویس دوباره وصل شد.', 'info'); }
      catch (err) { giveUp((err && err.message) || 'وصل شدن دوباره‌ی ویس ناموفق بود.'); }
    });
    // Removed from the room (kicked / room deleted) while in its voice: stop, wherever we are in the app.
    const gone = (d) => { if (state.active && d.roomId === state.roomId) leave(); };
    socket.on('room:kicked', gone);
    socket.on('room:closed', gone);
  }

  return {
    init, join, leave, toggleMute, config,
    mixOf, setVolume: (uid, v) => setMix(uid, { v: Math.max(0, Math.min(1, v)) }),
    toggleLocalMute: (uid) => setMix(uid, { m: !mixOf(uid).m }),
    forceMute: (uid, on) => socket.emit('voice:force-mute', { userId: uid, on }),
    on(ev, fn) { subs[ev].add(fn); return () => subs[ev].delete(fn); },
    get state() { return state; },
    get speaking() { return speaking; },
  };
})();
