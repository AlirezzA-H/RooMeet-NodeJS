const express = require('express');
const rateLimit = require('express-rate-limit');
const db = require('../db');
const chatx = require('../lib/chatx');
const router = express.Router();

const limiter = rateLimit({ windowMs: 60_000, limit: 40, keyGenerator: (req) => String(req.session.userId), standardHeaders: true, legacyHeaders: false,
  message: { error: 'خیلی سریع ری‌اکشن می‌دهی. کمی صبر کن.' } });
const bad = (res, msg, code = 400) => res.status(code).json({ error: msg });

// body: { scope: 'room' | 'global' | 'dm', message_id, emoji }  -> toggles my reaction and tells everyone who can see that message
router.post('/', limiter, (req, res) => {
  const scope = String(req.body.scope || ''), emoji = String(req.body.emoji || ''), id = Number(req.body.message_id);
  const me = req.user.id;
  if (!chatx.SCOPES.includes(scope) || !chatx.EMOJIS.includes(emoji) || !Number.isSafeInteger(id) || id < 1) return bad(res, 'درخواست نامعتبر');
  const io = req.app.get('io');
  let audience, extra = {};
  if (scope === 'room') {
    const m = db.prepare('SELECT room_id FROM messages WHERE id=?').get(id);
    if (!m || !db.prepare('SELECT 1 FROM room_members WHERE room_id=? AND user_id=?').get(m.room_id, me)) return bad(res, 'پیام پیدا نشد', 404);
    audience = ['room:' + m.room_id]; extra = { room_id: m.room_id };
  } else if (scope === 'global') {
    if (!db.prepare('SELECT 1 FROM global_messages WHERE id=?').get(id)) return bad(res, 'پیام پیدا نشد', 404);
    audience = ['global'];
  } else {
    const m = db.prepare('SELECT from_id, to_id FROM dm_messages WHERE id=?').get(id);
    if (!m || (m.from_id !== me && m.to_id !== me)) return bad(res, 'پیام پیدا نشد', 404);
    audience = ['user:' + m.from_id, 'user:' + m.to_id];
  }
  const reactions = chatx.toggle(scope, id, me, emoji);
  let to = io; for (const a of audience) to = to.to(a);
  to.emit('reaction:update', { scope, message_id: id, reactions, ...extra });
  res.json({ ok: true, reactions });
});

module.exports = router;
