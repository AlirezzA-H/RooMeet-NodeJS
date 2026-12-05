const express = require('express');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const rateLimit = require('express-rate-limit');
const db = require('../db');
const { levelFor } = require('../lib/level');
const { activity, userName, slog } = require('../lib/logger');
const mailer = require('../lib/mailer');
const router = express.Router();

const limiter = rateLimit({
  windowMs: 15 * 60 * 1000, limit: 20, standardHeaders: true, legacyHeaders: false,
  message: { error: 'تعداد تلاش‌ها زیاد است. چند دقیقه بعد دوباره امتحان کنید.' },
});
router.use(['/login', '/register', '/forgot', '/reset', '/resend', '/verify-code'], limiter);

const DUMMY_HASH = bcrypt.hashSync('dummy-password-for-timing', 12);
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const bad = (res, msg) => res.status(400).json({ error: msg });

// ---- e-mail verification: the link is valid for 10 minutes, a new one can be requested once per minute
const VERIFY_TTL_MS = 10 * 60 * 1000, RESEND_MS = 60 * 1000;
const baseUrl = () => process.env.BASE_URL || `http://localhost:${process.env.PORT || 3000}`;
const MAX_CODE_TRIES = 5;
const digits = (s) => String(s || '').replace(/[۰-۹]/g, (d) => d.charCodeAt(0) - 0x06F0).replace(/[٠-٩]/g, (d) => d.charCodeAt(0) - 0x0660).replace(/\D/g, '');
const codeHash = (userId, code) => sha256(`${userId}:${code}`);
const pickMethod = (m) => (m === 'code' ? 'code' : 'link');
// The person chooses: method 'link' = a button/link in the e-mail, 'code' = a 6-digit code to type on the site.
async function sendVerification(user, method = 'link') { // -> { sent:true, method } | { wait: seconds } | { failed:true }
  method = pickMethod(method);
  const last = db.prepare('SELECT sent_at FROM email_verify WHERE user_id = ?').get(user.id);
  if (last && Date.now() - last.sent_at < RESEND_MS) return { wait: Math.ceil((RESEND_MS - (Date.now() - last.sent_at)) / 1000) };
  const token = crypto.randomBytes(32).toString('hex'); // for 'code' it is simply never sent: the link cannot be guessed
  const code = method === 'code' ? String(crypto.randomInt(0, 1_000_000)).padStart(6, '0') : null;
  db.prepare(`INSERT INTO email_verify(user_id, token_hash, expires_at, sent_at, code_hash, attempts, method) VALUES (?,?,?,?,?,0,?)
    ON CONFLICT(user_id) DO UPDATE SET token_hash=excluded.token_hash, expires_at=excluded.expires_at, sent_at=excluded.sent_at, code_hash=excluded.code_hash, attempts=0, method=excluded.method`)
    .run(user.id, sha256(token), Date.now() + VERIFY_TTL_MS, Date.now(), code ? codeHash(user.id, code) : null, method);
  const link = `${baseUrl()}/api/auth/verify?token=${token}`;
  const name = user.username.replace(/[<>&]/g, '');
  try {
    await mailer.sendMail(method === 'code' ? {
      to: user.email, subject: `کد تایید: ${code} | SQuaD RooM`,
      text: `سلام ${user.username}\nکد تایید ایمیلت: ${code}\nاین کد را در صفحه‌ی سایت وارد کن (۱۰ دقیقه اعتبار دارد). اگر خودت درخواست نکرده‌ای این ایمیل را نادیده بگیر.`,
      html: mailer.layout('کد تایید ایمیل', `<p>سلام ${name}، این کد را در صفحه‌ی سایت وارد کن. فقط <b>۱۰ دقیقه</b> اعتبار دارد.</p><p style="text-align:center;margin:18px 0"><span style="display:inline-block;direction:ltr;font-size:34px;letter-spacing:10px;font-weight:bold;background:#0d0a1a;border:1px dashed #a855f7;border-radius:12px;padding:10px 20px;color:#fff">${code}</span></p><p style="font-size:12px;color:#9a92c4">اگر خودت درخواست نکرده‌ای این ایمیل را نادیده بگیر و کد را به کسی نده.</p>`, '', null),
    } : {
      to: user.email, subject: 'تایید ایمیل | SQuaD RooM',
      text: `سلام ${user.username}\nبرای تایید ایمیلت این لینک را باز کن (۱۰ دقیقه اعتبار دارد):\n${link}`,
      html: mailer.layout('تایید ایمیل', `<p>سلام ${name}، برای فعال شدن حسابت روی دکمه‌ی زیر بزن. این لینک فقط <b>۱۰ دقیقه</b> اعتبار دارد.</p>`, 'تایید ایمیل', link),
    });
    activity(`Verification e-mail (${method}) sent to user ${user.username}`);
    return { sent: true, method };
  } catch (e) {
    slog.error(`Could not send the verification e-mail to user ${user.username}: ${mailer.describe(e)}. Hint: ${mailer.hint(e)}`);
    db.prepare('DELETE FROM email_verify WHERE user_id = ?').run(user.id); // a failed send must not block the next try for a minute
    return { failed: true };
  }
}
const UNVERIFIED_MSG = { link: 'ایمیلت هنوز تایید نشده است. لینک تایید برایت ارسال شد؛ روی آن بزن و دوباره وارد شو.', code: 'ایمیلت هنوز تایید نشده است. کد ۶ رقمی برایت ارسال شد؛ آن را پایین وارد کن.' };

