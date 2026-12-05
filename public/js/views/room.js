Views.room = async function (ctx) {
  const { root, me, socket } = ctx;
  const $ = (s) => root.querySelector(s);
  const roomId = Number(ctx.params[0]);

  root.innerHTML = `
    <div class="room-head">
      <div>
        <h1 id="r-name">…</h1>
        <div class="meta" id="r-meta"></div>
      </div>
      <div class="room-actions">
        <button class="btn btn-sm btn-primary" id="voice-btn" type="button">اتصال به ویس</button>
        <button class="btn btn-sm" id="mute-btn" type="button" hidden>میوت</button>
        <span class="voice-problem" id="voice-problem" role="alert" hidden></span>
      </div>
      <div class="room-actions" id="r-actions"></div>
    </div>

    <div class="room-layout">
      <section class="panel" aria-label="چت">
        <h2>چت روم</h2>
        <div id="pin" class="pin-banner" hidden></div>
        <div id="log" role="log" aria-live="polite"></div>
        <form class="chat-form" id="chat-form" autocomplete="off">
          <input id="chat-input" type="text" maxlength="500" placeholder="پیام بنویس…" aria-label="پیام">
          <button class="btn btn-primary" type="submit">ارسال</button>
        </form>
      </section>
      <aside class="panel" aria-label="اعضا">
        <h2 id="m-title">اعضا</h2>
        <ul id="members"></ul>
        <div class="legend">
          <span><i class="dot online"></i> آنلاین</span>
          <span><i class="dot afk"></i> AFK</span>
          <span><i class="dot offline"></i> آفلاین</span>
        </div>
      </aside>
    </div>`;

  // ---- Room settings (owner only): name, capacity, public/private, password, room voice volume, voice transport, delete room
  const settingsDlg = el('dialog', { id: 'room-settings' });
  root.append(settingsDlg);

  async function deleteRoom() {
    if (!(await uiConfirm('روم برای همه حذف می‌شود. مطمئنی؟'))) return;
    if (Voice.state.active && Voice.state.roomId === roomId) Voice.leave();
    try { await api(`/rooms/${roomId}`, 'DELETE'); } catch { /* ignore */ }
    if (ctx.alive) ctx.navigate('/app');
  }

  function openSettings() {
    const r = state.room;
    const msg = el('p', { class: 'msg error', role: 'alert' });
    const field = (label, input, hint) => el('div', { class: 'field' }, [el('label', {}, label), input, hint ? el('small', { class: 'muted' }, hint) : null]);
    const name = el('input', { type: 'text', maxlength: '40', required: true, value: r.name });
    const max = el('input', { type: 'number', min: '2', max: '20', value: String(r.max_players) });
    const priv = el('input', { type: 'checkbox' }); priv.checked = r.is_private;
    const pw = el('input', { type: 'password', maxlength: '32', autocomplete: 'new-password', placeholder: r.has_password ? 'رمز جدید (خالی = بدون تغییر)' : 'بدون رمز' });
    const rmPw = el('input', { type: 'checkbox' });
    const vol = el('input', { type: 'range', min: '0', max: '100', step: '5', value: String(r.voice_volume) });
    const volPct = el('span', { class: 'menu-pct' }, fmtNum(r.voice_volume) + '٪');
    vol.addEventListener('input', () => { volPct.textContent = fmtNum(vol.value) + '٪'; });
    const tr = el('select', {}, [
      el('option', { value: 'auto' }, 'خودکار (WebRTC، و اگر وصل نشد WebSocket)'),
      el('option', { value: 'webrtc' }, 'فقط WebRTC (مستقیم)'),
      el('option', { value: 'websocket' }, 'فقط WebSocket (از طریق سرور)'),
    ]);
    tr.value = r.voice_transport;
    const form = el('form', { novalidate: true }, [
      el('h2', {}, 'تنظیمات روم'),
      field('اسم روم', name),
      field('ظرفیت (۲ تا ۲۰)', max, `الان ${fmtNum(state.members.length)} عضو دارد؛ کمتر از این نمی‌شود.`),
      el('div', { class: 'field' }, [el('label', { class: 'check' }, [priv, ' خصوصی (فقط با کد دعوت)'])]),
      field('رمز روم', pw, r.has_password ? 'این روم الان رمز دارد.' : 'اگر رمز بگذاری، ورود هر نفر جدید رمز می‌خواهد. (۴ تا ۳۲ کاراکتر)'),
      r.has_password ? el('div', { class: 'field' }, [el('label', { class: 'check' }, [rmPw, ' رمز حذف شود'])]) : null,
      el('div', { class: 'field' }, [el('label', {}, 'میزان صدای روم (برای همه)'), el('div', { class: 'menu-vol' }, [vol, volPct])]),
      field('نوع انتقال ویس', tr, 'با تغییر آن، همه‌ی افراد داخل ویس خودکار دوباره وصل می‌شوند.'),
      msg,
      el('div', { class: 'dialog-actions settings-actions' }, [
        el('button', { class: 'btn btn-danger', type: 'button', onclick: () => { settingsDlg.close(); deleteRoom(); } }, 'حذف روم'),
        el('span', { class: 'grow' }),
        el('button', { class: 'btn', type: 'button', onclick: () => settingsDlg.close() }, 'بستن'),
        el('button', { class: 'btn btn-primary', type: 'submit' }, 'ذخیره'),
      ]),
    ]);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      msg.textContent = '';
      const body = {};
      if (name.value.trim() !== r.name) body.name = name.value.trim();
      if (Number(max.value) !== r.max_players) body.max_players = Number(max.value);
      if (priv.checked !== r.is_private) body.is_private = priv.checked;
      if (rmPw.checked) body.password = '';
      else if (pw.value) body.password = pw.value;
      if (Number(vol.value) !== r.voice_volume) body.voice_volume = Number(vol.value);
      if (tr.value !== r.voice_transport) body.voice_transport = tr.value;
      if (!Object.keys(body).length) { settingsDlg.close(); return; }
      try {
        await api(`/rooms/${roomId}/settings`, 'PATCH', body);
        settingsDlg.close();
        toast('تنظیمات ذخیره شد.', 'success');
        await load();
      } catch (err) { msg.textContent = err.message; }
    });
    settingsDlg.replaceChildren(form);
    settingsDlg.showModal();
  }

  let state = null;
  const status = new Map();   // userId -> 'online' | 'afk' | 'offline'
  const inVoice = new Map();  // userId -> { muted, forced }   (who is in this room's voice, from the server)
  const micEls = new Map();   // userId -> element
  const seen = new Set();
  const LABEL = { online: 'آنلاین', afk: 'AFK', offline: 'آفلاین' };
  const ORDER = { online: 0, afk: 1, offline: 2 };
  const log = $('#log');
  const rb = replyBar($('#chat-form'));
  const tb = typingBox($('#chat-form'), ctx.me.username);
  $('#chat-input').addEventListener('input', typingSender(socket, () => ({ scope: 'room', roomId })));
  const react = async (x, emoji) => { try { await api('/reactions', 'POST', { scope: 'room', message_id: x.id, emoji }); } catch (err) { toast(err.message, 'error'); } };

  function addMsg(m) {
    if (seen.has(m.id)) return;
    seen.add(m.id);
    const near = log.scrollHeight - log.scrollTop - log.clientHeight < 80;
    log.append(chatBubble(m, me.id, {
      onReply: (x) => rb.set(x), onReact: react,
      onReport: (x) => openReport({ type: 'room', message_id: x.id, username: x.username, preview: x.body }),
      onPin: state.room && state.room.is_owner ? async (x) => { try { await api(`/rooms/${roomId}/pin`, 'POST', { message_id: x.id }); } catch (err) { toast(err.message, 'error'); } } : null,
    }));
    while (log.childElementCount > 200) log.firstElementChild.remove(); // cap DOM size
    if (near || m.user_id === me.id) log.scrollTop = log.scrollHeight;
  }

  // pinned message (set by the room owner) shown above the chat
  function renderPin() {
    const box = $('#pin'), pin = state.room && state.room.pin;
    box.hidden = !pin;
    if (!pin) { box.replaceChildren(); return; }
    box.replaceChildren(
      el('span', { class: 'pin-ico' }, '📌'),
      el('div', { class: 'pin-text' }, [el('small', { class: 'muted' }, 'پیام پین‌شده · ' + pin.author), el('div', {}, pin.body)]),
      state.room.is_owner ? el('button', { class: 'btn btn-sm', type: 'button', onclick: async () => { try { await api(`/rooms/${roomId}/pin`, 'DELETE'); } catch (err) { toast(err.message, 'error'); } } }, 'برداشتن پین') : null,
    );
  }

  function renderHead() {
    const { room, members } = state;
    document.title = room.name + ' | SQuaD RooM';
    $('#r-name').textContent = room.name;
    $('#r-meta').replaceChildren(
      el('span', { class: 'game' }, room.game),
      rankBadge(room.rank, 'رنک سازنده'),
      room.is_private ? el('span', { class: 'badge' }, 'خصوصی') : el('span', { class: 'badge pub' }, 'عمومی'),
      room.has_password ? el('span', { class: 'badge' }, '🔒 رمزدار') : null,
      pips(members.length, room.max_players),
      el('span', {}, `${fmtNum(members.length)} از ${fmtNum(room.max_players)}`),
    );
    const items = [];
    if (room.is_owner && room.invite_code) {
      items.push(el('span', { class: 'code' }, room.invite_code));
      items.push(el('button', { class: 'btn btn-sm', type: 'button', onclick: async (e) => {
        try { await navigator.clipboard.writeText(room.invite_code); e.target.textContent = 'کپی شد'; setTimeout(() => (e.target.textContent = 'کپی کد'), 1500); } catch { /* clipboard blocked */ }
      } }, 'کپی کد'));
    }
    items.push(el('button', { class: 'btn btn-sm btn-danger', type: 'button', onclick: async () => {
      if (!(await uiConfirm('از این روم خارج می‌شوی؟'))) return;
      if (Voice.state.active && Voice.state.roomId === roomId) Voice.leave();
      try { await api(`/rooms/${roomId}/leave`, 'POST'); } catch { /* already gone */ }
      if (ctx.alive) ctx.navigate('/app');
    } }, 'خروج از روم'));
    if (room.is_owner) items.push(el('button', { class: 'btn btn-sm', type: 'button', onclick: openSettings }, 'تنظیمات'));
    $('#r-actions').replaceChildren(...items);
  }

  function micClass(uid) {
    const v = inVoice.get(uid);
    if (!v) return '';
    const local = uid !== me.id && Voice.mixOf(uid).m; // I muted this person just for myself
    return 'mic mic-btn ' + (local ? 'mic--local' : v.muted ? 'mic--muted' : Voice.speaking.has(uid) ? 'mic--speak' : 'mic--idle');
  }
  function paintMic(uid) { const m = micEls.get(uid); if (m) m.className = micClass(uid); }

  // ---- "⋯" menu of a member (one open at a time). While it is open, list refreshes are postponed so it does not vanish.
  let menu = null;
  const closeMenu = () => {
    if (!menu) return;
    menu.remove(); menu = null;
    if (needRender) { needRender = false; renderMembers(); }
  };
  ctx.domOn(document, 'pointerdown', (e) => { if (menu && !menu.contains(e.target) && !e.target.closest('.more-btn')) closeMenu(); });
  ctx.domOn(document, 'keydown', (e) => { if (e.key === 'Escape') closeMenu(); });
  ctx.cleanup(() => closeMenu());

  function openMenu(m, anchor) {
    closeMenu();
    const { room } = state;
    const owner = room.is_owner && m.id !== room.owner_id;
    const mx = Voice.mixOf(m.id);
    const pct = el('span', { class: 'menu-pct' }, fmtNum(Math.round(mx.v * 100)) + '٪');
    const slider = el('input', { type: 'range', min: '0', max: '100', step: '5', value: String(Math.round(mx.v * 100)), 'aria-label': 'میزان صدا', oninput: (e) => {
      Voice.setVolume(m.id, Number(e.target.value) / 100);
      pct.textContent = fmtNum(e.target.value) + '٪';
    } });
    const item = (text, fn, danger) => el('button', { class: 'menu-item' + (danger ? ' danger' : ''), type: 'button', onclick: () => { closeMenu(); fn(); } }, text);
    const v = inVoice.get(m.id);
    const items = [
      el('div', { class: 'menu-title' }, 'صدای ' + m.username + ' (فقط برای خودت)'),
      el('label', { class: 'menu-vol' }, [slider, pct]),
      item(mx.m ? 'آن‌میوت برای خودم' : 'میوت برای خودم', () => Voice.toggleLocalMute(m.id)),
    ];
    if (owner) {
      items.push(el('div', { class: 'menu-sep' }));
      if (v) items.push(item(v.forced ? 'برداشتن میوت (برای همه)' : 'میوت برای همه', () => Voice.forceMute(m.id, !v.forced)));
      items.push(item(m.tag ? 'تغییر / حذف تگ' : 'تگ دادن', async () => {
        const t = (await uiPrompt('تگ برای ' + m.username + ' (حداکثر ۱۶ حرف؛ خالی = حذف تگ):', m.tag || ''));
        if (t === null) return;
        try { await api(`/rooms/${roomId}/tag`, 'POST', { user_id: m.id, tag: t }); } catch (err) { toast(err.message, 'error'); }
      }));
      items.push(item('اخراج', async () => {
        if (!(await uiConfirm(`${m.username} از روم حذف شود؟ (می‌تواند دوباره وارد شود)`))) return;
        try { await api(`/rooms/${roomId}/kick`, 'POST', { user_id: m.id }); } catch (err) { toast(err.message, 'error'); }
      }, true));
      items.push(item('بن', async () => {
        if (!(await uiConfirm(`${m.username} بن شود؟ دیگر نمی‌تواند وارد این روم شود.`))) return;
        try { await api(`/rooms/${roomId}/ban`, 'POST', { user_id: m.id }); } catch (err) { toast(err.message, 'error'); }
      }, true));
    }
    menu = el('div', { class: 'member-menu', role: 'menu' }, items);
    anchor.closest('li').append(menu);
  }

  function renderMembers() {
    if (menu) { menu.remove(); menu = null; } // a full refresh replaces the rows (softRender postpones itself while a menu is open)
    const { room, members } = state;
    const st = (m) => status.get(m.id) || 'offline';
    const onlineN = members.filter((m) => st(m) !== 'offline').length;
    $('#m-title').textContent = `اعضا · ${fmtNum(onlineN)} از ${fmtNum(members.length)} آنلاین`;
    micEls.clear();
    const sorted = [...members].sort((a, b) => ORDER[st(a)] - ORDER[st(b)]);
    $('#members').replaceChildren(...sorted.map((m) => {
      const vs = inVoice.get(m.id);
      const mic = vs ? el(m.id === me.id ? 'span' : 'button', {
        class: micClass(m.id), type: m.id === me.id ? null : 'button',
        title: m.id === me.id ? 'در ویس' : vs.forced ? 'توسط سازنده میوت شده · کلیک: میوت/آن‌میوت برای خودت' : 'کلیک: میوت/آن‌میوت برای خودت',
        onclick: m.id === me.id ? null : () => Voice.toggleLocalMute(m.id),
      }, micIcon()) : null;
      if (mic) micEls.set(m.id, mic);
      return el('li', {}, [
        el('span', { class: 'dot ' + st(m), title: LABEL[st(m)], role: 'img', 'aria-label': LABEL[st(m)] }),
        avatarEl(m, 28),
        el('span', { class: 'uname' }, [el('a', { class: 'ulink', href: '/u/' + encodeURIComponent(m.username) }, m.username), ' ', levelBadge(m.level, true), ' ', rankBadge(m.rank)]),
        mic,
        m.id === room.owner_id ? el('span', { class: 'tag' }, 'سازنده') : null,
        m.tag ? el('span', { class: 'tag tag--custom' }, m.tag) : null,
        m.id !== me.id ? el('button', { class: 'more-btn', type: 'button', title: 'گزینه‌ها', 'aria-label': 'گزینه‌ها', 'aria-haspopup': 'menu', onclick: (e) => {
          const open = menu && menu.parentElement === e.currentTarget.closest('li');
          closeMenu();
          if (!open) openMenu(m, e.currentTarget);
        } }, '⋯') : null,
      ]);
    }));
  }

  async function load() {
    try { state = await api('/rooms/' + roomId); }
    catch { if (ctx.alive) ctx.navigate('/app', { replace: true }); return false; }
    if (!ctx.alive) return false;
    status.clear();
    for (const m of state.members) status.set(m.id, m.status);
    renderHead(); renderMembers(); renderPin();
    for (const m of state.messages) addMsg(m);
    return true;
  }
  if (!(await load())) return;
  log.scrollTop = log.scrollHeight;

  // ---- voice controls (the call itself lives in Voice, so it survives leaving this page)
  const voiceBtn = $('#voice-btn'), muteBtn = $('#mute-btn');
  const paintVoice = () => {
    const s = Voice.state;
    const here = s.active && s.roomId === roomId;
    voiceBtn.textContent = here ? 'قطع ویس' : 'اتصال به ویس';
    voiceBtn.classList.toggle('btn-primary', !here);
    voiceBtn.classList.toggle('btn-danger', here);
    muteBtn.hidden = !here;
    muteBtn.textContent = s.muted ? 'آن‌میوت' : 'میوت';
    $('#voice-problem').hidden = !(here && s.problem);
    $('#voice-problem').textContent = s.problem || '';
  };
  paintVoice();
  ctx.cleanup(Voice.on('change', paintVoice));
  ctx.cleanup(Voice.on('speaking', paintMic));
  ctx.cleanup(Voice.on('mix', (uid) => paintMic(uid)));
  voiceBtn.addEventListener('click', () => {
    if (Voice.state.active && Voice.state.roomId === roomId) Voice.leave();
    else Voice.join(roomId, state.room.name);
  });
  muteBtn.addEventListener('click', () => Voice.toggleMute());

  // ---- While the tab is hidden: keep the data, skip the DOM work, catch up when the tab is visible again.
  let needLoad = false, needRender = false;
  const softRender = () => { if (document.hidden || menu) needRender = true; else renderMembers(); };
  ctx.domOn(document, 'visibilitychange', () => {
    if (document.hidden) return;
    if (needLoad) { needLoad = false; needRender = false; load(); }
    else if (needRender) { needRender = false; renderMembers(); }
  });

  // ---- realtime
  const enter = () => socket.emit('room:enter', roomId, (r) => { if (!r || !r.ok) { toast('این روم دیگر در دسترس نیست.', 'error'); ctx.navigate('/app', { replace: true }); } });
  // "still here" every 30 s: if this page's connection ever lost its place in the room (a reconnect that did not re-enter, a restarted server...), it is put back,
  // and the server never mistakes an open room page for an empty room
  const stillHere = setInterval(() => { if (socket.connected) enter(); }, 30000);
  ctx.cleanup(() => clearInterval(stillHere));
  ctx.on('connect', () => { enter(); load(); }); // also catches up after a reconnect
  if (socket.connected) enter();
  ctx.cleanup(() => socket.emit('room:leave', roomId));

  ctx.on('chat', (m) => { if (m.roomId === roomId) { tb.remove(m.username); addMsg(m); } });
  ctx.on('typing', (d) => { if (d.scope === 'room' && d.roomId === roomId) tb.add(d.username); });
  ctx.on('reaction:update', (d) => { if (d.scope === 'room' && d.room_id === roomId) updateReactions(log, d.message_id, d.reactions); });
  ctx.on('room:pinned', (d) => { if (d.roomId === roomId && state.room) { state.room.pin = d.pin; renderPin(); } });
  ctx.on('room:cleared', (d) => { if (d.roomId === roomId) { seen.clear(); log.replaceChildren(); } }); // the site owner cleared this room's chat
  ctx.on('room:update', (d) => { if (d.roomId !== roomId) return; if (document.hidden) needLoad = true; else load(); });
  ctx.on('room:presence', (d) => {
    if (d.roomId !== roomId) return;
    for (const [uid, s] of Object.entries(d.statuses)) status.set(Number(uid), s);
    softRender();
  });
  ctx.on('voice:users', (d) => {
    if (d.roomId !== roomId) return;
    inVoice.clear();
    for (const u of d.users) inVoice.set(u.userId, { muted: u.muted, forced: !!u.forced });
    softRender();
  });
  ctx.on('room:closed', (d) => { if (d.roomId === roomId) { toast('این روم بسته شد.', 'error'); ctx.navigate('/app', { replace: true }); } });
  ctx.on('room:kicked', (d) => { if (d.roomId === roomId) { toast(d.banned ? 'از این روم بن شدی.' : 'از این روم اخراج شدی.', 'error'); ctx.navigate('/app', { replace: true }); } });

  $('#chat-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const input = $('#chat-input');
    const body = input.value.trim();
    if (!body) return;
    socket.emit('chat', { roomId, body, reply_to: rb.get() });
    input.value = '';
    rb.clear();
  });
};
