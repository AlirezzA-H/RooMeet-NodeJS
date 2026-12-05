// Admin page (/admin). Admin: stats numbers, find/block/mute users, see all rooms.
// Owner: everything, plus roles, XP, delete accounts/rooms, close a room's voice, lock its chat,
// clear a whole chat (global or one room) at once, logs, announcements.
Views.admin = async function (ctx) {
  const { root, me } = ctx;
  if (!['admin', 'owner'].includes(me.role)) { ctx.navigate('/app', { replace: true }); return; }
  const isOwner = me.role === 'owner';
  const ROLE_FA = { member: 'عضو', supporter: 'حامی', admin: 'ادمین', owner: 'اونر' };

  root.innerHTML = `
    <div class="room-head"><div><h1>مدیریت</h1><div class="meta">نقش تو: ${ROLE_FA[me.role]}</div></div></div>
    <div class="adm-tabs" id="adm-tabs" role="tablist"></div>
    <section class="panel adm-panel" id="adm-panel" aria-live="polite"></section>`;
  const panel = root.querySelector('#adm-panel');
  let stopTimer = () => {};
  ctx.cleanup(() => stopTimer());

  const fail = (err) => toast(err.message || 'خطا', 'error');
  const act = async (fn, okText) => { try { await fn(); if (okText) toast(okText, 'success'); return true; } catch (e) { fail(e); return false; } };
  const fmtTime = (ts) => new Date(ts * 1000).toLocaleString('fa-IR');
  const badge = (text, cls = '') => el('span', { class: 'badge ' + cls }, text);
  const btn = (text, onclick, cls = '') => el('button', { class: 'btn btn-sm ' + cls, type: 'button', onclick }, text);

  // ---------- stats ----------
  async function showStats() {
    const box = el('div', { class: 'adm-stats' });
    panel.replaceChildren(el('h2', {}, 'آمار'), box);
    const card = (label, value) => el('div', { class: 'adm-stat' }, [el('b', {}, fmtNum(value)), el('span', {}, label)]);
    const load = async () => {
      try {
        const s = await api('/admin/stats');
        const items = [card('کاربر آنلاین', s.online_users), card('روم فعال (کسی داخلشه)', s.active_rooms)];
        if (isOwner) items.push(card('کل کاربران', s.total_users), card('کل روم‌ها', s.total_rooms), card('اتصال باز', s.sockets), card('رم سرور (MB)', s.memory_mb), card('زمان روشن بودن (دقیقه)', Math.round(s.uptime_s / 60)));
        box.replaceChildren(...items);
      } catch (e) { fail(e); }
    };
    await load();
    const t = setInterval(() => { if (!document.hidden) load(); }, 10000);
    stopTimer = () => clearInterval(t);
  }

  // ---------- system status (admin + owner; the owner also sees recent warnings / errors) ----------
  async function showSystem() {
    const box = el('div', { class: 'sys-grid' });
    const extra = el('div');
    const mailBox = isOwner ? el('section', { class: 'adm-mail' }) : null;
    async function loadMail() {
      if (!mailBox) return;
      const to = el('input', { type: 'email', placeholder: 'ایمیلی که تست به آن برود', 'aria-label': 'ایمیل تست', style: 'max-width:300px' });
      const out = el('div', { class: 'sys-mailout', role: 'status' });
      let m;
      try { m = await api('/admin/mail'); } catch (e) { fail(e); return; }
      const line = (k, v) => el('div', {}, [el('b', {}, k + ': '), el('span', { dir: 'ltr' }, String(v ?? '—'))]);
      mailBox.replaceChildren(el('h2', {}, 'تست ایمیل'),
        el('div', { class: 'muted' }, [line('تنظیم شده', m.configured ? 'بله' : 'خیر (SMTP_* در .env)'), line('اجبار تأیید ایمیل برای ورود', m.verification_enforced ? 'روشن' : 'خاموش'), line('nodemailer', m.nodemailer_installed === false ? 'نصب نیست' : 'نصب است'),
          line('هاست / پورت', `${m.host || '—'} : ${m.port}`), line('کاربر', m.user), line('From', m.from), line('بررسی گواهی SSL', m.tls_check_off ? 'خاموش' : 'روشن'),
          line('آخرین ارسال موفق', m.last_ok ? new Date(m.last_ok).toLocaleString('fa-IR') : 'هنوز نبوده')]),
        m.last_error ? el('div', { class: 'sys-mailerr' }, [el('b', {}, 'آخرین خطا: '), el('span', { dir: 'ltr' }, m.last_error.message), el('div', {}, '💡 ' + m.last_error.hint)]) : null,
        el('div', { class: 'adm-actions', style: 'margin-top:10px' }, [to, btn('ارسال ایمیل آزمایشی', async () => {
          out.textContent = 'در حال ارسال…';
          try { await api('/admin/mail/test', 'POST', { to: to.value }); out.textContent = '✅ ارسال شد. صندوق ورودی و پوشه‌ی اسپم را نگاه کن.'; }
          catch (e) { out.replaceChildren(el('div', { dir: 'ltr', class: 'sys-mailerr' }, '❌ ' + e.message), e.data && e.data.hint ? el('div', {}, '💡 ' + e.data.hint) : null); }
        }, 'btn-primary')]), out);
    }
    loadMail();
    panel.replaceChildren(el('h2', {}, 'وضعیت سیستم'), el('p', { class: 'muted' }, ['هر ۵ ثانیه به‌روز می‌شود. صفحه‌ی عمومی: ', el('a', { href: '/status', target: '_blank', rel: 'noopener' }, '/status')]), box, mailBox, extra);
    const SM = { operational: 'عادی', degraded: 'کند/مشکل جزئی', down: 'مشکل جدی' }, QM = { good: 'خوب', fair: 'متوسط', poor: 'ضعیف' };
    const card = (label, value) => el('div', { class: 'adm-stat' }, [el('b', {}, value), el('span', {}, label)]);
    const load = async () => {
      try {
        const s = await api('/admin/system');
        const v = s.voice;
        const items = [card('وضعیت کلی', SM[s.status] || s.status), card('کاربر آنلاین', fmtNum(s.online)), card('روم فعال', fmtNum(s.active_rooms)), card('نفر در ویس', fmtNum(s.in_voice)),
          card('کیفیت ویس', v.quality ? QM[v.quality] : '—'), card('تأخیر ویس (میلی‌ثانیه)', v.rtt_ms === null ? '—' : fmtNum(Math.round(v.rtt_ms))), card('افت بسته ویس (٪)', v.loss_pct === null ? '—' : fmtNum(v.loss_pct)),
          card('ویس: WebRTC / سرور / ترکیبی', `${fmtNum(v.webrtc)} / ${fmtNum(v.ws)} / ${fmtNum(v.mixed)}`),
          card('تأخیر پردازش سرور (میانگین/بیشینه ms)', `${fmtNum(s.lag.avg)} / ${fmtNum(s.lag.max)}`), card('خطای ۵۰۰ در ساعت گذشته', fmtNum(s.errors_1h)),
          card('رم سرور (MB)', fmtNum(s.memory_mb)), card('اتصال باز', fmtNum(s.sockets)), card('دیتابیس', s.db ? 'سالم' : 'مشکل'), card('حجم دیتابیس (MB)', s.db_mb === null ? '—' : fmtNum(s.db_mb)),
          card('ارسال ایمیل', s.mail ? 'فعال' : 'غیرفعال'), card('Node', s.node)];
        box.replaceChildren(...items);
        if (s.problems) {
          extra.replaceChildren(el('h2', {}, 'آخرین هشدارها و خطاهای سرور'),
            s.problems.length ? el('div', { class: 'sys-problems' }, s.problems.map((p) => el('div', { class: p.level }, `${new Date(p.t).toISOString().replace('T', ' ').slice(0, 19)} ${p.level} ${p.msg}`))) : el('div', { class: 'empty' }, 'هشدار یا خطایی ثبت نشده است.'));
        }
      } catch (e) { fail(e); }
    };
    await load();
    const t = setInterval(() => { if (!document.hidden) load(); }, 5000);
    stopTimer = () => clearInterval(t);
  }

  // ---------- users ----------
  const xpAtLevel = (l) => (l <= 1 ? 0 : 50 * (l - 1) * (l - 1) + 100);
  const levelOfXp = (xp) => (xp < 150 ? 1 : Math.floor(Math.sqrt((xp - 100) / 50)) + 1);

  // Owner: rank as a drop-down (automatic / no rank / any tier)
  function rankSelect(u) {
    const sel = el('select', { 'aria-label': 'رنک', title: 'رنک کاربر' }, [el('option', { value: 'auto' }, 'رنک: خودکار'), ...['any', 'bronze', 'silver', 'gold', 'platinum', 'diamond', 'master'].map((k) => el('option', { value: k }, 'رنک: ' + RANKS[k]))]);
    sel.value = u.rank_override;
    sel.addEventListener('change', async () => { if (!(await act(() => api(`/admin/users/${u.id}`, 'PATCH', { rank: sel.value }), 'رنک عوض شد'))) sel.value = u.rank_override; else u.rank_override = sel.value; });
    return sel;
  }

  // Owner: edit everything about a player in one dialog (only the changed fields are sent). XP and level follow each other.
  function openEdit(u, done) {
    const f = (type, value, extra = {}) => el('input', { type, value: String(value ?? ''), ...extra });
    const username = f('text', u.username, { maxlength: '20' });
    const email = f('email', u.email, { maxlength: '254' });
    const bio = f('text', u.bio, { maxlength: '160' });
    const pw = f('password', '', { maxlength: '72', autocomplete: 'new-password', placeholder: 'خالی = بدون تغییر' });
    const xp = f('number', u.xp, { min: '0', step: '1' });
    const level = f('number', levelOfXp(u.xp), { min: '1', step: '1' });
    const msgs = f('number', u.msg_count, { min: '0', step: '1' });
    const vmin = f('number', u.voice_minutes, { min: '0', step: '1' });
    const verified = el('input', { type: 'checkbox' }); verified.checked = !!u.email_verified;
    xp.addEventListener('input', () => { const n = Number(xp.value); if (Number.isFinite(n) && n >= 0) level.value = levelOfXp(n); });
    level.addEventListener('input', () => { const n = Number(level.value); if (Number.isFinite(n) && n >= 1) xp.value = xpAtLevel(Math.floor(n)); });
    const field = (label, input, hint) => el('div', { class: 'field' }, [el('label', {}, label), input, hint ? el('small', { class: 'muted' }, hint) : null]);
    const msg = el('p', { class: 'msg error', role: 'alert' });
    const dlg = el('dialog', { class: 'ui-dialog' });
    const form = el('form', { novalidate: true }, [
      el('h2', {}, 'ویرایش ' + u.username),
      field('نام کاربری', username), field('ایمیل', email), field('درباره من', bio),
      field('رمز جدید', pw, 'اگر پر کنی، کاربر از همه‌جا خارج می‌شود و باید با رمز جدید وارد شود.'),
      field('XP', xp, 'سقف ندارد. بالا رفتن XP، سطح را هم بالا می‌برد.'),
      field('سطح', level, 'با عوض کردنش، XP به ابتدای همان سطح تنظیم می‌شود.'),
      field('تعداد پیام‌ها', msgs), field('دقیقه‌های ویس', vmin),
      el('label', { class: 'field' }, [el('span', {}, 'ایمیل تایید شده'), verified, el('small', { class: 'muted' }, ' تیک بزنی، کاربر بدون لینک ایمیل هم می‌تواند وارد شود.')]),
      msg,
      el('div', { class: 'dialog-actions' }, [el('button', { class: 'btn', type: 'button', onclick: () => dlg.close() }, 'بستن'), el('button', { class: 'btn btn-primary', type: 'submit' }, 'ذخیره')]),
    ]);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      msg.textContent = '';
      const body = {};
      if (username.value.trim() !== u.username) body.username = username.value.trim();
      if (email.value.trim() !== u.email) body.email = email.value.trim();
      if (bio.value.trim() !== (u.bio || '')) body.bio = bio.value.trim();
      if (pw.value) body.password = pw.value;
      if (Number(xp.value) !== u.xp) body.xp = Number(xp.value);
      if (verified.checked !== !!u.email_verified) body.email_verified = verified.checked;
      if (Number(msgs.value) !== u.msg_count) body.msg_count = Number(msgs.value);
      if (Number(vmin.value) !== u.voice_minutes) body.voice_minutes = Number(vmin.value);
      if (!Object.keys(body).length) { dlg.close(); return; }
      try { await api(`/admin/users/${u.id}`, 'PATCH', body); dlg.close(); toast('ذخیره شد', 'success'); done(); }
      catch (err) { msg.textContent = err.message; }
    });
    dlg.append(form);
    dlg.addEventListener('close', () => dlg.remove());
    document.body.append(dlg);
    dlg.showModal();
  }

  function showUsers() {
    const q = el('input', { type: 'search', maxlength: '30', placeholder: 'جستجوی اسم کاربر…', 'aria-label': 'جستجوی کاربر' });
    const list = el('div', { class: 'adm-list' });
    panel.replaceChildren(el('h2', {}, 'کاربرها'), q, list);

    function row(u) {
      const can = !u.self && u.role !== 'owner' && (isOwner || !['admin', 'owner'].includes(u.role));
      const muted = u.muted_until > Date.now() / 1000;
      const info = [
        el('a', { class: 'ulink', href: '/u/' + encodeURIComponent(u.username) }, u.username), ' ',
        badge(ROLE_FA[u.role] || u.role, u.role === 'owner' || u.role === 'admin' ? 'pub' : ''),
        u.online ? badge('آنلاین', 'pub') : null,
        u.blocked ? badge('مسدود' + (u.blocked_reason ? ': ' + u.blocked_reason : '')) : null,
        muted ? badge(u.muted_until > 4e9 ? 'بی‌صدا (دائمی)' : 'بی‌صدا تا ' + fmtTime(u.muted_until)) : null,
        isOwner ? rankBadge(u.rank) : null,
        el('small', { class: 'muted' }, ` سطح ${fmtNum(u.level)}` + (isOwner ? ` · ${fmtNum(u.likes)} پسند · ${fmtNum(u.xp)} XP · ${u.email}` : '')),
      ];
      const actions = [];
      if (can) {
        actions.push(btn(u.blocked ? 'رفع مسدودی' : 'مسدود', async () => {
          let reason = '';
          if (!u.blocked) { reason = (await uiPrompt(`دلیل مسدود کردن ${u.username} (اختیاری):`, '')); if (reason === null) return; }
          else if (!(await uiConfirm(`${u.username} از حالت مسدود خارج شود؟`))) return;
          if (await act(() => api(`/admin/users/${u.id}/block`, 'POST', { blocked: !u.blocked, reason }), u.blocked ? 'رفع مسدودی شد' : 'مسدود شد')) search();
        }, u.blocked ? '' : 'btn-danger'));
        actions.push(btn(muted ? 'برداشتن بی‌صدایی' : 'بی‌صدا در چت عمومی', async () => {
          let minutes = 0;
          if (!muted) {
            const v = (await uiPrompt(`چند دقیقه ${u.username} در چت عمومی بی‌صدا باشد؟ (-۱ = تا وقتی برداشته شود)`, '60'));
            if (v === null) return;
            minutes = Number(v);
            if (!Number.isFinite(minutes)) return toast('عدد نامعتبر', 'error');
          }
          if (await act(() => api(`/admin/users/${u.id}/mute`, 'POST', { minutes }), 'انجام شد')) search();
        }));
        if (isOwner) {
          const sel = el('select', { 'aria-label': 'رول' }, ['member', 'supporter', 'admin'].map((r) => el('option', { value: r }, ROLE_FA[r])));
          sel.value = u.role;
          sel.addEventListener('change', async () => { if (!(await act(() => api(`/admin/users/${u.id}/role`, 'POST', { role: sel.value }), 'رول عوض شد'))) sel.value = u.role; else u.role = sel.value; });
          actions.push(sel);
          actions.push(rankSelect(u));
          actions.push(btn('ویرایش', () => openEdit(u, search)));
          actions.push(btn('حذف حساب', async () => {
            if (!(await uiConfirm(`حساب ${u.username} و همه‌ی روم‌هایش برای همیشه حذف شود؟`))) return;
            if (await act(() => api(`/admin/users/${u.id}`, 'DELETE'), 'حساب حذف شد')) search();
          }, 'btn-danger'));
        }
      } else if (isOwner && u.self) { // the owner can edit their own rank / XP / level / profile (but not block, mute or delete themselves)
        actions.push(rankSelect(u));
        actions.push(btn('ویرایش', () => openEdit(u, search)));
      }
      return el('div', { class: 'adm-row' }, [el('div', { class: 'adm-info' }, info), el('div', { class: 'adm-actions' }, actions)]);
    }

    async function search() {
      try {
        const { users } = await api('/admin/users?q=' + encodeURIComponent(q.value.trim()));
        list.replaceChildren(...(users.length ? users.map(row) : [el('div', { class: 'empty' }, 'کاربری پیدا نشد.')]));
      } catch (e) { fail(e); }
    }
    let t;
    q.addEventListener('input', () => { clearTimeout(t); t = setTimeout(search, 300); });
    ctx.cleanup(() => clearTimeout(t));
    search();
  }

  // ---------- rooms ----------
  async function showRooms() {
    const list = el('div', { class: 'adm-list' });
    panel.replaceChildren(el('h2', {}, 'همه‌ی روم‌ها'), btn('به‌روزرسانی', load), list);
    function row(r) {
      const info = [
        el('b', {}, r.name), ' ',
        r.is_private ? badge('خصوصی') : badge('عمومی', 'pub'),
        r.has_password ? badge('🔒 رمزدار') : null,
        r.chat_locked ? badge('چت بسته') : null,
        el('small', { class: 'muted' }, ` سازنده: ${r.owner} · ${fmtNum(r.members)}/${fmtNum(r.max_players)} عضو · ${fmtNum(r.inside)} نفر داخل · ${fmtTime(r.created_at)}`),
      ];
      const actions = [];
      if (isOwner) {
        actions.push(btn('پاک کردن همه‌ی چت', async () => {
          if (!(await uiConfirm(`همه‌ی پیام‌های چت روم «${r.name}» پاک شود؟ این کار برگشت ندارد.`))) return;
          try { const d = await api(`/admin/rooms/${r.id}/messages`, 'DELETE'); toast(`${fmtNum(d.deleted)} پیام پاک شد`, 'success'); } catch (e) { fail(e); }
        }));
        actions.push(btn('بستن ویس', async () => { if ((await uiConfirm('همه از ویس این روم بیرون بروند؟'))) { await act(() => api(`/admin/rooms/${r.id}/voice-close`, 'POST'), 'ویس بسته شد'); load(); } }));
        actions.push(btn(r.chat_locked ? 'باز کردن چت' : 'بستن چت', async () => { await act(() => api(`/admin/rooms/${r.id}/chat-lock`, 'POST', { locked: !r.chat_locked }), 'انجام شد'); load(); }));
        actions.push(btn('حذف روم', async () => { if ((await uiConfirm(`روم «${r.name}» برای همه حذف شود؟`))) { await act(() => api(`/admin/rooms/${r.id}`, 'DELETE'), 'روم حذف شد'); load(); } }, 'btn-danger'));
      }
      return el('div', { class: 'adm-row' }, [el('div', { class: 'adm-info' }, info), el('div', { class: 'adm-actions' }, actions)]);
    }
    async function load() {
      try { const { rooms } = await api('/admin/rooms'); list.replaceChildren(...(rooms.length ? rooms.map(row) : [el('div', { class: 'empty' }, 'رومی وجود ندارد.')])); }
      catch (e) { fail(e); }
    }
    await load();
  }

  // ---------- global chat (owner): clear everything at once ----------
  function showChat() {
    const clear = btn('پاک کردن همه‌ی چت عمومی', async () => {
      if (!(await uiConfirm('همه‌ی پیام‌های چت عمومی برای همه پاک شود؟ این کار برگشت ندارد.'))) return;
      try { const d = await api('/admin/global-messages', 'DELETE'); toast(`${fmtNum(d.deleted)} پیام پاک شد`, 'success'); } catch (e) { fail(e); }
    }, 'btn-danger');
    panel.replaceChildren(el('h2', {}, 'چت عمومی'),
      el('div', { class: 'adm-danger' }, [el('span', {}, 'همه‌ی پیام‌های چت عمومی یک‌جا پاک می‌شود و برای همه‌ی کسانی که لابی باز دارند همان لحظه خالی می‌شود.'), clear]),
      el('p', { class: 'muted' }, 'پاک کردن تک‌تک پیام‌ها از داخل خود چت عمومی در لابی (دکمه‌ی «حذف» روی هر پیام) انجام می‌شود. چت هر روم را از تب «روم‌ها» پاک کن.'));
  }

  // ---------- logs (owner) ----------
  async function showLogs() {
    const which = el('select', { 'aria-label': 'فایل لاگ' }, [el('option', { value: 'activity' }, 'activity.log (کارهای کاربرها)'), el('option', { value: 'server' }, 'server.log (خود سرور)')]);
    const lines = el('input', { type: 'number', min: '10', max: '1000', value: '200', 'aria-label': 'تعداد خط' });
    const out = el('pre', { class: 'adm-log', dir: 'ltr' });
    const load = async () => {
      try {
        const d = await api(`/admin/logs?file=${which.value}&lines=${encodeURIComponent(lines.value)}`);
        out.textContent = d.text || '(empty)';
        out.scrollTop = out.scrollHeight;
      } catch (e) { fail(e); }
    };
    which.addEventListener('change', load);
    panel.replaceChildren(el('h2', {}, 'لاگ‌ها'), el('div', { class: 'adm-bar' }, [which, el('span', {}, 'تعداد خط:'), lines, btn('به‌روزرسانی', load)]), out);
    await load();
  }

  // ---------- reports (admin + owner) ----------
  async function showReports() {
    let status = 'open';
    const list = el('div', { class: 'adm-list' });
    const bar = el('div', { class: 'tk-seg' });
    const KIND = { room: (r) => `پیام در روم «${r.room_name || '؟'}»`, global: () => 'پیام در چت عمومی', dm: () => 'پیام شخصی', profile: () => 'پروفایل' };
    const STATUS = { open: 'باز', resolved: 'رسیدگی شد', dismissed: 'رد شد' };
    const paintBar = () => bar.replaceChildren(...[['open', 'باز'], ['resolved', 'رسیدگی‌شده'], ['dismissed', 'ردشده'], ['', 'همه']].map(([k, l]) => el('button', { class: 'btn btn-sm' + (status === k ? ' btn-primary' : ''), type: 'button', onclick: () => { status = k; paintBar(); load(); } }, l)));
    function row(r) {
      const handle = (st) => async () => {
        const note = st === 'open' ? '' : await uiPrompt(st === 'resolved' ? 'یادداشت کوتاه از اقدام انجام‌شده (اختیاری):' : 'دلیل رد گزارش (اختیاری):', '');
        if (note === null) return;
        if (await act(() => api(`/admin/reports/${r.id}/handle`, 'POST', { status: st, note }), 'ثبت شد')) load();
      };
      const acts = [el('a', { class: 'btn btn-sm', href: '/u/' + encodeURIComponent(r.target) }, 'پروفایل')];
      if (r.status === 'open') {
        acts.push(btn('بی‌صدا', async () => {
          const v = await uiPrompt(`چند دقیقه ${r.target} در چت عمومی بی‌صدا باشد؟ (-۱ = تا وقتی برداشته شود)`, '60');
          if (v !== null) await act(() => api(`/admin/users/${r.target_id}/mute`, 'POST', { minutes: Number(v) }), 'انجام شد');
        }));
        acts.push(btn('مسدود', async () => {
          const why = await uiPrompt(`دلیل مسدود کردن ${r.target}:`, '');
          if (why !== null) await act(() => api(`/admin/users/${r.target_id}/block`, 'POST', { blocked: true, reason: why }), 'مسدود شد');
        }, 'btn-danger'));
        acts.push(btn('رسیدگی شد', handle('resolved'), 'btn-primary'), btn('رد گزارش', handle('dismissed')));
      } else acts.push(btn('باز کردن دوباره', handle('open')));
      return el('div', { class: 'adm-row rp-row' }, [
        el('div', { class: 'adm-info' }, [
          el('div', {}, [el('b', {}, `#${fmtNum(r.id)} `), badge(KIND[r.kind](r)), ' ', badge(REPORT_REASONS[r.reason] || r.reason, 'pub'), ' ', el('span', { class: 'badge' }, STATUS[r.status])]),
          el('div', {}, ['گزارش‌شده: ', el('a', { href: '/u/' + encodeURIComponent(r.target) }, r.target), ' · گزارش‌دهنده: ', r.reporter,
            el('small', { class: 'muted' }, ` · ${fmtTime(r.created_at)}${r.other_reports ? ` · ${fmtNum(r.other_reports)} گزارش دیگر علیه او` : ''}`)]),
          r.message_body ? el('blockquote', { class: 'report-quote' }, r.message_body) : null,
          r.details ? el('div', {}, ['توضیح گزارش‌دهنده: ', r.details]) : null,
          r.status !== 'open' ? el('small', { class: 'muted' }, `${STATUS[r.status]} توسط ${r.handled_by_name || '؟'}${r.note ? ' — ' + r.note : ''}`) : null,
        ]),
        el('div', { class: 'adm-actions' }, acts),
      ]);
    }
    async function load() {
      try { const { reports } = await api('/admin/reports' + (status ? '?status=' + status : '')); list.replaceChildren(...(reports.length ? reports.map(row) : [el('div', { class: 'empty' }, 'گزارشی وجود ندارد.')])); }
      catch (e) { fail(e); }
    }
    panel.replaceChildren(el('h2', {}, 'گزارش‌ها'), bar, list);
    paintBar();
    await load();
  }

  // ---------- announcement (owner) ----------
  function showAnnounce() {
    const text = el('textarea', { maxlength: '200', rows: '2', placeholder: 'متن کوتاه (حداکثر ۲۰۰ حرف)', 'aria-label': 'متن اعلان' });
    const title = el('input', { type: 'text', maxlength: '80', placeholder: 'عنوان، مثلاً «آپدیت جدید»', 'aria-label': 'عنوان اطلاعیه' });
    const body = el('textarea', { maxlength: '2000', rows: '7', placeholder: 'متن اطلاعیه یا لاگ آپدیت (حداکثر ۲۰۰۰ حرف). خط جدید حفظ می‌شود.', 'aria-label': 'متن اطلاعیه' });
    const list = el('div', { class: 'adm-list' });
    async function loadList() {
      try {
        const { items, total } = await api('/admin/announcements');
        list.replaceChildren(...(items.length ? items.map((a) => el('div', { class: 'adm-row' }, [
          el('div', { class: 'adm-info' }, [el('b', {}, a.title), el('small', { class: 'muted' }, ` ${fmtTime(a.created_at)} · دیده‌شده توسط ${fmtNum(a.seen)} از ${fmtNum(total)} نفر`)]),
          el('div', { class: 'adm-actions' }, [btn('حذف', async () => { if (await uiConfirm('این اطلاعیه حذف شود؟')) { await act(() => api(`/admin/announcements/${a.id}`, 'DELETE'), 'حذف شد'); loadList(); } }, 'btn-danger')]),
        ])) : [el('div', { class: 'empty' }, 'هنوز اطلاعیه‌ای ثبت نکرده‌ای.')]));
      } catch (e) { fail(e); }
    }
    panel.replaceChildren(
      el('h2', {}, 'اطلاعیه‌ی ماندگار (لاگ آپدیت و ...)'),
      el('p', { class: 'muted' }, 'وسط صفحه نمایش داده می‌شود؛ کاربر آنلاین همان لحظه می‌بیند و کاربر آفلاین بار بعد که وارد شد. هر نفر فقط یک بار می‌بیند.'),
      el('div', { class: 'field' }, [title]), el('div', { class: 'field' }, [body]),
      btn('ثبت و نمایش به همه', async () => {
        if (!title.value.trim() || !body.value.trim()) return toast('عنوان و متن را بنویس', 'error');
        if (!(await uiConfirm('این اطلاعیه برای همه نمایش داده شود؟'))) return;
        if (await act(() => api('/admin/announcements', 'POST', { title: title.value, body: body.value }), 'ثبت شد')) { title.value = ''; body.value = ''; loadList(); }
      }, 'btn-primary'),
      list,
      el('hr'),
      el('h2', {}, 'اعلان سریع'), el('p', { class: 'muted' }, 'فقط برای کاربرهای آنلاین، به‌صورت نوتیفیکیشن کوچک (برای آفلاین‌ها نمی‌ماند).'), text,
      btn('ارسال به همه', async () => { if (!text.value.trim()) return; if ((await uiConfirm('این پیام برای همه ارسال شود؟')) && await act(() => api('/admin/announce', 'POST', { text: text.value }), 'ارسال شد')) text.value = ''; }, 'btn-primary'));
    loadList();
  }

  const TABS = [['stats', 'آمار', showStats], ['users', 'کاربرها', showUsers], ['rooms', 'روم‌ها', showRooms], ['reports', 'گزارش‌ها', showReports], ['system', 'سیستم', showSystem]];
  if (isOwner) TABS.push(['chat', 'چت عمومی', showChat], ['logs', 'لاگ‌ها', showLogs], ['announce', 'اعلان', showAnnounce]);
  const tabs = root.querySelector('#adm-tabs');
  function open(key) {
    stopTimer(); stopTimer = () => {};
    for (const b of tabs.children) { b.classList.toggle('btn-primary', b.dataset.key === key); b.setAttribute('aria-selected', String(b.dataset.key === key)); }
    TABS.find((t) => t[0] === key)[2]();
  }
  tabs.replaceChildren(...TABS.map(([key, label]) => el('button', { class: 'btn btn-sm', type: 'button', role: 'tab', 'data-key': key, onclick: () => open(key) }, label)));
  open('stats');
};