// Confirm with the 6-digit code. Needs the password too (the same reason as /resend). 5 wrong tries cancel the code.
router.post('/verify-code', async (req, res, next) => {
  try {
    const login = String(req.body.login || '').trim().slice(0, 254);
    const password = String(req.body.password || '').slice(0, 72);
    const code = digits(req.body.code).slice(0, 6);
    const user = db.prepare('SELECT id, username, password_hash, email_verified FROM users WHERE username = ? OR email = ?').get(login, login);
    const ok = await bcrypt.compare(password, user ? user.password_hash : DUMMY_HASH);
    if (!user || !ok) return res.status(401).json({ error: 'نام کاربری یا رمز عبور اشتباه است' });
    if (user.email_verified) return res.json({ ok: true, verified: true });
    if (code.length !== 6) return bad(res, 'کد باید ۶ رقم باشد');
    const row = db.prepare("SELECT code_hash, expires_at, attempts FROM email_verify WHERE user_id = ? AND method = 'code'").get(user.id);
    if (!row || !row.code_hash) return res.status(400).json({ error: 'کدی برای این حساب فعال نیست. کد جدید بگیر.', expired: true });
    if (row.expires_at < Date.now()) { db.prepare('DELETE FROM email_verify WHERE user_id = ?').run(user.id); return res.status(400).json({ error: 'کد منقضی شده است (۱۰ دقیقه اعتبار دارد). کد جدید بگیر.', expired: true }); }
    const same = crypto.timingSafeEqual(Buffer.from(row.code_hash), Buffer.from(codeHash(user.id, code)));
    if (!same) {
      const attempts = row.attempts + 1;
      if (attempts >= MAX_CODE_TRIES) {
        db.prepare('DELETE FROM email_verify WHERE user_id = ?').run(user.id);
        activity(`Too many wrong e-mail codes for user ${user.username}: the code was cancelled`);
        return res.status(400).json({ error: 'چند بار کد اشتباه زدی و این کد باطل شد. کد جدید بگیر.', expired: true });
      }
      db.prepare('UPDATE email_verify SET attempts = ? WHERE user_id = ?').run(attempts, user.id);
      return bad(res, `کد اشتباه است (${MAX_CODE_TRIES - attempts} بار دیگر می‌توانی امتحان کنی)`);
    }
    db.transaction(() => {
      db.prepare('UPDATE users SET email_verified = 1 WHERE id = ?').run(user.id);
      db.prepare('DELETE FROM email_verify WHERE user_id = ?').run(user.id);
    })();
    activity(`User ${user.username} verified the e-mail address (code)`);
    res.json({ ok: true, verified: true });
  } catch (e) { next(e); }
});

router.get('/verify', (req, res) => {
  const row = db.prepare("SELECT user_id, expires_at FROM email_verify WHERE token_hash = ? AND method = 'link'").get(sha256(String(req.query.token || '')));
  if (!row || row.expires_at < Date.now()) return res.redirect('/login?verify=expired');
  db.transaction(() => {
    db.prepare('UPDATE users SET email_verified = 1 WHERE id = ?').run(row.user_id);
    db.prepare('DELETE FROM email_verify WHERE user_id = ?').run(row.user_id);
  })();
  activity(`User ${userName(row.user_id)} verified the e-mail address`);
  res.redirect('/login?verified=1');
});

