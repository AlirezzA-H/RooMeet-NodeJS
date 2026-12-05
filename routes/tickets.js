const express = require('express');
const rateLimit = require('express-rate-limit');
const db = require('../db');
const { atLeast } = require('../lib/roles');
const { activity } = require('../lib/logger');
const router = express.Router();

const MAX_OPEN_PER_USER = 3, MAX_MESSAGES_PER_TICKET = 300;
const writeLimiter = rateLimit({ windowMs: 60_000, limit: 20, keyGenerator: (req) => String(req.session.userId), standardHeaders: true, legacyHeaders: false,
  message: { error: 'خیلی سریع پیام می‌دهی. کمی صبر کن.' } });
const isStaff = (req) => atLeast(req.user.role, 'admin');
const bad = (res, msg, code = 400) => res.status(code).json({ error: msg });
const clean = (s, max) => String(s || '').replace(/\r\n/g, '\n').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim().slice(0, max);
const pid = (v) => { const n = Number(v); return Number.isSafeInteger(n) && n > 0 ? n : null; };

function load(req, res) { // the ticket, if this user may see it (own ticket, or any ticket for staff)
  const id = pid(req.params.id);
  const t = id && db.prepare('SELECT t.*, u.username FROM tickets t JOIN users u ON u.id = t.user_id WHERE t.id = ?').get(id);
  if (!t || (t.user_id !== req.user.id && !isStaff(req))) { bad(res, 'تیکت پیدا نشد', 404); return null; }
  return t;
}
// tell everybody who should know: the ticket's owner + all staff who are online (room 'staff')
function push(req, t, event, payload) {
  const io = req.app.get('io');
  io.to('user:' + t.user_id).to('staff').emit(event, payload);
}
const shape = (t) => ({ id: t.id, subject: t.subject, status: t.status, username: t.username, user_id: t.user_id, created_at: t.created_at, updated_at: t.updated_at, user_unread: !!t.user_unread, staff_unread: !!t.staff_unread, last: t.last });

// Number shown on the top-bar badge
router.get('/unread', (req, res) => {
  const mine = db.prepare('SELECT COUNT(*) AS c FROM tickets WHERE user_id = ? AND user_unread = 1').get(req.user.id).c;
  const staff = isStaff(req) ? db.prepare("SELECT COUNT(*) AS c FROM tickets WHERE status = 'open' AND staff_unread = 1 AND user_id <> ?").get(req.user.id).c : 0;
  res.json({ mine, staff, count: mine + staff });
});

// List. Normal users: their own tickets. Staff: ?scope=all (default for them in the UI) shows everybody's.
router.get('/', (req, res) => {
  const all = req.query.scope === 'all' && isStaff(req);
  const status = ['open', 'closed'].includes(req.query.status) ? req.query.status : null;
  const q = String(req.query.q || '').trim().slice(0, 40);
  const where = [], args = [];
  if (!all) { where.push('t.user_id = ?'); args.push(req.user.id); }
  if (status) { where.push('t.status = ?'); args.push(status); }
  if (all && q) { where.push("(t.subject LIKE ? ESCAPE '\\' OR u.username LIKE ? ESCAPE '\\')"); const like = '%' + q.replace(/[\\%_]/g, '\\$&') + '%'; args.push(like, like); }
  const rows = db.prepare(`SELECT t.*, u.username,
      (SELECT substr(body, 1, 90) FROM ticket_messages m WHERE m.ticket_id = t.id ORDER BY m.id DESC LIMIT 1) AS last
    FROM tickets t JOIN users u ON u.id = t.user_id ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY (t.status = 'open') DESC, t.updated_at DESC LIMIT 100`).all(...args);
  res.json({ tickets: rows.map(shape), staff: isStaff(req) });
});

router.post('/', writeLimiter, (req, res) => {
  const subject = clean(req.body.subject, 100).replace(/\n/g, ' ');
  const body = clean(req.body.body, 2000);
  if (subject.length < 3) return bad(res, 'موضوع را بنویس (حداقل ۳ حرف)');
  if (body.length < 5) return bad(res, 'متن تیکت را بنویس (حداقل ۵ حرف)');
  const open = db.prepare("SELECT COUNT(*) AS c FROM tickets WHERE user_id = ? AND status = 'open'").get(req.user.id).c;
  if (open >= MAX_OPEN_PER_USER) return bad(res, `بیشتر از ${MAX_OPEN_PER_USER} تیکت باز نمی‌توانی داشته باشی. صبر کن تا پشتیبانی بسته‌شان کند.`);
  let id;
  db.transaction(() => {
    id = Number(db.prepare('INSERT INTO tickets(user_id, subject) VALUES (?,?)').run(req.user.id, subject).lastInsertRowid);
    db.prepare('INSERT INTO ticket_messages(ticket_id, user_id, is_staff, body) VALUES (?,?,0,?)').run(id, req.user.id, body);
  })();
  const t = db.prepare('SELECT t.*, u.username FROM tickets t JOIN users u ON u.id = t.user_id WHERE t.id = ?').get(id);
  activity(`User ${req.user.username} opened ticket #${id}: ${subject}`);
  push(req, t, 'ticket:update', { ticketId: id, kind: 'new', subject, from: req.user.username });
  res.status(201).json({ id });
});

