(async () => {
  // live numbers
  try {
    const s = await api('/stats');
    $('#s-online').textContent = fmtNum(s.online);
    $('#s-rooms').textContent = fmtNum(s.rooms);
    $('#s-users').textContent = fmtNum(s.users);
    document.querySelectorAll('[data-online]').forEach((e) => { e.textContent = fmtNum(s.online); });
  } catch { /* ignore */ }

  // logged-in visitors get a direct button
  try {
    await api('/auth/me');
    $('#nav').replaceChildren(
      el('span', { class: 'chip' }, [el('i', { class: 'live' }), el('b', { 'data-online': '' }, $('#s-online').textContent), ' آنلاین']),
      el('a', { class: 'btn btn-sm btn-primary', href: '/app' }, 'ورود به لابی'));
    $('#cta').replaceChildren(el('a', { class: 'btn btn-primary btn-lg', href: '/app' }, 'ورود به لابی'));
    $('#band-cta').href = '/app';
    $('#band-cta').textContent = 'ورود به لابی';
  } catch { /* guest */ }
})();