// Ask for a new verification e-mail (needs the password, so nobody can spam other people's inboxes)
router.post('/resend', async (req, res, next) => {
  try {
    const login = String(req.body.login || '').trim().slice(0, 254);
    const password = String(req.body.password || '').slice(0, 72);
    const user = db.prepare('SELECT id, username, email, password_hash, email_verified FROM users WHERE username = ? OR email = ?').get(login, login);
    const ok = await bcrypt.compare(password, user ? user.password_hash : DUMMY_HASH);
    if (!user || !ok) return res.status(401).json({ error: 'نام کاربری یا رمز عبور اشتباه است' });
    if (user.email_verified) return res.json({ ok: true, verified: true });
    if (!mailer.configured()) return res.status(503).json({ error: 'ارسال ایمیل هنوز راه‌اندازی نشده است' });
    const r = await sendVerification(user, req.body.method);
    if (r.wait) return res.status(429).json({ error: `لطفاً ${r.wait} ثانیه‌ی دیگر دوباره امتحان کن`, wait: r.wait });
    if (r.failed) return res.status(502).json({ error: 'ارسال ایمیل ناموفق بود. کمی بعد دوباره امتحان کن' });
    res.json({ ok: true, sent: true, method: r.method });
  } catch (e) { next(e); }
});

function startSession(req, userId, cb) {
  req.session.regenerate((err) => {
    if (err) return cb(err);
    req.session.userId = userId;
    req.session.save(cb);
  });
}

router.post('/register', async (req, res, next) => {
  try {
    const username = String(req.body.username || '').trim();
    const email = String(req.body.email || '').trim();
    const password = String(req.body.password || '');
    if (!/^[A-Za-z0-9_]{3,20}$/.test(username)) return bad(res, 'نام کاربری ۳ تا ۲۰ کاراکتر و فقط حروف انگلیسی، عدد و _ باشد');
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return bad(res, 'ایمیل نامعتبر است');
    if (password.length < 8 || password.length > 72) return bad(res, 'رمز عبور باید ۸ تا ۷۲ کاراکتر باشد');

    // Say exactly which one is taken. (The UNIQUE constraints below still protect against two people registering at once.)
    if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) return bad(res, 'این نام کاربری قبلاً ثبت شده است');
    if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) return bad(res, 'این ایمیل قبلاً ثبت شده است');

    const hash = await bcrypt.hash(password, 12);
    let id;
    try {
      id = db.prepare('INSERT INTO users(username,email,password_hash) VALUES (?,?,?)').run(username, email, hash).lastInsertRowid;
    } catch (e) {
      // node:sqlite reports a constraint error as code "ERR_SQLITE_ERROR" with errcode 2067 (UNIQUE), NOT as "SQLITE_CONSTRAINT*":
      // the old check never matched, so a duplicate fell through to a generic 500 "server error".
      const m = String(e && e.message);
      if (/UNIQUE constraint failed: users\.username/.test(m)) return bad(res, 'این نام کاربری قبلاً ثبت شده است');
      if (/UNIQUE constraint failed: users\.email/.test(m)) return bad(res, 'این ایمیل قبلاً ثبت شده است');
      if (e && (e.errcode & 255) === 19) return bad(res, 'این نام کاربری یا ایمیل قبلاً ثبت شده است');
      throw e;
    }
    activity(`New user registered: ${username}`);
    if (mailer.enforced()) { // must confirm the e-mail first: no login yet
      const r = await sendVerification({ id: Number(id), username, email }, req.body.method);
      return res.status(201).json({ ok: true, verify: true, mailFailed: !!r.failed, method: pickMethod(req.body.method) });
    }
    startSession(req, Number(id), (err) => (err ? next(err) : res.status(201).json({ ok: true })));
  } catch (e) { next(e); }
});

