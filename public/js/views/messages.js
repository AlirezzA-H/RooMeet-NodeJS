// Direct messages: /messages (list) and /messages/<username> (one conversation).
// Also initDm(): the ✉ button in the top bar, the unread badge, and pop-ups for new messages / replies to my messages.

const Dm = { unread: 0, btn: null, badge: null };

function setDmUnread(n) {
  Dm.unread = Math.max(0, Number(n) || 0);
  if (Dm.badge) { Dm.badge.textContent = Dm.unread ? fmtNum(Dm.unread > 99 ? 99 : Dm.unread) : ''; Dm.badge.hidden = !Dm.unread; }
  try { if (navigator.setAppBadge) { if (Dm.unread) navigator.setAppBadge(Dm.unread); else navigator.clearAppBadge(); } } catch { /* not supported */ }
}

function initDm(socket, me) {
  Dm.badge = el('span', { class: 'badge-n', hidden: '' });
  Dm.btn = el('a', { class: 'btn btn-sm', id: 'dm-btn', href: '/messages', title: 'پیام‌های شخصی', 'aria-label': 'پیام‌های شخصی' }, ['✉', Dm.badge]);
  const anchor = $('#friends-btn') || $('#tickets-link');
  anchor ? anchor.before(Dm.btn) : $('.nav').append(Dm.btn);
  api('/dm/meta/unread').then((d) => setDmUnread(d.count)).catch(() => {});
  socket.on('connect', () => api('/dm/meta/unread').then((d) => setDmUnread(d.count)).catch(() => {}));
  socket.on('dm:unread', (d) => setDmUnread(d.count));

  const viewing = (name) => App.route && App.route.name === 'messages' && App.route.params[0] && App.route.params[0].toLowerCase() === String(name).toLowerCase();
  socket.on('dm:message', (d) => {
    const m = d.message;
    if (m.user_id === me.id || viewing(d.partner)) return; // my own echo, or I am reading that conversation right now
    if (Prefs.get('n.dm')) {
      const short = m.body.length > 80 ? m.body.slice(0, 80) + '…' : m.body;
      toast(`✉ ${m.username}: ${short}`, 'info', () => App.navigate('/messages/' + encodeURIComponent(m.username)));
      if (Prefs.get('n.sound')) beep();
      if (document.hidden && Prefs.get('n.system') && 'Notification' in window && Notification.permission === 'granted') {
        try { const n = new Notification(m.username, { body: short, tag: 'dm-' + m.user_id, icon: '/icons/icon-192.png' }); n.onclick = () => { window.focus(); App.navigate('/messages/' + encodeURIComponent(m.username)); n.close(); }; } catch { /* ignore */ }
      }
    }
  });
  socket.on('reply:notify', (d) => {
    if (!Prefs.get('n.reply')) return;
    const here = App.route && ((d.scope === 'room' && App.route.name === 'room' && Number(App.route.params[0]) === d.roomId) || (d.scope === 'global' && App.route.name === 'lobby'));
    if (here) return;
    toast(`↩ ${d.from} به پیامت پاسخ داد: ${d.body}`, 'info', () => App.navigate(d.scope === 'room' ? '/room/' + d.roomId : '/app'));
    if (Prefs.get('n.sound')) beep();
  });
}

