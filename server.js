const fs = require('fs');
const path = require('path');
try { process.loadEnvFile(path.join(__dirname, '.env')); } catch { /* no .env file: use the real environment */ }
const crypto = require('crypto');
const http = require('http');
const https = require('https');
const express = require('express');
const helmet = require('helmet');
const session = require('express-session');
const { Server } = require('socket.io');
const db = require('./db');
const { levelFor } = require('./lib/level');
const { csrfGuard, requireAuth, requireAuthPage } = require('./middleware');
const chatx = require('./lib/chatx');
const webpush = require('./lib/webpush');

const PROD = process.env.NODE_ENV === 'production';

// ---- Logs (see lib/logger.js): logs/server.log = the server itself, logs/activity.log = what users do. Both English.
const { serverLog: slog, activity, roomLabel, userName } = require('./lib/logger');
const STARTED_AT = Date.now();
const health = { errors: [], lag: [], history: [], cache: null, cacheAt: 0 }; // for the status page
process.on('uncaughtException', (e) => {
  slog.error(`CRASH: uncaught exception, the process is exiting (code 1). ${e && e.stack || e}`);
  process.exit(1);
});
process.on('unhandledRejection', (e) => slog.error(`Unhandled promise rejection (process keeps running). ${e && e.stack || e}`));
process.on('warning', (w) => w.name !== 'ExperimentalWarning' && slog.warn(`Node.js warning: ${w.name}: ${w.message}`));
const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0'; // behind nginx/Caddy you can set HOST=127.0.0.1
const ROOM_IDLE_MS = Math.max(60_000, Number(process.env.ROOM_IDLE_MS) || 5 * 60 * 1000); // never below 1 minute (a value like ROOM_IDLE_MS=5 would otherwise delete rooms at once) // delete a room when nobody has been inside it for this long
const SWEEP_MS = Number(process.env.ROOM_SWEEP_MS) || 15 * 1000;

// Plain-English meaning of Socket.IO disconnect reasons (written next to each disconnect in server.log)
const DISCONNECT_WHY = {
  'transport close': 'the connection was closed by the network, a proxy/host, or the browser',
  'transport error': 'network error on the connection',
  'ping timeout': 'the browser stopped answering pings: network drop, sleeping/backgrounded device, or a proxy cutting the connection',
  'client namespace disconnect': 'the page closed the socket on purpose',
  'io client disconnect': 'the page was closed or reloaded',
  'io server disconnect': 'the server closed the socket on purpose',
  'server shutting down': 'the server is shutting down',
};

// ---- Presence state (in memory)
const conns = new Map(); // userId -> number of open sockets
const afk = new Set();   // userIds that pressed the AFK button (manual)
const idleCount = new Map(); // userId -> how many of their sockets are idle (hidden tab / no activity)
// AFK = manual flag, OR every open tab of that user is idle. Offline = no open tab at all.
function statusOf(uid) {
  const open = conns.get(uid) || 0;
  if (open === 0) return 'offline';
  if (afk.has(uid) || (idleCount.get(uid) || 0) >= open) return 'afk';
  return 'online';
}

// ---- Message history: only the newest MAX_MESSAGES are kept per room (and in the global chat); older ones are deleted.
const MAX_MESSAGES = 100;
const pruneRoomMessages = db.prepare('DELETE FROM messages WHERE room_id=? AND id <= COALESCE((SELECT id FROM messages WHERE room_id=? ORDER BY id DESC LIMIT 1 OFFSET ?), 0)');
const pruneGlobalMessages = db.prepare('DELETE FROM global_messages WHERE id <= COALESCE((SELECT id FROM global_messages ORDER BY id DESC LIMIT 1 OFFSET ?), 0)');
{ // one-time clean-up of history that grew before this limit existed
  const a = db.prepare(`DELETE FROM messages WHERE id IN (SELECT id FROM (SELECT id, ROW_NUMBER() OVER (PARTITION BY room_id ORDER BY id DESC) AS n FROM messages) WHERE n > ?)`).run(MAX_MESSAGES);
  const b = pruneGlobalMessages.run(MAX_MESSAGES);
  if (a.changes || b.changes) slog.info(`Old chat history removed at start: ${a.changes} room messages, ${b.changes} global messages (keeping the newest ${MAX_MESSAGES} of each).`);
}

// Reactions of messages that were pruned / deleted: remove them at start and then every 6 hours
const dropOrphanReactions = () => { try { const n = chatx.cleanup(); if (n) slog.info(`Removed ${n} reactions of deleted messages.`); } catch (e) { slog.warn('Reaction clean-up failed: ' + e.message); } };
dropOrphanReactions();
try { webpush.publicKey(); } catch (e) { slog.warn('Web Push is not available: ' + e.message); } // creates the VAPID keys on first start
setInterval(dropOrphanReactions, 6 * 3600 * 1000).unref();

// ---- Owner account: OWNER_USERNAME in .env is promoted to role "owner" at start (only if that account already exists).
// The role is never taken away automatically, and nobody can get it just by registering a name.
if (process.env.OWNER_USERNAME) {
  const u = db.prepare('SELECT id, username, role FROM users WHERE username = ?').get(process.env.OWNER_USERNAME.trim());
  if (!u) slog.warn(`OWNER_USERNAME is set to "${process.env.OWNER_USERNAME}" but no such user exists yet. Register that account, then restart the app.`);
  else if (u.role !== 'owner') {
    db.prepare("UPDATE users SET role='owner' WHERE id=?").run(u.id);
    activity(`User ${u.username} was given the role "owner" (OWNER_USERNAME setting; previous role: ${u.role})`);
  }
}

// ---- XP / levels
const xpClock = new Map(); // userId -> last time a chat message gave XP
// Owner-forced voice mutes: roomId -> Set(userId). Kept in memory (cleared when the room is deleted or the server restarts).
const forcedMute = new Map();
// Room-wide voice settings chosen by the owner (sent to everybody in the voice chat)
function voiceSettings(roomId) {
  const r = db.prepare('SELECT voice_volume, voice_transport FROM rooms WHERE id=?').get(roomId);
  return r ? { volume: r.voice_volume / 100, transport: r.voice_transport } : { volume: 1, transport: 'auto' };
}
const COUNTERS = new Set(['msg_count', 'voice_minutes']);
const XP_REASON = { chat: 'chat message', voice: 'time in voice chat', daily: 'daily login bonus' };
function addXp(uid, amount, counter, reason) {
  const row = db.prepare('SELECT xp, username FROM users WHERE id=?').get(uid);
  if (!row) return;
  if (counter && COUNTERS.has(counter)) db.prepare(`UPDATE users SET xp = xp + ?, ${counter} = ${counter} + 1 WHERE id = ?`).run(amount, uid);
  else db.prepare('UPDATE users SET xp = xp + ? WHERE id = ?').run(amount, uid);
  activity(`User ${row.username} gained ${amount} XP (${XP_REASON[reason] || reason || 'other'})`);
  io.in('user:' + uid).emit('xp', { amount, reason }); // the browser shows a notification only while the user is active
  if (levelFor(row.xp + amount).level > levelFor(row.xp).level) {
    activity(`User ${row.username} reached level ${levelFor(row.xp + amount).level}`);
    io.in('user:' + uid).emit('level:up', { level: levelFor(row.xp + amount).level });
  }
}
// Every message is counted; XP is given at most once per 10 seconds per user (anti-spam farming).
function onMessage(uid) {
  const now = Date.now();
  if (now - (xpClock.get(uid) || 0) >= 10000) { xpClock.set(uid, now); addXp(uid, 1, 'msg_count', 'chat'); }
  else db.prepare('UPDATE users SET msg_count = msg_count + 1 WHERE id=?').run(uid);
}
function senderInfo(uid) {
  const u = db.prepare('SELECT avatar_v, xp FROM users WHERE id=?').get(uid) || { avatar_v: 0, xp: 0 };
  return { av: u.avatar_v, level: levelFor(u.xp).level };
}