router.post('/login', async (req, res, next) => {
  try {
    const login = String(req.body.login || '').trim().slice(0, 254);
    const password = String(req.body.password || '').slice(0, 72);
    const user = db.prepare('SELECT id, username, email, password_hash, blocked, blocked_reason, email_verified FROM users WHERE username = ? OR email = ?').get(login, login);
    const ok = await bcrypt.compare(password, user ? user.password_hash : DUMMY_HASH);
    if (!user || !ok) { activity(`Failed login attempt for "${login.slice(0, 40)}" (${!user ? 'unknown account' : 'wrong password'})`); return res.status(401).json({ error: 'نام کاربری یا رمز عبور اشتباه است' }); }
    if (user.blocked) {
      activity(`Blocked user ${userName(user.id)} tried to log in`);
      return res.status(403).json({ error: 'حساب شما مسدود شده است' + (user.blocked_reason ? ': ' + user.blocked_reason : '') });
    }
    if (!user.email_verified && mailer.enforced()) {
      activity(`User ${user.username} tried to log in without a verified e-mail`);
      const prev = db.prepare('SELECT method FROM email_verify WHERE user_id = ?').get(user.id);
      const method = pickMethod(req.body.method || (prev && prev.method)); // same way as the last time unless they ask otherwise
      const r = await sendVerification(user, method); // goes out automatically (at most once a minute)
      return res.status(403).json({ error: r.failed ? 'ایمیلت هنوز تایید نشده و ارسال ایمیل ناموفق بود. کمی بعد دوباره امتحان کن.' : r.wait ? 'ایمیلت هنوز تایید نشده. ایمیل تایید همین چند لحظه پیش برایت ارسال شده؛ پوشه‌ی اسپم را هم نگاه کن.' : UNVERIFIED_MSG[method], unverified: true, method }); 
    }
    activity(`User ${userName(user.id)} logged in`);
    startSession(req, user.id, (err) => (err ? next(err) : res.json({ ok: true })));
  } catch (e) { next(e); }
});

router.post('/logout', (req, res) => {
  if (req.session && req.session.userId) activity(`User ${userName(req.session.userId)} logged out`);
  req.session.destroy(() => {
    res.clearCookie('sid');
    res.json({ ok: true });
  });
});

router.get('/me', (req, res) => {
  if (!req.session.userId) return res.status(401).json({ error: 'وارد نشده‌اید' });
  const u = db.prepare('SELECT id, username, avatar_v, xp, role, blocked, email_verified FROM users WHERE id = ?').get(req.session.userId);
  if (!u || u.blocked || (!u.email_verified && mailer.enforced())) return res.status(401).json({ error: 'وارد نشده‌اید' });
  res.json({ id: u.id, username: u.username, av: u.avatar_v, level: levelFor(u.xp).level, role: u.role });
});

// Same answer whether or not the email exists (no account enumeration).
router.post('/forgot', async (req, res) => {
  const email = String(req.body.email || '').trim().slice(0, 254);
  const user = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
  if (user) {
    const token = crypto.randomBytes(32).toString('hex');
    db.prepare('DELETE FROM reset_tokens WHERE user_id = ?').run(user.id);
    db.prepare('INSERT INTO reset_tokens(token_hash,user_id,expires_at) VALUES (?,?,?)')
      .run(sha256(token), user.id, Date.now() + 60 * 60 * 1000);
    const base = process.env.BASE_URL || `http://localhost:${process.env.PORT || 3000}`;
    const link = `${base}/reset?token=${token}`;
    if (mailer.configured()) {
      try {
        await mailer.sendMail({ to: email, subject: 'بازیابی رمز عبور | SQuaD RooM', text: `برای انتخاب رمز جدید این لینک را باز کن (۱ ساعت اعتبار دارد):\n${link}`,
          html: mailer.layout('بازیابی رمز عبور', '<p>برای انتخاب رمز جدید روی دکمه‌ی زیر بزن. این لینک ۱ ساعت اعتبار دارد. اگر خودت درخواست ندادی این ایمیل را نادیده بگیر.</p>', 'انتخاب رمز جدید', link) });
      } catch (e) { slog.error(`Could not send the password-reset e-mail: ${mailer.describe(e)}. Hint: ${mailer.hint(e)}`); }
    } else console.log(`[reset-password] ${email}: ${link}`);
  }
  res.json({ ok: true });
});

router.post('/reset', async (req, res, next) => {
  try {
    const token = String(req.body.token || '');
    const password = String(req.body.password || '');
    if (password.length < 8 || password.length > 72) return bad(res, 'رمز عبور باید ۸ تا ۷۲ کاراکتر باشد');
    const row = db.prepare('SELECT user_id, expires_at FROM reset_tokens WHERE token_hash = ?').get(sha256(token));
    if (!row || row.expires_at < Date.now()) return bad(res, 'لینک بازیابی نامعتبر یا منقضی شده است');
    const hash = await bcrypt.hash(password, 12);
    db.transaction(() => {
      db.prepare('UPDATE users SET password_hash = ?, email_verified = 1 WHERE id = ?').run(hash, row.user_id); // the link came to this inbox, so the address is proven
      db.prepare('DELETE FROM reset_tokens WHERE user_id = ?').run(row.user_id);
      db.prepare("DELETE FROM sessions WHERE json_extract(data, '$.userId') = ?").run(row.user_id);
    })();
    res.json({ ok: true });
  } catch (e) { next(e); }
});

module.exports = router;
