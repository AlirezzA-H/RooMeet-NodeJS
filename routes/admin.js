// Site administration. Mounted at /api/admin behind requireAuth.
//   admin : search users, block/unblock, mute in global chat, see all rooms, delete single global-chat messages, the two live numbers
//   owner : everything admin can, plus roles, XP, delete accounts, delete rooms, close a room's voice / lock its chat,
//           CLEAR THE WHOLE chat (global chat, or one room's chat), full stats, read the logs, send an announcement
const express = require('express');
const fs = require('fs');
const db = require('../db');
const { requireRole } = require('../middleware');
const bcrypt = require('bcryptjs');
const { levelFor, xpFor } = require('../lib/level');
const { ROLES, atLeast } = require('../lib/roles');
const { rankFor, TIERS } = require('../lib/rank');
const { activity, activityLog, serverLog, roomLabel } = require('../lib/logger');
const router = express.Router();

router.use(requireRole('admin'));
const owner = requireRole('owner');
const isOwner = (req) => req.user.role === 'owner';
const pid = (v) => { const n = Number(v); return Number.isSafeInteger(n) && n > 0 ? n : null; };
const bad = (res, error, status = 400) => res.status(status).json({ error });
const me = (req) => req.user.username;

// Admins may act on members/supporters only; the owner on everybody except other owners. Nobody blocks/mutes/deletes themselves.
// { self: true } (owner-only edit routes) also lets the owner edit their OWN account (rank, XP, level, profile ...).
function target(req, res, { self = false } = {}) {
  const id = pid(req.params.id);
  const t = id && db.prepare('SELECT id, username, role, blocked, muted_until, xp, email, bio, msg_count, voice_minutes, email_verified FROM users WHERE id=?').get(id);
  if (!t) { bad(res, 'کاربر پیدا نشد', 404); return null; }
  const isSelf = t.id === req.user.id;
  if (isSelf && !self) { bad(res, 'روی خودت نمی‌توانی این کار را بکنی'); return null; }
  if (!isSelf && (t.role === 'owner' || (!isOwner(req) && atLeast(t.role, 'admin')))) { bad(res, 'روی این کاربر اجازه‌ی این کار را نداری', 403); return null; }
  return t;
}

// ---- stats: the two live numbers for admins; more for the owner
router.get('/stats', (req, res) => {
  const s = req.app.get('adminStats')();
  if (isOwner(req)) return res.json(s);
  res.json({ online_users: s.online_users, active_rooms: s.active_rooms });
});

// ---- e-mail diagnostics (owner): settings overview + a real test message that shows the exact SMTP error
router.get('/mail', owner, (req, res) => res.json(require('../lib/mailer').info()));
router.post('/mail/test', owner, async (req, res) => {
  const to = String(req.body.to || '').trim().slice(0, 254);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) return bad(res, 'آدرس ایمیل نامعتبر است');
  try { await require('../lib/mailer').testSend(to); activity(`owner ${me(req)} sent a test e-mail to ${to}: OK`); res.json({ ok: true }); }
  catch (e) { activity(`owner ${me(req)} sent a test e-mail to ${to}: FAILED (${e.message})`); res.status(502).json({ error: e.message, hint: e.hint }); }
});

// ---- system status (admin + owner). The owner also gets the latest warnings / errors of the server log.
router.get('/system', (req, res) => {
  const s = req.app.get('systemStatus')();
  if (isOwner(req)) s.problems = require('../lib/logger').recentProblems().slice(0, 40);
  res.json(s);
});