// Session secret: from env, otherwise generated once and kept in .session_secret
function getSecret() {
  if (process.env.SESSION_SECRET) return process.env.SESSION_SECRET;
  const f = path.join(__dirname, '.session_secret');
  if (!fs.existsSync(f)) fs.writeFileSync(f, crypto.randomBytes(48).toString('hex'), { mode: 0o600 });
  return fs.readFileSync(f, 'utf8').trim();
}

class SqliteStore extends session.Store {
  get(sid, cb) {
    try {
      const r = db.prepare('SELECT data FROM sessions WHERE sid=? AND expires>?').get(sid, Date.now());
      cb(null, r ? JSON.parse(r.data) : null);
    } catch (e) { cb(e); }
  }
  set(sid, sess, cb) {
    try {
      const exp = sess.cookie && sess.cookie.expires ? new Date(sess.cookie.expires).getTime() : Date.now() + 86400000;
      db.prepare('INSERT OR REPLACE INTO sessions(sid,data,expires) VALUES (?,?,?)').run(sid, JSON.stringify(sess), exp);
      cb && cb(null);
    } catch (e) { cb && cb(e); }
  }
  touch(sid, sess, cb) { this.set(sid, sess, cb); }
  destroy(sid, cb) {
    try { db.prepare('DELETE FROM sessions WHERE sid=?').run(sid); cb && cb(null); } catch (e) { cb && cb(e); }
  }
}
setInterval(() => db.prepare('DELETE FROM sessions WHERE expires<?').run(Date.now()), 60 * 60 * 1000).unref();

const sessionMiddleware = session({
  name: 'sid',
  secret: getSecret(),
  store: new SqliteStore(),
  resave: false,
  saveUninitialized: false,
  rolling: true,
  cookie: { httpOnly: true, sameSite: 'lax', secure: process.env.COOKIE_SECURE ? process.env.COOKIE_SECURE === '1' : PROD, maxAge: 7 * 24 * 60 * 60 * 1000 },
});

const app = express();
// Number of reverse proxies in front of Node (nginx = 1, Cloudflare + nginx = 2). Needed for real client IPs and secure cookies.
if (PROD || process.env.TRUST_PROXY) app.set('trust proxy', Number(process.env.TRUST_PROXY) || 1);
app.disable('x-powered-by');
app.set('statusOf', statusOf);
app.use(helmet({
  contentSecurityPolicy: { useDefaults: true, directives: { 'upgrade-insecure-requests': PROD ? [] : null } },
}));
// Static files (css, js, fonts, public pages). After helmet on purpose, so they also get the security headers (CSP etc.).
// index:false = '/' is still answered by the route below, not by public/index.html directly.
app.use(express.static(path.join(__dirname, 'public'), { index: false, setHeaders: (res, file) => {
  // the service worker and manifest must always be re-checked, or a bad version could stick on phones
  if (/[\\/](sw\.js|manifest\.webmanifest)$/.test(file)) res.setHeader('Cache-Control', 'no-cache');
} }));
app.use(express.json({ limit: '10kb' }));
app.use(sessionMiddleware);

// ---- API
app.use('/api', csrfGuard);
app.use('/api/auth', require('./routes/auth'));

// Public numbers for the landing page
app.get('/api/stats', (req, res) => {
  res.json({
    online: conns.size,
    rooms: db.prepare('SELECT COUNT(*) AS c FROM rooms').get().c,
    users: db.prepare('SELECT COUNT(*) AS c FROM users').get().c,
  });
});

app.use('/api/rooms', requireAuth, require('./routes/rooms'));
app.use('/api/admin', requireAuth, require('./routes/admin')); // admin + owner only (checked inside)
app.use('/api/me', requireAuth, require('./routes/me'));
app.use('/api/friends', requireAuth, require('./routes/friends'));
app.use('/api/dm', requireAuth, require('./routes/dm'));
app.use('/api/reactions', requireAuth, require('./routes/reactions'));
app.use('/api/push', requireAuth, require('./routes/push'));
app.use('/api/reports', requireAuth, require('./routes/reports'));
app.use('/api/tickets', requireAuth, require('./routes/tickets'));
app.use('/api/announcements', requireAuth, require('./routes/announcements'));

// ---- ICE servers for voice chat. Between two different networks WebRTC needs a TURN relay.
//  A) Cloudflare Realtime TURN (free tier, nothing to install):
//       CLOUDFLARE_TURN_KEY_ID + CLOUDFLARE_TURN_API_TOKEN   (the server asks Cloudflare for short-lived credentials)
//  B) Your own coturn:  TURN_URLS (comma list) + TURN_SECRET (coturn "static-auth-secret", short-lived credentials per user)
//  C) A provider with one fixed login:  TURN_URLS + TURN_USERNAME + TURN_CREDENTIAL
//  STUN_URLS optionally replaces the default Google STUN.
const list = (v) => String(v || '').split(',').map((x) => x.trim()).filter(Boolean);
const CF_BASE = process.env.CLOUDFLARE_TURN_API_BASE || 'https://rtc.live.cloudflare.com';
const hasCloudflare = () => !!(process.env.CLOUDFLARE_TURN_KEY_ID && process.env.CLOUDFLARE_TURN_API_TOKEN);
const hasTurnConfig = () => hasCloudflare() || (list(process.env.TURN_URLS).length > 0 && !!(process.env.TURN_SECRET || (process.env.TURN_USERNAME && process.env.TURN_CREDENTIAL)));

const CF_TTL = 24 * 3600;
let cfCache = null; // { servers, at } : one credential set is shared by everybody and renewed every 6 hours
let cfWarnedAt = 0, cfFailedAt = 0;
async function cloudflareServers() {
  if (cfCache && Date.now() - cfCache.at < 6 * 3600 * 1000) return cfCache.servers;
  if (Date.now() - cfFailedAt < 30000) return cfCache ? cfCache.servers : null; // Cloudflare just failed: don't make every user wait
  try {
    const r = await fetch(`${CF_BASE}/v1/turn/keys/${encodeURIComponent(process.env.CLOUDFLARE_TURN_KEY_ID)}/credentials/generate-ice-servers`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${process.env.CLOUDFLARE_TURN_API_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ttl: CF_TTL }),
      signal: AbortSignal.timeout(5000),
    });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const j = await r.json();
    const servers = (Array.isArray(j.iceServers) ? j.iceServers : j.iceServers ? [j.iceServers] : []).filter((x) => x && x.urls);
    if (!servers.some((x) => x.username)) throw new Error('response has no TURN credentials');
    cfCache = { servers, at: Date.now() };
    return servers;
  } catch (e) {
    cfFailedAt = Date.now();
    if (Date.now() - cfWarnedAt > 60000) { cfWarnedAt = Date.now(); slog.warn('Could not get Cloudflare TURN credentials: ' + e.message); }
    return cfCache ? cfCache.servers : null; // an older set may still be valid; otherwise fall back to STUN only
  }
}

