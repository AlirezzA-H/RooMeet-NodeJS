// The logged-in area is a single-page app: this file owns everything that must NOT be reloaded when you
// move between pages (the socket connection, presence, notifications and voice chat) plus a tiny router.
const App = { socket: null, me: null, route: null, navigate: null, refreshMe: null };
const Views = {};

document.addEventListener('DOMContentLoaded', async () => {
  try { App.me = await api('/auth/me'); } catch { location.href = '/login'; return; }

  const socket = App.socket = io({ transports: ['websocket'] });
  socket.on('connect_error', (e) => { if (e.message === 'unauthorized') location.href = '/login'; });
  initStats(socket);
  initAfk(socket);
  initToasts(socket);
  initAnnouncements(socket);
  initTicketBadge(socket, App.me);
  initFriends(socket);
  initDm(socket, App.me);
  Push.sync();
  Voice.init(socket, App.me.id);

  // ---- top bar
  const paintMe = () => $('#who').replaceChildren(meChip(App.me));
  App.refreshMe = async () => { try { App.me = await api('/auth/me'); paintMe(); } catch { /* ignore */ } };
  paintMe();
  // Admins and owners get a link to the management page
  if (['admin', 'owner'].includes(App.me.role)) $('#logout').before(el('a', { class: 'btn btn-sm', href: '/admin', title: 'پنل مدیریت', 'aria-label': 'پنل مدیریت' }, '🛡'));
  socket.on('level:up', () => App.refreshMe());
  $('#logout').addEventListener('click', logout);
  const setBarHeight = () => document.documentElement.style.setProperty('--topbar-h', $('.topbar').offsetHeight + 'px');
  setBarHeight();
  window.addEventListener('resize', setBarHeight);

  // ---- voice bar (visible everywhere while you are in voice, except on that voice room's own page)
  const bar = $('#voice-bar');
  $('#vb-mic').append(micIcon());
  $('#vb-mute').addEventListener('click', () => Voice.toggleMute());
  $('#vb-leave').addEventListener('click', () => Voice.leave());
  function paintBar() {
    const s = Voice.state;
    const here = App.route && App.route.name === 'room' && Number(App.route.params[0]) === s.roomId;
    bar.hidden = !s.active || here;
    if (!s.active) return;
    $('#vb-name').textContent = s.roomName || 'روم ' + s.roomId;
    $('#vb-room').setAttribute('href', '/room/' + s.roomId);
    $('#vb-problem').hidden = !s.problem;
    $('#vb-problem').textContent = s.problem || '';
    $('#vb-mute').textContent = s.muted ? 'آن‌میوت' : 'میوت';
    $('#vb-mic').className = 'mic ' + (s.muted ? 'mic--muted' : 'mic--idle');
    setBarHeight();
  }
  Voice.on('change', paintBar);

  // ---- router
  const view = $('#view');
  const ROUTES = [
    [/^\/app\/?$/, 'lobby'],
    [/^\/room\/(\d+)\/?$/, 'room'],
    [/^\/dashboard\/?$/, 'dashboard'],
    [/^\/u\/([^/]+)\/?$/, 'profile'],
    [/^\/admin\/?$/, 'admin'],
    [/^\/settings\/?$/, 'settings'],
    [/^\/tickets\/?$/, 'tickets'],
    [/^\/tickets\/(\d+)\/?$/, 'ticket'],
    [/^\/messages\/?$/, 'messages'],
    [/^\/messages\/([^/]+)\/?$/, 'messages'],
  ];
  const match = (path) => {
    for (const [re, name] of ROUTES) { const m = path.match(re); if (m) return { name, params: m.slice(1).map(decodeURIComponent) }; }
    return null;
  };

  // Every view gets a context; everything it registers through it is undone when the user leaves the page.
  function makeCtx(params) {
    const undo = [];
    const ctx = {
      root: view, params, socket, me: App.me, alive: true, navigate: (p, o) => App.navigate(p, o),
      on(ev, fn) { socket.on(ev, fn); undo.push(() => socket.off(ev, fn)); },
      domOn(target, ev, fn, opts) { target.addEventListener(ev, fn, opts); undo.push(() => target.removeEventListener(ev, fn, opts)); },
      cleanup(fn) { undo.push(fn); },
    };
    ctx.destroy = () => { ctx.alive = false; for (const f of undo.reverse()) { try { f(); } catch (e) { console.error(e); } } };
    return ctx;
  }

  let current = null, token = 0;
  async function render() {
    const my = ++token;
    if (current) { current.destroy(); current = null; }
    const m = match(location.pathname);
    if (!m) { history.replaceState({}, '', '/app'); return render(); }
    view.replaceChildren();
    window.scrollTo(0, 0);
    App.route = m;
    paintBar();
    const ctx = makeCtx(m.params);
    current = ctx;
    try { await Views[m.name](ctx); }
    catch (e) { console.error(e); if (my === token) toast('خطا در بارگذاری صفحه', 'error'); }
    // opened from a push notification about a room invitation: /app?invite=<room id>[&code=<invite code>]
    const q = new URLSearchParams(location.search);
    if (q.has('invite')) {
      const id = Number(q.get('invite')), code = q.get('code');
      history.replaceState({}, '', location.pathname);
      if (id && my === token) Friends.handleInvite({ room_id: id, code: code || null });
    }
  }

  App.navigate = (path, { replace = false } = {}) => {
    if (path === location.pathname + location.search) return;
    history[replace ? 'replaceState' : 'pushState']({}, '', path);
    render();
  };
  window.addEventListener('popstate', render);
  document.addEventListener('click', (e) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = e.target.closest && e.target.closest('a[href]');
    if (!a || a.target || a.hasAttribute('download')) return;
    const u = new URL(a.href, location.href);
    if (u.origin !== location.origin || !match(u.pathname)) return;
    e.preventDefault();
    App.navigate(u.pathname + u.search);
  });

  render();
});
