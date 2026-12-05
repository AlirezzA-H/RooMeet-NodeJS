// Sends real e-mail through SMTP (nodemailer). Needs these in .env: SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS (and MAIL_FROM).
// While they are missing (or the nodemailer package is not installed) e-mail is "not configured": the site keeps working,
// e-mail verification is NOT enforced (so nobody gets locked out) and a notice is written to the server log.
// Extra switches (all optional):
//   EMAIL_VERIFICATION=off          keep sending mail but do NOT require verified e-mail to log in (rescue switch while mail is being fixed)
//   SMTP_TLS_REJECT_UNAUTHORIZED=false   accept a certificate whose name does not match SMTP_HOST (common on shared hosting)
//   SMTP_SECURE=true|false          override "port 465 = SSL"
const { slog } = require('./logger');

let transporter, tried = false;
const state = { lastError: null, lastOk: null, installed: null };

function transport() {
  if (tried) return transporter;
  tried = true;
  const { SMTP_HOST, SMTP_USER, SMTP_PASS } = process.env;
  if (!SMTP_HOST || !SMTP_USER || !SMTP_PASS) { slog.warn('E-mail is not configured (SMTP_HOST / SMTP_USER / SMTP_PASS missing): e-mail verification is OFF.'); return (transporter = null); }
  try {
    const port = Number(process.env.SMTP_PORT) || 465;
    const secure = process.env.SMTP_SECURE ? process.env.SMTP_SECURE === 'true' : port === 465;
    const tls = process.env.SMTP_TLS_REJECT_UNAUTHORIZED === 'false' ? { rejectUnauthorized: false } : undefined;
    transporter = require('nodemailer').createTransport({ host: SMTP_HOST, port, secure, tls, auth: { user: SMTP_USER, pass: SMTP_PASS }, connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 20000 });
    state.installed = true;
    slog.info(`E-mail is configured: ${SMTP_HOST}:${port} (${secure ? 'SSL' : 'STARTTLS'}) as ${SMTP_USER}. Verification is ${verificationOn() ? 'ON' : 'OFF (EMAIL_VERIFICATION=off)'}.`);
    // check the login to the mail server once at start, so the reason shows up in the log right away
    transporter.verify().then(() => { state.lastOk = Date.now(); slog.info('E-mail: the SMTP server accepted our login.'); })
      .catch((e) => { remember(e); slog.error('E-mail: cannot log in to the SMTP server: ' + describe(e)); });
  } catch (e) {
    state.installed = false;
    remember(e);
    slog.error('E-mail: the "nodemailer" package is not installed - run NPM Install. Verification is OFF. ' + e.message);
    transporter = null;
  }
  return transporter;
}
const configured = () => !!transport();
const verificationOn = () => process.env.EMAIL_VERIFICATION !== 'off';
const enforced = () => configured() && verificationOn(); // must a user confirm the e-mail before logging in?

// A readable (Persian) hint for the usual mistakes
function hint(e) {
  const m = String(e && e.message), c = String(e && e.code);
  if (/Cannot find module/.test(m)) return 'پکیج nodemailer نصب نیست: توی «Setup Node.js App» دکمه‌ی «Run NPM Install» را بزن و Restart کن.';
  if (c === 'EAUTH' || /535|authentication/i.test(m)) return 'ورود به ایمیل رد شد: SMTP_USER باید آدرس کامل ایمیل باشد (مثل no-reply@squadroom.ir) و SMTP_PASS رمز همان ایمیل. رمز را در cPanel > Email Accounts دوباره بگذار و بدون فاصله/نقل‌قول اضافه توی .env بنویس.';
  if (/altnames|certificate|self.signed|hostname/i.test(m) || c === 'ESOCKET' && /cert|tls|ssl/i.test(m)) return 'گواهی SSL سرور ایمیل با SMTP_HOST نمی‌خواند (روی هاست اشتراکی رایج است): یا SMTP_HOST را بگذار نام خود سرور هاست (در cPanel بخش Connect Devices نوشته)، یا SMTP_TLS_REJECT_UNAUTHORIZED=false را اضافه کن.';
  if (c === 'ENOTFOUND' || c === 'EDNS') return 'آدرس SMTP_HOST پیدا نشد: اسم هاست را از cPanel > Email Accounts > Connect Devices کپی کن (معمولاً mail.squadroom.ir).';
  if (c === 'ETIMEDOUT' || c === 'ECONNECTION' || c === 'ECONNREFUSED' || c === 'ESOCKET') return 'اتصال به سرور ایمیل برقرار نشد: پورت اشتباه است یا هاست پورت SMTP را برای برنامه‌ی Node بسته. SMTP_PORT=587 (و SMTP_SECURE=false) یا 465 را امتحان کن؛ اگر هیچ‌کدام نشد از پشتیبانی هاست بخواه پورت خروجی SMTP را باز کنند.';
  if (/wrong version number|ssl3_get_record/i.test(m)) return 'نوع اتصال با پورت نمی‌خواند: برای پورت 465 SMTP_SECURE=true و برای 587 SMTP_SECURE=false بگذار.';
  if (/sender|from|relay|550|553|554/i.test(m)) return 'سرور ایمیل فرستنده را نپذیرفت: MAIL_FROM باید با همان آدرس SMTP_USER (یا یک آدرس روی همان دامنه) باشد.';
  return 'علت دقیق در متن خطا آمده؛ همان را برای پشتیبانی هاست یا من بفرست.';
}
const describe = (e) => `${e && e.code ? e.code + ': ' : ''}${e && e.message}${e && e.response ? ' | server said: ' + String(e.response).slice(0, 200) : ''}`;
function remember(e) { state.lastError = { t: Date.now(), message: describe(e), hint: hint(e) }; }

