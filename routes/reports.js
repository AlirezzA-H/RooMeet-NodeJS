const express = require('express');
const rateLimit = require('express-rate-limit');
const db = require('../db');
const { activity } = require('../lib/logger');
const router = express.Router();

const REASONS = { abuse: 'توهین و فحاشی', spam: 'اسپم و تبلیغ', harass: 'آزار و مزاحمت', inappropriate: 'محتوای نامناسب', cheat: 'تقلب یا کلاهبرداری', other: 'سایر' };
const limiter = rateLimit({ windowMs: 60_000, limit: 6, keyGenerator: (req) => String(req.session.userId), standardHeaders: true, legacyHeaders: false,
  message: { error: 'خیلی سریع گزارش می‌دهی. کمی صبر کن.' } });
const bad = (res, msg, code = 400) => res.status(code).json({ error: msg });

router.get('/reasons', (req, res) => res.json({ reasons: REASONS }));

// body: { type: 'room' | 'global' | 'dm' | 'profile', message_id (room/global), username (profile), reason, details }
router.post('/', limiter, (req, res) => {
  const me = req.user;
  const type = String(req.body.type || '');
  const reason = String(req.body.reason || '');
  const details = String(req.body.details || '').replace(/\s+/g, ' ').trim().slice(0, 300);
  if (!REASONS[reason]) return bad(res, 'دلیل گزارش را انتخاب کن');
  if (reason === 'other' && details.length < 5) return bad(res, 'برای «سایر» توضیح کوتاهی بنویس');
  if (db.prepare('SELECT COUNT(*) AS c FROM reports WHERE reporter_id = ? AND created_at > strftime(\'%s\',\'now\') - 86400').get(me.id).c >= 30) return bad(res, 'سقف گزارش‌های امروزت پر شده است');

  let targetId, roomId = null, roomName = null, messageId = null, messageBody = null;
  if (type === 'room' || type === 'global' || type === 'dm') {
    messageId = Number(req.body.message_id);
    if (!Number.isSafeInteger(messageId) || messageId < 1) return bad(res, 'پیام نامعتبر است');
    if (type === 'room') {
      const m = db.prepare('SELECT m.user_id, m.body, m.room_id, r.name FROM messages m JOIN rooms r ON r.id = m.room_id WHERE m.id = ?').get(messageId);
      if (!m) return bad(res, 'این پیام دیگر وجود ندارد', 404);
      if (!db.prepare('SELECT 1 FROM room_members WHERE room_id = ? AND user_id = ?').get(m.room_id, me.id)) return bad(res, 'پیام پیدا نشد', 404);
      ({ user_id: targetId, body: messageBody, room_id: roomId, name: roomName } = m);
    } else if (type === 'dm') { // only the person who RECEIVED the message can report it; a copy of the text is kept for the staff
      const m = db.prepare('SELECT from_id AS user_id, body FROM dm_messages WHERE id = ? AND to_id = ?').get(messageId, me.id);
      if (!m) return bad(res, 'این پیام دیگر وجود ندارد', 404);
      ({ user_id: targetId, body: messageBody } = m);
    } else {
      const m = db.prepare('SELECT user_id, body FROM global_messages WHERE id = ?').get(messageId);
      if (!m) return bad(res, 'این پیام دیگر وجود ندارد', 404);
      ({ user_id: targetId, body: messageBody } = m);
    }
  } else if (type === 'profile') {
    const u = db.prepare('SELECT id FROM users WHERE username = ?').get(String(req.body.username || '').slice(0, 40));
    if (!u) return bad(res, 'کاربر پیدا نشد', 404);
    targetId = u.id;
  } else return bad(res, 'نوع گزارش نامعتبر است');

  if (targetId === me.id) return bad(res, 'نمی‌توانی خودت را گزارش کنی');
  const dup = db.prepare(`SELECT 1 FROM reports WHERE reporter_id = ? AND target_id = ? AND kind = ? AND status = 'open' AND COALESCE(message_id, 0) = ?`).get(me.id, targetId, type, messageId || 0);
  if (dup) return bad(res, 'این مورد را قبلاً گزارش کرده‌ای و در حال بررسی است');

  const id = Number(db.prepare(`INSERT INTO reports(reporter_id, target_id, kind, room_id, room_name, message_id, message_body, reason, details) VALUES (?,?,?,?,?,?,?,?,?)`)
    .run(me.id, targetId, type, roomId, roomName, messageId, messageBody, reason, details).lastInsertRowid);
  const target = db.prepare('SELECT username FROM users WHERE id = ?').get(targetId);
  activity(`User ${me.username} reported user ${target.username} (${type}, ${reason}) as report #${id}`);
  req.app.get('io').to('staff').emit('report:new', { id, target: target.username, reporter: me.username });
  res.status(201).json({ ok: true });
});

module.exports = router;
