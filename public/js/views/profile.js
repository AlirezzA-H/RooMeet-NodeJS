Views.profile = async function (ctx) {
  const { root } = ctx;
  const $ = (s) => root.querySelector(s);
  const username = ctx.params[0];

  root.innerHTML = `
    <div class="dash">
      <section class="glass profile-card" id="p-card" style="grid-template-columns:auto 1fr">
        <div id="p-avatar"></div>
        <div>
          <h1 id="p-name">…</h1>
          <div class="rank-line" id="p-badges"></div>
          <p class="sub" id="p-next"></p>
          <p class="sub" id="p-since"></p>
          <p id="p-bio" hidden style="margin:.6em 0 0;overflow-wrap:anywhere"></p>
        </div>
      </section>

      <section class="stats-grid" id="p-stats" style="grid-template-columns:repeat(3,1fr)">
        <div class="glass stat"><b id="p-msg">۰</b><span>پیام ارسال‌شده</span></div>
        <div class="glass stat"><b id="p-voice">۰</b><span>دقیقه ویس</span></div>
        <div class="glass stat"><b id="p-hours">۰</b><span>ساعت آنلاین</span></div>
      </section>

      <section class="glass card-pad" id="p-review"></section>

      <section class="glass card-pad" id="p-list">
        <h2>نظر بازیکن‌ها</h2>
        <div id="p-reviews"></div>
      </section>
    </div>`;

  const date = (s) => new Date(s * 1000).toLocaleDateString('fa-IR', { year: 'numeric', month: 'long', day: 'numeric' });

  async function load() {
    let d;
    try { d = await api('/users/' + encodeURIComponent(username)); }
    catch (e) {
      if (!ctx.alive) return;
      if (e.status === 404) {
        $('#p-card').replaceChildren(el('div', { class: 'empty' }, 'این کاربر پیدا نشد.'));
        $('#p-stats').hidden = true; $('#p-review').hidden = true; $('#p-list').hidden = true;
      } else toast(e.message, 'error');
      return;
    }
    if (ctx.alive) render(d);
  }

  function render(d) {
    const { user, level, rank, stats } = d;
    document.title = user.username + ' | SQuaD RooM';
    $('#p-avatar').replaceChildren(avatarEl(user, 96));
    $('#p-name').textContent = user.username;
    $('#p-badges').replaceChildren(
      levelBadge(level.level),
      rankBadge(rank.tier) || el('span', { class: 'muted' }, 'بدون رنک'),
      el('span', { class: 'likes', title: 'تعداد پسند' }, [thumbIcon(), ' ', fmtNum(rank.likes)]),
    );
    $('#p-next').textContent = rank.manual ? '' : rank.next
      ? `${fmtNum(rank.next.at - rank.likes)} پسند دیگر تا رنک «${RANKS[rank.next.tier]}»`
      : 'بالاترین رنک';
    $('#p-since').textContent = 'عضو از ' + date(user.created_at);
    $('#p-bio').textContent = user.bio;
    $('#p-bio').hidden = !user.bio;
    $('#p-msg').textContent = fmtNum(stats.messages);
    $('#p-voice').textContent = fmtNum(stats.voice_minutes);
    $('#p-hours').textContent = fmtNum(stats.online_hours);
    renderReviewBox(d);
    renderReviews(d);
    const old = $('#p-report'); if (old) old.remove();
    const oldF = $('#p-actions'); if (oldF) oldF.remove();
    if (!d.is_me) {
      const bar = el('div', { id: 'p-actions', class: 'form-row' });
      $('#p-bio').after(bar);
      Friends.profileButton(user.username).then((fb) => { if (fb && ctx.alive && bar.isConnected) bar.prepend(fb); });
      bar.append(el('a', { class: 'btn btn-sm', style: 'margin-top:.6em', href: '/messages/' + encodeURIComponent(user.username) }, '✉ پیام شخصی'));
      bar.append(el('button', { id: 'p-report', class: 'btn btn-sm', type: 'button', style: 'margin-top:.6em', onclick: () => openReport({ type: 'profile', username: user.username }) }, '⚑ گزارش این کاربر'));
    }
  }

  function renderReviewBox(d) {
    const box = $('#p-review');
    if (d.is_me) {
      box.replaceChildren(el('h2', {}, 'این پروفایل خودت است'),
        el('p', { class: 'muted' }, 'بعد از اینکه با کسی هم‌زمان داخل یک روم بازی کردی، او می‌تواند اینجا پسند و نظر بگذارد.'),
        el('a', { class: 'btn', href: '/dashboard' }, 'ویرایش پروفایل'));
      return;
    }
    if (!d.can_review) {
      box.replaceChildren(el('h2', {}, 'نظر شما'), el('p', { class: 'muted' }, d.reason));
      return;
    }
    let liked = d.my_review ? d.my_review.liked : false;
    const likeBtn = el('button', { class: 'btn like-btn' + (liked ? ' liked' : ''), type: 'button', 'aria-pressed': String(liked), onclick: () => {
      liked = !liked;
      likeBtn.classList.toggle('liked', liked);
      likeBtn.setAttribute('aria-pressed', String(liked));
    } }, [thumbIcon(), ' از بازی با او راضی بودم']);
    const body = el('textarea', { maxlength: '200', placeholder: 'یک نظر کوتاه (اختیاری، حداکثر ۲۰۰ کاراکتر)', 'aria-label': 'نظر' });
    body.value = d.my_review ? d.my_review.body : '';
    const save = el('button', { class: 'btn btn-primary', type: 'button', onclick: async () => {
      save.disabled = true;
      try {
        await api(`/users/${encodeURIComponent(username)}/review`, 'PUT', { liked, body: body.value });
        toast('نظرت ثبت شد', 'success');
        await load();
      } catch (err) { toast(err.message, 'error'); save.disabled = false; }
    } }, 'ثبت');
    const row = [save];
    if (d.my_review) row.push(el('button', { class: 'btn btn-sm btn-danger', type: 'button', onclick: async () => {
      if (!(await uiConfirm('نظر و پسندت حذف شود؟'))) return;
      try { await api(`/users/${encodeURIComponent(username)}/review`, 'DELETE'); toast('حذف شد', 'success'); await load(); }
      catch (err) { toast(err.message, 'error'); }
    } }, 'حذف نظر من'));
    box.replaceChildren(el('h2', {}, 'نظر شما'), likeBtn, el('div', { class: 'field', style: 'margin-top:12px' }, body), el('div', { class: 'form-row' }, row));
  }

  function renderReviews(d) {
    const list = $('#p-reviews');
    if (!d.reviews.length) { list.replaceChildren(el('p', { class: 'muted' }, 'هنوز نظری ثبت نشده.')); return; }
    list.replaceChildren(...d.reviews.map((r) => el('div', { class: 'review' }, [
      avatarEl({ id: r.user_id, username: r.username, av: r.av }, 36),
      el('div', { class: 'review-main' }, [
        el('div', { class: 'review-head' }, [
          el('a', { class: 'ulink', href: '/u/' + encodeURIComponent(r.username) }, r.username),
          levelBadge(r.level, true),
          r.liked ? el('span', { class: 'thumb on', title: 'پسندید' }, thumbIcon()) : null,
          el('time', {}, date(r.updated_at)),
        ]),
        el('p', {}, r.body),
      ]),
      d.is_me ? el('button', { class: 'btn btn-sm btn-danger', type: 'button', onclick: async () => {
        if (!(await uiConfirm('این نظر از پروفایلت حذف شود؟ (پسند او حفظ می‌شود)'))) return;
        try { await api('/me/reviews/' + r.user_id, 'DELETE'); await load(); } catch (err) { toast(err.message, 'error'); }
      } }, 'حذف نظر') : null,
    ])));
  }

  ctx.on('toast', () => setTimeout(() => { if (ctx.alive) load(); }, 400)); // someone just liked/commented: refresh
  await load();
};
