// Direct messages between two users.
const express = require('express');
const rateLimit = require('express-rate-limit');
const db = require('../db');
const { levelFor } = require('../lib/level');
const chatx = require('../lib/chatx');
const { activity } = require('../lib/logger');
const router = express.Router();

const MAX_PER_CONVERSATION = 500, MAX_BODY = 1000;
const sendLimiter = rateLimit({ windowMs: 10_000, limit: 8, keyGenerator: (req) => String(req.session.userId), standardHeaders: true, legacyHeaders: false,
  message: { error: 'آهسته‌تر پیام بده' } });
const bad = (res, msg, code = 400) => res.status(code).json({ error: msg });
const byName = (name) => db.prepare('SELECT id, username, avatar_v, xp, dm_policy FROM users WHERE username = ? AND blocked = 0').get(String(name || '').trim().slice(0, 40));
const areFriends = (a, b) => !!db.prepare("SELECT 1 FROM friendships WHERE status='accepted' AND ((requester_id=? AND addressee_id=?) OR (requester_id=? AND addressee_id=?))").get(a, b, b, a);
const clean = (s) => String(s || '').replace(/\r\n/g, '\n').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim().slice(0, MAX_BODY);
const person = (req, u) => ({ id: u.id, username: u.username, av: u.avatar_v, level: levelFor(u.xp).level, status: req.app.get('statusOf')(u.id) });

// Can `me` write to `u`? -> null when yes, otherwise the reason in Persian
function whyNot(me, u) {
  const m = db.prepare('SELECT muted_until FROM users WHERE id=?').get(me.id);
  if (m && m.muted_until > Math.floor(Date.now() / 1000)) return 'تا وقتی بی‌صدا هستی نمی‌توانی پیام شخصی بفرستی.';
  if (u.dm_policy === 'friends' && !areFriends(me.id, u.id)) return `${u.username} فقط از دوستانش پیام شخصی می‌پذیرد.`;
  return null;
}

const SELECT = `SELECT d.id, d.from_id AS user_id, d.to_id, d.body, d.created_at, d.read_at, d.reply_to, d.reply_user, d.reply_body, u.username, u.avatar_v AS av, u.xp
  FROM dm_messages d JOIN users u ON u.id = d.from_id`;
const shapeRows = (rows) => chatx.shape('dm', rows.map(({ xp, read_at, ...m }) => ({ ...m, read: !!read_at, level: levelFor(xp).level })));

const unreadTotal = (uid) => db.prepare('SELECT COUNT(*) AS c FROM dm_messages WHERE to_id=? AND read_at IS NULL').get(uid).c;
function markRead(req, me, partnerId) {
  const r = db.prepare("UPDATE dm_messages SET read_at = strftime('%s','now') WHERE to_id=? AND from_id=? AND read_at IS NULL").run(me, partnerId);
  if (!r.changes) return;
  const io = req.app.get('io');
  io.in('user:' + partnerId).emit('dm:read', { by: me });
  io.in('user:' + me).emit('dm:unread', { count: unreadTotal(me) });
}

router.get('/meta/unread', (req, res) => res.json({ count: unreadTotal(req.user.id) }));

// Conversation list, newest first
router.get('/', (req, res) => {
  const me = req.user.id;
  const rows = db.prepare(`SELECT partner, MAX(id) AS last_id, SUM(unread) AS unread FROM (
      SELECT CASE WHEN from_id = ? THEN to_id ELSE from_id END AS partner, id, CASE WHEN to_id = ? AND read_at IS NULL THEN 1 ELSE 0 END AS unread
      FROM dm_messages WHERE from_id = ? OR to_id = ?) GROUP BY partner ORDER BY last_id DESC LIMIT 100`).all(me, me, me, me);
  const conversations = rows.map((r) => {
    const u = db.prepare('SELECT id, username, avatar_v, xp FROM users WHERE id=?').get(r.partner);
    const last = db.prepare('SELECT body, from_id, created_at FROM dm_messages WHERE id=?').get(r.last_id);
    return u && { ...person(req, u), unread: r.unread, last: { body: last.body.slice(0, 80), mine: last.from_id === me, at: last.created_at } };
  }).filter(Boolean);
  res.json({ conversations, unread: unreadTotal(me) });
});

