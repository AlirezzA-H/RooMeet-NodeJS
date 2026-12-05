const $ = (s, r = document) => r.querySelector(s);

async function api(path, method = 'GET', body) {
  const res = await fetch('/api' + path, {
    method,
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let data = {};
  try { data = await res.json(); } catch { /* empty body */ }
  if (!res.ok) throw Object.assign(new Error(data.error || 'خطای ناشناخته'), { status: res.status, data });
  return data;
}

// Safe DOM builder: text always goes through createTextNode, never innerHTML.
function el(tag, attrs = {}, children = []) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v === true ? '' : v);
  }
  for (const c of [].concat(children)) {
    if (c === null || c === undefined || c === false) continue;
    n.append(c.nodeType ? c : document.createTextNode(String(c)));
  }
  return n;
}

const fmtNum = (n) => Number(n).toLocaleString('fa-IR');

function pips(count, max) {
  const wrap = el('span', { class: 'pips', 'aria-hidden': 'true' });
  for (let i = 0; i < max; i++) wrap.append(el('i', { class: i < count ? 'on' : 'free' }));
  return wrap;
}

// Microphone icon (colour comes from .mic--idle / --speak / --muted classes)
function micIcon() {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('width', '17'); svg.setAttribute('height', '17'); svg.setAttribute('aria-hidden', 'true');
  const add = (attrs) => { const p = document.createElementNS(NS, 'path'); for (const [k, v] of Object.entries(attrs)) p.setAttribute(k, v); svg.append(p); };
  add({ d: 'M12 14c1.66 0 3-1.34 3-3V5c0-1.66-1.34-3-3-3S9 3.34 9 5v6c0 1.66 1.34 3 3 3zm5.3-3c0 3-2.54 5.1-5.3 5.1S6.7 14 6.7 11H5c0 3.41 2.72 6.23 6 6.72V21h2v-3.28c3.28-.48 6-3.3 6-6.72h-1.7z', fill: 'currentColor' });
  add({ d: 'M4 4l16 16', class: 'slash', stroke: '#110d22', 'stroke-width': '5', 'stroke-linecap': 'round' });
  add({ d: 'M4 4l16 16', class: 'slash', stroke: 'currentColor', 'stroke-width': '2.4', 'stroke-linecap': 'round' });
  return svg;
}

async function logout() {
  try { if (typeof Push !== 'undefined') await Push.disable(); } catch { /* ignore */ } // this device must not keep getting the old account's notifications
  try { await api('/auth/logout', 'POST'); } catch { /* ignore */ }
  location.href = '/';
}

// Shows the number of connected users in every [data-online] element
async function initStats(socket) {
  const set = (n) => document.querySelectorAll('[data-online]').forEach((e) => { e.textContent = fmtNum(n); });
  try { set((await api('/stats')).online); } catch { /* ignore */ }
  if (socket) socket.on('stats', (d) => set(d.online));
}

// AFK: manual button (#afk-btn) + automatic idle detection.
// Auto-AFK when the tab stays hidden for 1 minute or there is no activity for 5 minutes.
// If the user has several tabs open, they only count as AFK when ALL tabs are idle.
function initAfk(socket) {
  const HIDDEN_MS = 60 * 1000, IDLE_MS = 5 * 60 * 1000;
  let idle = false, lastActive = Date.now(), hiddenSince = document.hidden ? Date.now() : null;
  const setIdle = (v) => { if (v === idle) return; idle = v; Presence.idle = v; socket.emit('idle:set', v); };
  const active = () => { lastActive = Date.now(); if (idle) setIdle(false); };
  for (const ev of ['pointerdown', 'keydown', 'touchstart', 'wheel', 'mousemove']) window.addEventListener(ev, active, { passive: true });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) hiddenSince = Date.now();
    else { hiddenSince = null; active(); }
  });
  setInterval(() => {
    const now = Date.now();
    const away = document.hidden ? now - (hiddenSince || now) >= HIDDEN_MS : now - lastActive >= IDLE_MS;
    if (away) setIdle(true);
  }, 5000);
  socket.on('connect', () => { idle = false; Presence.idle = false; }); // a fresh connection starts as active on the server
  socket.on('afk:state', (v) => { Presence.afk = !!v; });

  const b = $('#afk-btn');
  if (!b) return;
  let afk = false;
  const paint = () => {
    b.setAttribute('aria-pressed', String(afk));
    b.textContent = afk ? '☀️' : '💤';
    b.title = afk ? 'برگشتم (AFK را خاموش کن)' : 'وضعیت AFK برای همه‌ی اعضای رومت نمایش داده می‌شود';
    b.setAttribute('aria-label', afk ? 'برگشتم، خاموش کردن AFK' : 'وضعیت AFK');
    b.classList.toggle('on', afk);
  };
  socket.on('afk:state', (v) => { afk = !!v; paint(); });
  b.addEventListener('click', () => socket.emit('afk:set', !afk));
  paint();
}

