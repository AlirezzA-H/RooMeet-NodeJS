// Personal settings (theme + notifications + XP messages). Everything is saved on THIS device (localStorage) and applies at once.
Views.settings = async function (ctx) {
  const { root } = ctx;
  document.title = 'تنظیمات | SQuaD RooM';

  const toggle = (key, title, hint, opts = {}) => {
    const input = el('input', { type: 'checkbox', 'aria-label': title });
    input.checked = !!Prefs.get(key);
    input.addEventListener('change', () => { Prefs.set(key, input.checked); if (opts.onChange) opts.onChange(input.checked); paintDisabled(); });
    const row = el('label', { class: 'set-row', 'data-master': opts.master || '' }, [
      el('span', {}, [el('b', {}, title), hint ? el('small', {}, hint) : null]),
      el('span', { class: 'sw' }, [input, el('i')]),
    ]);
    row._input = input;
    return row;
  };
  const paintDisabled = () => {
    for (const r of root.querySelectorAll('.set-row[data-master]')) r.classList.toggle('disabled', r.dataset.master && !Prefs.get(r.dataset.master));
  };

  // ---- theme
  const themeBtns = THEMES.map((t) => {
    const b = el('button', { class: 'theme-opt', type: 'button', 'aria-pressed': String(Prefs.get('theme') === t.id) }, [
      el('span', { class: 'sw2', style: `background:linear-gradient(135deg,${t.a},${t.b}),${t.bg};` }),
      el('span', {}, t.name),
    ]);
    b.addEventListener('click', () => {
      Prefs.set('theme', t.id);
      for (const x of themeBtns) x.setAttribute('aria-pressed', String(x === b));
    });
    return b;
  });
  const lite = el('input', { type: 'checkbox', 'aria-label': 'حالت سبک' });
  lite.checked = document.documentElement.classList.contains('lite');
  lite.addEventListener('change', () => $('#lite-btn') && $('#lite-btn').click());

  // ---- notifications
  const sample = () => showRoomNotice({ kind: 'message', roomId: 0, roomName: 'روم نمونه', from: 'یک دوست', body: 'سلام! این یک نوتیف آزمایشی است' }, () => {});
  const nBell = toggle('n.master', 'اعلان‌های روم‌ها', 'خاموش = هیچ اعلان پیام/ورود/خروجی نمی‌آید (همان دکمه‌ی 🔔 بالای صفحه)', {
    onChange: (on) => { const b = $('#notif-btn'); if (b) { b.textContent = on ? '🔔' : '🔕'; b.classList.toggle('on', on); } if (on) askSystemNotify(); },
  });

  // ---- who can send me direct messages (saved on the server, applies to every device)
  const dmSel = el('select', { 'aria-label': 'چه کسی می‌تواند پیام شخصی بدهد' }, [el('option', { value: 'everyone' }, 'همه'), el('option', { value: 'friends' }, 'فقط دوستانم')]);
  api('/dm/meta/policy').then((d) => { if (ctx.alive) dmSel.value = d.policy; }).catch(() => {});
  dmSel.addEventListener('change', async () => {
    try { await api('/dm/meta/policy', 'PUT', { policy: dmSel.value }); toast(dmSel.value === 'friends' ? 'حالا فقط دوستانت می‌توانند پیام شخصی بدهند' : 'همه می‌توانند پیام شخصی بدهند', 'success'); }
    catch (e) { toast(e.message, 'error'); }
  });
  const dmCard = el('section', { class: 'glass card-pad set-card' }, [
    el('h2', {}, 'پیام شخصی'),
    el('label', { class: 'set-row' }, [el('span', {}, [el('b', {}, 'چه کسی می‌تواند به من پیام شخصی بدهد؟'), el('small', {}, 'این تنظیم روی سرور ذخیره می‌شود و برای همه‌ی دستگاه‌هایت اعمال می‌شود. هر پیام آزاردهنده را می‌شود گزارش کرد.')]), dmSel]),
  ]);

  // ---- app install (PWA) + push notifications (this device)
  const installBox = el('div', { class: 'set-actions' });
  const paintInstall = () => {
    if (PWA.installed()) { installBox.replaceChildren(el('p', { class: 'muted' }, '✓ برنامه روی این دستگاه نصب است.')); return; }
    if (PWA.canPrompt()) { installBox.replaceChildren(el('button', { class: 'btn btn-primary', type: 'button', onclick: async () => { if (await PWA.install()) toast('نصب شد', 'success'); } }, '⬇ نصب برنامه روی این دستگاه')); return; }
    installBox.replaceChildren(el('p', { class: 'muted' }, PWA.isIos()
      ? 'روی آیفون/آیپد: در Safari دکمه‌ی اشتراک‌گذاری (Share) را بزن و «Add to Home Screen» را انتخاب کن.'
      : 'اگر دکمه‌ی نصب نمی‌آید: از منوی مرورگر (⋮) گزینه‌ی «Install app / نصب برنامه» یا «Add to Home screen» را بزن. (در حالت ناشناس یا مرورگرهای قدیمی ممکن نیست.)'));
  };
  paintInstall();
  const offPWA = PWA.onChange(paintInstall);
  ctx.cleanup(offPWA);

  const pushRows = el('div', {});
  const pushBtns = el('div', { class: 'set-actions' });
  const pushStatus = el('p', { class: 'sub' });
  const PUSH_CATS = [['dm', 'پیام شخصی'], ['room', 'پیام در روم‌هایم'], ['reply', 'پاسخ به پیام‌هایم'], ['friend', 'درخواست دوستی'], ['ticket', 'پاسخ پشتیبانی به تیکتم']];
  async function paintPush() {
    if (!ctx.alive) return;
    if (!Push.supported()) {
      pushStatus.textContent = PWA.isIos() && !PWA.installed()
        ? 'روی آیفون، اعلان پوش فقط بعد از نصب برنامه (Add to Home Screen) و iOS 16.4 به بالا کار می‌کند.'
        : 'این مرورگر از اعلان پوش پشتیبانی نمی‌کند.';
      pushRows.replaceChildren(); pushBtns.replaceChildren(); return;
    }
    const on = await Push.isOn();
    const perm = Push.permission();
    pushStatus.textContent = on ? '✓ اعلان پوش روی این دستگاه روشن است: حتی وقتی سایت بسته است یا آفلاینی اعلان می‌گیری.'
      : perm === 'denied' ? 'اجازه‌ی اعلان در مرورگر بسته شده. از تنظیمات سایت در مرورگر (آیکون قفل کنار آدرس) اجازه‌ی Notifications را بده.'
      : 'اعلان پوش خاموش است. با روشن کردنش حتی وقتی سایت بسته است برای پیام شخصی، پاسخ‌ها و روم‌هایت اعلان می‌گیری.';
    const p = Push.prefs();
    pushRows.replaceChildren(...(on ? PUSH_CATS.map(([k, label]) => {
      const input = el('input', { type: 'checkbox', 'aria-label': label }); input.checked = p[k];
      input.addEventListener('change', async () => { try { await Push.setPref(k, input.checked); } catch (e) { toast(e.message, 'error'); } });
      return el('label', { class: 'set-row' }, [el('span', {}, [el('b', {}, label)]), el('span', { class: 'sw' }, [input, el('i')])]);
    }) : []));
    pushBtns.replaceChildren(...(on ? [
      el('button', { class: 'btn btn-sm', type: 'button', onclick: async (e) => { e.target.disabled = true; try { await Push.test(); toast('اعلان آزمایشی فرستاده شد', 'success'); } catch (err) { toast(err.message, 'error'); } e.target.disabled = false; } }, 'ارسال اعلان آزمایشی'),
      el('button', { class: 'btn btn-sm btn-danger', type: 'button', onclick: async () => { await Push.disable(); toast('اعلان پوش خاموش شد'); paintPush(); } }, 'خاموش کردن'),
    ] : perm === 'denied' ? [] : [
      el('button', { class: 'btn btn-primary', type: 'button', onclick: async (e) => { e.target.disabled = true; try { await Push.enable(); toast('اعلان پوش روشن شد', 'success'); } catch (err) { toast(err.message, 'error'); } paintPush(); } }, '🔔 روشن کردن اعلان پوش'),
    ]));
  }
  paintPush();
  const pwaCard = el('section', { class: 'glass card-pad set-card' }, [
    el('h2', {}, 'برنامه و اعلان پوش'),
    el('p', { class: 'sub' }, 'سایت را مثل یک برنامه روی گوشی یا کامپیوتر نصب کن و اعلان‌ها را حتی بدون باز بودن سایت بگیر. این بخش فقط برای همین دستگاه است.'),
    installBox, pushStatus, pushRows, pushBtns,
  ]);

  root.replaceChildren(el('div', { class: 'set-wrap' }, [
    el('h1', {}, '⚙ تنظیمات'),
    el('p', { class: 'sub' }, 'این تنظیمات فقط روی همین دستگاه/مرورگر ذخیره می‌شوند و همان لحظه اعمال می‌شوند.'),

    el('section', { class: 'glass card-pad set-card' }, [
      el('h2', {}, 'تم و ظاهر'),
      el('p', { class: 'sub' }, 'رنگ سایت را انتخاب کن.'),
      el('div', { class: 'themes' }, themeBtns),
      el('label', { class: 'set-row' }, [
        el('span', {}, [el('b', {}, 'حالت سبک'), el('small', {}, 'بدون انیمیشن و محو‌سازی؛ مناسب گوشی و سیستم ضعیف')]),
        el('span', { class: 'sw' }, [lite, el('i')]),
      ]),
    ]),

    el('section', { class: 'glass card-pad set-card' }, [
      el('h2', {}, 'اعلان‌های روم‌ها'),
      el('p', { class: 'sub' }, 'فقط وقتی می‌آید که داخل صفحه‌ی همان روم نباشی. با کلیک روی اعلان وارد روم می‌شوی.'),
      nBell,
      toggle('x.typing', 'نمایش «در حال نوشتن» من به بقیه', 'خاموش = وقتی چیزی تایپ می‌کنی دیگران نمی‌بینند (تو همچنان نوشتن بقیه را می‌بینی)', {}),
      toggle('n.dm', 'پیام شخصی جدید', 'وقتی کسی برایت پیام شخصی می‌فرستد و داخل آن گفتگو نیستی', { master: 'n.master' }),
      toggle('n.reply', 'پاسخ به پیام‌های من', 'وقتی کسی در روم یا چت عمومی به پیامت ریپلای می‌کند', { master: 'n.master' }),
      toggle('n.message', 'پیام جدید در روم', 'وقتی کسی در رومی که عضوش هستی پیام می‌دهد', { master: 'n.master' }),
      toggle('n.join', 'ورود کاربران', 'وقتی کسی وارد روم می‌شود', { master: 'n.master' }),
      toggle('n.leave', 'خروج کاربران', 'وقتی کسی از روم خارج می‌شود', { master: 'n.master' }),
      toggle('n.system', 'اعلان سیستم (وقتی تب پنهان است) و پیام‌های مدیریت', 'اعلان روی دسکتاپ/گوشی، و اطلاعیه‌هایی که مدیر برای همه می‌فرستد', { master: 'n.master' }),
      toggle('n.sound', 'صدای اعلان', 'یک بوق کوتاه همراه هر اعلان', { master: 'n.master' }),
      el('div', { class: 'set-actions' }, [el('button', { class: 'btn btn-sm', type: 'button', onclick: sample }, 'نمایش یک اعلان آزمایشی')]),
    ]),

    dmCard, pwaCard,

    el('section', { class: 'glass card-pad set-card' }, [
      el('h2', {}, 'اعلان‌های تجربه (XP)'),
      el('p', { class: 'sub' }, 'امتیاز در هر حالت جمع می‌شود؛ این‌ها فقط نمایش اعلانش را تعیین می‌کنند.'),
      toggle('x.master', 'نمایش اعلان‌های XP', 'خاموش = هیچ اعلان امتیازی نمی‌آید'),
      toggle('x.chat', 'چت کردن', null, { master: 'x.master' }),
      toggle('x.voice', 'حضور در ویس', null, { master: 'x.master' }),
      toggle('x.daily', 'پاداش ورود روزانه', null, { master: 'x.master' }),
      toggle('x.level', 'رسیدن به لول جدید', 'تبریک رفتن به لول بالاتر', {}),
      toggle('x.always', 'حتی وقتی AFK هستم یا تب پنهان است', 'پیش‌فرض: اعلان XP فقط وقتی نشان داده می‌شود که واقعاً پشت سایتی', { master: 'x.master' }),
    ]),

    el('div', { class: 'set-actions' }, [
      el('button', { class: 'btn btn-danger', type: 'button', onclick: async () => {
        if (!(await uiConfirm('همه‌ی تنظیمات به حالت پیش‌فرض برگردد؟'))) return;
        Prefs.reset(); Views.settings(ctx); const b = $('#notif-btn'); if (b) { b.textContent = '🔔'; b.classList.add('on'); }
        toast('تنظیمات به حالت پیش‌فرض برگشت', 'success');
      } }, 'بازگشت به پیش‌فرض'),
    ]),
  ]));
  paintDisabled();
};
