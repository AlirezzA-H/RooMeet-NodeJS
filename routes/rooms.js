const express = require('express');
const crypto = require('crypto');
const rateLimit = require('express-rate-limit');
const bcrypt = require('bcryptjs');
const { activity, roomLabel, userName } = require('../lib/logger');
const db = require('../db');
const chatx = require('../lib/chatx');
const { levelFor } = require('../lib/level');
const { rankFor } = require('../lib/rank');
const router = express.Router();

const RANKS = ['any', 'bronze', 'silver', 'gold', 'platinum', 'diamond', 'master'];

const ROOM_SELECT = `
  SELECT r.id, r.name, r.is_private, r.invite_code, r.max_players, r.owner_id, r.created_at,
         r.pinned_body, r.pinned_author, r.pinned_at,
         g.id AS game_id, g.name AS game, u.username AS owner, u.rank_override AS owner_rank_override,
         (r.password_hash IS NOT NULL) AS has_password, r.voice_volume, r.voice_transport,
         (SELECT COUNT(*) FROM room_members m WHERE m.room_id = r.id) AS members,
         (SELECT COUNT(*) FROM reviews rv WHERE rv.to_user = r.owner_id AND rv.liked = 1) AS owner_likes
  FROM rooms r JOIN games g ON g.id = r.game_id JOIN users u ON u.id = r.owner_id`;

const pid = (v) => { const n = Number(v); return Number.isSafeInteger(n) && n > 0 ? n : null; };
const isMember = (roomId, userId) => !!db.prepare('SELECT 1 FROM room_members WHERE room_id=? AND user_id=?').get(roomId, userId);
// A room's rank is the reputation rank of its owner (the host). Owner without a rank = room without a rank.
const shape = ({ owner_likes, owner_rank_override, pinned_body, pinned_author, pinned_at, ...r }, withCode = false) => ({ ...r, rank: rankFor(owner_likes, owner_rank_override).tier, is_private: !!r.is_private, has_password: !!r.has_password, invite_code: withCode ? r.invite_code : undefined });
const genCode = () => Array.from({ length: 8 }, () => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[crypto.randomInt(32)]).join('');
const MAX_ROOMS_PER_USER = 1; // later: admins will be exempt
const byUser = (req) => String(req.session.userId);

const createLimiter = rateLimit({ windowMs: 60_000, limit: 10, keyGenerator: byUser, standardHeaders: true, legacyHeaders: false,
  message: { error: 'خیلی سریع روم می‌سازید. کمی صبر کنید.' } });
const codeLimiter = rateLimit({ windowMs: 60_000, limit: 10, keyGenerator: byUser, standardHeaders: true, legacyHeaders: false,
  message: { error: 'تعداد تلاش‌ها زیاد است. کمی صبر کنید.' } });

function notify(req, roomId) {
  const io = req.app.get('io');
  io.to('room:' + roomId).emit('room:update', { roomId });
  req.app.get('roomsChanged')();
}

const PASSWORD_ERR = { status: 403, error: 'این روم رمز دارد. رمز را وارد کن.', password_required: true };
function tryJoin(room, userId, password) {
  if (isMember(room.id, userId)) return null;
  if (db.prepare('SELECT 1 FROM room_bans WHERE room_id=? AND user_id=?').get(room.id, userId)) return { status: 403, error: 'سازنده‌ی این روم تو را بن کرده است' };
  if (room.password_hash) {
    if (typeof password !== 'string' || !password) return PASSWORD_ERR;
    if (!bcrypt.compareSync(password.slice(0, 72), room.password_hash)) return { ...PASSWORD_ERR, error: 'رمز روم اشتباه است' };
  }
  const n = db.prepare('SELECT COUNT(*) AS c FROM room_members WHERE room_id=?').get(room.id).c;
  if (n >= room.max_players) return { status: 409, error: 'روم پر است' };
  db.prepare('INSERT OR IGNORE INTO room_members(room_id,user_id) VALUES (?,?)').run(room.id, userId);
  activity(`User ${userName(userId)} joined room ${roomLabel(room.id)}`);
  return null;
}

router.get('/games', (req, res) => res.json({ games: db.prepare('SELECT id, name FROM games ORDER BY id').all() }));