async function iceConfig(uid) {
  const stun = list(process.env.STUN_URLS).length ? list(process.env.STUN_URLS) : ['stun:stun.l.google.com:19302'];
  let iceServers = [{ urls: stun }];
  if (hasCloudflare()) {
    const cf = await cloudflareServers();
    if (cf) iceServers = cf;
  } else {
    const turnUrls = list(process.env.TURN_URLS);
    if (turnUrls.length) {
      if (process.env.TURN_SECRET) {
        const username = `${Math.floor(Date.now() / 1000) + 6 * 3600}:${uid}`; // coturn REST scheme: "<expiry>:<id>"
        const credential = crypto.createHmac('sha1', process.env.TURN_SECRET).update(username).digest('base64');
        iceServers.push({ urls: turnUrls, username, credential });
      } else if (process.env.TURN_USERNAME && process.env.TURN_CREDENTIAL) {
        iceServers.push({ urls: turnUrls, username: process.env.TURN_USERNAME, credential: process.env.TURN_CREDENTIAL });
      }
    }
  }
  return { iceServers, turn: iceServers.some((x) => x.username) };
}
app.get('/api/voice/ice', requireAuth, async (req, res, next) => {
  try { res.json(await iceConfig(req.session.userId)); } catch (e) { next(e); }
});
app.get('/healthz', (req, res) => res.type('text').send('ok')); // for host / uptime monitors
app.use('/api/users', requireAuth, require('./routes/users'));

app.get('/api/global/messages', requireAuth, (req, res) => {
  const messages = db.prepare(`SELECT * FROM (
      SELECT g.id, g.user_id, u.username, u.avatar_v AS av, u.xp, g.body, g.created_at, g.reply_to, g.reply_user, g.reply_body
      FROM global_messages g JOIN users u ON u.id = g.user_id ORDER BY g.id DESC LIMIT 50
    ) ORDER BY id ASC`).all().map(({ xp, ...m }) => ({ ...m, level: levelFor(xp).level }));
  res.json({ messages: chatx.shape('global', messages) });
});

// Avatars (256x256 JPEG stored in the DB). Only logged-in users can load them.
app.get('/avatar/:id', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  const row = Number.isSafeInteger(id) && db.prepare('SELECT data FROM avatars WHERE user_id=?').get(id);
  if (!row) return res.status(404).end();
  res.set({
    'Content-Type': 'image/jpeg',
    'Cache-Control': 'private, max-age=31536000, immutable', // URL carries ?v=, so a new avatar = new URL
    'X-Content-Type-Options': 'nosniff',
  });
  res.send(Buffer.from(row.data));
});

// ---- Pages
const sendPublic = (f) => (req, res) => res.sendFile(path.join(__dirname, 'public', f));
const sendView = (f) => (req, res) => res.sendFile(path.join(__dirname, 'views', f));
const guestOnly = (f) => (req, res) => (req.session.userId ? res.redirect('/app') : sendPublic(f)(req, res));

app.get('/', sendPublic('index.html'));
app.get('/login', guestOnly('login.html'));
app.get('/register', guestOnly('register.html'));
app.get('/forgot', sendPublic('forgot.html'));
app.get('/reset', sendPublic('reset.html'));
// The whole logged-in area is ONE page (single-page app). Moving between lobby / room / profile never reloads
// the document, which is what keeps voice chat alive while you navigate.
// shell.html is sent with ?v=<build> on every script/stylesheet URL, so after an update browsers (and CDN/host caches) can never
// keep serving old JS/CSS. <build> = newest modification time of the files in public/ (changes with every upload).
function newestMtime(dir) {
  let m = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const f = path.join(dir, e.name);
    m = Math.max(m, e.isDirectory() ? newestMtime(f) : fs.statSync(f).mtimeMs);
  }
  return m;
}
const BUILD = Math.round(newestMtime(path.join(__dirname, 'public')) / 1000).toString(36);
const shellHtml = fs.readFileSync(path.join(__dirname, 'views', 'shell.html'), 'utf8')
  .replace(/(src|href)="(\/(?:js|css)\/[^"?]+)"/g, `$1="$2?v=${BUILD}"`);
for (const route of ['/app', '/room/:id', '/dashboard', '/u/:username', '/admin', '/settings', '/tickets', '/tickets/:id', '/messages', '/messages/:username']) {
  app.get(route, requireAuthPage, (req, res) => { res.set('Cache-Control', 'no-store'); res.type('html').send(shellHtml); });
}
// Files requested with ?v=<build> (shell.html adds it) can be cached for a year: a new build means a new URL.
// Files requested without it (worklet, silence.wav) are re-checked every time (cheap 304 when unchanged).
const revalidate = { setHeaders: (res) => res.set('Cache-Control', res.req.query.v ? 'public, max-age=31536000, immutable' : 'no-cache') };
app.use('/css', express.static(path.join(__dirname, 'public/css'), revalidate));
app.use('/js', express.static(path.join(__dirname, 'public/js'), revalidate));
app.use('/fonts', express.static(path.join(__dirname, 'public/fonts'), { maxAge: '30d' }));

// Public status (no login): is the site fine, how many people are online, how is voice quality. Coarse numbers only.
const statusLimiter = require('express-rate-limit')({ windowMs: 60_000, limit: 60, standardHeaders: true, legacyHeaders: false, message: { error: 'تعداد درخواست‌ها زیاد است' } });
app.get('/api/status', statusLimiter, (req, res) => { res.set('Cache-Control', 'no-store'); res.json(publicStatus()); });
app.get('/status', sendPublic('status.html'));

app.use('/api', (req, res) => res.status(404).json({ error: 'پیدا نشد' }));
app.use((req, res) => res.status(404).send('404'));
app.use((err, req, res, next) => {
  const status = err.status && err.status < 500 ? err.status : 500;
  if (status === 500) health.errors.push(Date.now());
  if (status === 500) slog.error(`HTTP 500 on ${req.method} ${String(req.originalUrl).split('?')[0]}: ${err && err.stack || err}`);
  const msg = status === 413 ? 'حجم فایل زیاد است' : status < 500 ? 'درخواست نامعتبر' : 'خطای سرور';
  if (req.path.startsWith('/api')) return res.status(status).json({ error: msg });
  res.status(status).send(msg);
});

// ---- HTTP or HTTPS (HTTPS only if certs/key.pem + certs/cert.pem exist; needed for mic on other devices)
const keyFile = path.join(__dirname, 'certs', 'key.pem');
const certFile = path.join(__dirname, 'certs', 'cert.pem');
const useHttps = fs.existsSync(keyFile) && fs.existsSync(certFile);
const server = useHttps
  ? https.createServer({ key: fs.readFileSync(keyFile), cert: fs.readFileSync(certFile) }, app)
  : http.createServer(app);

