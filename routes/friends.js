const express = require('express');
const rateLimit = require('express-rate-limit');
const db = require('../db');
const { levelFor } = require('../lib/level');
const { activity } = require('../lib/logger');
const router = express.Router();

const MAX_FRIENDS = 200, MAX_OUTGOING = 30;
const limiter = rateLimit({ windowMs: 60_000, limit: 20, keyGenerator: (req) => String(req.session.userId), standardHeaders: true, legacyHeaders: false,
  message: { error: 'تعداد درخواست‌ها زیاد است. کمی صبر کن.' } });
const bad = (res, msg, code = 400) => res.status(code).json({ error: msg });
const byName = (name) => db.prepare('SELECT id, username FROM users WHERE username = ?').get(String(name || '').trim().slice(0, 40)); // username column is case-insensitive
const pair = (a, b) => db.prepare('SELECT * FROM friendships WHERE (requester_id = ? AND addressee_id = ?) OR (requester_id = ? AND addressee_id = ?)').get(a, b, b, a);
const tell = (req, uid, payload) => {
  req.app.get('io').in('user:' + uid).emit('friend:update', payload);
  if (payload.kind === 'request') req.app.get('pushTo')(uid, 'friend', { title: payload.from, body: 'برایت درخواست دوستی فرستاد', url: '/app', tag: 'friend-' + payload.from });
  if (payload.kind === 'accepted') req.app.get('pushTo')(uid, 'friend', { title: payload.from, body: 'درخواست دوستی‌ات را پذیرفت', url: '/u/' + encodeURIComponent(payload.from), tag: 'friend-' + payload.from });
};
const person = (req, u) => ({ id: u.id, username: u.username, av: u.avatar_v, level: levelFor(u.xp).level, status: req.app.get('statusOf')(u.id) });

// Everything the drawer needs: friends (with live status), requests sent to me, requests I sent
router.get('/', (req, res) => {
  const me = req.session.userId;
  const rows = db.prepare(`SELECT f.requester_id, f.addressee_id, f.status, f.accepted_at, f.created_at, u.id, u.username, u.avatar_v, u.xp
    FROM friendships f JOIN users u ON u.id = CASE WHEN f.requester_id = ? THEN f.addressee_id ELSE f.requester_id END
    WHERE f.requester_id = ? OR f.addressee_id = ? ORDER BY u.username COLLATE NOCASE`).all(me, me, me);
  const friends = [], incoming = [], outgoing = [];
  for (const r of rows) {
    const p = person(req, r);
    if (r.status === 'accepted') friends.push({ ...p, since: r.accepted_at });
    else if (r.addressee_id === me) incoming.push({ ...p, at: r.created_at });
    else outgoing.push({ ...p, at: r.created_at });
  }
  const order = { online: 0, afk: 1, offline: 2 };
  friends.sort((a, b) => order[a.status] - order[b.status] || a.username.localeCompare(b.username));
  res.json({ friends, incoming, outgoing });
});

// Relation between me and one profile: none | friends | outgoing (I asked) | incoming (they asked me)
router.get('/with/:username', (req, res) => {
  const me = req.session.userId, u = byName(req.params.username);
  if (!u) return bad(res, 'کاربر پیدا نشد', 404);
  if (u.id === me) return res.json({ state: 'self' });
  const f = pair(me, u.id);
  res.json({ state: !f ? 'none' : f.status === 'accepted' ? 'friends' : f.requester_id === me ? 'outgoing' : 'incoming' });
});

// Add a friend by username. If that person already asked me, this simply accepts.
router.post('/request', limiter, (req, res) => {
  const me = req.session.userId, u = byName(req.body.username);
  if (!u) return bad(res, 'کاربری با این نام کاربری پیدا نشد', 404);
  if (u.id === me) return bad(res, 'نمی‌توانی خودت را به دوستان اضافه کنی');
  const f = pair(me, u.id);
  if (f && f.status === 'accepted') return bad(res, `${u.username} از قبل دوست توست`);
  if (f && f.requester_id === me) return bad(res, 'درخواستت قبلاً ارسال شده و منتظر پاسخ است');
  if (f) { // they asked me first: accept
    db.prepare("UPDATE friendships SET status='accepted', accepted_at=strftime('%s','now') WHERE id=?").run(f.id);
    activity(`User ${req.user.username} and ${u.username} became friends`);
    tell(req, u.id, { kind: 'accepted', from: req.user.username });
    return res.json({ ok: true, state: 'friends' });
  }
  if (db.prepare("SELECT COUNT(*) AS c FROM friendships WHERE status='accepted' AND (requester_id=? OR addressee_id=?)").get(me, me).c >= MAX_FRIENDS) return bad(res, `بیشتر از ${MAX_FRIENDS} دوست نمی‌توانی داشته باشی`);
  if (db.prepare("SELECT COUNT(*) AS c FROM friendships WHERE status='pending' AND requester_id=?").get(me).c >= MAX_OUTGOING) return bad(res, 'درخواست‌های در انتظار پاسخت زیاد است. چند تا را لغو کن یا صبر کن.');
  db.prepare('INSERT INTO friendships(requester_id, addressee_id) VALUES (?,?)').run(me, u.id);
  activity(`User ${req.user.username} sent a friend request to ${u.username}`);
  tell(req, u.id, { kind: 'request', from: req.user.username });
  res.json({ ok: true, state: 'outgoing' });
});