// ---- users
router.get('/users', (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 30);
  const like = '%' + q.replace(/[\\%_]/g, '\\$&') + '%';
  const rows = db.prepare(`SELECT id, username, email, role, xp, rank_override, (SELECT COUNT(*) FROM reviews rv WHERE rv.to_user = users.id AND rv.liked = 1) AS likes,
      bio, msg_count, voice_minutes, email_verified, blocked, blocked_reason, muted_until, created_at FROM users
      WHERE username LIKE ? ESCAPE '\\' ORDER BY username COLLATE NOCASE LIMIT 30`).all(like);
  const isOnline = req.app.get('isOnline');
  res.json({
    users: rows.map((u) => ({
      id: u.id, username: u.username, role: u.role, level: levelFor(u.xp).level, blocked: !!u.blocked, blocked_reason: u.blocked_reason,
      muted_until: u.muted_until, created_at: u.created_at, online: isOnline(u.id), self: u.id === req.user.id,
      ...(isOwner(req) ? { email: u.email, xp: u.xp, bio: u.bio, msg_count: u.msg_count, voice_minutes: u.voice_minutes, rank_override: u.rank_override || 'auto', rank: rankFor(u.likes, u.rank_override).tier, likes: u.likes, email_verified: !!u.email_verified } : {}),
    })),
  });
});

router.post('/users/:id/block', (req, res) => {
  const t = target(req, res);
  if (!t) return;
  const blocked = req.body.blocked === true;
  const reason = String(req.body.reason || '').replace(/\s+/g, ' ').trim().slice(0, 100);
  db.prepare('UPDATE users SET blocked=?, blocked_reason=? WHERE id=?').run(blocked ? 1 : 0, blocked ? reason : '', t.id);
  if (blocked) req.app.get('io').in('user:' + t.id).disconnectSockets(true); // kick them out right now
  activity(`${req.user.role} ${me(req)} ${blocked ? 'blocked' : 'unblocked'} user ${t.username}${blocked && reason ? ` (reason: ${reason})` : ''}`);
  res.json({ ok: true });
});

// minutes: 0 = remove the mute; -1 = until an admin removes it
router.post('/users/:id/mute', (req, res) => {
  const t = target(req, res);
  if (!t) return;
  const minutes = Math.trunc(Number(req.body.minutes));
  if (!Number.isFinite(minutes) || minutes < -1 || minutes > 60 * 24 * 365) return bad(res, 'مدت نامعتبر است');
  const until = minutes === 0 ? 0 : minutes === -1 ? 9999999999 : Math.floor(Date.now() / 1000) + minutes * 60;
  db.prepare('UPDATE users SET muted_until=? WHERE id=?').run(until, t.id);
  activity(`${req.user.role} ${me(req)} ${minutes === 0 ? 'removed the global chat mute of' : minutes === -1 ? 'muted (permanently) in the global chat' : `muted for ${minutes} minutes in the global chat`} user ${t.username}`);
  res.json({ ok: true, muted_until: until });
});

// ---- reports (admin + owner)
router.get('/reports', (req, res) => {
  const status = ['open', 'resolved', 'dismissed'].includes(req.query.status) ? req.query.status : null;
  const rows = db.prepare(`SELECT r.*, rp.username AS reporter, tg.username AS target, tg.role AS target_role, tg.blocked AS target_blocked, tg.muted_until AS target_muted_until,
      hb.username AS handled_by_name,
      (SELECT COUNT(*) FROM reports x WHERE x.target_id = r.target_id AND x.id <> r.id) AS other_reports
    FROM reports r JOIN users rp ON rp.id = r.reporter_id JOIN users tg ON tg.id = r.target_id LEFT JOIN users hb ON hb.id = r.handled_by
    ${status ? 'WHERE r.status = ?' : ''} ORDER BY (r.status = 'open') DESC, r.id DESC LIMIT 100`).all(...(status ? [status] : []));
  res.json({ reports: rows.map((r) => ({ ...r, target_blocked: !!r.target_blocked })) });
});
router.get('/reports/count', (req, res) => res.json({ open: db.prepare("SELECT COUNT(*) AS c FROM reports WHERE status = 'open'").get().c }));
router.post('/reports/:id/handle', (req, res) => {
  const id = pid(req.params.id);
  const status = String(req.body.status || '');
  const note = String(req.body.note || '').replace(/\s+/g, ' ').trim().slice(0, 200);
  if (!['resolved', 'dismissed', 'open'].includes(status)) return bad(res, 'وضعیت نامعتبر است');
  const r = id && db.prepare('SELECT id FROM reports WHERE id = ?').get(id);
  if (!r) return bad(res, 'گزارش پیدا نشد', 404);
  if (status === 'open') db.prepare("UPDATE reports SET status='open', handled_by=NULL, handled_at=NULL WHERE id=?").run(id);
  else db.prepare("UPDATE reports SET status=?, handled_by=?, handled_at=strftime('%s','now'), note=? WHERE id=?").run(status, req.user.id, note, id);
  activity(`${req.user.role} ${me(req)} marked report #${id} as ${status}${note ? ` (${note})` : ''}`);
  res.json({ ok: true });
});