// ---- Realtime
const io = new Server(server, {
  cors: undefined, // same-origin only
  pingTimeout: 40000, // relayed voice frames can briefly delay pings on slow links; do not drop the user for that
  allowRequest: (req, cb) => {
    const origin = req.headers.origin;
    if (!origin) return cb(null, true);
    try {
      const host = new URL(origin).host;
      const mine = (PROD && req.headers['x-forwarded-host']) || req.headers.host;
      cb(null, host === mine || host === req.headers.host || list(process.env.ALLOWED_ORIGINS).includes(host));
    } catch { cb(null, false); }
  },
});
// "rooms changed" makes EVERY open lobby reload its list. Send it at most once per 2 seconds; a change that arrives in the
// meantime is not lost: one trailing message is sent when the window ends. (Lobbies may lag up to 2 s, nothing else changes.)
let roomsTimer = null, roomsLast = 0;
function roomsChanged() {
  const wait = 2000 - (Date.now() - roomsLast);
  if (wait <= 0) { roomsLast = Date.now(); io.emit('rooms:changed'); return; }
  if (!roomsTimer) roomsTimer = setTimeout(() => { roomsTimer = null; roomsLast = Date.now(); io.emit('rooms:changed'); }, wait);
}
app.set('roomsChanged', roomsChanged);
// Tell the other members of a room (only those NOT looking at that room's page right now) about a message / a new member.
const userInRoom = (roomId, userId) => {
  for (const sid of io.sockets.adapter.rooms.get('room:' + roomId) || []) { const s = io.sockets.sockets.get(sid); if (s && s.data.userId === userId) return true; }
  return false;
};
// Web Push to a user's phones/browsers, only when they are NOT actively looking at the site (offline or idle / AFK).
// Real-time in-page notifications already cover people who are online.
function pushTo(userId, category, p) {
  if (statusOf(userId) === 'online') return;
  webpush.notifyUser(userId, category, p).catch((e) => slog.warn('Web Push failed: ' + e.message));
}
app.set('pushTo', pushTo);
// Somebody answered one of my messages (room or global chat): tell my open tabs, and my phone if I am away
function tellReply(toUserId, d) {
  const short = d.body.length > 80 ? d.body.slice(0, 80) + '…' : d.body;
  io.to('user:' + toUserId).emit('reply:notify', { scope: d.scope, roomId: d.roomId || null, roomName: d.roomName || null, from: d.from, body: short });
  pushTo(toUserId, 'reply', { title: d.from + ' به پیامت پاسخ داد', body: short, url: d.scope === 'room' ? '/room/' + d.roomId : '/app', tag: 'reply-' + d.scope + (d.roomId || '') });
}
const roomPushAt = new Map(); // "userId:roomId" -> last push time (a busy room must not flood a phone)
function notifyMembers(roomId, exceptUserId, payload) {
  const inside = new Set();
  for (const sid of io.sockets.adapter.rooms.get('room:' + roomId) || []) { const s = io.sockets.sockets.get(sid); if (s) inside.add(s.data.userId); }
  const room = db.prepare('SELECT name FROM rooms WHERE id=?').get(roomId);
  if (!room) return;
  for (const m of db.prepare('SELECT user_id FROM room_members WHERE room_id=?').all(roomId)) {
    if (m.user_id === exceptUserId || inside.has(m.user_id)) continue;
    io.to('user:' + m.user_id).emit('notify', { roomId, roomName: room.name, ...payload });
    if (payload.kind === 'message') {
      const k = m.user_id + ':' + roomId;
      if (Date.now() - (roomPushAt.get(k) || 0) > 20000 && statusOf(m.user_id) !== 'online') {
        roomPushAt.set(k, Date.now());
        pushTo(m.user_id, 'room', { title: room.name, body: payload.from + ': ' + payload.body, url: '/room/' + roomId, tag: 'room-' + roomId });
      }
    }
  }
}
app.set('notifyMembers', notifyMembers);
app.set('io', io);
app.set('forcedMute', forcedMute);
app.set('voiceSettings', voiceSettings);
io.engine.use(sessionMiddleware);

io.use((socket, next) => {
  const uid = socket.request.session && socket.request.session.userId;
  if (!uid) return next(new Error('unauthorized'));
  const u = db.prepare('SELECT id, username, role, blocked, email_verified FROM users WHERE id=?').get(uid);
  if (!u || u.blocked || (!u.email_verified && require('./lib/mailer').enforced())) return next(new Error('unauthorized'));
  socket.data.userId = u.id;
  socket.data.username = u.username;
  socket.data.role = u.role;
  next();
});

function roomStatuses(roomId) {
  const out = {};
  for (const m of db.prepare('SELECT user_id FROM room_members WHERE room_id=?').all(roomId)) out[m.user_id] = statusOf(m.user_id);
  return out;
}
const emitRoomPresence = (roomId) => io.to('room:' + roomId).emit('room:presence', { roomId, statuses: roomStatuses(roomId) });
function emitUserPresence(uid) {
  for (const r of db.prepare('SELECT room_id FROM room_members WHERE user_id=?').all(uid)) emitRoomPresence(r.room_id);
}

let statsTimer = null;
function scheduleStats() {
  if (statsTimer) return;
  statsTimer = setTimeout(() => { statsTimer = null; io.emit('stats', { online: conns.size }); }, 1000);
}

async function voiceUsers(roomId) {
  const socks = await io.in('voice:' + roomId).fetchSockets();
  return socks.map((s) => ({ userId: s.data.userId, muted: !!s.data.muted || !!s.data.forced, forced: !!s.data.forced }));
}
async function emitVoice(roomId) {
  io.to('room:' + roomId).emit('voice:users', { roomId, users: await voiceUsers(roomId) });
}

