// Personal settings of this device (saved in localStorage): theme + which notifications to show.
// Loaded in <head> of every page so the theme is applied before the first paint (no flash).
const THEMES = [
  { id: 'violet', name: 'بنفش و مشکی (پیش‌فرض)', a: '#d62bd0', b: '#7c4dff', bg: '#07060d' },
  { id: 'green', name: 'سبز و مشکی', a: '#16c466', b: '#b6ff5c', bg: '#050906' },
  { id: 'blue', name: 'آبی و مشکی', a: '#2563eb', b: '#38e1ff', bg: '#05070d' },
  { id: 'red', name: 'قرمز و مشکی', a: '#e11d48', b: '#ffb347', bg: '#0d0506' },
  { id: 'orange', name: 'نارنجی و مشکی', a: '#f97316', b: '#ffd23d', bg: '#0d0804' },
  { id: 'mono', name: 'خاکستری و مشکی', a: '#8d95ab', b: '#ffffff', bg: '#060607' },
];
const Prefs = (() => {
  const DEFAULTS = {
    theme: 'violet',
    'n.master': true, 'n.dm': true, 'n.reply': true, 'n.message': true, 'n.join': true, 'n.leave': true, 'n.system': true, 'n.sound': false, 'x.typing': true,
    'x.master': true, 'x.chat': true, 'x.voice': true, 'x.daily': true, 'x.level': true, 'x.always': false,
  };
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem('prefs') || '{}') || {}; } catch { saved = {}; }
  try { if (!('n.master' in saved) && localStorage.getItem('notif') === '0') saved['n.master'] = false; } catch { /* ignore */ }
  const applyTheme = () => {
    const t = THEMES.some((x) => x.id === Prefs.get('theme')) ? Prefs.get('theme') : 'violet';
    if (t === 'violet') document.documentElement.removeAttribute('data-theme'); else document.documentElement.setAttribute('data-theme', t);
  };
  const Prefs = {
    get(k) { return k in saved ? saved[k] : DEFAULTS[k]; },
    set(k, v) { saved[k] = v; try { localStorage.setItem('prefs', JSON.stringify(saved)); } catch { /* ignore */ } if (k === 'theme') applyTheme(); },
    reset() { saved = {}; try { localStorage.removeItem('prefs'); localStorage.removeItem('notif'); } catch { /* ignore */ } applyTheme(); },
  };
  applyTheme();
  return Prefs;
})();