function syncStaff(req, uid, role) { // staff sockets are in room 'staff' (ticket events)
  const io = req.app.get('io');
  if (atLeast(role, 'admin')) io.in('user:' + uid).socketsJoin('staff'); else io.in('user:' + uid).socketsLeave('staff');
}
router.post('/users/:id/role', owner, (req, res) => {
  const t = target(req, res);
  if (!t) return;
  const role = String(req.body.role || '');
  if (!ROLES.includes(role) || role === 'owner') return bad(res, 'رول نامعتبر است (رول owner فقط از تنظیمات سرور داده می‌شود)');
  db.prepare('UPDATE users SET role=? WHERE id=?').run(role, t.id);
  syncStaff(req, t.id, role);
  activity(`owner ${me(req)} changed the role of user ${t.username}: ${t.role} -> ${role}`);
  res.json({ ok: true });
});

// Owner: edit anything about a player. Send only the fields that change:
//   username, email, bio, password (new one), role, rank, xp, level, msg_count, voice_minutes
// XP and level have NO upper limit (level 1 = 0 XP, level L = 50*(L-1)^2 + 100 XP). Giving "level" sets XP to the start of that level.
const xpAtLevel = (l) => (l <= 1 ? 0 : xpFor(l));
const wholeNumber = (v, min, max) => { const n = Number(v); return Number.isInteger(n) && n >= min && n <= max ? n : null; };
const BIG = 1e15; // far beyond anything reachable; keeps values exact in JavaScript and SQLite
router.patch('/users/:id', owner, async (req, res, next) => {
  try {
    const t = target(req, res, { self: true });
    if (!t) return;
    const b = req.body || {};
    const cols = {}, changes = [];
    const set = (col, val, text) => { cols[col] = val; changes.push(text); };

    if (b.username !== undefined) {
      const v = String(b.username).trim();
      if (!/^[A-Za-z0-9_]{3,20}$/.test(v)) return bad(res, 'نام کاربری ۳ تا ۲۰ کاراکتر و فقط حروف انگلیسی، عدد و _ باشد');
      if (db.prepare('SELECT 1 FROM users WHERE username = ? AND id <> ?').get(v, t.id)) return bad(res, 'این نام کاربری قبلاً ثبت شده است');
      if (v !== t.username) set('username', v, `username ${t.username} -> ${v}`);
    }
    if (b.email !== undefined) {
      const v = String(b.email).trim();
      if (v.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) return bad(res, 'ایمیل نامعتبر است');
      if (db.prepare('SELECT 1 FROM users WHERE email = ? AND id <> ?').get(v, t.id)) return bad(res, 'این ایمیل قبلاً ثبت شده است');
      if (v !== t.email) set('email', v, `email ${t.email} -> ${v}`);
    }
    if (b.bio !== undefined) {
      const v = String(b.bio).trim();
      if (v.length > 160) return bad(res, 'متن «درباره من» حداکثر ۱۶۰ کاراکتر است');
      if (v !== t.bio) set('bio', v, 'bio changed');
    }
    let newPassword = false;
    if (b.password !== undefined && b.password !== '') {
      const v = String(b.password);
      if (v.length < 8 || v.length > 72) return bad(res, 'رمز عبور باید ۸ تا ۷۲ کاراکتر باشد');
      set('password_hash', await bcrypt.hash(v, 12), 'password changed');
      newPassword = true;
    }
    if (b.role !== undefined && b.role !== t.role) {
      if (t.id === req.user.id) return bad(res, 'رول خودت را نمی‌توانی عوض کنی');
      if (!ROLES.includes(b.role) || b.role === 'owner') return bad(res, 'رول نامعتبر است (رول owner فقط از تنظیمات سرور داده می‌شود)');
      set('role', b.role, `role ${t.role} -> ${b.role}`);
      syncStaff(req, t.id, b.role);
    }
    if (b.rank !== undefined) {
      if (b.rank !== 'auto' && !TIERS.includes(b.rank)) return bad(res, 'رنک نامعتبر است');
      set('rank_override', b.rank === 'auto' ? null : b.rank, `rank -> ${b.rank === 'auto' ? 'automatic' : b.rank}`);
    }
    if (b.email_verified !== undefined) { // mark the e-mail as confirmed / unconfirmed by hand
      const v = b.email_verified ? 1 : 0;
      if (v !== (t.email_verified ? 1 : 0)) set('email_verified', v, `email verified -> ${v ? 'yes' : 'no'}`);
    }
    let xp = null;
    if (b.xp !== undefined) { xp = wholeNumber(b.xp, 0, BIG); if (xp === null) return bad(res, 'مقدار XP نامعتبر است'); }
    else if (b.level !== undefined) { const l = wholeNumber(b.level, 1, 1e6); if (l === null) return bad(res, 'سطح نامعتبر است'); xp = xpAtLevel(l); }
    if (xp !== null && xp !== t.xp) set('xp', xp, `XP ${t.xp} -> ${xp} (level ${levelFor(t.xp).level} -> ${levelFor(xp).level})`);
    for (const [key, label] of [['msg_count', 'messages'], ['voice_minutes', 'voice minutes']]) {
      if (b[key] === undefined) continue;
      const n = wholeNumber(b[key], 0, BIG);
      if (n === null) return bad(res, `مقدار ${label} نامعتبر است`);
      if (n !== t[key]) set(key, n, `${label} ${t[key]} -> ${n}`);
    }

    if (!changes.length) return res.json({ ok: true, changed: 0 });
    const names = Object.keys(cols);
    db.prepare(`UPDATE users SET ${names.map((n) => n + ' = ?').join(', ')} WHERE id = ?`).run(...names.map((n) => cols[n]), t.id); // column names come from the fixed list above
    const io = req.app.get('io');
    if (cols.username) for (const s of io.sockets.sockets.values()) if (s.data.userId === t.id) s.data.username = cols.username;
    if (newPassword && t.id !== req.user.id) { // a new password signs the person out everywhere
      for (const row of db.prepare('SELECT sid, data FROM sessions').all()) {
        try { if (JSON.parse(row.data).userId === t.id) db.prepare('DELETE FROM sessions WHERE sid = ?').run(row.sid); } catch { /* ignore */ }
      }
      io.in('user:' + t.id).disconnectSockets(true);
    }
    if ('rank_override' in cols) req.app.get('roomsChanged')(); // room cards show the owner's rank
    activity(`owner ${me(req)} edited user ${cols.username || t.username}: ${changes.join('; ')}`);
    res.json({ ok: true, changed: changes.length });
  } catch (e) { next(e); }
});