Views.messages = async function (ctx) {
  const { root, socket, me } = ctx;
  const $$ = (s) => root.querySelector(s);
  const partnerName = ctx.params[0] || null;
  document.title = 'پیام‌های شخصی | SQuaD RooM';

  root.innerHTML = `
    <div class="dm-wrap${partnerName ? ' has-thread' : ''}">
      <aside class="glass dm-list" aria-label="گفتگوها">
        <div class="dm-list-head"><h2>✉ پیام‌های شخصی</h2></div>
        <form class="dm-new" id="dm-new" autocomplete="off">
          <input type="text" id="dm-new-name" maxlength="40" dir="auto" placeholder="شروع گفتگو با نام کاربری…" aria-label="نام کاربری">
          <button class="btn btn-sm btn-primary" type="submit">برو</button>
        </form>
        <div id="dm-convs" class="dm-convs"></div>
      </aside>
      <section class="glass dm-thread" id="dm-thread"></section>
    </div>`;

  // ---------- conversation list ----------
  const STATUS = { online: 'آنلاین', afk: 'AFK', offline: 'آفلاین' };
  let convTimer = null;
  async function loadConvs() {
    let d;
    try { d = await api('/dm'); } catch { return; }
    if (!ctx.alive) return;
    setDmUnread(d.unread);
    const box = $$('#dm-convs');
    if (!d.conversations.length) { box.replaceChildren(el('p', { class: 'muted dm-empty' }, 'هنوز گفتگویی نداری. نام کاربری را بالا بنویس یا از پروفایل / لیست دوستان پیام بده.')); return; }
    box.replaceChildren(...d.conversations.map((c) => el('a', {
      class: 'dm-conv' + (partnerName && c.username.toLowerCase() === partnerName.toLowerCase() ? ' active' : ''), href: '/messages/' + encodeURIComponent(c.username),
    }, [
      avatarEl({ id: c.id, username: c.username, av: c.av }, 38),
      el('div', { class: 'dm-conv-main' }, [
        el('div', { class: 'dm-conv-top' }, [el('i', { class: 'dot ' + c.status, title: STATUS[c.status] }), el('b', {}, c.username), el('time', {}, new Date(c.last.at * 1000).toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' }))]),
        el('div', { class: 'dm-conv-last' }, [el('span', {}, (c.last.mine ? 'تو: ' : '') + c.last.body), c.unread ? el('span', { class: 'badge-n' }, fmtNum(c.unread)) : null]),
      ]),
    ])));
  }
  const loadConvsSoon = () => { clearTimeout(convTimer); convTimer = setTimeout(loadConvs, 250); };
  ctx.cleanup(() => clearTimeout(convTimer));

  $$('#dm-new').addEventListener('submit', (e) => {
    e.preventDefault();
    const name = $$('#dm-new-name').value.trim().replace(/^@/, '');
    if (name) ctx.navigate('/messages/' + encodeURIComponent(name));
  });

  // ---------- one conversation ----------
  const thread = $$('#dm-thread');
  if (!partnerName) {
    thread.replaceChildren(el('div', { class: 'empty dm-none' }, 'یک گفتگو را انتخاب کن یا با نام کاربری یک گفتگوی تازه شروع کن.'));
    loadConvs();
    ctx.on('dm:message', loadConvsSoon);
  ctx.on('dm:read', loadConvsSoon);
    return;
  }

  let partner = null, log = null, rb = null, tb = null, firstId = null, more = false;
  const seen = new Set();
  const tick = (read) => el('span', { class: 'tick' + (read ? ' read' : ''), title: read ? 'خوانده شد' : 'ارسال شد' }, read ? '✓✓' : '✓');
  const react = async (x, emoji) => { try { await api('/reactions', 'POST', { scope: 'dm', message_id: x.id, emoji }); } catch (err) { toast(err.message, 'error'); } };

  function bubbleFor(m) {
    const b = chatBubble(m, me.id, {
      compact: true,
      onReply: (x) => rb && rb.set(x),
      onReact: react,
      onReport: (x) => openReport({ type: 'dm', message_id: x.id, username: x.username, preview: x.body }),
    });
    if (m.user_id === me.id) b.querySelector('time').after(tick(m.read));
    return b;
  }
  function addMsg(m, { prepend = false } = {}) {
    if (seen.has(m.id)) return;
    seen.add(m.id);
    firstId = firstId === null ? m.id : Math.min(firstId, m.id);
    const b = bubbleFor(m);
    if (prepend) { const head = log.querySelector('.dm-more'); head ? head.after(b) : log.prepend(b); return; }
    const near = log.scrollHeight - log.scrollTop - log.clientHeight < 120;
    log.append(b);
    if (near || m.user_id === me.id) log.scrollTop = log.scrollHeight;
  }
  const markRead = () => { if (!document.hidden && partner) api(`/dm/${encodeURIComponent(partner.username)}/read`, 'POST').catch(() => {}); };

  async function open() {
    let d;
    try { d = await api('/dm/' + encodeURIComponent(partnerName)); }
    catch (e) {
      if (!ctx.alive) return;
      thread.replaceChildren(el('div', { class: 'empty dm-none' }, [e.message, el('br'), el('a', { class: 'btn btn-sm', href: '/messages', style: 'margin-top:12px' }, 'بازگشت')]));
      return;
    }
    if (!ctx.alive) return;
    partner = d.partner; more = d.more;
    document.title = `${partner.username} | پیام شخصی`;
    log = el('div', { class: 'dm-log', id: 'dm-log' });
    const input = el('textarea', { rows: '1', maxlength: '1000', placeholder: 'یک پیام بنویس…', 'aria-label': 'پیام', dir: 'auto' });
    const sendBtn = el('button', { class: 'btn btn-primary', type: 'submit' }, 'ارسال');
    const form = el('form', { class: 'chat-form dm-form', autocomplete: 'off' }, [input, sendBtn]);
    const head = el('div', { class: 'dm-head' }, [
      el('a', { class: 'btn btn-sm dm-back', href: '/messages', 'aria-label': 'بازگشت به گفتگوها' }, '→'),
      avatarEl({ id: partner.id, username: partner.username, av: partner.av }, 36),
      el('div', { class: 'dm-head-main' }, [
        el('a', { class: 'ulink', href: '/u/' + encodeURIComponent(partner.username) }, partner.username),
        el('small', { class: 'muted' }, [el('i', { class: 'dot ' + partner.status }), ' ' + STATUS[partner.status], d.is_friend ? ' · دوست' : '']),
      ]),
      levelBadge(partner.level, true),
    ]);
    const bottom = d.can_send ? form : el('p', { class: 'muted dm-locked' }, d.reason || 'امکان ارسال پیام نیست.');
    thread.replaceChildren(head, log, bottom);
    rb = d.can_send ? replyBar(form) : null;
    tb = d.can_send ? typingBox(form, me.username) : null;
    if (d.more) log.append(el('button', { class: 'btn btn-sm dm-more', type: 'button', onclick: loadOlder }, 'پیام‌های قدیمی‌تر'));
    if (!d.messages.length) log.append(el('p', { class: 'muted dm-hint' }, 'هنوز پیامی نیست. اولین پیام را بفرست 👋'));
    d.messages.forEach((m) => addMsg(m));
    log.scrollTop = log.scrollHeight;
    loadConvs();
    markRead();

    // Enter sends, Shift+Enter = new line
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); form.requestSubmit(); } });
    if (d.can_send) input.addEventListener('input', typingSender(socket, () => ({ scope: 'dm', to: partner.username })));
    input.addEventListener('input', () => { input.style.height = 'auto'; input.style.height = Math.min(input.scrollHeight, 120) + 'px'; });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const body = input.value.trim();
      if (!body) return;
      sendBtn.disabled = true;
      const reply_to = rb ? rb.get() : null;
      try {
        const r = await api('/dm/' + encodeURIComponent(partner.username), 'POST', { body, reply_to });
        input.value = ''; input.style.height = ''; rb && rb.clear();
        const hint = log.querySelector('.dm-hint'); if (hint) hint.remove();
        addMsg(r.message); // the socket echo is ignored (same id)
      } catch (err) { toast(err.message, 'error'); }
      sendBtn.disabled = false; input.focus();
    });
  }

  async function loadOlder(e) {
    const btn = e.currentTarget; btn.disabled = true;
    try {
      const d = await api(`/dm/${encodeURIComponent(partner.username)}?before=${firstId}`);
      const h = log.scrollHeight;
      for (const m of d.messages.slice().reverse()) addMsg(m, { prepend: true }); // oldest ends up on top
      log.scrollTop += log.scrollHeight - h;
      if (!d.more) btn.remove(); else btn.disabled = false;
    } catch (err) { toast(err.message, 'error'); btn.disabled = false; }
  }

  ctx.on('dm:message', (d) => {
    loadConvsSoon();
    if (!partner || d.partner.toLowerCase() !== partner.username.toLowerCase()) return;
    const hint = log.querySelector('.dm-hint'); if (hint) hint.remove();
    if (tb) tb.remove(d.message.username);
    addMsg(d.message);
    if (d.message.user_id !== me.id) markRead();
  });
  ctx.on('typing', (d) => { if (tb && d.scope === 'dm' && partner && d.username.toLowerCase() === partner.username.toLowerCase()) tb.add(d.username); });
  ctx.on('dm:read', (d) => { if (partner && d.by === partner.id) for (const t of log.querySelectorAll('.bubble.mine .tick')) { t.classList.add('read'); t.textContent = '✓✓'; t.title = 'خوانده شد'; } });
  ctx.on('reaction:update', (d) => { if (d.scope === 'dm' && log) updateReactions(log, d.message_id, d.reactions); });
  ctx.domOn(document, 'visibilitychange', () => { if (!document.hidden) markRead(); });
  ctx.on('connect', () => { if (partner) markRead(); });

  await open();
};
