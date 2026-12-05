Views.dashboard = async function (ctx) {
  const { root, socket } = ctx;
  const $ = (s) => root.querySelector(s);
  document.title = 'داشبورد | SQuaD RooM';

  let data;
  try { data = await api('/me'); } catch { location.href = '/login'; return; }
  if (!ctx.alive) return;

  root.innerHTML = `
    <div class="dash">
      <section class="glass profile-card">
        <div id="d-avatar"></div>
        <div>
          <h1 id="d-name">…</h1>
          <div class="level-line">
            <span id="d-level"></span>
            <div class="xpbar" role="progressbar" aria-label="پیشرفت تا لول بعدی" aria-valuemin="0" aria-valuemax="100"><i id="d-bar"></i></div>
            <span class="xp-text" id="d-xp"></span>
          </div>
          <p class="sub" id="d-rank"></p>
          <p class="sub" id="d-since"></p>
        </div>
        <div class="avatar-actions">
          <button class="btn btn-primary" id="av-up" type="button">تغییر آواتار</button>
          <a class="btn" id="pub-link" href="#">پروفایل عمومی من</a>
          <button class="btn btn-sm btn-danger" id="av-del" type="button">حذف آواتار</button>
          <input type="file" id="av-file" accept="image/png,image/jpeg,image/webp,image/gif" hidden>
        </div>
      </section>

      <section class="stats-grid">
        <div class="glass stat"><b id="s-msg">۰</b><span>پیام ارسال‌شده</span></div>
        <div class="glass stat"><b id="s-voice">۰</b><span>دقیقه ویس</span></div>
        <div class="glass stat"><b id="s-hours">۰</b><span>ساعت آنلاین</span></div>
        <div class="glass stat"><b id="s-likes">۰</b><span>پسند دریافتی</span></div>
      </section>

      <section class="glass card-pad">
        <h2>درباره من</h2>
        <label for="bio" class="sr">درباره من</label>
        <textarea id="bio" maxlength="160" placeholder="چند کلمه درباره خودت (حداکثر ۱۶۰ کاراکتر)"></textarea>
        <div style="display:flex;gap:12px;align-items:center;margin-top:10px;flex-wrap:wrap">
          <button class="btn btn-primary" id="bio-save" type="button">ذخیره</button>
        </div>
      </section>

      <section class="glass card-pad how">
        <h2>امتیاز تجربه (XP) را چطور بگیرم؟</h2>
        <ul>
          <li><b>پاداش ورود روزانه:</b> ۱۰ امتیاز، اولین بار که هر روز وارد می‌شوی.</li>
          <li><b>پیام در چت:</b> ۱ امتیاز، حداکثر یک بار در هر ۱۰ ثانیه.</li>
          <li><b>ویس:</b> ۲ امتیاز در هر دقیقه، وقتی حداقل یک نفر دیگر هم در همان ویس باشد.</li>
        </ul>
      </section>

      <section class="glass card-pad how">
        <h2>رنک چطور بالا می‌رود؟</h2>
        <ul>
          <li>رنک از روی «پسند» بازیکن‌هایی است که با تو بازی کرده‌اند: برنز ۱، نقره ۵، طلا ۱۵، پلاتینیوم ۴۰، الماس ۱۰۰، مستر ۲۵۰ پسند.</li>
          <li>هر نفر فقط یک پسند می‌تواند بدهد و فقط بعد از اینکه حداقل یک دقیقه هم‌زمان با تو در یک روم یا ویس بوده باشد.</li>
          <li>ساعت آنلاین فقط زمانی حساب می‌شود که فعال باشی (AFK و آفلاین حساب نمی‌شود).</li>
        </ul>
      </section>
    </div>`;

  function render(d) {
    const { user, level, stats, rank } = d;
    $('#d-avatar').replaceChildren(avatarEl(user, 96));
    $('#d-name').textContent = user.username;
    $('#d-level').replaceChildren(levelBadge(level.level), ' ', rankBadge(rank.tier) || el('span', { class: 'muted' }, 'بدون رنک'));
    $('#pub-link').href = '/u/' + encodeURIComponent(user.username);
    $('#d-rank').textContent = rank.manual ? `${fmtNum(rank.likes)} پسند دریافت کرده‌ای. رنک تو را مدیریت سایت تعیین کرده است.` : rank.next
      ? `${fmtNum(rank.likes)} پسند دریافت کرده‌ای. ${fmtNum(rank.next.at - rank.likes)} پسند دیگر تا رنک «${RANKS[rank.next.tier]}»`
      : `${fmtNum(rank.likes)} پسند دریافت کرده‌ای. بالاترین رنک را داری`;
    $('#d-bar').style.width = level.pct + '%';
    $('.xpbar', root).setAttribute('aria-valuenow', String(level.pct));
    $('#d-xp').textContent = `${fmtNum(level.xp)} / ${fmtNum(level.next)} XP`;
    $('#d-since').textContent = 'عضو از ' + new Date(user.created_at * 1000).toLocaleDateString('fa-IR', { year: 'numeric', month: 'long', day: 'numeric' });
    $('#s-msg').textContent = fmtNum(stats.messages);
    $('#s-voice').textContent = fmtNum(stats.voice_minutes);
    $('#s-hours').textContent = fmtNum(stats.online_hours);
    $('#s-likes').textContent = fmtNum(rank.likes);
    if (document.activeElement !== $('#bio')) $('#bio').value = user.bio;
    $('#av-del').hidden = !user.av;
  }
  async function refresh() { try { const d = await api('/me'); if (ctx.alive) { data = d; render(d); } } catch { /* ignore */ } }
  render(data);
  ctx.on('level:up', () => setTimeout(refresh, 300));

  // ---- bio
  $('#bio-save').addEventListener('click', async () => {
    try { await api('/me', 'PATCH', { bio: $('#bio').value }); toast('ذخیره شد', 'success'); }
    catch (err) { toast(err.message, 'error'); }
  });

  // ---- avatar: crop to a square, resize to 256x256 JPEG in the browser, then upload
  async function toJpeg256(file) {
    if (!file.type.startsWith('image/')) throw new Error('فایل باید تصویر باشد');
    if (file.size > 10 * 1024 * 1024) throw new Error('حجم تصویر زیاد است (حداکثر ۱۰ مگابایت)');
    let bmp;
    try { bmp = await createImageBitmap(file); } catch { throw new Error('این تصویر خوانده نشد'); }
    const size = 256, c = document.createElement('canvas');
    c.width = c.height = size;
    const side = Math.min(bmp.width, bmp.height);
    const g = c.getContext('2d');
    g.fillStyle = '#110d22'; g.fillRect(0, 0, size, size); // transparent PNGs get a dark background
    g.drawImage(bmp, (bmp.width - side) / 2, (bmp.height - side) / 2, side, side, 0, 0, size, size);
    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.85));
    if (!blob) throw new Error('تبدیل تصویر ناموفق بود');
    return blob;
  }

  $('#av-up').addEventListener('click', () => $('#av-file').click());
  $('#av-file').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    toast('در حال آپلود…');
    try {
      const blob = await toJpeg256(file);
      const res = await fetch('/api/me/avatar', {
        method: 'PUT', credentials: 'same-origin', body: blob,
        headers: { 'Content-Type': 'image/jpeg', 'X-Requested-With': 'fetch' },
      });
      const out = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(out.error || 'آپلود ناموفق بود');
      toast('آواتار عوض شد', 'success');
      await refresh();
      App.refreshMe();
    } catch (err) { toast(err.message, 'error'); }
  });
  $('#av-del').addEventListener('click', async () => {
    if (!(await uiConfirm('آواتار حذف شود؟'))) return;
    try { await api('/me/avatar', 'DELETE'); toast('آواتار حذف شد', 'success'); await refresh(); App.refreshMe(); }
    catch (err) { toast(err.message, 'error'); }
  });
};