// Public rooms only. Private rooms never appear here.
router.get('/', (req, res) => {
  const game = pid(req.query.game);
  const q = String(req.query.q || '').trim().slice(0, 40);
  let sql = ROOM_SELECT + ' WHERE r.is_private = 0';
  const params = [];
  if (game) { sql += ' AND r.game_id = ?'; params.push(game); }
  if (q) { sql += " AND r.name LIKE ? ESCAPE '\\'"; params.push('%' + q.replace(/[\\%_]/g, '\\$&') + '%'); }
  const rank = RANKS.includes(req.query.rank) && req.query.rank !== 'any' ? req.query.rank : null;
  sql += ' ORDER BY r.id DESC LIMIT ' + (rank ? 500 : 100);
  const mine = new Set(db.prepare('SELECT room_id FROM room_members WHERE user_id=?').all(req.session.userId).map((x) => x.room_id));
  const rooms = db.prepare(sql).all(...params).map((r) => ({ ...shape(r), joined: mine.has(r.id) })).filter((r) => !rank || r.rank === rank);
  res.json({ rooms: rooms.slice(0, 100) });
});

router.get('/mine', (req, res) => {
  const rows = db.prepare(ROOM_SELECT + ' WHERE r.id IN (SELECT room_id FROM room_members WHERE user_id=?) ORDER BY r.id DESC')
    .all(req.session.userId);
  res.json({ rooms: rows.map((r) => ({ ...shape(r), joined: true })) });
});

router.post('/', createLimiter, (req, res) => {
  const uid = req.session.userId;
  const name = String(req.body.name || '').trim();
  // The create-room form no longer asks for a game: fall back to the default one ('سایر') unless a game_id is sent.
  const game = pid(req.body.game_id) || (db.prepare("SELECT id FROM games WHERE name='سایر'").get() || {}).id;
  const priv = req.body.is_private === true;
  const max = parseInt(req.body.max_players, 10);
  if (name.length < 3 || name.length > 40) return res.status(400).json({ error: 'اسم روم باید ۳ تا ۴۰ کاراکتر باشد' });
  if (!game || !db.prepare('SELECT 1 FROM games WHERE id=?').get(game)) return res.status(400).json({ error: 'بازی نامعتبر است' });
  if (!(max >= 2 && max <= 20)) return res.status(400).json({ error: 'ظرفیت باید بین ۲ تا ۲۰ باشد' });
  const pw = typeof req.body.password === 'string' ? req.body.password : '';
  if (pw && (pw.length < 4 || pw.length > 32)) return res.status(400).json({ error: 'رمز روم باید ۴ تا ۳۲ کاراکتر باشد' });
  if (db.prepare('SELECT COUNT(*) AS c FROM rooms WHERE owner_id=?').get(uid).c >= MAX_ROOMS_PER_USER)
    return res.status(400).json({ error: 'هر نفر فقط یک روم می‌تواند بسازد. اول رومت را ببند یا از آن خارج شو.' });

  const id = db.transaction(() => {
    const info = db.prepare('INSERT INTO rooms(owner_id,game_id,name,is_private,invite_code,max_players,password_hash) VALUES (?,?,?,?,?,?,?)')
      .run(uid, game, name, priv ? 1 : 0, priv ? genCode() : null, max, pw ? bcrypt.hashSync(pw, 10) : null);
    db.prepare('INSERT INTO room_members(room_id,user_id) VALUES (?,?)').run(info.lastInsertRowid, uid);
    return Number(info.lastInsertRowid);
  })();
  activity(`User ${userName(uid)} created room ${roomLabel(id)} (${priv ? 'private' : 'public'}, capacity ${max}${pw ? ', password protected' : ''})`);
  req.app.get('roomsChanged')();
  res.status(201).json({ id });
});

router.post('/join-code', codeLimiter, (req, res) => {
  const code = String(req.body.code || '').trim().toUpperCase().slice(0, 16);
  const room = code && db.prepare('SELECT * FROM rooms WHERE invite_code = ?').get(code);
  if (!room) return res.status(404).json({ error: 'کد دعوت نامعتبر است' });
  const err = tryJoin(room, req.session.userId, req.body.password);
  if (err) return res.status(err.status).json({ error: err.error, password_required: err.password_required });
  notify(req, room.id);
  res.json({ id: room.id });
});