io.on('connection', (socket) => {
  const { userId, username } = socket.data;
  const connectedAt = Date.now();
  slog.info(`Socket connected: user ${username} (id ${userId}), transport ${socket.conn.transport.name}, ${io.engine.clientsCount} sockets open`);
  socket.join('user:' + userId);
  if (require('./lib/roles').atLeast(socket.data.role, 'admin')) socket.join('staff'); // staff get new-ticket events
  socket.data.rooms = new Set();
  socket.data.voice = null;
  socket.data.muted = false;
  socket.data.idle = false;

  const before = conns.get(userId) || 0;
  conns.set(userId, before + 1);
  if (before === 0) emitUserPresence(userId);
  socket.emit('afk:state', afk.has(userId));
  socket.emit('stats', { online: conns.size });
  scheduleStats();

  // Daily login bonus
  const day = new Date().toISOString().slice(0, 10);
  const bonus = db.prepare('SELECT last_bonus_day FROM users WHERE id=?').get(userId);
  if (bonus && bonus.last_bonus_day !== day) {
    db.prepare('UPDATE users SET last_bonus_day=? WHERE id=?').run(day, userId);
    addXp(userId, 10, undefined, 'daily');
  }

  // One shared rate limit for every chat type: 5 messages / 5 seconds
  let stamps = [];
  const allow = () => {
    const now = Date.now();
    stamps = stamps.filter((t) => now - t < 5000);
    if (stamps.length >= 5) { socket.emit('chat:error', { error: 'آهسته‌تر پیام بدهید' }); return false; }
    stamps.push(now);
    return true;
  };

  // ---- AFK
  socket.on('afk:set', (v) => {
    if (v === true) afk.add(userId); else afk.delete(userId);
    activity(`User ${username} turned AFK ${v === true ? 'on' : 'off'} manually`);
    io.in('user:' + userId).emit('afk:state', afk.has(userId));
    emitUserPresence(userId);
  });

  // Auto-AFK reported by the browser (tab hidden for a while / no activity)
  socket.on('idle:set', (v) => {
    const idle = v === true;
    if (idle === socket.data.idle) return;
    socket.data.idle = idle;
    idleCount.set(userId, (idleCount.get(userId) || 0) + (idle ? 1 : -1));
    emitUserPresence(userId);
  });

  // ---- room chat
  socket.on('room:enter', async (roomId, ack) => {
    const id = Number(roomId);
    const ok = Number.isSafeInteger(id) && db.prepare('SELECT 1 FROM room_members WHERE room_id=? AND user_id=?').get(id, userId);
    if (!ok) return typeof ack === 'function' && ack({ ok: false });
    touchRoom.run(Date.now(), id);
    if (socket.rooms.has('room:' + id)) { if (typeof ack === 'function') ack({ ok: true }); return; } // the page's 30 s "still here" call: nothing to announce
    const wasInside = userInRoom(id, userId);
    socket.join('room:' + id);
    socket.data.rooms.add(id);
    if (!wasInside) notifyMembers(id, userId, { kind: 'join', from: username }); // somebody came in
    if (typeof ack === 'function') ack({ ok: true });
    emitRoomPresence(id);
    socket.emit('voice:users', { roomId: id, users: await voiceUsers(id) });
  });

  socket.on('room:leave', (roomId) => {
    const id = Number(roomId);
    if (!Number.isSafeInteger(id)) return;
    const had = socket.data.rooms.has(id);
    socket.leave('room:' + id);
    socket.data.rooms.delete(id);
    if (had && !userInRoom(id, userId)) notifyMembers(id, userId, { kind: 'leave', from: username }); // somebody went out
  });

  socket.on('chat', (payload) => {
    const id = Number(payload && payload.roomId);
    let body = payload && typeof payload.body === 'string' ? payload.body.trim() : '';
    if (!Number.isSafeInteger(id) || !body) return;
    if (body.length > 500) body = body.slice(0, 500);
    if (!allow()) return;
    if (!db.prepare('SELECT 1 FROM room_members WHERE room_id=? AND user_id=?').get(id, userId)) return;
    if (db.prepare('SELECT chat_locked FROM rooms WHERE id=?').get(id).chat_locked) return socket.emit('chat:error', { error: 'چت این روم توسط مدیر سایت بسته شده است.' });
    const q = Number(payload.reply_to) ? db.prepare('SELECT m.id, m.user_id, m.body, u.username FROM messages m JOIN users u ON u.id=m.user_id WHERE m.id=? AND m.room_id=?').get(Number(payload.reply_to), id) : null;
    const info = db.prepare('INSERT INTO messages(room_id,user_id,body,reply_to,reply_user,reply_body) VALUES (?,?,?,?,?,?)').run(id, userId, body, q ? q.id : null, q ? q.username : null, q ? chatx.quote(q.body) : null);
    pruneRoomMessages.run(id, id, MAX_MESSAGES);
    onMessage(userId);
    activity(`User ${username} sent a chat message in room ${roomLabel(id)}`);
    io.to('room:' + id).emit('chat', {
      roomId: id, id: Number(info.lastInsertRowid), user_id: userId, username, body, created_at: Math.floor(Date.now() / 1000),
      ...senderInfo(userId), reply: q ? { id: q.id, username: q.username, body: chatx.quote(q.body) } : null, reactions: {},
    });
    if (q && q.user_id !== userId) tellReply(q.user_id, { scope: 'room', roomId: id, from: username, body, roomName: (db.prepare('SELECT name FROM rooms WHERE id=?').get(id) || {}).name });
    notifyMembers(id, userId, { kind: 'message', from: username, body: body.length > 80 ? body.slice(0, 80) + '…' : body });
  });

  // ---- global chat (lobby)
  socket.on('global:enter', () => socket.join('global'));
  socket.on('global:leave', () => socket.leave('global'));

  // "X is typing…": only passed on to the people who can see that chat. Nothing is stored. At most one per 1.5 s per connection.
  let lastTyping = 0;
  socket.on('typing', (p) => {
    if (!p || typeof p !== 'object') return;
    const now = Date.now();
    if (now - lastTyping < 1500) return;
    lastTyping = now;
    if (p.scope === 'room') {
      const id = Number(p.roomId);
      if (Number.isSafeInteger(id) && socket.data.rooms.has(id)) socket.to('room:' + id).emit('typing', { scope: 'room', roomId: id, username });
    } else if (p.scope === 'global') {
      if (socket.rooms.has('global') && !(db.prepare('SELECT muted_until FROM users WHERE id=?').get(userId).muted_until > Math.floor(now / 1000))) socket.to('global').emit('typing', { scope: 'global', username });
    } else if (p.scope === 'dm') {
      const u = db.prepare('SELECT id FROM users WHERE username = ? AND blocked = 0').get(String(p.to || '').trim().slice(0, 40));
      if (u && u.id !== userId) io.in('user:' + u.id).emit('typing', { scope: 'dm', username });
    }
  });
  socket.on('global:chat', (payload) => {
    let body = payload && typeof payload.body === 'string' ? payload.body.trim() : '';
    if (!body) return;
    if (body.length > 300) body = body.slice(0, 300);
    if (!allow()) return;
    const mutedUntil = db.prepare('SELECT muted_until FROM users WHERE id=?').get(userId).muted_until;
    if (mutedUntil > Math.floor(Date.now() / 1000)) {
      const mins = Math.ceil((mutedUntil - Date.now() / 1000) / 60);
      return socket.emit('chat:error', { error: mutedUntil > 4e9 ? 'در چت عمومی بی‌صدا شده‌ای.' : `در چت عمومی بی‌صدا شده‌ای (حدود ${mins} دقیقه‌ی دیگر).` });
    }
    const q = Number(payload.reply_to) ? db.prepare('SELECT g.id, g.user_id, g.body, u.username FROM global_messages g JOIN users u ON u.id=g.user_id WHERE g.id=?').get(Number(payload.reply_to)) : null;
    const info = db.prepare('INSERT INTO global_messages(user_id, body, reply_to, reply_user, reply_body) VALUES (?,?,?,?,?)').run(userId, body, q ? q.id : null, q ? q.username : null, q ? chatx.quote(q.body) : null);
    pruneGlobalMessages.run(MAX_MESSAGES);
    onMessage(userId);
    activity(`User ${username} sent a message in the global chat`);
    io.to('global').emit('global:chat', {
      id: Number(info.lastInsertRowid), user_id: userId, username, body, created_at: Math.floor(Date.now() / 1000),
      ...senderInfo(userId), reply: q ? { id: q.id, username: q.username, body: chatx.quote(q.body) } : null, reactions: {},
    });
    if (q && q.user_id !== userId) tellReply(q.user_id, { scope: 'global', from: username, body });
  });

  // ---- voice chat: WebRTC signaling (audio goes peer-to-peer; see voice:audio below for the WebSocket fallback)
  const MAX_VOICE = 6;
  function leaveVoice() {
    const id = socket.data.voice;
    if (!id) return;
    socket.leave('voice:' + id);
    socket.data.voice = null;
    socket.data.muted = false;
    activity(`User ${username} left the voice chat of room ${roomLabel(id)}`);
    socket.to('voice:' + id).emit('voice:peer-left', { sid: socket.id });
    emitVoice(id);
  }

  socket.on('net:ping', (ack) => { if (typeof ack === 'function') ack(); }); // the client measures the round trip with this
  socket.on('voice:quality', (q) => {
    if (!socket.data.voice || !q || typeof q !== 'object') return;
    const num = (v, max) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= max ? v : null);
    socket.data.q = { rtt: num(q.rtt, 60000), loss: num(q.loss, 100), transport: ['webrtc', 'ws', 'mixed'].includes(q.transport) ? q.transport : 'webrtc', at: Date.now() };
  });
  socket.on('voice:join', async (roomId, ack) => {
    const reply = typeof ack === 'function' ? ack : () => {};
    const id = Number(roomId);
    const ok = Number.isSafeInteger(id) && db.prepare('SELECT 1 FROM room_members WHERE room_id=? AND user_id=?').get(id, userId);
    if (!ok) {
      const exists = Number.isSafeInteger(id) && db.prepare('SELECT 1 FROM rooms WHERE id=?').get(id);
      activity(`User ${username} was refused voice chat in room #${id}: ${exists ? 'not a member of this room' : 'room does not exist'}`);
      return reply({ ok: false, error: exists ? 'دسترسی نداری (عضو این روم نیستی)' : 'این روم دیگر وجود ندارد' });
    }
    leaveVoice();
    const others = await io.in('voice:' + id).fetchSockets();
    if (others.length >= MAX_VOICE) return reply({ ok: false, error: 'ویس روم پر است' });
    socket.join('voice:' + id);
    activity(`User ${username} joined the voice chat of room ${roomLabel(id)} (${others.length} other${others.length === 1 ? '' : 's'} already in voice)`);
    socket.data.voice = id;
    socket.data.muted = false;
    socket.data.forced = !!(forcedMute.get(id) && forcedMute.get(id).has(userId));
    reply({ ok: true, settings: voiceSettings(id), peers: others.map((s) => ({ sid: s.id, userId: s.data.userId, username: s.data.username })) });
    socket.to('voice:' + id).emit('voice:peer-joined', { sid: socket.id, userId, username });
    if (socket.data.forced) socket.emit('voice:forced', { on: true });
    emitVoice(id);
  });

  // The room owner mutes / unmutes someone for everybody. Enforced here for relayed audio; for WebRTC audio the client obeys.
  socket.on('voice:force-mute', async (msg) => {
    const vid = socket.data.voice;
    const target = Number(msg && msg.userId), on = !!(msg && msg.on);
    if (!vid || !Number.isSafeInteger(target) || target === userId) return;
    const room = db.prepare('SELECT owner_id FROM rooms WHERE id=?').get(vid);
    if (!room || room.owner_id !== userId) return;
    if (!forcedMute.has(vid)) forcedMute.set(vid, new Set());
    if (on) forcedMute.get(vid).add(target); else forcedMute.get(vid).delete(target);
    activity(`Room owner ${username} ${on ? 'muted' : 'unmuted'} user ${userName(target)} for everyone in room ${roomLabel(vid)}`);
    for (const s of await io.in('voice:' + vid).fetchSockets()) {
      if (s.data.userId !== target) continue;
      s.data.forced = on;
      s.emit('voice:forced', { on });
    }
    emitVoice(vid);
  });

  socket.on('voice:mute', (m) => {
    if (!socket.data.voice) return;
    const was = socket.data.muted;
    socket.data.muted = m === true;
    if (socket.data.forced) socket.data.muted = true;
    if (was !== socket.data.muted) activity(`User ${username} ${socket.data.muted ? 'muted' : 'unmuted'} their microphone in room ${roomLabel(socket.data.voice)}`);
    emitVoice(socket.data.voice);
  });

  socket.on('voice:signal', (msg) => {
    const { to, data } = msg || {};
    if (!socket.data.voice || typeof to !== 'string' || !data || typeof data !== 'object') return;
    const t = io.sockets.sockets.get(to);
    if (t && t.data.voice === socket.data.voice) t.emit('voice:signal', { from: socket.id, userId, data });
  });

  // WebSocket audio relay (fallback when WebRTC cannot connect between two people). Binary frames, never stored.
  let audioTokens = 150, audioAt = Date.now(); // ~100 frames/s allowed (20 ms frames, 50/s, with headroom)
  socket.on('voice:audio', (msg) => {
    const vid = socket.data.voice;
    if (!vid || socket.data.forced || !msg || !Array.isArray(msg.to) || !Buffer.isBuffer(msg.d) || msg.d.length < 2 || msg.d.length > 4096) return;
    const now = Date.now();
    audioTokens = Math.min(150, audioTokens + (now - audioAt) / 10);
    audioAt = now;
    if (audioTokens < 1) return;
    audioTokens -= 1;
    for (const to of msg.to.slice(0, MAX_VOICE)) {
      if (typeof to !== 'string' || to === socket.id) continue;
      const t = io.sockets.sockets.get(to);
      // volatile: if that connection is busy, drop the frame instead of queueing (stale audio is useless)
      if (t && t.data.voice === vid) t.volatile.emit('voice:audio', { from: socket.id, d: msg.d });
    }
  });

  // The browser tells us when it could not connect to someone over WebRTC (useful to understand voice problems)
  socket.on('voice:report', (m) => {
    if (!socket.data.voice || !m || typeof m !== 'object') return;
    const peer = Number(m.peerUser);
    if (!Number.isSafeInteger(peer)) return;
    if (m.kind === 'fallback') activity(`Voice: WebRTC between ${username} and ${userName(peer)} did not connect in room ${roomLabel(socket.data.voice)}; switched to the WebSocket relay`);
    else if (m.kind === 'webrtc-failed') activity(`Voice: WebRTC between ${username} and ${userName(peer)} failed in room ${roomLabel(socket.data.voice)} (WebSocket fallback is disabled for this room)`);
  });

  socket.on('voice:leave', leaveVoice);

  socket.on('disconnect', (reason) => {
    slog.info(`Socket disconnected: user ${username} (id ${userId}), reason "${reason}" (${DISCONNECT_WHY[reason] || 'unknown'}), connected for ${Math.round((Date.now() - connectedAt) / 1000)}s, in voice: ${socket.data.voice ? roomLabel(socket.data.voice) : 'no'}`);
    leaveVoice();
    for (const rid of socket.data.rooms) if (!userInRoom(rid, userId)) notifyMembers(rid, userId, { kind: 'leave', from: username });
    if (socket.data.idle) idleCount.set(userId, Math.max(0, (idleCount.get(userId) || 1) - 1));
    const n = (conns.get(userId) || 1) - 1;
    if (n <= 0) { conns.delete(userId); afk.delete(userId); idleCount.delete(userId); xpClock.delete(userId); emitUserPresence(userId); }
    else { conns.set(userId, n); emitUserPresence(userId); }
    scheduleStats();
  });
});