// One conversation (last 50; ?before=<id> loads older ones). Opening it marks their messages as read.
router.get('/:username', (req, res) => {
  const u = byName(req.params.username), me = req.user;
  if (!u) return bad(res, 'کاربر پیدا نشد', 404);
  if (u.id === me.id) return bad(res, 'نمی‌توانی به خودت پیام بدهی');
  const before = Number(req.query.before) || 0;
  const rows = db.prepare(`SELECT * FROM (${SELECT} WHERE ((d.from_id=? AND d.to_id=?) OR (d.from_id=? AND d.to_id=?)) ${before ? 'AND d.id < ?' : ''} ORDER BY d.id DESC LIMIT 50) ORDER BY id ASC`)
    .all(...[me.id, u.id, u.id, me.id].concat(before ? [before] : []));
  if (!before) markRead(req, me.id, u.id);
  const reason = whyNot(me, u);
  res.json({ partner: person(req, u), messages: shapeRows(rows), more: rows.length === 50, can_send: !reason, reason, is_friend: areFriends(me.id, u.id), me: me.id });
});

router.post('/:username/read', (req, res) => {
  const u = byName(req.params.username);
  if (!u) return bad(res, 'کاربر پیدا نشد', 404);
  markRead(req, req.user.id, u.id);
  res.json({ ok: true });
});

// body: { body, reply_to }
router.post('/:username', sendLimiter, (req, res) => {
  const me = req.user, u = byName(req.params.username);
  if (!u) return bad(res, 'کاربر پیدا نشد', 404);
  if (u.id === me.id) return bad(res, 'نمی‌توانی به خودت پیام بدهی');
  const reason = whyNot(me, u);
  if (reason) return bad(res, reason, 403);
  const body = clean(req.body.body);
  if (!body) return bad(res, 'پیام خالی است');
  let reply = [null, null, null];
  const rid = Number(req.body.reply_to);
  if (rid) {
    const q = db.prepare(`SELECT d.id, d.body, uu.username FROM dm_messages d JOIN users uu ON uu.id = d.from_id WHERE d.id=? AND ((d.from_id=? AND d.to_id=?) OR (d.from_id=? AND d.to_id=?))`).get(rid, me.id, u.id, u.id, me.id);
    if (q) reply = [q.id, q.username, chatx.quote(q.body)];
  }
  const id = Number(db.prepare('INSERT INTO dm_messages(from_id, to_id, body, reply_to, reply_user, reply_body) VALUES (?,?,?,?,?,?)').run(me.id, u.id, body, ...reply).lastInsertRowid);
  db.prepare(`DELETE FROM dm_messages WHERE id IN (SELECT id FROM dm_messages WHERE (from_id=? AND to_id=?) OR (from_id=? AND to_id=?) ORDER BY id DESC LIMIT -1 OFFSET ?)`).run(me.id, u.id, u.id, me.id, MAX_PER_CONVERSATION);
  const message = shapeRows(db.prepare(`${SELECT} WHERE d.id=?`).all(id))[0];
  activity(`User ${me.username} sent a direct message to ${u.username}`);
  const io = req.app.get('io');
  io.in('user:' + u.id).emit('dm:message', { message, partner: me.username });
  io.in('user:' + me.id).emit('dm:message', { message, partner: u.username }); // my other tabs
  io.in('user:' + u.id).emit('dm:unread', { count: unreadTotal(u.id) });
  const pushTo = req.app.get('pushTo');
  if (pushTo) pushTo(u.id, 'dm', { title: me.username, body: body, url: '/messages/' + encodeURIComponent(me.username), tag: 'dm-' + me.id });
  res.status(201).json({ message });
});

// Setting: who may message me ('everyone' | 'friends')
router.put('/meta/policy', (req, res) => {
  const v = req.body.policy === 'friends' ? 'friends' : 'everyone';
  db.prepare('UPDATE users SET dm_policy=? WHERE id=?').run(v, req.user.id);
  res.json({ policy: v });
});
router.get('/meta/policy', (req, res) => res.json({ policy: db.prepare('SELECT dm_policy FROM users WHERE id=?').get(req.user.id).dm_policy }));

module.exports = router;
