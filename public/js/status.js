// Public status page: polls /api/status every 15 s.
(() => {
  const $ = (s) => document.querySelector(s);
  const STATE = {
    operational: ['همه‌چیز عادی است', 'سرور و دیتابیس سالم‌اند.', 'ok'],
    degraded: ['کندی یا مشکل جزئی', 'سرور کار می‌کند ولی ممکن است کند باشد یا خطاهایی رخ دهد.', 'warn'],
    down: ['مشکل جدی', 'دیتابیس در دسترس نیست. مشکل در حال بررسی است.', 'bad'],
    unreachable: ['سرور در دسترس نیست', 'نمی‌توانیم به سرور وصل شویم. اینترنت خودت را چک کن؛ اگر درست بود مشکل از سرور است.', 'bad'],
  };
  const Q = { good: ['خوب', 'ok'], fair: ['متوسط', 'warn'], poor: ['ضعیف', 'bad'] };
  const fmtDur = (s) => { const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60); return d ? `${fmtNum(d)} روز و ${fmtNum(h)} ساعت` : h ? `${fmtNum(h)} ساعت و ${fmtNum(m)} دقیقه` : `${fmtNum(m)} دقیقه`; };
  const tile = (label, value) => el('div', { class: 'glass stat' }, [el('b', {}, value), el('span', {}, label)]);

  function chart(history) {
    const box = $('#st-chart');
    if (!history.length) { box.replaceChildren(el('span', { class: 'muted' }, 'هنوز داده‌ای نیست؛ چند دقیقه‌ی دیگر دوباره سر بزن.')); return; }
    const max = Math.max(1, ...history.map((h) => h.online));
    box.replaceChildren(...history.map((h) => el('i', { style: `height:${Math.max(4, Math.round((h.online / max) * 100))}%`, title: `${fmtNum(h.online)} نفر · ${new Date(h.t).toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' })}` })));
  }

  function paint(key, d) {
    const [title, sub, cls] = STATE[key];
    $('#st-title').textContent = title;
    $('#st-sub').textContent = sub;
    $('#st-light').className = 'st-light ' + cls;
    const grid = $('#st-grid');
    if (!d) { grid.replaceChildren(); $('#st-voice').textContent = 'اطلاعاتی در دسترس نیست.'; return; }
    grid.replaceChildren(tile('کاربر آنلاین', fmtNum(d.online)), tile('روم فعال', fmtNum(d.active_rooms)), tile('نفر در ویس', fmtNum(d.in_voice)), tile('مدت کار بی‌وقفه‌ی سرور', fmtDur(d.uptime_s)));
    const v = d.voice, voice = $('#st-voice');
    if (!v.in_voice) voice.textContent = 'الان کسی در ویس نیست؛ کیفیت وقتی اندازه‌گیری می‌شود که کسی در ویس باشد.';
    else if (!v.quality) voice.textContent = `${fmtNum(v.in_voice)} نفر در ویس‌اند؛ اندازه‌گیری در حال انجام است…`;
    else {
      const [label, qc] = Q[v.quality];
      voice.replaceChildren(el('span', { class: 'badge st-q ' + qc }, label), ` · تأخیر ${v.rtt_ms === null ? '؟' : fmtNum(Math.round(v.rtt_ms)) + ' میلی‌ثانیه'}`, ` · افت بسته ${v.loss_pct === null ? '؟' : fmtNum(v.loss_pct) + '٪'}`,
        el('br'), el('small', { class: 'muted' }, `اتصال مستقیم (WebRTC): ${fmtNum(v.webrtc)} · از طریق سرور (WebSocket): ${fmtNum(v.ws)} · ترکیبی: ${fmtNum(v.mixed)} · از ${fmtNum(v.reporting)} نفر اندازه‌گیری شده`));
    }
    chart(d.history || []);
    $('#st-updated').textContent = 'آخرین به‌روزرسانی: ' + new Date(d.time).toLocaleTimeString('fa-IR');
  }
  async function load() {
    try { const r = await fetch('/api/status', { cache: 'no-store' }); if (!r.ok) throw new Error(); const d = await r.json(); paint(d.status, d); }
    catch { paint('unreachable', null); }
  }
  load();
  setInterval(() => { if (!document.hidden) load(); }, 15000);
})();
