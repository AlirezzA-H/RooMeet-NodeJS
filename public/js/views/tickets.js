// Support tickets. Users: open a ticket (subject + text) and chat with staff inside it. Staff (admin/owner): see all tickets, answer,
// and are the ONLY ones who can close a ticket (and re-open it).
const fmtTicketTime = (ts) => new Date(ts * 1000).toLocaleString('fa-IR', { dateStyle: 'short', timeStyle: 'short' });

// ---- top-bar badge + toasts (runs for the whole session, started from shell.js)
let _tkTimer = null;
function refreshTicketBadge() {
  clearTimeout(_tkTimer);
  _tkTimer = setTimeout(async () => {
    const a = $('#tickets-link');
    if (!a) return;
    try {
      const { count } = await api('/tickets/unread');
      let n = a.querySelector('.badge-n');
      if (!n) { n = el('span', { class: 'badge-n' }); a.append(n); }
      n.textContent = fmtNum(count);
      n.hidden = !count;
    } catch { /* ignore */ }
  }, 300);
}
function initTicketBadge(socket, me) {
  refreshTicketBadge();
  const viewing = (id) => App.route && App.route.name === 'ticket' && Number(App.route.params[0]) === Number(id);
  socket.on('ticket:message', (d) => {
    refreshTicketBadge();
    if (d.message.user_id === me.id || viewing(d.ticketId)) return;
    toast(d.ownerId === me.id ? `پاسخ جدید پشتیبانی به تیکت «${d.subject}»` : `پیام جدید از ${d.from} در تیکت «${d.subject}»`, 'info', () => App.navigate('/tickets/' + d.ticketId));
  });
  socket.on('ticket:update', (d) => {
    refreshTicketBadge();
    if (d.from !== me.username) toast(`تیکت جدید از ${d.from}: ${d.subject}`, 'info', () => App.navigate('/tickets/' + d.ticketId));
  });
  if (['admin', 'owner'].includes(me.role)) socket.on('report:new', (d) => toast(`گزارش جدید: ${d.target} توسط ${d.reporter}`, 'info', () => App.navigate('/admin')));
  socket.on('ticket:status', (d) => {
    refreshTicketBadge();
    if (d.ownerId === me.id && !viewing(d.ticketId)) toast(d.status === 'closed' ? `تیکت «${d.subject}» توسط پشتیبانی بسته شد` : `تیکت «${d.subject}» دوباره باز شد`, 'info', () => App.navigate('/tickets/' + d.ticketId));
  });
}