// Lite mode (no blur / animations, saved in localStorage) and a "bg" class while the tab is hidden.
(function initLite() {
  const root = document.documentElement;
  try { if (localStorage.getItem('lite') === '1') root.classList.add('lite'); } catch { /* ignore */ }
  root.classList.toggle('bg', document.hidden);
  document.addEventListener('visibilitychange', () => root.classList.toggle('bg', document.hidden));
  const b = $('#lite-btn');
  if (!b) return;
  const paint = () => {
    const on = root.classList.contains('lite');
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', String(on));
  };
  paint();
  b.addEventListener('click', () => {
    root.classList.toggle('lite');
    try { localStorage.setItem('lite', root.classList.contains('lite') ? '1' : '0'); } catch { /* ignore */ }
    paint();
  });
})();

// ---------- Profile helpers: avatar, level badge, rank badge, chat bubble, toast ----------
const RANKS = { any: 'بدون رنک', bronze: 'برنز', silver: 'نقره', gold: 'طلا', platinum: 'پلاتینیوم', diamond: 'الماس', master: 'مستر' };

function hue(name) { let h = 0; for (const c of String(name)) h = (h * 31 + c.charCodeAt(0)) % 360; return h; }

// u = { id, username, av }. Uploaded picture if there is one, otherwise a coloured initial.
function avatarEl(u, size = 32) {
  const wrap = el('span', { class: 'avatar', style: `--s:${size}px;--h:${hue(u.username)}` });
  const initial = () => wrap.replaceChildren(document.createTextNode(String(u.username || '?')[0].toUpperCase()));
  if (u.av) {
    const img = el('img', { src: `/avatar/${u.id}?v=${u.av}`, alt: '', loading: 'lazy', width: size, height: size });
    img.addEventListener('error', initial);
    wrap.append(img);
  } else initial();
  return wrap;
}

function levelBadge(level, small = false) {
  const tier = level < 5 ? 1 : level < 10 ? 2 : level < 20 ? 3 : 4;
  return el('span', { class: `lvl lvl--${tier}${small ? ' lvl--sm' : ''}`, title: 'لول ' + fmtNum(level) }, 'Lv ' + fmtNum(level));
}

// Rank = reputation (likes from other players). Returns null when there is no rank yet.
function rankBadge(rank, title = 'رنک') {
  return rank && rank !== 'any' && RANKS[rank] ? el('span', { class: 'rank rank--' + rank, title }, RANKS[rank]) : null;
}

function thumbIcon(size = 16) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('width', String(size)); svg.setAttribute('height', String(size)); svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(NS, 'path');
  p.setAttribute('d', 'M1 21h4V9H1v12zm22-11c0-1.1-.9-2-2-2h-6.31l.95-4.57.03-.32c0-.41-.17-.79-.44-1.06L14.17 1 7.59 7.59C7.22 7.95 7 8.45 7 9v10c0 1.1.9 2 2 2h9c.83 0 1.54-.5 1.84-1.22l3.02-7.05c.09-.23.14-.47.14-.73v-2z');
  p.setAttribute('fill', 'currentColor');
  svg.append(p);
  return svg;
}

// opts.onReport(m): shows a small ⚑ button on other people's messages; opts.onPin(m): shows 📌 (room owner)
const REACTION_EMOJIS = ['👍', '❤️', '😂', '😮', '😢', '🔥'];