router.post('/:id/join', codeLimiter, (req, res) => {
  const id = pid(req.params.id);
  const room = id && db.prepare('SELECT * FROM rooms WHERE id=?').get(id);
  // Private rooms behave as if they don't exist unless you're already inside.
  if (!room || (room.is_private && !isMember(id, req.session.userId))) return res.status(404).json({ error: 'روم پیدا نشد' });
  const err = tryJoin(room, req.session.userId, req.body.password);
  if (err) return res.status(err.status).json({ error: err.error, password_required: err.password_required });
  notify(req, id);
  res.json({ id });
});

router.get('/:id', (req, res) => {
  const uid = req.session.userId;
  const id = pid(req.params.id);
  const room = id && db.prepare(ROOM_SELECT + ' WHERE r.id=?').get(id);
  if (!room || !isMember(id, uid)) return res.status(404).json({ error: 'روم پیدا نشد' }); // same answer for "missing" and "not yours"
  const statusOf = req.app.get('statusOf');
  const members = db.prepare('SELECT u.id, u.username, u.avatar_v, u.xp, u.rank_override, m.tag, (SELECT COUNT(*) FROM reviews rv WHERE rv.to_user = u.id AND rv.liked = 1) AS likes FROM room_members m JOIN users u ON u.id=m.user_id WHERE m.room_id=? ORDER BY m.joined_at, u.id')
    .all(id).map((m) => ({ id: m.id, username: m.username, av: m.avatar_v, level: levelFor(m.xp).level, rank: rankFor(m.likes, m.rank_override).tier, status: statusOf(m.id), tag: m.tag }));
  const messages = db.prepare(`SELECT * FROM (
      SELECT msg.id, msg.user_id, u.username, u.avatar_v AS av, u.xp, msg.body, msg.created_at, msg.reply_to, msg.reply_user, msg.reply_body
      FROM messages msg JOIN users u ON u.id=msg.user_id WHERE msg.room_id=? ORDER BY msg.id DESC LIMIT 50
    ) ORDER BY id ASC`).all(id).map(({ xp, ...m }) => ({ ...m, level: levelFor(xp).level }));
  const shaped = chatx.shape('room', messages);
  const isOwner = room.owner_id === uid;
  const pin = room.pinned_body ? { body: room.pinned_body, author: room.pinned_author, at: room.pinned_at } : null;
  res.json({ room: { ...shape(room, isOwner), is_owner: isOwner, pin }, members, messages: shaped, me: uid });
});

router.post('/:id/leave', (req, res) => {
  const uid = req.session.userId;
  const id = pid(req.params.id);
  const room = id && db.prepare('SELECT * FROM rooms WHERE id=?').get(id);
  if (!room || !isMember(id, uid)) return res.status(404).json({ error: 'روم پیدا نشد' });
  const io = req.app.get('io');
  const label = roomLabel(id);
  let closed = false;
  db.transaction(() => {
    db.prepare('DELETE FROM room_members WHERE room_id=? AND user_id=?').run(id, uid);
    if (room.owner_id === uid) {
      const next = db.prepare('SELECT user_id FROM room_members WHERE room_id=? ORDER BY joined_at LIMIT 1').get(id);
      if (next) db.prepare('UPDATE rooms SET owner_id=? WHERE id=?').run(next.user_id, id);
      else { db.prepare('DELETE FROM rooms WHERE id=?').run(id); closed = true; }
    }
  })();
  activity(`User ${userName(uid)} left room ${label}`);
  if (closed) activity(`Room ${label} was deleted because its owner left and nobody else was in it`);
  io.in('user:' + uid).socketsLeave('room:' + id);
  io.in('user:' + uid).socketsLeave('voice:' + id);
  if (closed) req.app.get('roomsChanged')(); else notify(req, id);
  res.json({ ok: true });
});