// rank: 'auto' (from likes) | 'any' (no rank) | bronze | silver | gold | platinum | diamond | master
router.post('/users/:id/rank', owner, (req, res) => {
  const t = target(req, res, { self: true });
  if (!t) return;
  const rank = String(req.body.rank || '');
  if (rank !== 'auto' && !TIERS.includes(rank)) return bad(res, 'رنک نامعتبر است');
  db.prepare('UPDATE users SET rank_override=? WHERE id=?').run(rank === 'auto' ? null : rank, t.id);
  req.app.get('roomsChanged')(); // room cards show the owner's rank
  activity(`owner ${me(req)} set the rank of user ${t.username}: ${rank === 'auto' ? 'automatic (from likes)' : rank}`);
  res.json({ ok: true });
});

router.delete('/users/:id', owner, (req, res) => {
  const t = target(req, res);
  if (!t) return;
  req.app.get('io').in('user:' + t.id).disconnectSockets(true);
  db.prepare('DELETE FROM users WHERE id=?').run(t.id); // rooms they own, memberships, messages ... are removed with it
  req.app.get('roomsChanged')();
  activity(`owner ${me(req)} deleted the account of user ${t.username}`);
  res.json({ ok: true });
});

// ---- rooms
router.get('/rooms', (req, res) => {
  const inside = req.app.get('peopleInside');
  const rows = db.prepare(`SELECT r.id, r.name, r.is_private, r.max_players, r.chat_locked, r.created_at, (r.password_hash IS NOT NULL) AS has_password,
      u.username AS owner, (SELECT COUNT(*) FROM room_members m WHERE m.room_id=r.id) AS members
      FROM rooms r JOIN users u ON u.id=r.owner_id ORDER BY r.id DESC LIMIT 300`).all();
  res.json({ rooms: rows.map((r) => ({ ...r, is_private: !!r.is_private, has_password: !!r.has_password, chat_locked: !!r.chat_locked, inside: inside(r.id) })) });
});