router.get('/:id', (req, res) => {
  const t = load(req, res);
  if (!t) return;
  const own = t.user_id === req.user.id;
  if (own && t.user_unread) db.prepare('UPDATE tickets SET user_unread = 0 WHERE id = ?').run(t.id);
  if (isStaff(req) && !own && t.staff_unread) db.prepare('UPDATE tickets SET staff_unread = 0 WHERE id = ?').run(t.id);
  const messages = db.prepare(`SELECT m.id, m.user_id, m.is_staff, m.body, m.created_at, u.username FROM ticket_messages m JOIN users u ON u.id = m.user_id
    WHERE m.ticket_id = ? ORDER BY m.id`).all(t.id);
  res.json({ ticket: { ...shape(t), closed_at: t.closed_at, own }, messages, me: req.user.id, staff: isStaff(req) });
});

router.post('/:id/messages', writeLimiter, (req, res) => {
  const t = load(req, res);
  if (!t) return;
  const own = t.user_id === req.user.id;
  if (t.status === 'closed') return bad(res, own ? 'این تیکت توسط پشتیبانی بسته شده است. اگر مشکل ادامه دارد تیکت جدید بساز.' : 'تیکت بسته است؛ اول بازش کن.');
  const body = clean(req.body.body, 2000);
  if (!body) return bad(res, 'پیام خالی است');
  if (db.prepare('SELECT COUNT(*) AS c FROM ticket_messages WHERE ticket_id = ?').get(t.id).c >= MAX_MESSAGES_PER_TICKET) return bad(res, 'این تیکت به سقف تعداد پیام رسیده است.');
  const staffSide = !own; // somebody else's ticket can only be answered by staff (checked in load())
  const id = Number(db.prepare('INSERT INTO ticket_messages(ticket_id, user_id, is_staff, body) VALUES (?,?,?,?)').run(t.id, req.user.id, staffSide ? 1 : 0, body).lastInsertRowid);
  if (staffSide) db.prepare("UPDATE tickets SET user_unread = 1, updated_at = strftime('%s','now') WHERE id = ?").run(t.id);
  else db.prepare("UPDATE tickets SET staff_unread = 1, updated_at = strftime('%s','now') WHERE id = ?").run(t.id);
  const message = { id, user_id: req.user.id, is_staff: staffSide ? 1 : 0, body, created_at: Math.floor(Date.now() / 1000), username: req.user.username };
  activity(`${staffSide ? 'Staff ' : 'User '}${req.user.username} wrote in ticket #${t.id}`);
  push(req, t, 'ticket:message', { ticketId: t.id, subject: t.subject, message, from: req.user.username, ownerId: t.user_id });
  if (staffSide) req.app.get('pushTo')(t.user_id, 'ticket', { title: 'پاسخ پشتیبانی', body: `«${t.subject}»: ${body}`, url: '/tickets/' + t.id, tag: 'ticket-' + t.id });
  res.status(201).json({ message });
});

// Only staff can close (and re-open) a ticket
function setStatus(status) {
  return (req, res) => {
    if (!isStaff(req)) return bad(res, 'فقط پشتیبانی می‌تواند تیکت را ببندد', 403);
    const t = load(req, res);
    if (!t) return;
    if (t.status === status) return res.json({ ok: true });
    if (status === 'closed') db.prepare("UPDATE tickets SET status='closed', closed_by=?, closed_at=strftime('%s','now'), updated_at=strftime('%s','now'), user_unread=1 WHERE id=?").run(req.user.id, t.id);
    else db.prepare("UPDATE tickets SET status='open', closed_by=NULL, closed_at=NULL, updated_at=strftime('%s','now'), user_unread=1 WHERE id=?").run(t.id);
    activity(`Staff ${req.user.username} ${status === 'closed' ? 'closed' : 're-opened'} ticket #${t.id}`);
    push(req, t, 'ticket:status', { ticketId: t.id, subject: t.subject, status, by: req.user.username, ownerId: t.user_id });
    res.json({ ok: true });
  };
}
router.post('/:id/close', setStatus('closed'));
router.post('/:id/reopen', setStatus('open'));

module.exports = router;