// Remove a member from a room (kick) and optionally ban them so they cannot come back.
function removeMember(req, res, ban) {
  const id = pid(req.params.id);
  const target = pid(req.body.user_id);
  const room = id && db.prepare('SELECT * FROM rooms WHERE id=?').get(id);
  if (!room || room.owner_id !== req.session.userId) return res.status(404).json({ error: 'روم پیدا نشد' });
  if (!target || target === room.owner_id) return res.status(400).json({ error: 'کاربر نامعتبر است' });
  db.transaction(() => {
    db.prepare('DELETE FROM room_members WHERE room_id=? AND user_id=?').run(id, target);
    if (ban) db.prepare('INSERT OR IGNORE INTO room_bans(room_id,user_id) VALUES (?,?)').run(id, target);
  })();
  const io = req.app.get('io');
  activity(`User ${userName(target)} was ${ban ? 'banned' : 'kicked'} from room ${roomLabel(id)} by ${userName(req.session.userId)}`);
  io.in('user:' + target).emit('room:kicked', { roomId: id, banned: !!ban });
  io.in('user:' + target).socketsLeave('room:' + id);
  io.in('user:' + target).socketsLeave('voice:' + id);
  notify(req, id);
  res.json({ ok: true });
}
router.post('/:id/kick', (req, res) => removeMember(req, res, false));
router.post('/:id/ban', (req, res) => removeMember(req, res, true));

// The owner gives a member a short label (shown next to their name). Empty text removes it.
router.post('/:id/tag', (req, res) => {
  const id = pid(req.params.id);
  const target = pid(req.body.user_id);
  const tag = String(req.body.tag || '').replace(/\s+/g, ' ').trim().slice(0, 16);
  const room = id && db.prepare('SELECT * FROM rooms WHERE id=?').get(id);
  if (!room || room.owner_id !== req.session.userId) return res.status(404).json({ error: 'روم پیدا نشد' });
  if (!target || target === room.owner_id || !isMember(id, target)) return res.status(400).json({ error: 'کاربر نامعتبر است' });
  db.prepare('UPDATE room_members SET tag=? WHERE room_id=? AND user_id=?').run(tag, id, target);
  activity(tag ? `${userName(req.session.userId)} gave user ${userName(target)} the tag "${tag}" in room ${roomLabel(id)}` : `${userName(req.session.userId)} removed the tag of user ${userName(target)} in room ${roomLabel(id)}`);
  notify(req, id);
  res.json({ ok: true, tag });
});

// Owner-only room settings: name, capacity, privacy, password, room-wide voice volume, voice transport.
// Send only the fields that change. password: a string sets it, '' or null removes it.
const TRANSPORTS = ['auto', 'webrtc', 'websocket'];
// Pin / unpin a message (room owner only). The text is copied, so it stays even when the chat is pruned or cleared.
router.post('/:id/pin', (req, res) => {
  const uid = req.session.userId, id = pid(req.params.id);
  const room = id && db.prepare('SELECT id, owner_id FROM rooms WHERE id=?').get(id);
  if (!room || !isMember(id, uid)) return res.status(404).json({ error: 'روم پیدا نشد' });
  if (room.owner_id !== uid) return res.status(403).json({ error: 'فقط سازنده‌ی روم می‌تواند پیام را پین کند' });
  const m = db.prepare('SELECT m.body, u.username FROM messages m JOIN users u ON u.id = m.user_id WHERE m.id = ? AND m.room_id = ?').get(Number(req.body.message_id), id);
  if (!m) return res.status(404).json({ error: 'این پیام پیدا نشد' });
  const at = Math.floor(Date.now() / 1000);
  db.prepare('UPDATE rooms SET pinned_body=?, pinned_author=?, pinned_at=? WHERE id=?').run(m.body.slice(0, 500), m.username, at, id);
  req.app.get('io').to('room:' + id).emit('room:pinned', { roomId: id, pin: { body: m.body.slice(0, 500), author: m.username, at } });
  activity(`Room owner ${userName(uid)} pinned a message by ${m.username} in room ${roomLabel(id)}`);
  res.json({ ok: true });
});
router.delete('/:id/pin', (req, res) => {
  const uid = req.session.userId, id = pid(req.params.id);
  const room = id && db.prepare('SELECT id, owner_id FROM rooms WHERE id=?').get(id);
  if (!room || !isMember(id, uid)) return res.status(404).json({ error: 'روم پیدا نشد' });
  if (room.owner_id !== uid) return res.status(403).json({ error: 'فقط سازنده‌ی روم می‌تواند پین را بردارد' });
  db.prepare('UPDATE rooms SET pinned_body=NULL, pinned_author=NULL, pinned_at=NULL WHERE id=?').run(id);
  req.app.get('io').to('room:' + id).emit('room:pinned', { roomId: id, pin: null });
  activity(`Room owner ${userName(uid)} removed the pinned message of room ${roomLabel(id)}`);
  res.json({ ok: true });
});