router.delete('/rooms/:id', owner, (req, res) => {
  const id = pid(req.params.id);
  const room = id && db.prepare('SELECT id FROM rooms WHERE id=?').get(id);
  if (!room) return bad(res, 'روم پیدا نشد', 404);
  const label = roomLabel(id);
  const io = req.app.get('io');
  io.to('room:' + id).to('voice:' + id).emit('room:closed', { roomId: id });
  io.in('room:' + id).socketsLeave('room:' + id);
  io.in('voice:' + id).socketsLeave('voice:' + id);
  db.prepare('DELETE FROM rooms WHERE id=?').run(id);
  const fm = req.app.get('forcedMute'); if (fm) fm.delete(id);
  req.app.get('roomsChanged')();
  activity(`owner ${me(req)} deleted room ${label}`);
  res.json({ ok: true });
});

router.post('/rooms/:id/voice-close', owner, async (req, res) => {
  const id = pid(req.params.id);
  if (!id || !db.prepare('SELECT 1 FROM rooms WHERE id=?').get(id)) return bad(res, 'روم پیدا نشد', 404);
  const n = await req.app.get('closeVoice')(id);
  activity(`owner ${me(req)} closed the voice chat of room ${roomLabel(id)} (${n} people removed)`);
  res.json({ ok: true, removed: n });
});

router.post('/rooms/:id/chat-lock', owner, (req, res) => {
  const id = pid(req.params.id);
  if (!id || !db.prepare('SELECT 1 FROM rooms WHERE id=?').get(id)) return bad(res, 'روم پیدا نشد', 404);
  const locked = req.body.locked === true;
  db.prepare('UPDATE rooms SET chat_locked=? WHERE id=?').run(locked ? 1 : 0, id);
  activity(`owner ${me(req)} ${locked ? 'locked' : 'unlocked'} the chat of room ${roomLabel(id)}`);
  res.json({ ok: true });
});

// Owner: delete ALL messages of one room's chat (everybody inside sees it empty at once)
router.delete('/rooms/:id/messages', owner, (req, res) => {
  const id = pid(req.params.id);
  if (!id || !db.prepare('SELECT 1 FROM rooms WHERE id=?').get(id)) return bad(res, 'روم پیدا نشد', 404);
  const n = db.prepare('DELETE FROM messages WHERE room_id=?').run(id).changes;
  req.app.get('io').to('room:' + id).emit('room:cleared', { roomId: id });
  activity(`owner ${me(req)} cleared the whole chat of room ${roomLabel(id)} (${n} messages deleted)`);
  res.json({ ok: true, deleted: n });
});