router.post('/accept', limiter, (req, res) => {
  const me = req.session.userId, u = byName(req.body.username);
  const f = u && pair(me, u.id);
  if (!f || f.status !== 'pending' || f.addressee_id !== me) return bad(res, 'درخواستی از این کاربر نداری', 404);
  db.prepare("UPDATE friendships SET status='accepted', accepted_at=strftime('%s','now') WHERE id=?").run(f.id);
  activity(`User ${req.user.username} and ${u.username} became friends`);
  tell(req, u.id, { kind: 'accepted', from: req.user.username });
  res.json({ ok: true });
});

// Invite a friend to a room I am in: they get a pop-up (or a push when away) and can join with one tap.
// Private rooms: only the room owner can invite, because only the owner knows the invite code (it travels inside the invite).
const inviteAt = new Map(); // "me:friend:room" -> time, the same invitation at most every 30 s
router.post('/invite', rateLimit({ windowMs: 60_000, limit: 15, keyGenerator: (req) => String(req.session.userId), standardHeaders: true, legacyHeaders: false, message: { error: 'دعوت‌های زیادی فرستادی. کمی صبر کن.' } }), (req, res) => {
  const me = req.session.userId, u = byName(req.body.username), roomId = Number(req.body.room_id);
  if (!u || !Number.isSafeInteger(roomId)) return bad(res, 'درخواست نامعتبر');
  const f = pair(me, u.id);
  if (!f || f.status !== 'accepted') return bad(res, 'فقط می‌توانی دوستانت را دعوت کنی', 403);
  const room = db.prepare('SELECT id, name, is_private, invite_code, owner_id, max_players, (SELECT name FROM games WHERE id = rooms.game_id) AS game FROM rooms WHERE id = ?').get(roomId);
  if (!room || !db.prepare('SELECT 1 FROM room_members WHERE room_id=? AND user_id=?').get(roomId, me)) return bad(res, 'روم پیدا نشد', 404);
  if (room.is_private && room.owner_id !== me) return bad(res, 'این روم خصوصی است و فقط سازنده‌اش می‌تواند دعوت بفرستد.', 403);
  if (db.prepare('SELECT 1 FROM room_members WHERE room_id=? AND user_id=?').get(roomId, u.id)) return bad(res, `${u.username} همین الان داخل این روم است`);
  if (db.prepare('SELECT 1 FROM room_bans WHERE room_id=? AND user_id=?').get(roomId, u.id)) return bad(res, 'نمی‌توانی این کاربر را به این روم دعوت کنی', 403);
  if (db.prepare('SELECT COUNT(*) AS c FROM room_members WHERE room_id=?').get(roomId).c >= room.max_players) return bad(res, 'روم پر است');
  const key = `${me}:${u.id}:${roomId}`, now = Date.now();
  if (now - (inviteAt.get(key) || 0) < 30_000) return bad(res, 'همین الان برای او دعوت فرستادی. کمی صبر کن.');
  inviteAt.set(key, now);
  if (inviteAt.size > 5000) for (const [k, t] of inviteAt) if (now - t > 30_000) inviteAt.delete(k);
  const code = room.is_private ? room.invite_code : null;
  req.app.get('io').in('user:' + u.id).emit('room:invite', { from: req.user.username, room_id: room.id, room_name: room.name, game: room.game, code, password: !!db.prepare('SELECT password_hash FROM rooms WHERE id=?').get(roomId).password_hash });
  req.app.get('pushTo')(u.id, 'friend', { title: `${req.user.username} تو را به یک روم دعوت کرد`, body: room.name + (room.game ? ' · ' + room.game : ''), url: `/app?invite=${room.id}` + (code ? '&code=' + code : ''), tag: 'invite-' + room.id });
  activity(`User ${req.user.username} invited ${u.username} to room #${room.id}`);
  res.json({ ok: true });
});

// One endpoint for: decline a request sent to me, cancel a request I sent, or remove a friend
router.delete('/:username', limiter, (req, res) => {
  const me = req.session.userId, u = byName(req.params.username);
  const f = u && pair(me, u.id);
  if (!f) return bad(res, 'پیدا نشد', 404);
  db.prepare('DELETE FROM friendships WHERE id = ?').run(f.id);
  activity(`User ${req.user.username} ${f.status === 'accepted' ? 'removed friend' : f.requester_id === me ? 'cancelled the friend request to' : 'declined the friend request of'} ${u.username}`);
  tell(req, u.id, { kind: 'removed', from: req.user.username }); // silent refresh on the other side
  res.json({ ok: true });
});

module.exports = router;
