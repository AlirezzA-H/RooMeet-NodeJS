const express = require('express');
const rateLimit = require('express-rate-limit');
const db = require('../db');
const webpush = require('../lib/webpush');
const { activity } = require('../lib/logger');
const router = express.Router();

const limiter = rateLimit({ windowMs: 60_000, limit: 20, keyGenerator: (req) => String(req.session.userId), standardHeaders: true, legacyHeaders: false,
  message: { error: 'تعداد درخواست‌ها زیاد است. کمی صبر کن.' } });
const bad = (res, msg, code = 400) => res.status(code).json({ error: msg });
const CATS = ['dm', 'room', 'reply', 'friend', 'ticket'];
const cleanPrefs = (p) => Object.fromEntries(CATS.map((c) => [c, !(p && p[c] === false)]));
const MAX_DEVICES = 10;

router.get('/key', (req, res) => res.json({ publicKey: webpush.publicKey() }));

// body: { subscription: { endpoint, keys: { p256dh, auth } }, prefs }
router.post('/subscribe', limiter, (req, res) => {
  const s = req.body && req.body.subscription;
  const endpoint = s && typeof s.endpoint === 'string' ? s.endpoint : '';
  const p256dh = s && s.keys && typeof s.keys.p256dh === 'string' ? s.keys.p256dh : '';
  const auth = s && s.keys && typeof s.keys.auth === 'string' ? s.keys.auth : '';
  let url; try { url = new URL(endpoint); } catch { /* invalid */ }
  if (!url || url.protocol !== 'https:' || endpoint.length > 1000) return bad(res, 'اشتراک نامعتبر است');
  if (Buffer.from(p256dh, 'base64url').length !== 65 || Buffer.from(auth, 'base64url').length < 16) return bad(res, 'کلیدهای اشتراک نامعتبر است');
  const uid = req.user.id;
  const mine = db.prepare('SELECT COUNT(*) AS c FROM push_subs WHERE user_id=? AND endpoint<>?').get(uid, endpoint).c;
  if (mine >= MAX_DEVICES) db.prepare('DELETE FROM push_subs WHERE id IN (SELECT id FROM push_subs WHERE user_id=? ORDER BY id LIMIT ?)').run(uid, mine - MAX_DEVICES + 1);
  // the same browser may have been used by somebody else before: the endpoint belongs to whoever subscribed last
  db.prepare(`INSERT INTO push_subs(user_id, endpoint, p256dh, auth, prefs, ua) VALUES (?,?,?,?,?,?)
    ON CONFLICT(endpoint) DO UPDATE SET user_id=excluded.user_id, p256dh=excluded.p256dh, auth=excluded.auth, prefs=excluded.prefs, ua=excluded.ua`)
    .run(uid, endpoint, p256dh, auth, JSON.stringify(cleanPrefs(req.body.prefs)), String(req.get('user-agent') || '').slice(0, 200));
  activity(`User ${req.user.username} turned push notifications on for a device (${url.host})`);
  res.json({ ok: true });
});

router.post('/prefs', limiter, (req, res) => {
  const r = db.prepare('UPDATE push_subs SET prefs=? WHERE endpoint=? AND user_id=?').run(JSON.stringify(cleanPrefs(req.body.prefs)), String(req.body.endpoint || ''), req.user.id);
  if (!r.changes) return bad(res, 'این دستگاه ثبت نشده است', 404);
  res.json({ ok: true });
});

router.post('/unsubscribe', limiter, (req, res) => {
  const r = db.prepare('DELETE FROM push_subs WHERE endpoint=? AND user_id=?').run(String(req.body.endpoint || ''), req.user.id);
  if (r.changes) activity(`User ${req.user.username} turned push notifications off for a device`);
  res.json({ ok: true });
});

// "Send me a test": goes to all of my devices, whatever my online state is
router.post('/test', rateLimit({ windowMs: 60_000, limit: 5, keyGenerator: (req) => String(req.session.userId), standardHeaders: true, legacyHeaders: false, message: { error: 'چند لحظه صبر کن و دوباره امتحان کن.' } }), async (req, res) => {
  const r = await webpush.notifyUser(req.user.id, 'test', { title: 'SQuaD RooM', body: 'اعلان پوش درست کار می‌کند ✓', url: '/settings', tag: 'test' });
  if (!r.sent && !r.failed) return bad(res, 'هیچ دستگاهی برای پوش ثبت نشده است', 404);
  if (!r.sent) return bad(res, 'ارسال به سرویس اعلان گوشی/مرورگر انجام نشد. لاگ سرور دلیلش را نوشته (ممکن است هاست اتصال به آن سرویس را ببندد).', 502);
  res.json({ ok: true, sent: r.sent, failed: r.failed });
});

module.exports = router;