// ---- Janitor: a room is deleted when NOBODY has been inside it for ROOM_IDLE_MS (default 5 minutes).
// "Inside" = has the room page open or is in its voice chat. The timer restarts whenever someone is inside.
const BOOT_AT = Date.now();
let otherCopy = null; // { pid, started, alive } when a second copy of this app is running against the same database (set by the heartbeat below)
let lastDupWarn = 0;
const touchRoom = db.prepare('UPDATE rooms SET last_active = ? WHERE id = ?');
const roomActivity = db.prepare('SELECT COALESCE(NULLIF(last_active, 0), created_at * 1000) AS t, (SELECT COUNT(*) FROM room_members m WHERE m.room_id = rooms.id) AS members FROM rooms WHERE id = ?');
function peopleInside(id) {
  const n = (name) => { const r = io.sockets.adapter.rooms.get(name); return r ? r.size : 0; };
  return n('room:' + id) + n('voice:' + id);
}
setInterval(() => {
  const now = Date.now();
  for (const { id } of db.prepare('SELECT id FROM rooms').all()) {
    if (peopleInside(id) > 0) { touchRoom.run(now, id); continue; }
    // Safety rules, because deleting a room is permanent:
    //  * right after a (re)start people are still reconnecting, so nothing is deleted during the first ROOM_IDLE_MS;
    //  * the "last time somebody was inside" lives in the database, so another running copy of the app (e.g. during a deploy)
    //    that still holds the people keeps the room alive by updating it.
    if (now - BOOT_AT < ROOM_IDLE_MS) continue;
    // A second running copy of the app (an old process that did not stop after a restart/deploy, or a host that starts two instances) does not see
    // the people connected to this copy. Deleting "empty" rooms from the shared database would be wrong, so nothing is deleted while one exists.
    if (otherCopy) {
      if (now - lastDupWarn > 10 * 60 * 1000) { lastDupWarn = now; slog.warn(`Automatic room deletion is paused: another copy of the app is running (pid ${otherCopy.pid}, started ${new Date(otherCopy.started).toISOString()}). Stop the extra copy (cPanel > Setup Node.js App > Stop App, wait a minute, Start App).`); }
      continue;
    }
    const a = roomActivity.get(id);
    if (!a) continue;
    if (now - a.t >= ROOM_IDLE_MS) {
      const label = roomLabel(id);
      io.to('room:' + id).to('voice:' + id).emit('room:closed', { roomId: id });
      io.in('room:' + id).socketsLeave('room:' + id);
      io.in('voice:' + id).socketsLeave('voice:' + id);
      db.prepare('DELETE FROM rooms WHERE id=?').run(id);
      forcedMute.delete(id);
      roomsChanged();
      const why = `nobody was inside for ${Math.round((now - a.t) / 6000) / 10} minutes (limit ${Math.round(ROOM_IDLE_MS / 6000) / 10}), ${a.members} member(s) were still listed, ${conns.size} user(s) online, app running for ${Math.round((now - BOOT_AT) / 60000)} min`;
      activity(`Room ${label} was deleted automatically: ${why}`);
      slog.warn(`Room ${label} was deleted automatically: ${why}`);
    }
  }
}, SWEEP_MS).unref();

