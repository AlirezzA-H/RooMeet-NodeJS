const express = require('express');
const rateLimit = require('express-rate-limit');
const db = require('../db');
const { levelFor } = require('../lib/level');
const { rankFor } = require('../lib/rank');
const { activity, userName } = require('../lib/logger');
const router = express.Router();

const avatarLimiter = rateLimit({ windowMs: 60_000, limit: 10, keyGenerator: (req) => String(req.session.userId),
  standardHeaders: true, legacyHeaders: false, message: { error: 'تعداد تغییر آواتار زیاد است. کمی صبر کنید.' } });

router.get('/', (req, res) => {
  const uid = req.session.userId;
  const u = db.prepare('SELECT id, username, email, bio, avatar_v, xp, msg_count, voice_minutes, online_seconds, created_at, rank_override FROM users WHERE id=?').get(uid);
  if (!u) return res.status(401).json({ error: 'وارد نشده‌اید' });
  const joined = db.prepare('SELECT COUNT(*) AS c FROM room_members WHERE user_id=?').get(uid).c;
  res.json({
    user: { id: u.id, username: u.username, email: u.email, bio: u.bio, av: u.avatar_v, created_at: u.created_at },
    level: levelFor(u.xp),
    rank: rankFor(db.prepare('SELECT COUNT(*) AS c FROM reviews WHERE to_user=? AND liked=1').get(uid).c, u.rank_override),
    stats: { messages: u.msg_count, voice_minutes: u.voice_minutes, rooms_joined: joined, online_hours: Math.round(u.online_seconds / 360) / 10 },
  });
});

router.patch('/', (req, res) => {
  const bio = typeof req.body.bio === 'string' ? req.body.bio.trim() : null;
  if (bio === null || bio.length > 160) return res.status(400).json({ error: 'متن «درباره من» حداکثر ۱۶۰ کاراکتر است' });
  db.prepare('UPDATE users SET bio=? WHERE id=?').run(bio, req.session.userId);
  activity(`User ${userName(req.session.userId)} updated their bio`);
  res.json({ ok: true });
});

// The browser crops/resizes to 256x256 JPEG before uploading. The server still verifies the bytes.
router.put('/avatar', avatarLimiter, express.raw({ type: 'image/jpeg', limit: '150kb' }), (req, res) => {
  const b = req.body;
  const looksLikeJpeg = Buffer.isBuffer(b) && b.length >= 100 && b.length <= 150 * 1024 &&
    b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff && b[b.length - 2] === 0xff && b[b.length - 1] === 0xd9;
  if (!looksLikeJpeg) return res.status(400).json({ error: 'فایل آواتار نامعتبر است (فقط JPEG، حداکثر ۱۵۰ کیلوبایت)' });
  const uid = req.session.userId;
  const v = Date.now();
  db.transaction(() => {
    db.prepare('INSERT OR REPLACE INTO avatars(user_id, data) VALUES (?, ?)').run(uid, b);
    db.prepare('UPDATE users SET avatar_v=? WHERE id=?').run(v, uid);
  })();
  activity(`User ${userName(uid)} changed their avatar`);
  res.json({ av: v });
});

router.delete('/avatar', (req, res) => {
  const uid = req.session.userId;
  db.transaction(() => {
    db.prepare('DELETE FROM avatars WHERE user_id=?').run(uid);
    db.prepare('UPDATE users SET avatar_v=0 WHERE id=?').run(uid);
  })();
  activity(`User ${userName(uid)} removed their avatar`);
  res.json({ av: 0 });
});

// The profile owner can remove a comment written about them (the like, if any, stays).
router.delete('/reviews/:fromId', (req, res) => {
  const from = Number(req.params.fromId);
  if (!Number.isSafeInteger(from)) return res.status(400).json({ error: 'درخواست نامعتبر' });
  const uid = req.session.userId;
  db.prepare("UPDATE reviews SET body = '' WHERE to_user=? AND from_user=?").run(uid, from);
  db.prepare('DELETE FROM reviews WHERE to_user=? AND from_user=? AND liked=0 AND body = \'\'').run(uid, from);
  res.json({ ok: true });
});

module.exports = router;
