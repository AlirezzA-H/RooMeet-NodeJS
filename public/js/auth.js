(() => {
  const form = $('#form');
  const kind = form.dataset.kind;
  const say = (text, type) => { if (text) toast(text, type === 'ok' ? 'success' : type === 'error' ? 'error' : 'info'); };

  if (kind === 'reset') {
    const token = new URLSearchParams(location.search).get('token');
    if (!token) say('لینک بازیابی نامعتبر است.', 'error');
  }

  // ---- e-mail verification helpers (login + register pages)
  const qs = new URLSearchParams(location.search);
  if (kind === 'login') {
    if (qs.get('verified')) say('ایمیلت تایید شد. حالا می‌توانی وارد شوی.', 'ok');
    if (qs.get('verify') === 'expired') say('لینک تایید نامعتبر یا منقضی شده است (۱۰ دقیقه اعتبار دارد). وارد شو تا لینک جدید برایت ارسال شود.', 'error');
  }
  const latin = (t) => String(t).replace(/[۰-۹]/g, (d) => d.charCodeAt(0) - 0x06F0).replace(/[٠-٩]/g, (d) => d.charCodeAt(0) - 0x0660).replace(/\D/g, '');
  let box = null, timer = null;
  const MSG = {
    link: (email) => `لینک تایید به ${email} ارسال شد؛ روی آن بزن (۱۰ دقیقه اعتبار دارد)، بعد از صفحه‌ی ورود وارد شو.`,
    code: (email) => `کد ۶ رقمی به ${email} ارسال شد. آن را پایین وارد کن (۱۰ دقیقه اعتبار دارد).`,
  };
  // method: 'link' (click the link in the e-mail) or 'code' (type the 6-digit code here). The person can switch at any time.
  function verifyBox(message, vals, method = 'link') {
    if (box) box.remove();
    clearInterval(timer);
    const login = vals.login || vals.username || vals.email;
    const email = vals.email || (String(login).includes('@') ? login : 'ایمیلت');
    const btn = el('button', { class: 'btn', type: 'button' }, 'ارسال دوباره');
    const other = method === 'code' ? 'link' : 'code';
    const swap = el('button', { class: 'btn btn-sm', type: 'button' }, method === 'code' ? 'به‌جای کد، لینک بفرست' : 'به‌جای لینک، کد ۶ رقمی بفرست');
    const note = el('p', { class: 'sub', style: 'margin:.4em 0 0' });
    const kids = [el('p', { style: 'margin:0' }, message)];
    if (method === 'code') {
      const input = el('input', { class: 'code-input', type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: '6', placeholder: '······', dir: 'ltr', 'aria-label': 'کد ۶ رقمی' });
      const ok = el('button', { class: 'btn btn-primary', type: 'button' }, 'تایید کد');
      const confirm = async () => {
        const code = latin(input.value);
        if (code.length !== 6) { say('کد باید ۶ رقم باشد.', 'error'); input.focus(); return; }
        ok.disabled = true;
        try {
          await api('/auth/verify-code', 'POST', { login, password: vals.password, code });
          say('ایمیلت تایید شد. در حال ورود…', 'ok');
          try { await api('/auth/login', 'POST', { login, password: vals.password }); location.href = '/app'; }
          catch { location.href = '/login?verified=1'; }
        } catch (err) { say(err.message, 'error'); input.select(); ok.disabled = false; }
      };
      ok.addEventListener('click', confirm);
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); confirm(); } });
      input.addEventListener('input', () => { input.value = latin(input.value).slice(0, 6); if (input.value.length === 6) ok.focus(); }); // Persian/Arabic digits become 0-9 while typing
      kids.push(el('div', { class: 'code-row' }, [input, ok]));
      setTimeout(() => input.focus(), 50);
    }
    kids.push(el('div', { class: 'verify-actions' }, [btn, swap]), note);
    box = el('div', { class: 'verify-box', role: 'status' }, kids);
    form.after(box);
    let left = 60;
    const tick = () => { btn.disabled = left > 0; swap.disabled = left > 0; note.textContent = left > 0 ? `ارسال دوباره تا ${fmtNum(left)} ثانیه‌ی دیگر ممکن است` : 'ایمیل نرسید؟ پوشه‌ی اسپم را هم نگاه کن، بعد دوباره بفرست.'; };
    const startCountdown = (sec) => { left = sec; tick(); clearInterval(timer); timer = setInterval(() => { left -= 1; tick(); if (left <= 0) clearInterval(timer); }, 1000); };
    startCountdown(60);
    const resend = async (m) => {
      btn.disabled = true; swap.disabled = true;
      try {
        await api('/auth/resend', 'POST', { login, password: vals.password, method: m });
        say(m === 'code' ? 'کد جدید ارسال شد.' : 'لینک تایید ارسال شد.', 'ok');
        if (m !== method) verifyBox(MSG[m](email), vals, m); else startCountdown(60);
      } catch (err) { say(err.message, 'error'); startCountdown(Number(err.data && err.data.wait) || 15); }
    };
    btn.addEventListener('click', () => resend(method));
    swap.addEventListener('click', () => resend(other));
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = form.querySelector('button[type=submit]');
    const v = Object.fromEntries(new FormData(form));
    say('');
    try {
      btn.disabled = true;
      if (kind === 'login') {
        try { await api('/auth/login', 'POST', v); location.href = '/app'; }
        catch (err) { if (err.data && err.data.unverified) { verifyBox(err.message, v, err.data.method === 'code' ? 'code' : 'link'); return; } throw err; }
      }
      else if (kind === 'register') {
        if (v.password !== v.password2) throw new Error('تکرار رمز عبور مطابقت ندارد');
        const d = await api('/auth/register', 'POST', { username: v.username, email: v.email, password: v.password, method: v.method === 'code' ? 'code' : 'link' });
        if (!d.verify) { location.href = '/app'; return; }
        const m = d.method === 'code' ? 'code' : 'link';
        verifyBox(d.mailFailed ? 'حساب ساخته شد ولی ارسال ایمیل تایید ناموفق بود. کمی بعد دکمه‌ی «ارسال دوباره» را بزن.' : 'حساب ساخته شد. ' + MSG[m](v.email), { login: v.email, email: v.email, password: v.password }, m);
        form.querySelectorAll('input').forEach((i) => (i.disabled = true));
        btn.hidden = true;
      } else if (kind === 'forgot') {
        await api('/auth/forgot', 'POST', { email: v.email });
        say('اگر این ایمیل ثبت شده باشد، لینک بازیابی برایش ارسال می‌شود.', 'ok');
      } else if (kind === 'reset') {
        if (v.password !== v.password2) throw new Error('تکرار رمز عبور مطابقت ندارد');
        await api('/auth/reset', 'POST', { token: new URLSearchParams(location.search).get('token') || '', password: v.password });
        say('رمز عبور عوض شد. در حال انتقال به صفحه ورود…', 'ok');
        setTimeout(() => (location.href = '/login'), 1500);
      }
    } catch (err) { say(err.message, 'error'); }
    finally { btn.disabled = false; }
  });
})();