// ---- Health / status page
//  * event-loop lag is sampled every second (a busy or starved server shows up here first)
//  * voice quality: clients in voice report round-trip time, packet loss and transport every 10 s ('voice:quality')
const median = (a) => { const s = a.slice().sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : null; };
let lastTick = Date.now();
setInterval(() => {
  const now = Date.now();
  health.lag.push(Math.max(0, now - lastTick - 1000)); lastTick = now;
  if (health.lag.length > 30) health.lag.shift();
}, 1000).unref();
const lagStats = () => ({ avg: Math.round(health.lag.reduce((a, b) => a + b, 0) / (health.lag.length || 1)), max: Math.max(0, ...health.lag) });

function voiceQuality() {
  const now = Date.now(), reports = [];
  let inVoice = 0;
  for (const s of io.sockets.sockets.values()) {
    if (!s.data.voice) continue;
    inVoice++;
    if (s.data.q && now - s.data.q.at < 40_000) reports.push(s.data.q);
  }
  const rtts = reports.map((q) => q.rtt).filter((v) => v !== null), losses = reports.map((q) => q.loss).filter((v) => v !== null);
  const rtt = median(rtts), loss = losses.length ? Math.round(losses.reduce((a, b) => a + b, 0) / losses.length * 10) / 10 : null;
  let quality = null; // good | fair | poor | null (nobody in voice / no data)
  if (reports.length) quality = (rtt !== null && rtt > 400) || (loss !== null && loss > 8) ? 'poor' : (rtt !== null && rtt > 200) || (loss !== null && loss > 3) ? 'fair' : 'good';
  const count = (t) => reports.filter((q) => q.transport === t).length;
  return { in_voice: inVoice, reporting: reports.length, quality, rtt_ms: rtt, loss_pct: loss, webrtc: count('webrtc'), ws: count('ws'), mixed: count('mixed') };
}

function publicStatus() {
  const now = Date.now();
  if (health.cache && now - health.cacheAt < 4000) return health.cache;
  const lag = lagStats(), voice = voiceQuality();
  const errors5 = health.errors.filter((t) => now - t < 5 * 60_000).length;
  let dbOk = true;
  try { db.prepare('SELECT 1').get(); } catch { dbOk = false; }
  let status = 'operational';
  if (!dbOk) status = 'down';
  else if (lag.avg > 300 || errors5 >= 5 || (voice.quality === 'poor' && voice.reporting >= 2)) status = 'degraded';
  const a = app.get('adminStats')();
  health.cache = {
    status, db: dbOk, online: a.online_users, active_rooms: a.active_rooms, in_voice: voice.in_voice, voice, uptime_s: a.uptime_s, time: now,
    history: health.history.slice(-60).map((h) => ({ t: h.t, online: h.online, in_voice: h.in_voice })),
  };
  health.cacheAt = now;
  return health.cache;
}
setInterval(() => { // one sample every 30 s, the last hour is kept
  const a = app.get('adminStats')();
  health.history.push({ t: Date.now(), online: a.online_users, in_voice: voiceQuality().in_voice });
  if (health.history.length > 120) health.history.shift();
}, 30_000).unref();

// More detail for admin / owner (the admin panel's "system" tab)
app.set('systemStatus', () => {
  const m = process.memoryUsage(), now = Date.now();
  let dbMb = null;
  try { dbMb = Math.round(fs.statSync(process.env.DB_FILE || path.join(__dirname, 'data.db')).size / 1048576 * 10) / 10; } catch { /* ignore */ }
  return {
    ...publicStatus(), lag: lagStats(), memory_mb: Math.round(m.rss / 1048576), heap_mb: Math.round(m.heapUsed / 1048576), sockets: io.engine.clientsCount,
    errors_1h: health.errors.filter((t) => now - t < 3_600_000).length, db_mb: dbMb, node: process.version, mail: require('./lib/mailer').configured(), build: BUILD,
  };
});

// ---- Helpers used by routes/admin.js
app.set('isOnline', (uid) => (conns.get(uid) || 0) > 0);
app.set('peopleInside', peopleInside);
app.set('adminStats', () => {
  let active = 0;
  for (const { id } of db.prepare('SELECT id FROM rooms').all()) if (peopleInside(id) > 0) active++;
  const m = process.memoryUsage();
  return {
    online_users: conns.size, active_rooms: active,
    total_users: db.prepare('SELECT COUNT(*) AS c FROM users').get().c,
    total_rooms: db.prepare('SELECT COUNT(*) AS c FROM rooms').get().c,
    sockets: io.engine.clientsCount, memory_mb: Math.round(m.rss / 1048576), uptime_s: Math.round((Date.now() - STARTED_AT) / 1000),
  };
});
// Kick everybody out of a room's voice chat (they get 'voice:closed')
app.set('closeVoice', async (roomId) => {
  const sids = [...(io.sockets.adapter.rooms.get('voice:' + roomId) || [])];
  for (const sid of sids) {
    const s = io.sockets.sockets.get(sid);
    if (!s) continue;
    s.emit('voice:closed', { roomId });
    s.data.voice = null; s.data.muted = false; s.data.forced = false;
    s.leave('voice:' + roomId);
  }
  await emitVoice(roomId);
  return sids.length;
});