// One floating emoji picker at a time. onPick(emoji) is called when one is chosen.
let _picker = null;
function closePicker() { if (_picker) { _picker.remove(); _picker = null; document.removeEventListener('pointerdown', _pickerOutside, true); document.removeEventListener('keydown', _pickerKey, true); } }
function _pickerOutside(e) { if (_picker && !_picker.contains(e.target)) closePicker(); }
function _pickerKey(e) { if (e.key === 'Escape') closePicker(); }
function openPicker(anchor, onPick) {
  const same = _picker && _picker._anchor === anchor;
  closePicker();
  if (same) return;
  _picker = el('div', { class: 'rx-picker', role: 'menu', 'aria-label': 'ری‌اکشن' }, REACTION_EMOJIS.map((e) => el('button', { type: 'button', role: 'menuitem', 'aria-label': e, onclick: () => { closePicker(); onPick(e); } }, e)));
  _picker._anchor = anchor;
  document.body.append(_picker);
  const r = anchor.getBoundingClientRect(), w = _picker.offsetWidth, h = _picker.offsetHeight;
  const left = Math.max(8, Math.min(innerWidth - w - 8, r.left + r.width / 2 - w / 2));
  const top = r.top - h - 6 >= 8 ? r.top - h - 6 : Math.min(innerHeight - h - 8, r.bottom + 6);
  _picker.style.left = left + 'px'; _picker.style.top = top + 'px';
  setTimeout(() => { document.addEventListener('pointerdown', _pickerOutside, true); document.addEventListener('keydown', _pickerKey, true); }, 0);
}

// opts: onReport(m), onPin(m), onReply(m), onReact(m, emoji), compact (no avatar/name line: used in direct messages)
function chatBubble(m, meId, opts = {}) {
  const time = new Date(m.created_at * 1000).toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' });
  const rxBox = el('div', { class: 'rx', hidden: '' });
  const bubble = el('div', { class: 'bubble' + (m.user_id === meId ? ' mine' : '') + (opts.compact ? ' compact' : ''), 'data-mid': m.id });
  const acts = [
    opts.onReply ? el('button', { class: 'msg-act', type: 'button', title: 'پاسخ دادن', 'aria-label': 'پاسخ دادن به این پیام', onclick: () => opts.onReply(m) }, '↩') : null,
    opts.onReact ? el('button', { class: 'msg-act', type: 'button', title: 'ری‌اکشن', 'aria-label': 'ری‌اکشن به این پیام', onclick: (e) => openPicker(e.currentTarget, (emoji) => opts.onReact(m, emoji)) }, '☺') : null,
    opts.onPin ? el('button', { class: 'msg-act', type: 'button', title: 'پین کردن پیام', 'aria-label': 'پین کردن پیام', onclick: () => opts.onPin(m) }, '📌') : null,
    opts.onReport && m.user_id !== meId ? el('button', { class: 'msg-act', type: 'button', title: 'گزارش این پیام', 'aria-label': 'گزارش این پیام', onclick: () => opts.onReport(m) }, '⚑') : null,
  ];
  bubble.append(
    el('div', { class: 'by' }, [
      opts.compact ? el('span', {}) : el('span', { class: 'by-who' }, [avatarEl({ id: m.user_id, username: m.username, av: m.av }, 22), el('a', { class: 'ulink', href: '/u/' + encodeURIComponent(m.username) }, m.username), levelBadge(m.level || 1, true)]),
      el('span', { class: 'by-end' }, [...acts, el('time', {}, time)]),
    ]),
  );
  if (m.reply) {
    bubble.append(el('button', { class: 'reply-quote', type: 'button', title: 'رفتن به پیام اصلی', onclick: () => {
      const t = m.reply.id && bubble.parentElement && bubble.parentElement.querySelector(`[data-mid="${Number(m.reply.id)}"]`);
      if (t) { t.scrollIntoView({ block: 'center', behavior: 'smooth' }); t.classList.remove('flash'); void t.offsetWidth; t.classList.add('flash'); }
    } }, [el('b', {}, m.reply.username || ''), el('span', {}, m.reply.body || '')]));
  }
  bubble.append(el('div', { class: 'msg-body' }, m.body), rxBox);
  // reactions: { '👍': [userId, ...] }
  bubble._paintReactions = (map) => {
    const chips = Object.entries(map || {}).filter(([, users]) => users.length).map(([emoji, users]) => {
      const mine = users.includes(meId);
      return el('button', { class: 'rx-chip' + (mine ? ' mine' : ''), type: 'button', 'aria-pressed': String(mine), 'aria-label': `${emoji} ${users.length}`, onclick: () => opts.onReact && opts.onReact(m, emoji) }, [el('span', {}, emoji), el('b', {}, fmtNum(users.length))]);
    });
    rxBox.replaceChildren(...chips);
    rxBox.hidden = !chips.length;
  };
  bubble._paintReactions(m.reactions);
  return bubble;
}
// a `reaction:update` arrived: repaint that message inside `container`
function updateReactions(container, messageId, map) {
  const b = container && container.querySelector(`[data-mid="${Number(messageId)}"]`);
  if (b && b._paintReactions) b._paintReactions(map);
}