// ---------- list ----------
Views.tickets = async function (ctx) {
  const { root, socket } = ctx;
  document.title = 'تیکت‌ها | SQuaD RooM';
  const isStaff = ['admin', 'owner'].includes(ctx.me.role);
  let scope = isStaff ? 'all' : 'mine', status = 'open', q = '';

  const subject = el('input', { type: 'text', maxlength: '100', placeholder: 'موضوع (مثلاً «مشکل در ورود به ویس»)', 'aria-label': 'موضوع' });
  const body = el('textarea', { maxlength: '2000', rows: '5', placeholder: 'مشکل یا درخواستت را کامل توضیح بده…', 'aria-label': 'متن تیکت' });
  const send = el('button', { class: 'btn btn-primary', type: 'submit' }, 'ارسال تیکت');
  const form = el('form', { class: 'tk-new', novalidate: true }, [
    el('h2', {}, 'تیکت جدید'),
    el('div', { class: 'field' }, [subject]), el('div', { class: 'field' }, [body]), send,
  ]);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    send.disabled = true;
    try { const { id } = await api('/tickets', 'POST', { subject: subject.value, body: body.value }); ctx.navigate('/tickets/' + id); }
    catch (err) { toast(err.message, 'error'); }
    finally { send.disabled = false; }
  });

  const list = el('div', { class: 'tk-list' });
  const seg = (items, get, set) => el('div', { class: 'tk-seg', role: 'tablist' }, items.map(([key, label]) => {
    const b = el('button', { class: 'btn btn-sm' + (get() === key ? ' btn-primary' : ''), type: 'button', role: 'tab', onclick: () => { set(key); paintBars(); load(); } }, label);
    return b;
  }));
  const bars = el('div', { class: 'tk-bars' });
  const search = el('input', { type: 'search', placeholder: 'جست‌وجوی موضوع یا نام کاربر', 'aria-label': 'جست‌وجو' });
  let st;
  search.addEventListener('input', () => { clearTimeout(st); st = setTimeout(() => { q = search.value.trim(); load(); }, 300); });
  ctx.cleanup(() => clearTimeout(st));
  function paintBars() {
    bars.replaceChildren(
      ...(isStaff ? [seg([['all', 'همه‌ی تیکت‌ها'], ['mine', 'تیکت‌های من']], () => scope, (v) => (scope = v))] : []),
      seg([['open', 'باز'], ['closed', 'بسته'], ['', 'همه']], () => status, (v) => (status = v)),
      ...(isStaff && scope === 'all' ? [el('div', { class: 'field tk-search' }, [search])] : []),
    );
  }

  function row(t) {
    const unread = scope === 'all' && t.user_id !== ctx.me.id ? t.staff_unread && t.status === 'open' : t.user_unread;
    return el('a', { class: 'tk-row' + (unread ? ' unread' : ''), href: '/tickets/' + t.id }, [
      el('div', { class: 'tk-main' }, [
        el('b', {}, `#${fmtNum(t.id)} ${t.subject}`),
        el('small', { class: 'muted' }, [(scope === 'all' ? t.username + ' · ' : '') + fmtTicketTime(t.updated_at), t.last ? ' · ' + t.last : '']),
      ]),
      el('span', { class: 'tk-badges' }, [unread ? el('i', { class: 'tk-dot', title: 'جدید' }) : null, el('span', { class: 'badge ' + (t.status === 'open' ? 'pub' : '') }, t.status === 'open' ? 'باز' : 'بسته')]),
    ]);
  }
  async function load() {
    try {
      const p = new URLSearchParams({ scope });
      if (status) p.set('status', status);
      if (q && scope === 'all') p.set('q', q);
      const { tickets } = await api('/tickets?' + p);
      if (!ctx.alive) return;
      list.replaceChildren(...(tickets.length ? tickets.map(row) : [el('div', { class: 'empty' }, scope === 'all' ? 'تیکتی پیدا نشد.' : 'هنوز تیکتی نساخته‌ای.')]));
    } catch (err) { toast(err.message, 'error'); }
  }
  let rt;
  const reloadSoon = () => { clearTimeout(rt); rt = setTimeout(load, 400); };
  ctx.cleanup(() => clearTimeout(rt));
  for (const ev of ['ticket:update', 'ticket:message', 'ticket:status']) ctx.on(ev, reloadSoon);

  root.replaceChildren(el('div', { class: 'tk-wrap' }, [
    el('h1', {}, '🎫 تیکت‌ها'),
    el('p', { class: 'sub' }, isStaff ? 'تیکت‌های کاربران را ببین و پاسخ بده. فقط تو می‌توانی تیکت را ببندی.' : 'مشکل یا درخواستی داری؟ تیکت بساز؛ پشتیبانی همین‌جا جواب می‌دهد. تیکت فقط توسط پشتیبانی بسته می‌شود.'),
    el('section', { class: 'glass card-pad' }, [form]),
    el('section', { class: 'glass card-pad' }, [el('h2', {}, 'لیست تیکت‌ها'), bars, list]),
  ]));
  paintBars();
  await load();
  refreshTicketBadge();
};

