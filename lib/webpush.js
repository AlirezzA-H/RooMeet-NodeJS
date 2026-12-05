// Web Push (RFC 8030 + VAPID RFC 8292 + message encryption RFC 8291 "aes128gcm"), written with Node's own crypto:
// no extra npm package to install. Keys are created once and kept in .vapid_keys.json (or set VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY).
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const db = require('../db');
const { serverLog: slog } = require('./logger');

const b64u = (b) => Buffer.from(b).toString('base64url');
const unb64u = (s) => Buffer.from(String(s), 'base64url');

let keys = null; // { publicKey: Buffer(65), privateKey: KeyObject }

function loadKeys() {
  if (keys) return keys;
  let pub = process.env.VAPID_PUBLIC_KEY, priv = process.env.VAPID_PRIVATE_KEY;
  const file = path.join(__dirname, '..', '.vapid_keys.json');
  if (!pub || !priv) {
    try { ({ publicKey: pub, privateKey: priv } = JSON.parse(fs.readFileSync(file, 'utf8'))); } catch { /* none yet */ }
  }
  if (!pub || !priv) {
    const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const pj = publicKey.export({ format: 'jwk' }), vj = privateKey.export({ format: 'jwk' });
    pub = b64u(Buffer.concat([Buffer.from([4]), unb64u(pj.x), unb64u(pj.y)]));
    priv = vj.d;
    try { fs.writeFileSync(file, JSON.stringify({ publicKey: pub, privateKey: priv }), { mode: 0o600 }); slog.info('Web Push: created new VAPID keys (.vapid_keys.json). Keep this file: if it is lost, every device must turn push on again.'); }
    catch (e) { slog.warn('Web Push: could not save .vapid_keys.json (' + e.message + '). Keys change on every restart; set VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY in .env instead.'); }
  }
  const raw = unb64u(pub);
  const privateKey = crypto.createPrivateKey({ key: { kty: 'EC', crv: 'P-256', x: b64u(raw.subarray(1, 33)), y: b64u(raw.subarray(33, 65)), d: priv }, format: 'jwk' });
  keys = { publicKey: raw, privateKey };
  return keys;
}
const publicKey = () => b64u(loadKeys().publicKey);

function vapidHeader(endpoint) {
  const k = loadKeys();
  const aud = new URL(endpoint).origin;
  const subject = process.env.VAPID_SUBJECT || 'mailto:' + (process.env.SUPPORT_EMAIL || 'support@squadroom.ir');
  const head = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const body = b64u(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: subject }));
  const sig = crypto.sign('sha256', Buffer.from(head + '.' + body), { key: k.privateKey, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${head}.${body}.${b64u(sig)}, k=${b64u(k.publicKey)}`;
}

// RFC 8291: encrypt `payload` for one subscription. `eph` / `salt` are only passed by the test (known-answer vector).
function encrypt(payload, p256dh, authSecret, eph, salt) {
  const ua = unb64u(p256dh), auth = unb64u(authSecret);
  const ecdh = crypto.createECDH('prime256v1');
  if (eph) ecdh.setPrivateKey(unb64u(eph)); else ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(ua);
  salt = salt ? unb64u(salt) : crypto.randomBytes(16);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', shared, auth, Buffer.concat([Buffer.from('WebPush: info\0'), ua, asPublic]), 32));
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const data = Buffer.concat([cipher.update(Buffer.concat([Buffer.from(payload), Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const rs = Buffer.alloc(4); rs.writeUInt32BE(4096);
  return Buffer.concat([salt, rs, Buffer.from([asPublic.length]), asPublic, data]);
}

const dead = new Set([401, 403, 404, 410]); // the push service says this subscription is gone / not ours
async function sendOne(sub, payload, ttl = 3600) {
  const body = encrypt(JSON.stringify(payload), sub.p256dh, sub.auth);
  const res = await fetch(sub.endpoint, {
    method: 'POST',
    headers: { Authorization: vapidHeader(sub.endpoint), 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: String(ttl), Urgency: 'normal' },
    body,
    signal: AbortSignal.timeout(10000),
  });
  if (dead.has(res.status)) { db.prepare('DELETE FROM push_subs WHERE id=?').run(sub.id); return { ok: false, gone: true, status: res.status }; }
  if (!res.ok) return { ok: false, status: res.status, text: (await res.text().catch(() => '')).slice(0, 200) };
  return { ok: true, status: res.status };
}

let lastWarn = 0;
// Send to every device of a user whose prefs allow `category` ('dm', 'room', 'reply', 'friend', 'ticket'; 'test' always).
async function notifyUser(userId, category, p) {
  const subs = db.prepare('SELECT * FROM push_subs WHERE user_id=?').all(userId);
  if (!subs.length) return { sent: 0, failed: 0 };
  const payload = { title: String(p.title || 'SQuaD RooM').slice(0, 60), body: String(p.body || '').slice(0, 140), url: p.url || '/app', tag: p.tag || category, icon: '/icons/icon-192.png', badge: '/icons/badge.png' };
  let sent = 0, failed = 0;
  await Promise.all(subs.map(async (s) => {
    let prefs = {}; try { prefs = JSON.parse(s.prefs) || {}; } catch { /* default */ }
    if (category !== 'test' && prefs[category] === false) return;
    try {
      const r = await sendOne(s, payload);
      if (r.ok) sent++;
      else { failed++; if (!r.gone && Date.now() - lastWarn > 60000) { lastWarn = Date.now(); slog.warn(`Web Push: the push service answered ${r.status} ${r.text || ''} (${new URL(s.endpoint).host})`); } }
    } catch (e) {
      failed++;
      if (Date.now() - lastWarn > 60000) { lastWarn = Date.now(); slog.warn(`Web Push: could not reach ${new URL(s.endpoint).host}: ${e.cause && e.cause.code || e.message}. Hint: the host may block outgoing HTTPS to this push service.`); }
    }
  }));
  return { sent, failed };
}

module.exports = { publicKey, encrypt, vapidHeader, notifyUser, sendOne, loadKeys };