router.patch('/:id/settings', (req, res) => {
  const id = pid(req.params.id);
  const room = id && db.prepare('SELECT * FROM rooms WHERE id=?').get(id);
  if (!room || room.owner_id !== req.session.userId) return res.status(404).json({ error: 'روم پیدا نشد' });
  const b = req.body || {};
  const bad = (error) => res.status(400).json({ error });
  const next = { name: room.name, max: room.max_players, priv: room.is_private, code: room.invite_code, pw: room.password_hash, vol: room.voice_volume, tr: room.voice_transport };
  const changes = [];

  if (b.name !== undefined) {
    const n = String(b.name).trim();
    if (n.length < 3 || n.length > 40) return bad('اسم روم باید ۳ تا ۴۰ کاراکتر باشد');
    if (n !== next.name) changes.push(`name "${next.name}" -> "${n}"`);
    next.name = n;
  }
  if (b.max_players !== undefined) {
    const m = parseInt(b.max_players, 10);
    if (!(m >= 2 && m <= 20)) return bad('ظرفیت باید بین ۲ تا ۲۰ باشد');
    const members = db.prepare('SELECT COUNT(*) AS c FROM room_members WHERE room_id=?').get(id).c;
    if (m < members) return bad(`ظرفیت نمی‌تواند کمتر از تعداد اعضای فعلی (${members}) باشد`);
    if (m !== next.max) changes.push(`capacity ${next.max} -> ${m}`);
    next.max = m;
  }
  if (b.is_private !== undefined) {
    const p = b.is_private === true ? 1 : 0;
    if (p !== next.priv) changes.push(p ? 'now private' : 'now public');
    next.priv = p;
    if (p && !next.code) next.code = genCode();
  }
  if (b.password !== undefined) {
    if (b.password === null || b.password === '') { if (next.pw) changes.push('password removed'); next.pw = null; }
    else {
      const pw = String(b.password);
      if (pw.length < 4 || pw.length > 32) return bad('رمز روم باید ۴ تا ۳۲ کاراکتر باشد');
      next.pw = bcrypt.hashSync(pw, 10);
      changes.push('password set');
    }
  }
  if (b.voice_volume !== undefined) {
    const v = parseInt(b.voice_volume, 10);
    if (!(v >= 0 && v <= 100)) return bad('میزان صدا باید بین ۰ تا ۱۰۰ باشد');
    if (v !== next.vol) changes.push(`room voice volume ${next.vol}% -> ${v}%`);
    next.vol = v;
  }
  if (b.voice_transport !== undefined) {
    if (!TRANSPORTS.includes(b.voice_transport)) return bad('نوع انتقال ویس نامعتبر است');
    if (b.voice_transport !== next.tr) changes.push(`voice transport ${next.tr} -> ${b.voice_transport}`);
    next.tr = b.voice_transport;
  }

  db.prepare('UPDATE rooms SET name=?, max_players=?, is_private=?, invite_code=?, password_hash=?, voice_volume=?, voice_transport=? WHERE id=?')
    .run(next.name, next.max, next.priv, next.code, next.pw, next.vol, next.tr, id);
  if (changes.length) activity(`Room owner ${userName(req.session.userId)} changed the settings of room ${roomLabel(id)}: ${changes.join('; ')}`);
  const io = req.app.get('io');
  io.to('voice:' + id).emit('voice:settings', { roomId: id, ...req.app.get('voiceSettings')(id) }); // applied live by everyone in voice
  notify(req, id);
  res.json({ ok: true });
});

router.delete('/:id', (req, res) => {
  const id = pid(req.params.id);
  const room = id && db.prepare('SELECT * FROM rooms WHERE id=?').get(id);
  if (!room || room.owner_id !== req.session.userId) return res.status(404).json({ error: 'روم پیدا نشد' });
  const io = req.app.get('io');
  activity(`User ${userName(req.session.userId)} deleted room ${roomLabel(id)}`);
  const fm = req.app.get('forcedMute'); if (fm) fm.delete(id);
  io.to('room:' + id).to('voice:' + id).emit('room:closed', { roomId: id });
  io.in('room:' + id).socketsLeave('room:' + id);
  io.in('voice:' + id).socketsLeave('voice:' + id);
  db.prepare('DELETE FROM rooms WHERE id=?').run(id);
  req.app.get('roomsChanged')();
  res.json({ ok: true });
});

module.exports = router;