// "X is typing…": typingSender(socket, () => payload) returns a function to call on every keystroke (sends at most every 2.5 s);
// typingBox(form, myName) puts the indicator line above a message form: .add(name) when 'typing' arrives, .remove(name) when their message arrives.
function typingSender(socket, getPayload) {
  let last = 0;
  return (e) => {
    if (e && e.target && !e.target.value) return;
    if (!Prefs.get('x.typing')) return; // I chose not to show that I am typing
    const now = Date.now();
    if (now - last < 2500) return;
    last = now;
    socket.emit('typing', getPayload());
  };
}
function typingBox(form, myName) {
  const box = el('div', { class: 'typing', 'aria-live': 'polite' });
  form.before(box);
  const timers = new Map();
  const paint = () => {
    const names = [...timers.keys()];
    box.classList.toggle('on', names.length > 0);
    if (!names.length) { box.replaceChildren(); return; }
    const text = names.length === 1 ? `${names[0]} در حال نوشتن` : names.length === 2 ? `${names[0]} و ${names[1]} در حال نوشتن` : 'چند نفر در حال نوشتن';
    box.replaceChildren(el('span', { class: 'typing-dots', 'aria-hidden': 'true' }, [el('i'), el('i'), el('i')]), el('span', {}, text + '…'));
  };
  return {
    add(name) { if (name === myName) return; clearTimeout(timers.get(name)); timers.set(name, setTimeout(() => { timers.delete(name); paint(); }, 4500)); paint(); },
    remove(name) { if (timers.has(name)) { clearTimeout(timers.get(name)); timers.delete(name); paint(); } },
    clear() { for (const t of timers.values()) clearTimeout(t); timers.clear(); paint(); },
  };
}

// "Replying to …" strip above a message box. Use: const rb = replyBar(form); rb.set(m); rb.get() -> id or null; rb.clear()
function replyBar(form) {
  let cur = null;
  const bar = el('div', { class: 'reply-bar', hidden: '' });
  form.before(bar);
  const api = {
    set(m) {
      cur = m;
      bar.replaceChildren(el('span', { class: 'reply-ico' }, '↩'), el('div', { class: 'reply-txt' }, [el('b', {}, 'پاسخ به ' + m.username), el('span', {}, m.body.length > 90 ? m.body.slice(0, 90) + '…' : m.body)]),
        el('button', { class: 'btn btn-sm', type: 'button', 'aria-label': 'لغو پاسخ', onclick: () => api.clear() }, '✕'));
      bar.hidden = false;
      const input = form.querySelector('input, textarea'); if (input) input.focus();
    },
    get: () => (cur ? cur.id : null),
    clear() { cur = null; bar.hidden = true; bar.replaceChildren(); },
  };
  return api;
}

// Report dialog: { type: 'room' | 'global' | 'profile', message_id, username (the reported person), preview (message text) }
const REPORT_REASONS = { abuse: 'توهین و فحاشی', spam: 'اسپم و تبلیغ', harass: 'آزار و مزاحمت', inappropriate: 'محتوای نامناسب', cheat: 'تقلب یا کلاهبرداری', other: 'سایر' };
function openReport({ type, message_id, username, preview }) {
  const sel = el('select', { 'aria-label': 'دلیل گزارش' }, [el('option', { value: '' }, 'دلیل گزارش را انتخاب کن…'), ...Object.entries(REPORT_REASONS).map(([k, v]) => el('option', { value: k }, v))]);
  const details = el('textarea', { maxlength: '300', rows: '3', placeholder: 'توضیح بیشتر (اختیاری؛ برای «سایر» لازم است)', 'aria-label': 'توضیح' });
  const msg = el('p', { class: 'msg error', role: 'alert' });
  const dlg = el('dialog', { class: 'ui-dialog' });
  const send = el('button', { class: 'btn btn-primary', type: 'submit' }, 'ارسال گزارش');
  const form = el('form', { novalidate: true }, [
    el('h2', {}, type === 'profile' ? 'گزارش پروفایل' : 'گزارش پیام'),
    el('p', { class: 'ui-text' }, `گزارش درباره‌ی «${username || ''}». فقط مدیران سایت آن را می‌بینند.`),
    preview ? el('blockquote', { class: 'report-quote' }, preview) : null,
    el('div', { class: 'field' }, [sel]), el('div', { class: 'field' }, [details]), msg,
    el('div', { class: 'dialog-actions' }, [el('button', { class: 'btn', type: 'button', onclick: () => dlg.close() }, 'انصراف'), send]),
  ]);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    msg.textContent = '';
    if (!sel.value) { msg.textContent = 'دلیل گزارش را انتخاب کن'; return; }
    send.disabled = true;
    try { await api('/reports', 'POST', { type, message_id, username, reason: sel.value, details: details.value }); dlg.close(); toast('گزارش ثبت شد. ممنون! مدیران بررسی می‌کنند.', 'success'); }
    catch (err) { msg.textContent = err.message; send.disabled = false; }
  });
  dlg.addEventListener('close', () => dlg.remove());
  dlg.append(form);
  document.body.append(dlg);
  dlg.showModal();
}