// ---- global chat
// Owner: delete ALL messages of the global chat at once (registered before '/:id' so it is never read as an id)
router.delete('/global-messages', owner, (req, res) => {
  const n = db.prepare('DELETE FROM global_messages').run().changes;
  req.app.get('io').to('global').emit('global:cleared');
  activity(`owner ${me(req)} cleared the whole global chat (${n} messages deleted)`);
  res.json({ ok: true, deleted: n });
});

// Admin + owner: delete one message
router.delete('/global-messages/:id', (req, res) => {
  const id = pid(req.params.id);
  const m = id && db.prepare('SELECT g.id, u.username FROM global_messages g JOIN users u ON u.id=g.user_id WHERE g.id=?').get(id);
  if (!m) return bad(res, 'پیام پیدا نشد', 404);
  db.prepare('DELETE FROM global_messages WHERE id=?').run(id);
  req.app.get('io').to('global').emit('global:deleted', { id });
  activity(`${req.user.role} ${me(req)} deleted a global chat message of user ${m.username}`);
  res.json({ ok: true });
});

// ---- owner only: logs and announcements
function tail(file, lines) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const len = Math.min(size, 256 * 1024);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    return buf.toString('utf8').split('\n').filter(Boolean).slice(-lines).join('\n');
  } catch { return ''; } finally { if (fd !== undefined) fs.closeSync(fd); }
}
router.get('/logs', owner, (req, res) => {
  const which = req.query.file === 'server' ? serverLog : activityLog;
  const lines = Math.max(10, Math.min(1000, parseInt(req.query.lines, 10) || 200));
  res.json({ file: req.query.file === 'server' ? 'server' : 'activity', text: tail(which.file, lines) });
});

// Owner: a lasting announcement (e.g. update notes). Online users get it at once, everybody else the next time they open the site; each person sees it once.
router.get('/announcements', owner, (req, res) => {
  const total = db.prepare('SELECT COUNT(*) AS c FROM users').get().c;
  const items = db.prepare(`SELECT a.id, a.title, a.body, a.created_at, (SELECT COUNT(*) FROM announcement_seen s WHERE s.announcement_id = a.id) AS seen
    FROM announcements a ORDER BY a.id DESC LIMIT 30`).all();
  res.json({ items, total });
});
router.post('/announcements', owner, (req, res) => {
  const title = String(req.body.title || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  const body = String(req.body.body || '').replace(/\r\n/g, '\n').trim().slice(0, 2000);
  if (!title || !body) return bad(res, 'عنوان و متن اطلاعیه را بنویس');
  const id = Number(db.prepare('INSERT INTO announcements(title, body, created_by) VALUES (?,?,?)').run(title, body, req.user.id).lastInsertRowid);
  req.app.get('io').emit('announcement', { id, title, body, created_at: Math.floor(Date.now() / 1000) });
  activity(`owner ${me(req)} published announcement #${id}: ${title}`);
  res.json({ ok: true, id });
});
router.delete('/announcements/:id', owner, (req, res) => {
  const id = pid(req.params.id);
  if (!id || !db.prepare('DELETE FROM announcements WHERE id = ?').run(id).changes) return bad(res, 'پیدا نشد', 404);
  activity(`owner ${me(req)} deleted announcement #${id}`);
  res.json({ ok: true });
});

router.post('/announce', owner, (req, res) => {
  const text = String(req.body.text || '').replace(/\s+/g, ' ').trim().slice(0, 200);
  if (!text) return bad(res, 'متن اعلان خالی است');
  req.app.get('io').emit('toast', { text: '📢 ' + text });
  activity(`owner ${me(req)} sent an announcement to everyone: ${text}`);
  res.json({ ok: true });
});

module.exports = router;