async function sendMail({ to, subject, text, html }) {
  const t = transport();
  if (!t) throw new Error('mail not configured');
  try {
    const r = (await t.sendMail({ from: process.env.MAIL_FROM || process.env.SMTP_USER, to, subject, text, html })) || {};
    state.lastOk = Date.now();
    // what the mail server answered: "accepted" = it took the message; if it never reaches the inbox the problem is delivery (spam / SPF / DKIM / the other provider)
    slog.info(`E-mail handed to the mail server: to=${to} accepted=${JSON.stringify(r.accepted || [])} rejected=${JSON.stringify(r.rejected || [])} response="${String(r.response || '').slice(0, 160)}"`);
    if (r.rejected && r.rejected.length) throw Object.assign(new Error('the mail server rejected the recipient: ' + r.rejected.join(', ')), { code: 'EREJECTED' });
  } catch (e) { remember(e); throw e; }
}

// For the owner's panel
const info = () => {
  transport();
  return {
    configured: configured(), verification_enforced: enforced(), nodemailer_installed: state.installed,
    host: process.env.SMTP_HOST || null, port: Number(process.env.SMTP_PORT) || 465, user: process.env.SMTP_USER || null, from: process.env.MAIL_FROM || process.env.SMTP_USER || null,
    tls_check_off: process.env.SMTP_TLS_REJECT_UNAUTHORIZED === 'false', last_ok: state.lastOk, last_error: state.lastError,
  };
};
async function testSend(to) {
  if (!configured()) throw Object.assign(new Error('ایمیل تنظیم نشده است (SMTP_HOST / SMTP_USER / SMTP_PASS در .env)'), { hint: 'مقدارها را در .env بگذار و برنامه را Restart کن.' });
  try {
    await sendMail({ to, subject: 'ایمیل آزمایشی | SQuaD RooM', text: 'اگر این را می‌بینی، ارسال ایمیل سایت درست کار می‌کند.', html: layout('ایمیل آزمایشی', '<p>اگر این را می‌بینی، ارسال ایمیل سایت درست کار می‌کند.</p>', 'باز کردن سایت', process.env.BASE_URL || 'https://squadroom.ir') });
  } catch (e) { throw Object.assign(new Error(describe(e)), { hint: hint(e) }); }
}

// One simple RTL layout for every message
function layout(title, bodyHtml, buttonText, link) {
  return `<div dir="rtl" style="font-family:Tahoma,Arial,sans-serif;background:#0d0a1a;padding:24px"><div style="max-width:480px;margin:auto;background:#17112b;border-radius:14px;padding:24px;color:#f1eeff;line-height:1.9">
<h2 style="margin:0 0 12px;color:#ff6af5">SQuaD RooM</h2><p style="font-size:16px;margin:0 0 6px"><b>${title}</b></p>${bodyHtml}
${link ? `<p style="text-align:center;margin:22px 0"><a href="${link}" style="background:#a855f7;color:#fff;text-decoration:none;padding:12px 26px;border-radius:10px;display:inline-block">${buttonText}</a></p>
<p style="font-size:12px;color:#9a92c4;margin:0">اگر دکمه کار نکرد این لینک را در مرورگر باز کن:<br><span style="word-break:break-all;direction:ltr;display:block">${link}</span></p>` : ''}</div></div>`;
}
module.exports = { configured, enforced, sendMail, layout, info, testSend, describe, hint };