// Little profile chip in the top bar (links to the dashboard)
function meChip(me) {
  return el('a', { class: 'me-chip', href: '/dashboard', title: 'داشبورد من' }, [avatarEl(me, 26), el('span', {}, me.username), levelBadge(me.level, true)]);
}

// In-page replacements for confirm() / prompt(). The browser's own dialogs FREEZE the whole page while they are open:
// relayed voice (WebSocket) stops being decoded and played, and the socket cannot answer pings. These do not block anything.
//   await uiConfirm('text')                      -> true / false
//   await uiPrompt('text', 'default', { type })  -> string, or null when cancelled
function uiDialog(text, { input = null, type = 'text', ok = 'تأیید', cancel = 'انصراف' } = {}) {
  return new Promise((resolve) => {
    const field = input === null ? null : el('input', { type, value: input, maxlength: '200', autocomplete: 'off' });
    const dlg = el('dialog', { class: 'ui-dialog' }, [
      el('form', { method: 'dialog' }, [
        el('p', { class: 'ui-text' }, text),
        field ? el('div', { class: 'field' }, [field]) : null,
        el('div', { class: 'dialog-actions' }, [
          el('button', { class: 'btn', type: 'button', onclick: () => dlg.close() }, cancel),
          el('button', { class: 'btn btn-primary', type: 'submit' }, ok),
        ]),
      ]),
    ]);
    let result = null;
    dlg.querySelector('form').addEventListener('submit', () => { result = field ? field.value : true; });
    dlg.addEventListener('close', () => { dlg.remove(); resolve(result); });
    document.body.append(dlg);
    dlg.showModal();
    if (field) { field.focus(); field.select(); }
  });
}
const uiConfirm = async (text, opts) => (await uiDialog(text, opts)) === true;
const uiPrompt = (text, def = '', opts) => uiDialog(text, { ...opts, input: def });

// Announcements from the owner (update notes ...): a dialog in the middle of the screen, once per person. Several are shown one after another.
const _annSeen = new Set();
let _annChain = Promise.resolve();
function showAnnouncement(a) {
  if (!a || _annSeen.has(a.id)) return;
  _annSeen.add(a.id);
  _annChain = _annChain.then(() => new Promise((resolve) => {
    api(`/announcements/${a.id}/seen`, 'POST').catch(() => {}); // marked as seen the moment it appears, so it never shows twice
    const dlg = el('dialog', { class: 'ui-dialog ann-dialog', 'aria-label': a.title }, [
      el('div', { class: 'ann-badge' }, '📢 اطلاعیه'),
      el('h2', { class: 'ann-title' }, a.title),
      el('div', { class: 'ann-body' }, a.body),
      el('div', { class: 'dialog-actions' }, [el('button', { class: 'btn btn-primary', type: 'button', onclick: () => dlg.close() }, 'متوجه شدم')]),
    ]);
    dlg.addEventListener('close', () => { dlg.remove(); resolve(); });
    document.body.append(dlg);
    dlg.showModal();
  })).catch(() => {});
}
async function initAnnouncements(socket) {
  socket.on('announcement', showAnnouncement);
  try { const { items } = await api('/announcements/unseen'); items.forEach(showAnnouncement); } catch { /* ignore */ }
}