// ---- Online time: users who are really active (online, not AFK) get their time counted
const ONLINE_TICK_MS = Number(process.env.ONLINE_TICK_MS) || 60 * 1000;
setInterval(() => {
  const ids = [...conns.keys()].filter((uid) => statusOf(uid) === 'online');
  if (!ids.length) return;
  const secs = Math.round(ONLINE_TICK_MS / 1000);
  const st = db.prepare('UPDATE users SET online_seconds = online_seconds + ? WHERE id = ?');
  db.transaction(() => { for (const uid of ids) st.run(secs, uid); })();
}, ONLINE_TICK_MS).unref();

// ---- Minute tick (VOICE_XP_MS):
//  * voice rooms with >= 2 different people give everyone in them +2 XP
//  * any two people who are in the same room page / voice room at the same time become "co-players"
//    (that is what unlocks leaving a like/comment on each other's profile)
const VOICE_XP_MS = Number(process.env.VOICE_XP_MS) || 60 * 1000;
const markPlayed = db.prepare('INSERT OR IGNORE INTO co_played(a, b) VALUES (?, ?)');
setInterval(() => {
  for (const [name, ids] of io.sockets.adapter.rooms) {
    const isVoice = name.startsWith('voice:');
    if ((!isVoice && !name.startsWith('room:')) || ids.size < 2) continue;
    const users = new Set();
    for (const sid of ids) { const s = io.sockets.sockets.get(sid); if (s) users.add(s.data.userId); }
    if (users.size < 2) continue;
    const arr = [...users];
    for (let i = 0; i < arr.length; i++) for (let j = i + 1; j < arr.length; j++) markPlayed.run(Math.min(arr[i], arr[j]), Math.max(arr[i], arr[j]));
    if (isVoice) for (const uid of users) addXp(uid, 2, 'voice_minutes', 'voice');
  }
}, VOICE_XP_MS).unref();

if (PROD && !process.env.BASE_URL) slog.warn('BASE_URL is not set: password-reset links will point to localhost.');
if (!hasTurnConfig()) slog.warn('No TURN server configured (see DEPLOY.md): WebRTC voice will fail between users on different networks.');

// ---- Server life cycle -> logs/server.log, always with the reason.
// logs/.running is written at start and removed on every orderly end (shutdown, crash). If it is still there at the next
// start, the previous process was killed without a chance to log (SIGKILL: host memory/CPU limit, "kill -9", power loss).
const MARKER = path.join(require('./lib/logger').DIR, '.running');
// Each copy of the app writes this file every 30 s. If somebody else's pid is in it and it was written AFTER my own last write, that process is alive
// right now (a dead one cannot write): two copies are running. (The first check at start-up is skipped: the file then belongs to the previous run.)
let myLastWrite = 0;
function checkOtherCopy() {
  let m = null;
  try { m = JSON.parse(fs.readFileSync(MARKER, 'utf8')); } catch { /* no marker yet */ }
  if (myLastWrite && m && m.pid !== process.pid && m.alive > myLastWrite) {
    if (!otherCopy || otherCopy.pid !== m.pid) slog.warn(`ANOTHER COPY OF THE APP IS RUNNING: pid ${m.pid} (started ${new Date(m.started).toISOString()}) uses the same database and logs as this one (pid ${process.pid}). Rooms may be deleted wrongly and chat/voice can split between the copies. Stop the extra copy: cPanel > Setup Node.js App > Stop App, wait a minute, then Start App.`);
    otherCopy = m;
  } else if (myLastWrite && otherCopy) {
    slog.info(`The other copy of the app (pid ${otherCopy.pid}) is gone. Automatic room deletion works again.`);
    otherCopy = null;
  }
}
const writeMarker = () => { checkOtherCopy(); try { fs.mkdirSync(path.dirname(MARKER), { recursive: true }); fs.writeFileSync(MARKER, JSON.stringify({ pid: process.pid, started: STARTED_AT, alive: Date.now() })); myLastWrite = Date.now(); } catch { /* ignore */ } };
const clearMarker = () => { try { fs.unlinkSync(MARKER); } catch { /* ignore */ } };
try {
  const prev = JSON.parse(fs.readFileSync(MARKER, 'utf8'));
  slog.warn(`The previous server process (pid ${prev.pid}, started ${new Date(prev.started).toISOString()}) did not shut down cleanly. It was last seen alive at ${new Date(prev.alive).toISOString()}. It was probably killed (SIGKILL: host memory/CPU limit or a forced restart) or the machine lost power.`);
} catch { /* first start, or the previous run ended cleanly */ }

const SIGNAL_WHY = {
  SIGTERM: 'terminated by the host or process manager (restart, deploy, stop, or resource policy)',
  SIGINT: 'interrupted (Ctrl+C)',
  SIGHUP: 'terminal closed or the host asked for a reload',
};
let stopping = false;
function stop(reason, code) {
  if (stopping) return;
  stopping = true;
  slog.info(`Server shutting down: ${reason}. Uptime ${Math.round((Date.now() - STARTED_AT) / 1000)}s, ${io.engine.clientsCount} sockets open.`);
  io.close(() => process.exit(code));
  setTimeout(() => process.exit(code), 5000).unref();
}
for (const sig of Object.keys(SIGNAL_WHY)) process.on(sig, () => stop(`received ${sig} (${SIGNAL_WHY[sig]})`, 0));
process.on('exit', (code) => { clearMarker(); slog.info(`Process exited with code ${code}.`); });

server.on('error', (e) => {
  slog.error(`CRASH: the server could not listen on ${HOST}:${PORT} (${e.code || e.message}). ${e.code === 'EADDRINUSE' ? 'Another process already uses this port.' : ''}`);
  process.exit(1);
});
server.listen(PORT, HOST, () => {
  console.log(`SQuaD RooM running on ${useHttps ? 'https' : 'http'}://localhost:${PORT}`);
  writeMarker();
  setInterval(writeMarker, 30 * 1000).unref(); // heartbeat: tells the next start when we were last alive
  slog.info(`Server started: pid ${process.pid}, node ${process.version}, ${PROD ? 'production' : 'development'}, ${useHttps ? 'https' : 'http'} on ${HOST}:${PORT}, build ${BUILD}`);
  slog.info(`Paths: cwd ${process.cwd()}, database ${path.resolve(process.env.DB_FILE || 'data.db')}, logs ${require('./lib/logger').DIR}`);
  slog.info(`Settings: empty-room timeout ${Math.round(ROOM_IDLE_MS / 1000)}s, TURN ${hasTurnConfig() ? 'configured' : 'NOT configured'}`);
});
// resource snapshot every 5 minutes: helps spot a host that kills the process for memory
setInterval(() => {
  const m = process.memoryUsage();
  slog.info(`Stats: uptime ${Math.round((Date.now() - STARTED_AT) / 1000)}s, memory ${Math.round(m.rss / 1048576)} MB (heap ${Math.round(m.heapUsed / 1048576)} MB), ${io.engine.clientsCount} sockets, ${conns.size} users online`);
}, 5 * 60 * 1000).unref();
