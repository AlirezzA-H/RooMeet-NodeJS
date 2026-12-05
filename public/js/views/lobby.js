Views.lobby = async function (ctx) {
  const { root, me, socket } = ctx;
  const $ = (s) => root.querySelector(s);
  document.title = 'لابی | SQuaD RooM';

  root.innerHTML = `
    <section class="page-head">
      <div>
        <h1 id="hello"></h1>
        <p class="sub">یک روم انتخاب کن یا خودت بساز.</p>
      </div>
      <div class="page-actions">
        <a class="btn" href="/dashboard">داشبورد من</a>
        <button class="btn btn-primary" id="new-room" type="button">ساخت روم</button>
      </div>
    </section>

    <div class="glass toolbar">
      <form id="code-form" autocomplete="off">
        <div><label for="code">کد دعوت</label><input id="code" type="text" maxlength="16" placeholder="ABCD2345"></div>
        <button class="btn" type="submit">ورود با کد</button>
      </form>
      <div class="grow"></div>
      <div class="tool"><label for="f-game">بازی</label><select id="f-game"><option value="">همه</option></select></div>
      <div class="tool"><label for="f-rank">رنک سازنده</label><select id="f-rank"><option value="">همه</option></select></div>
      <div class="tool"><label for="f-q">جستجو</label><input id="f-q" type="search" maxlength="40" placeholder="اسم روم"></div>
    </div>

    <div class="section-title"><h2>روم‌های من</h2><span id="mine-count">۰</span></div>
    <div class="grid" id="mine"></div>

    <div class="section-title"><h2>روم‌های عمومی</h2><span id="pub-count">۰</span></div>
    <div class="grid" id="public"></div>

    <section class="dock" id="dock" aria-label="چت عمومی">
      <button class="dock-head" id="dock-toggle" type="button" aria-expanded="true">
        <span class="title">چت عمومی</span>
        <span class="unread" id="g-unread" hidden>۰</span>
        <span class="chev" aria-hidden="true"></span>
      </button>
      <div class="dock-body">
        <div id="g-log" role="log" aria-live="polite"></div>
        <form class="chat-form" id="g-form" autocomplete="off">
          <input id="g-input" type="text" maxlength="300" placeholder="به همه بگو…" aria-label="پیام">
          <button class="btn btn-primary" type="submit">ارسال</button>
        </form>
      </div>
    </section>

    <dialog id="dlg">
      <form id="room-form" novalidate>
        <h2>ساخت روم</h2>
        <div class="field"><label for="r-name">اسم روم</label><input id="r-name" name="name" type="text" maxlength="40" required></div>
        <!-- game picker removed from room creation (the server falls back to the default game) -->
        <!-- <div class="field"><label for="r-game">بازی</label><select id="r-game" name="game_id"></select></div> -->
        <div class="field"><label for="r-max">ظرفیت (۲ تا ۲۰)</label><input id="r-max" name="max_players" type="number" min="2" max="20" value="5"></div>
        <div class="field"><label class="check"><input type="checkbox" name="is_private"> خصوصی (فقط با کد دعوت)</label></div>
        <div class="field"><label for="r-pw">رمز روم (اختیاری)</label><input id="r-pw" name="password" type="password" maxlength="32" autocomplete="new-password" placeholder="بدون رمز"></div>
        <p id="dlg-msg" class="msg error" role="alert"></p>
        <div class="dialog-actions">
          <button class="btn" type="button" id="dlg-cancel">انصراف</button>
          <button class="btn btn-primary" type="submit">ساخت روم</button>
        </div>
      </form>
    </dialog>`;

  $('#hello').textContent = 'سلام، ' + me.username;
  const topMsg = (t) => { if (t) toast(t, 'error'); };

  // games + ranks
  const { games } = await api('/rooms/games');
  if (!ctx.alive) return;
  for (const g of games) {
    $('#f-game').append(el('option', { value: g.id }, g.name));
    // $('#r-game').append(el('option', { value: g.id }, g.name)); // game picker removed from room creation
  }
  for (const [k, label] of Object.entries(RANKS)) if (k !== 'any') $('#f-rank').append(el('option', { value: k }, label));

  // Join a room; if it has a password, ask for it (again if it was wrong) until the user cancels.
  async function joinWithPassword(path, body) {
    let password;
    for (;;) {
      try { return await api(path, 'POST', password === undefined ? body : { ...body, password }); }
      catch (err) {
        if (!(err.data && err.data.password_required)) throw err;
        const p = await uiPrompt(password === undefined ? 'این روم رمز دارد. رمز را وارد کن:' : 'رمز اشتباه بود. دوباره وارد کن:', '', { type: 'password' });
        if (p === null) throw new Error('ورود لغو شد');
        password = p;
      }
    }
  }

  function card(r) {
    let action;
    if (r.joined) action = el('a', { class: 'btn btn-primary', href: '/room/' + r.id }, 'ورود به روم');
    else if (r.members >= r.max_players) action = el('button', { class: 'btn', disabled: true, type: 'button' }, 'پر است');
    else action = el('button', { class: 'btn', type: 'button', onclick: async (e) => {
      e.target.disabled = true;
      try { await joinWithPassword(`/rooms/${r.id}/join`, {}); ctx.navigate('/room/' + r.id); }
      catch (err) { topMsg(err.message); e.target.disabled = false; load(); }
    } }, 'پیوستن');
    const free = r.max_players - r.members;
    return el('article', { class: 'glass room', style: '--h:' + hue(r.game) }, [
      el('div', { class: 'room-top' }, [
        el('span', { class: 'game' }, r.game),
        el('div', { class: 'badges' }, [
          rankBadge(r.rank, 'رنک سازنده'),
          r.has_password ? el('span', { class: 'badge', title: 'رمزدار' }, '🔒') : null,
          r.is_private ? el('span', { class: 'badge' }, 'خصوصی') : el('span', { class: 'badge pub' }, 'عمومی'),
        ]),
      ]),
      el('h3', {}, r.name),
      el('div', { class: 'room-meta' }, [
        pips(r.members, r.max_players),
        el('span', {}, free > 0 ? `${fmtNum(free)} جای خالی` : 'پر'),
        el('span', {}, 'سازنده: ' + r.owner),
      ]),
      action,
    ]);
  }

  const fill = (box, rooms, emptyText) =>
    box.replaceChildren(...(rooms.length ? rooms.map(card) : [el('div', { class: 'empty' }, emptyText)]));

  async function load() {
    const params = new URLSearchParams();
    if ($('#f-game').value) params.set('game', $('#f-game').value);
    if ($('#f-rank').value) params.set('rank', $('#f-rank').value);
    if ($('#f-q').value.trim()) params.set('q', $('#f-q').value.trim());
    try {
      const [mine, pub] = await Promise.all([api('/rooms/mine'), api('/rooms?' + params)]);
      if (!ctx.alive) return;
      fill($('#mine'), mine.rooms, 'هنوز عضو هیچ رومی نیستی. یکی بساز یا به یک روم عمومی بپیوند.');
      fill($('#public'), pub.rooms, 'روم عمومی‌ای پیدا نشد. اولین روم را خودت بساز.');
      $('#mine-count').textContent = fmtNum(mine.rooms.length);
      $('#pub-count').textContent = fmtNum(pub.rooms.length);
      const owns = mine.rooms.some((r) => r.owner_id === me.id);
      $('#new-room').disabled = owns;
      $('#new-room').title = owns ? 'هر نفر فقط یک روم می‌تواند بسازد' : '';
    } catch (err) { if (err.status === 401) location.href = '/login'; else if (ctx.alive) topMsg(err.message); }
  }

  // While the tab is hidden we don't touch the DOM; we just remember that a refresh is needed.
  let t, dirty = false;
  const reloadSoon = () => {
    if (document.hidden) { dirty = true; return; }
    clearTimeout(t); t = setTimeout(load, 300);
  };
  ctx.cleanup(() => clearTimeout(t));
  ctx.domOn(document, 'visibilitychange', () => { if (!document.hidden && dirty) { dirty = false; load(); } });
  $('#f-game').addEventListener('change', load);
  $('#f-rank').addEventListener('change', load);
  $('#f-q').addEventListener('input', reloadSoon);

  // join by code
  $('#code-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const code = $('#code').value.trim();
    if (!code) return;
    try { const { id } = await joinWithPassword('/rooms/join-code', { code }); if (ctx.alive) ctx.navigate('/room/' + id); }
    catch (err) { topMsg(err.message); }
  });

  // create room
  const dlg = $('#dlg');
  $('#new-room').addEventListener('click', () => { $('#dlg-msg').textContent = ''; dlg.showModal(); $('#r-name').focus(); });
  $('#dlg-cancel').addEventListener('click', () => dlg.close());
  $('#room-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    try {
      const { id } = await api('/rooms', 'POST', {
        name: f.elements.name.value, password: f.elements.password.value, // game_id: Number(f.elements.game_id.value), // removed: the server uses the default game
        max_players: Number(f.elements.max_players.value), is_private: f.elements.is_private.checked,
      });
      if (ctx.alive) ctx.navigate('/room/' + id);
    } catch (err) { $('#dlg-msg').textContent = err.message; }
  });

  // ---- global chat dock
  const dock = $('#dock'), gLog = $('#g-log'), unreadEl = $('#g-unread');
  const gSeen = new Set();
  const rb = replyBar($('#g-form'));
  const tb = typingBox($('#g-form'), ctx.me.username);
  $('#g-input').addEventListener('input', typingSender(socket, () => ({ scope: 'global' })));
  const react = async (x, emoji) => { try { await api('/reactions', 'POST', { scope: 'global', message_id: x.id, emoji }); } catch (err) { toast(err.message, 'error'); } };
  let unread = 0;
  const store = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } } };
  const saved = store.get('dock');
  const setOpen = (open) => {
    dock.classList.toggle('closed', !open);
    $('#dock-toggle').setAttribute('aria-expanded', String(open));
    store.set('dock', open ? 'open' : 'closed');
    if (open) { unread = 0; unreadEl.hidden = true; gLog.scrollTop = gLog.scrollHeight; }
  };
  setOpen(saved ? saved === 'open' : window.innerWidth >= 900);
  $('#dock-toggle').addEventListener('click', () => setOpen(dock.classList.contains('closed')));

  function gAdd(m, live) {
    if (gSeen.has(m.id)) return;
    gSeen.add(m.id);
    const near = gLog.scrollHeight - gLog.scrollTop - gLog.clientHeight < 80;
    const bubble = chatBubble(m, me.id, { onReply: (x) => rb.set(x), onReact: react, onReport: (x) => openReport({ type: 'global', message_id: x.id, username: x.username, preview: x.body }) });
    if (['admin', 'owner'].includes(me.role)) { // moderation: delete a message / mute its author in the global chat
      const acts = [el('button', { class: 'btn btn-sm btn-danger', type: 'button', onclick: async () => {
        try { await api(`/admin/global-messages/${m.id}`, 'DELETE'); } catch (err) { toast(err.message, 'error'); }
      } }, 'حذف')];
      if (m.user_id !== me.id) acts.push(el('button', { class: 'btn btn-sm', type: 'button', onclick: async () => {
        const v = (await uiPrompt(`چند دقیقه ${m.username} در چت عمومی بی‌صدا باشد؟ (-۱ = تا وقتی برداشته شود)`, '60'));
        if (v === null) return;
        try { await api(`/admin/users/${m.user_id}/mute`, 'POST', { minutes: Number(v) }); toast('انجام شد', 'success'); } catch (err) { toast(err.message, 'error'); }
      } }, 'بی‌صدا'));
      bubble.append(el('div', { class: 'mod-actions' }, acts));
    }
    gLog.append(bubble);
    while (gLog.childElementCount > 200) gLog.firstElementChild.remove(); // cap DOM size
    if (near || m.user_id === me.id) gLog.scrollTop = gLog.scrollHeight;
    if (live && dock.classList.contains('closed') && m.user_id !== me.id) { unread++; unreadEl.textContent = fmtNum(unread); unreadEl.hidden = false; }
  }

  const enterGlobal = async () => {
    socket.emit('global:enter');
    try { const { messages } = await api('/global/messages'); if (ctx.alive) { messages.forEach((m) => gAdd(m, false)); gLog.scrollTop = gLog.scrollHeight; } } catch { /* ignore */ }
  };
  ctx.on('connect', enterGlobal);
  if (socket.connected) enterGlobal();
  ctx.cleanup(() => socket.emit('global:leave'));
  ctx.on('global:chat', (m) => { tb.remove(m.username); gAdd(m, true); });
  ctx.on('typing', (d) => { if (d.scope === 'global') tb.add(d.username); });
  ctx.on('reaction:update', (d) => { if (d.scope === 'global') updateReactions(gLog, d.message_id, d.reactions); });
  ctx.on('global:deleted', ({ id }) => { gSeen.delete(id); const n = gLog.querySelector(`[data-mid="${Number(id)}"]`); if (n) n.remove(); });
  ctx.on('global:cleared', () => { gSeen.clear(); gLog.replaceChildren(); }); // the owner cleared the whole global chat
  ctx.on('rooms:changed', reloadSoon);

  $('#g-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const body = $('#g-input').value.trim();
    if (!body) return;
    socket.emit('global:chat', { body, reply_to: rb.get() });
    $('#g-input').value = '';
    rb.clear();
  });

  load();
};
