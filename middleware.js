const db = require('./db');
const { atLeast } = require('./lib/roles');
const mailer = require('./lib/mailer');
// E-mail verification is enforced only while e-mail sending is configured (otherwise nobody could ever verify)
const unverified = (u) => !!u && !u.email_verified && mailer.enforced();

// Every state-changing API call must carry this custom header. Browsers cannot send it
// cross-site without a CORS preflight (which we never allow), so this blocks CSRF.
function csrfGuard(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  if (req.get('x-requested-with') !== 'fetch') return res.status(403).json({ error: 'درخواست نامعتبر' });
  next();
}

// The account is looked up on every request, so a block or a role change takes effect immediately.
function loadUser(req) {
  if (!req.session.userId) return null;
  return db.prepare('SELECT id, username, role, blocked, email_verified FROM users WHERE id=?').get(req.session.userId) || null;
}
function requireAuth(req, res, next) {
  const u = loadUser(req);
  if (!u || u.blocked || unverified(u)) {
    if (unverified(u)) return req.session.destroy(() => res.status(401).json({ error: 'ایمیلت هنوز تایید نشده است' }));
    if (u && u.blocked) return req.session.destroy(() => res.status(401).json({ error: 'حساب شما مسدود شده است' }));
    return res.status(401).json({ error: 'ابتدا وارد شوید' });
  }
  req.user = u;
  next();
}
function requireAuthPage(req, res, next) {
  const u = loadUser(req);
  if (!u || u.blocked || unverified(u)) return req.session.destroy(() => res.redirect('/login'));
  req.user = u;
  next();
}
// requireRole('admin') lets admin and owner through (use after requireAuth)
const requireRole = (min) => (req, res, next) => {
  if (!req.user || !atLeast(req.user.role, min)) return res.status(403).json({ error: 'دسترسی نداری' });
  next();
};
module.exports = { csrfGuard, requireAuth, requireAuthPage, requireRole };