// Notifications: bottom-right, stay 5 seconds, then fade out. Click to dismiss.
// type: 'info' | 'success' | 'error'. The same text shown again just restarts its timer (no pile-up when spamming).
const _toasts = new Map();
function toast(text, type = 'info', onClick) {
  let box = document.getElementById('toasts');
  if (!box) { box = el('div', { id: 'toasts', class: 'toasts' }); document.body.append(box); }
  const key = type + '|' + text;
  let t = _toasts.get(key);
  if (!t) {
    const node = el('div', { class: 'toast toast--' + type, role: type === 'error' ? 'alert' : 'status' }, text);
    t = { node, timers: [] };
    t.close = () => { t.timers.forEach(clearTimeout); node.remove(); _toasts.delete(key); };
    node._close = t.close;
    node.addEventListener('click', () => { t.close(); if (onClick) onClick(); });
    _toasts.set(key, t);
    box.append(node);
    while (box.childElementCount > 4) box.firstElementChild._close(); // never more than 4 at once
  }
  t.timers.forEach(clearTimeout);
  t.node.classList.remove('leaving');
  t.timers = [setTimeout(() => t.node.classList.add('leaving'), 4600), setTimeout(t.close, 5000)];
}
// XP notifications: shown only while the user is really here - not AFK (manual or automatic) and the tab/window is visible.
const XP_TEXT = { chat: 'برای چت کردن', voice: 'برای حضور در ویس', daily: 'پاداش ورود روزانه' };
const Presence = { afk: false, idle: false, away() { return this.afk || this.idle || document.hidden; } };
function initToasts(socket) {
  socket.on('toast', (d) => { if (Prefs.get('n.system')) toast(d.text, 'success'); });
  socket.on('xp', (d) => {
    if (!Prefs.get('x.master') || Prefs.get('x.' + d.reason) === false) return;
    if (Presence.away() && !Prefs.get('x.always')) return;
    toast(`+${fmtNum(d.amount)} امتیاز تجربه ${XP_TEXT[d.reason] || ''}`.trim(), 'success');
  });
  socket.on('level:up', (d) => Prefs.get('x.level') && toast(`تبریک! به لول ${fmtNum(d.level)} رسیدی`, 'success'));
  socket.on('chat:error', (d) => toast(d.error, 'error'));
  initNotify(socket);
}

// Room notifications (new message / someone joined) for rooms you are NOT looking at. A bell button (#notif-btn) turns them on/off.
// In the page: a toast (click = open the room). Tab hidden: a system notification too, if the browser allowed it.
function initNotify(socket) {
  const b = $('#notif-btn');
  const paint = () => { if (b) { const on = Prefs.get('n.master'); b.textContent = on ? '🔔' : '🔕'; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); } };
  paint();
  if (b) b.addEventListener('click', () => {
    const on = !Prefs.get('n.master');
    Prefs.set('n.master', on);
    paint();
    if (on) askSystemNotify();
    toast(on ? 'نوتیفیکیشن روم‌ها روشن شد' : 'نوتیفیکیشن روم‌ها خاموش شد');
  });
  const open = (id) => { try { App.navigate('/room/' + id); } catch { location.href = '/room/' + id; } };
  socket.on('notify', (d) => {
    if (!Prefs.get('n.master') || !Prefs.get('n.' + d.kind)) return;
    showRoomNotice(d, () => open(d.roomId));
  });
}
function askSystemNotify() { if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission().catch(() => {}); }
let _beepCtx = null;
function beep() {
  try {
    _beepCtx = _beepCtx || new (window.AudioContext || window.webkitAudioContext)();
    const o = _beepCtx.createOscillator(), g = _beepCtx.createGain();
    o.type = 'sine'; o.frequency.value = 880; g.gain.setValueAtTime(.0001, _beepCtx.currentTime);
    g.gain.exponentialRampToValueAtTime(.12, _beepCtx.currentTime + .02); g.gain.exponentialRampToValueAtTime(.0001, _beepCtx.currentTime + .25);
    o.connect(g); g.connect(_beepCtx.destination); o.start(); o.stop(_beepCtx.currentTime + .26);
  } catch { /* ignore */ }
}
function showRoomNotice(d, onClick) {
  const text = d.kind === 'join' ? `${d.from} وارد روم «${d.roomName}» شد` : d.kind === 'leave' ? `${d.from} از روم «${d.roomName}» خارج شد` : `${d.from} در «${d.roomName}»: ${d.body}`;
  toast(text, 'info', onClick);
  if (Prefs.get('n.sound')) beep();
  if (document.hidden && Prefs.get('n.system') && 'Notification' in window && Notification.permission === 'granted') {
    try {
      const body = d.kind === 'join' ? `${d.from} وارد روم شد` : d.kind === 'leave' ? `${d.from} از روم خارج شد` : `${d.from}: ${d.body}`;
      const n = new Notification(d.roomName, { body, tag: 'room-' + d.roomId, icon: '/apple-touch-icon.png' });
      n.onclick = () => { window.focus(); onClick(); n.close(); };
    } catch { /* ignore */ }
  }
}
