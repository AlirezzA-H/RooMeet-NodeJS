const express = require('express');
const rateLimit = require('express-rate-limit');
const db = require('../db');
const { levelFor } = require('../lib/level');
const { rankFor } = require('../lib/rank');
const { activity, userName } = require('../lib/logger');
const router = express.Router();

// A like/comment is only allowed after the two players were in the same room/voice at the same time
// (recorded by the minute tick in server.js). Set REQUIRE_CO_PLAYED=0 to turn this check off while testing.
const REQUIRE_CO_PLAYED = process.env.REQUIRE_CO_PLAYED !== '0';

const writeLimiter = rateLimit({ windowMs: 60_000, limit: 20, keyGenerator: (req) => String(req.session.userId),
  standardHeaders: true, legacyHeaders: false, message: { error: 'تعداد درخواست‌ها زیاد است. کمی صبر کنید.' } });

const findUser = (username) => db.prepare(
  'SELECT id, username, bio, avatar_v, xp, msg_count, voice_minutes, online_seconds, created_at, rank_override FROM users WHERE username = ?'
).get(String(username).slice(0, 40)); // username column is case-insensitive
const likesOf = (id) => db.prepare('SELECT COUNT(*) AS c FROM reviews WHERE to_user=? AND liked=1').get(id).c;
const coPlayed = (a, b) => !!db.prepare('SELECT 1 FROM co_played WHERE a=? AND b=?').get(Math.min(a, b), Math.max(a, b));

function permission(me, target) {
  if (me === target.id) return { can_review: false, reason: '' };
  if (REQUIRE_CO_PLAYED && !coPlayed(me, target.id)) {
    return { can_review: false, reason: 'برای پسند و نظر دادن باید حداقل یک دقیقه هم‌زمان با او داخل یک روم یا ویس بوده باشی.' };
  }
  return { can_review: true, reason: '' };
}

// Don't spam the profile owner with a toast every time someone edits their review
const notifyClock = new Map();
function notify(req, toId, text) {
  const key = req.session.userId + ':' + toId;
  const now = Date.now();
  if (now - (notifyClock.get(key) || 0) < 10 * 60 * 1000) return;
  notifyClock.set(key, now);
  req.app.get('io').in('user:' + toId).emit('toast', { text });
}

router.get('/:username', (req, res) => {
  const me = req.session.userId;
  const u = findUser(req.params.username);
  if (!u) return res.status(404).json({ error: 'کاربر پیدا نشد' });
  const reviews = db.prepare(`SELECT r.from_user AS user_id, f.username, f.avatar_v AS av, f.xp, r.liked, r.body, r.updated_at
      FROM reviews r JOIN users f ON f.id = r.from_user
      WHERE r.to_user = ? AND r.body <> '' ORDER BY r.updated_at DESC LIMIT 50`).all(u.id)
    .map(({ xp, ...r }) => ({ ...r, liked: !!r.liked, level: levelFor(xp).level }));
  res.json({
    user: { id: u.id, username: u.username, bio: u.bio, av: u.avatar_v, created_at: u.created_at },
    level: levelFor(u.xp),
    rank: rankFor(likesOf(u.id), u.rank_override),
    stats: {
      messages: u.msg_count,
      voice_minutes: u.voice_minutes,
      online_hours: Math.round(u.online_seconds / 360) / 10,
      rooms_joined: db.prepare('SELECT COUNT(*) AS c FROM room_members WHERE user_id=?').get(u.id).c,
    },
    is_me: u.id === me,
    ...permission(me, u),
    my_review: (() => { const r = db.prepare('SELECT liked, body FROM reviews WHERE from_user=? AND to_user=?').get(me, u.id); return r ? { liked: !!r.liked, body: r.body } : null; })(),
    reviews,
  });
});

// Create or update my review (one per pair): { liked: boolean, body: string up to 200 chars }
router.put('/:username/review', writeLimiter, (req, res) => {
  const me = req.session.userId;
  const u = findUser(req.params.username);
  if (!u) return res.status(404).json({ error: 'کاربر پیدا نشد' });
  if (u.id === me) return res.status(400).json({ error: 'برای پروفایل خودت نمی‌توانی نظر بگذاری' });
  const perm = permission(me, u);
  if (!perm.can_review) return res.status(403).json({ error: perm.reason });
  const liked = req.body.liked === true;
  const body = typeof req.body.body === 'string' ? req.body.body.trim() : '';
  if (body.length > 200) return res.status(400).json({ error: 'نظر حداکثر ۲۰۰ کاراکتر است' });
  if (!liked && !body) { // nothing left: same as removing the review
    db.prepare('DELETE FROM reviews WHERE from_user=? AND to_user=?').run(me, u.id);
    return res.json({ ok: true, removed: true });
  }
  db.prepare(`INSERT INTO reviews(from_user, to_user, liked, body) VALUES (?, ?, ?, ?)
      ON CONFLICT(from_user, to_user) DO UPDATE SET liked = excluded.liked, body = excluded.body, updated_at = strftime('%s','now')`)
    .run(me, u.id, liked ? 1 : 0, body);
  const myName = db.prepare('SELECT username FROM users WHERE id=?').get(me).username;
  activity(`User ${myName} ${liked ? 'liked' : 'wrote a review for'} the profile of ${u.username}`);
  notify(req, u.id, liked ? `${myName} پروفایلت را پسندید` : `${myName} برایت نظر گذاشت`);
  res.json({ ok: true });
});

router.delete('/:username/review', (req, res) => {
  const u = findUser(req.params.username);
  if (!u) return res.status(404).json({ error: 'کاربر پیدا نشد' });
  db.prepare('DELETE FROM reviews WHERE from_user=? AND to_user=?').run(req.session.userId, u.id);
  res.json({ ok: true });
});

module.exports = router;
