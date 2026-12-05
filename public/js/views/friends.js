// Friends: two-people button in the top bar -> drawer from the right. Add by username; requests; list with live status.
// Also exposes Friends.profileButton(username) used by the profile page.
const Friends = (() => {
  let drawer = null, overlay = null, data = { friends: [], incoming: [], outgoing: [] }, timer = null, btn = null, badge = null;
  const STATUS = { online: 'آنلاین', afk: 'AFK', offline: 'آفلاین' };

  const icon = () => {
    const s = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(s, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('width', '18'); svg.setAttribute('height', '18');
    svg.setAttribute('fill', 'none'); svg.setAttribute('stroke', 'currentColor'); svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round'); svg.setAttribute('stroke-linejoin', 'round'); svg.setAttribute('aria-hidden', 'true');
    for (const d of ['M9 11a3.2 3.2 0 1 0 0-6.4 3.2 3.2 0 0 0 0 6.4z', 'M2.5 20c.4-3.6 3-5.6 6.5-5.6s6.1 2 6.5 5.6', 'M16.5 4.9a3 3 0 0 1 0 5.8', 'M18 14.6c2 .5 3.3 2.3 3.5 5.1']) {
      const p = document.createElementNS(s, 'path'); p.setAttribute('d', d); svg.appendChild(p);
    }
    return svg;
  };

  const pending = () => data.incoming.length;
  function paintBadge() {
    if (!badge) return;
    const n = pending();
    badge.textContent = n ? fmtNum(n) : '';
    badge.hidden = !n;
  }

  async function refresh() {
    try { data = await api('/friends'); } catch { return; }
    paintBadge();
    if (drawer) render();
  }

  const person = (p, actions, sub) => el('div', { class: 'fr-row' }, [
    avatarEl({ id: p.id, username: p.username, av: p.av }, 36),
    el('div', { class: 'fr-main' }, [
      el('a', { class: 'ulink', href: '/u/' + encodeURIComponent(p.username), onclick: (e) => { if (e.metaKey || e.ctrlKey) return; e.preventDefault(); close(); App.navigate('/u/' + encodeURIComponent(p.username)); } }, p.username),
      el('div', { class: 'fr-sub' }, sub || [levelBadge(p.level, true)]),
    ]),
    el('div', { class: 'fr-actions' }, actions),
  ]);

  async function act(fn, okMsg) {
    try { await fn(); if (okMsg) toast(okMsg, 'success'); } catch (e) { toast(e.message, 'error'); }
    await refresh();
  }

  function render() {
    const list = drawer.querySelector('#fr-body');
    const parts = [];
    if (data.incoming.length) {
      parts.push(el('h3', {}, `درخواست‌های دریافتی (${fmtNum(data.incoming.length)})`));
      for (const p of data.incoming) parts.push(person(p, [
        el('button', { class: 'btn btn-sm btn-primary', type: 'button', onclick: () => act(() => api('/friends/accept', 'POST', { username: p.username }), `${p.username} دوست تو شد`) }, 'قبول'),
        el('button', { class: 'btn btn-sm', type: 'button', onclick: () => act(() => api('/friends/' + encodeURIComponent(p.username), 'DELETE')) }, 'رد'),
      ]));
    }
    if (data.outgoing.length) {
      parts.push(el('h3', {}, 'درخواست‌های ارسالی'));
      for (const p of data.outgoing) parts.push(person(p, [
        el('button', { class: 'btn btn-sm', type: 'button', onclick: () => act(() => api('/friends/' + encodeURIComponent(p.username), 'DELETE'), 'درخواست لغو شد') }, 'لغو'),
      ], [el('span', { class: 'muted' }, 'در انتظار پذیرش')]));
    }
    const online = data.friends.filter((f) => f.status !== 'offline').length;
    parts.push(el('h3', {}, `دوستان (${fmtNum(data.friends.length)}) · ${fmtNum(online)} آنلاین`));
    if (!data.friends.length) parts.push(el('p', { class: 'muted' }, 'هنوز دوستی نداری. بالا نام کاربری را بنویس و درخواست بفرست، یا از صفحه‌ی پروفایل افراد اضافه‌شان کن.'));
    for (const p of data.friends) parts.push(person(p, [
      el('button', { class: 'btn btn-sm', type: 'button', title: 'دعوت به روم', 'aria-label': `دعوت ${p.username} به روم`, onclick: (e) => invite(p, e.currentTarget) }, '🎮'),
      el('button', { class: 'btn btn-sm', type: 'button', title: 'پیام شخصی', 'aria-label': 'پیام شخصی به ' + p.username, onclick: () => { close(); App.navigate('/messages/' + encodeURIComponent(p.username)); } }, '✉'),
      el('button', { class: 'btn btn-sm btn-danger', type: 'button', title: 'حذف از دوستان', onclick: async () => {
        if (!(await uiConfirm(`${p.username} از لیست دوستانت حذف شود؟`))) return;
        act(() => api('/friends/' + encodeURIComponent(p.username), 'DELETE'), 'حذف شد');
      } }, 'حذف'),
    ], [el('i', { class: 'dot ' + p.status }), el('span', {}, STATUS[p.status] || ''), levelBadge(p.level, true)]));
    list.replaceChildren(...parts);
  }

  // ---- invite a friend to a room: the room I am looking at, or (from another page) one of my rooms
  function pickRoom(rooms) {
    return new Promise((resolve) => {
      let picked = null;
      const dlg = el('dialog', { class: 'ui-dialog' }, [
        el('p', { class: 'ui-text' }, 'به کدام روم دعوت کنی؟'),
        el('div', { class: 'pick-list' }, rooms.map((r) => el('button', { class: 'btn', type: 'button', onclick: () => { picked = r.id; dlg.close(); } }, r.name))),
        el('div', { class: 'dialog-actions' }, [el('button', { class: 'btn', type: 'button', onclick: () => dlg.close() }, 'انصراف')]),
      ]);
      dlg.addEventListener('close', () => { dlg.remove(); resolve(picked); });
      document.body.append(dlg); dlg.showModal();
    });
  }
  async function chooseRoom() {
    if (App.route && App.route.name === 'room') return Number(App.route.params[0]);
    let rooms;
    try { rooms = (await api('/rooms/mine')).rooms; } catch (e) { toast(e.message, 'error'); return null; }
    if (!rooms.length) { toast('اول وارد یک روم شو یا یکی بساز، بعد دوستت را دعوت کن.', 'error'); return null; }
    return rooms.length === 1 ? rooms[0].id : pickRoom(rooms);
  }
  async function invite(p, btn) {
    const roomId = await chooseRoom();
    if (!roomId) return;
    btn.disabled = true;
    try { await api('/friends/invite', 'POST', { username: p.username, room_id: roomId }); toast(`دعوت برای ${p.username} فرستاده شد`, 'success'); }
    catch (e) { toast(e.message, 'error'); }
    btn.disabled = false;
  }
  // join a room (asks for the password when it has one, again if it was wrong, until cancelled)
  async function joinRoom(path, body) {
    let password;
    for (;;) {
      try { return await api(path, 'POST', password === undefined ? body : { ...body, password }); }
      catch (err) {
        if (!(err.data && err.data.password_required)) throw err;
        const pw = await uiPrompt(password === undefined ? 'این روم رمز دارد. رمز را وارد کن:' : 'رمز اشتباه بود. دوباره وارد کن:', '', { type: 'password' });
        if (pw === null) throw new Error('ورود لغو شد');
        password = pw;
      }
    }
  }
  // d = { from, room_id, room_name, game, code, password }  (from a socket event, or only { room_id, code } from a push notification link)
  const shown = new Set();
  async function handleInvite(d) {
    const key = d.room_id + ':' + (d.from || '');
    if (shown.has(key)) return;
    shown.add(key); setTimeout(() => shown.delete(key), 60000);
    const text = d.from
      ? `${d.from} تو را به روم «${d.room_name}»${d.game ? ' (' + d.game + ')' : ''} دعوت کرد.${d.password ? '\nاین روم رمز دارد؛ رمزش را از او بپرس.' : ''}`
      : 'به یک روم دعوت شده‌ای. وارد می‌شوی؟';
    if (!(await uiDialog(text, { ok: 'ورود به روم', cancel: 'بعداً' }))) return;
    try {
      const r = await joinRoom(d.code ? '/rooms/join-code' : `/rooms/${d.room_id}/join`, d.code ? { code: d.code } : {});
      App.navigate('/room/' + ((r && r.id) || d.room_id));
    } catch (e) { toast(e.message, 'error'); }
  }

  function open() {
    if (drawer) return;
    overlay = el('div', { class: 'fr-overlay', onclick: close });
    const input = el('input', { type: 'text', placeholder: 'نام کاربری…', maxlength: '40', autocomplete: 'off', 'aria-label': 'نام کاربری برای افزودن دوست', dir: 'auto' });
    const form = el('form', { class: 'fr-add', onsubmit: async (e) => {
      e.preventDefault();
      const name = input.value.trim().replace(/^@/, '');
      if (!name) return;
      try {
        await api('/friends/request', 'POST', { username: name });
        input.value = '';
        toast('درخواست دوستی ارسال شد', 'success');
      } catch (err) { toast(err.message, 'error'); }
      refresh();
    } }, [input, el('button', { class: 'btn btn-primary btn-sm', type: 'submit' }, 'افزودن')]);
    drawer = el('aside', { class: 'fr-drawer', role: 'dialog', 'aria-label': 'لیست دوستان' }, [
      el('div', { class: 'fr-head' }, [el('h2', {}, 'دوستان'), el('button', { class: 'btn btn-sm', type: 'button', 'aria-label': 'بستن', onclick: close }, '✕')]),
      form,
      el('div', { id: 'fr-body', class: 'fr-body' }),
    ]);
    document.body.append(overlay, drawer);
    requestAnimationFrame(() => { overlay.classList.add('on'); drawer.classList.add('on'); });
    render(); refresh();
    timer = setInterval(refresh, 20000); // friends' online status changes without an event
    document.addEventListener('keydown', onKey);
    btn && btn.setAttribute('aria-expanded', 'true');
  }
  function onKey(e) { if (e.key === 'Escape') close(); }
  function close() {
    if (!drawer) return;
    clearInterval(timer); timer = null;
    document.removeEventListener('keydown', onKey);
    const d = drawer, o = overlay; drawer = overlay = null;
    d.classList.remove('on'); o.classList.remove('on');
    setTimeout(() => { d.remove(); o.remove(); }, 220);
    btn && btn.setAttribute('aria-expanded', 'false');
  }

  function init(socket) {
    btn = el('button', { class: 'btn btn-sm', id: 'friends-btn', type: 'button', title: 'لیست دوستان', 'aria-label': 'لیست دوستان', 'aria-expanded': 'false', onclick: () => (drawer ? close() : open()) });
    badge = el('span', { class: 'badge-n', hidden: '' });
    btn.append(icon(), badge);
    const anchor = $('#tickets-link');
    anchor ? anchor.before(btn) : $('.nav').append(btn);
    refresh();
    socket.on('room:invite', handleInvite);
    socket.on('friend:update', (d) => {
      refresh();
      if (d.kind === 'request') toast(`${d.from} برایت درخواست دوستی فرستاد`, 'info', open);
      else if (d.kind === 'accepted') toast(`${d.from} درخواست دوستی‌ات را پذیرفت`, 'success');
    });
  }

  // Button for the profile page: reflects none / outgoing / incoming / friends and updates itself.
  async function profileButton(username, onChange) {
    const b = el('button', { class: 'btn btn-sm', type: 'button', style: 'margin-top:.6em' });
    let state = 'none';
    const paint = () => {
      b.disabled = false;
      b.className = 'btn btn-sm' + (state === 'none' || state === 'incoming' ? ' btn-primary' : '');
      b.textContent = { none: '＋ افزودن به دوستان', outgoing: 'لغو درخواست دوستی', incoming: '✓ قبول درخواست دوستی', friends: '✓ دوست هستید (حذف)' }[state];
    };
    try { state = (await api('/friends/with/' + encodeURIComponent(username))).state; } catch { return null; }
    if (state === 'self') return null;
    paint();
    b.onclick = async () => {
      b.disabled = true;
      const u = encodeURIComponent(username);
      try {
        if (state === 'none') { await api('/friends/request', 'POST', { username }); toast('درخواست دوستی ارسال شد', 'success'); }
        else if (state === 'incoming') { await api('/friends/accept', 'POST', { username }); toast('حالا دوست هستید', 'success'); }
        else if (state === 'outgoing') { await api('/friends/' + u, 'DELETE'); toast('درخواست لغو شد'); }
        else { if (!(await uiConfirm(`${username} از دوستانت حذف شود؟`))) { b.disabled = false; return; } await api('/friends/' + u, 'DELETE'); toast('حذف شد'); }
        state = (await api('/friends/with/' + u)).state;
      } catch (e) { toast(e.message, 'error'); }
      paint(); refresh();
    };
    return b;
  }

  return { init, open, close, refresh, profileButton, handleInvite };
})();
function initFriends(socket) { Friends.init(socket); }