// ---------- one ticket = a chat ----------
Views.ticket = async function (ctx) {
  const { root } = ctx;
  const id = Number(ctx.params[0]);
  let data;
  try { data = await api('/tickets/' + id); } catch (err) { toast(err.message, 'error'); ctx.navigate('/tickets', { replace: true }); return; }
  if (!ctx.alive) return;
  let t = data.ticket;
  document.title = `تیکت #${id} | SQuaD RooM`;
  const log = el('div', { class: 'tk-log', role: 'log', 'aria-live': 'polite' });
  const seen = new Set();
  const head = el('div', { class: 'tk-head' });
  const foot = el('div', { class: 'tk-foot' });

  const bubble = (m) => {
    const mine = m.user_id === ctx.me.id;
    return el('div', { class: 'tk-msg' + (m.is_staff ? ' staff' : '') + (mine ? ' mine' : ''), 'data-id': m.id }, [
      el('div', { class: 'tk-who' }, [m.is_staff ? el('span', { class: 'badge pub' }, 'پشتیبانی') : null, ' ', m.username, el('small', { class: 'muted' }, '  ' + fmtTicketTime(m.created_at))]),
      el('div', { class: 'tk-text' }, m.body),
    ]);
  };
  const add = (m) => {
    if (seen.has(m.id)) return;
    seen.add(m.id);
    const stick = log.scrollHeight - log.scrollTop - log.clientHeight < 80;
    log.append(bubble(m));
    if (stick || m.user_id === ctx.me.id) log.scrollTop = log.scrollHeight;
  };

  const ta = el('textarea', { maxlength: '2000', rows: '3', placeholder: 'پیامت را بنویس… (Ctrl+Enter = ارسال)', 'aria-label': 'پیام' });
  const sendBtn = el('button', { class: 'btn btn-primary', type: 'button' }, 'ارسال');
  async function sendMsg() {
    const text = ta.value.trim();
    if (!text) return;
    sendBtn.disabled = true;
    try { const { message } = await api(`/tickets/${id}/messages`, 'POST', { body: text }); ta.value = ''; add(message); }
    catch (err) { toast(err.message, 'error'); }
    finally { sendBtn.disabled = false; ta.focus(); }
  }
  sendBtn.addEventListener('click', sendMsg);
  ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); sendMsg(); } });

  function paint() {
    const closed = t.status === 'closed';
    const actions = [];
    if (data.staff) {
      actions.push(el('button', { class: 'btn btn-sm ' + (closed ? '' : 'btn-danger'), type: 'button', onclick: async () => {
        if (!closed && !(await uiConfirm('این تیکت بسته شود؟ کاربر دیگر نمی‌تواند در آن پیام بدهد (تو می‌توانی دوباره بازش کنی).'))) return;
        try { await api(`/tickets/${id}/${closed ? 'reopen' : 'close'}`, 'POST'); t = { ...t, status: closed ? 'open' : 'closed' }; paint(); }
        catch (err) { toast(err.message, 'error'); }
      } }, closed ? 'باز کردن دوباره' : 'بستن تیکت'));
    }
    head.replaceChildren(
      el('a', { class: 'btn btn-sm', href: '/tickets' }, '→ همه‌ی تیکت‌ها'),
      el('div', { class: 'tk-title' }, [el('h1', {}, `#${fmtNum(id)} ${t.subject}`), el('small', { class: 'muted' }, `${t.own ? 'تیکت تو' : 'از ' + t.username} · ${fmtTicketTime(t.created_at)} · `), el('span', { class: 'badge ' + (closed ? '' : 'pub') }, closed ? 'بسته' : 'باز')]),
      el('div', { class: 'tk-actions' }, actions),
    );
    if (closed) foot.replaceChildren(el('p', { class: 'tk-closed' }, data.staff ? 'این تیکت بسته است. برای پاسخ دادن اول بازش کن.' : 'این تیکت توسط پشتیبانی بسته شده است. اگر مشکل ادامه دارد یک تیکت جدید بساز.'),
      data.staff ? null : el('a', { class: 'btn btn-primary', href: '/tickets' }, 'ساخت تیکت جدید'));
    else foot.replaceChildren(el('div', { class: 'field' }, [ta]), sendBtn);
  }

  root.replaceChildren(el('div', { class: 'tk-wrap' }, [head, el('section', { class: 'glass card-pad tk-chat' }, [log, foot])]));
  data.messages.forEach(add);
  paint();
  log.scrollTop = log.scrollHeight;
  refreshTicketBadge();

  ctx.on('ticket:message', (d) => {
    if (d.ticketId !== id) return;
    add(d.message);
    if (d.message.user_id !== ctx.me.id) api('/tickets/' + id).then(refreshTicketBadge).catch(() => {}); // viewing = read
  });
  ctx.on('ticket:status', (d) => { if (d.ticketId === id) { t = { ...t, status: d.status }; paint(); } });
};
