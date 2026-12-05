// PWA: registers the service worker, handles "install as an app", and Web Push subscriptions (Push.*, used by the settings page).
const PWA = (() => {
  const state = { deferred: null, listeners: new Set() };
  const standalone = () => (window.matchMedia && matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true;
  const emit = () => state.listeners.forEach((f) => { try { f(); } catch { /* ignore */ } });

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => { /* private mode / blocked: the site works without it */ }));
    // a tap on a push notification: let the single-page app move there (keeps voice chat connected)
    navigator.serviceWorker.addEventListener('message', (e) => {
      if (e.data && e.data.type === 'navigate' && typeof e.data.url === 'string' && e.data.url.startsWith('/')) {
        if (window.App && App.navigate) App.navigate(e.data.url); else location.href = e.data.url;
      }
    });
  }
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); state.deferred = e; emit(); });
  window.addEventListener('appinstalled', () => { state.deferred = null; emit(); });

  return {
    onChange(fn) { state.listeners.add(fn); return () => state.listeners.delete(fn); },
    installed: standalone,
    canPrompt: () => !!state.deferred,
    isIos: () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1),
    async install() {
      if (!state.deferred) return false;
      state.deferred.prompt();
      const r = await state.deferred.userChoice.catch(() => ({}));
      state.deferred = null; emit();
      return r.outcome === 'accepted';
    },
  };
})();

const Push = (() => {
  const store = {
    get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
    set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } },
  };
  const CATS = ['dm', 'room', 'reply', 'friend', 'ticket'];
  const prefs = () => { let p = {}; try { p = JSON.parse(store.get('push.prefs') || '{}') || {}; } catch { /* default */ } return Object.fromEntries(CATS.map((c) => [c, p[c] !== false])); };
  const key = (b64) => { const s = atob(b64.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (b64.length % 4)) % 4)); return Uint8Array.from(s, (c) => c.charCodeAt(0)); };
  const sameKey = (sub, b64) => { const k = sub.options && sub.options.applicationServerKey; if (!k) return false; const a = new Uint8Array(k), b = key(b64); return a.length === b.length && a.every((v, i) => v === b[i]); };
  const ready = () => navigator.serviceWorker.ready;
  const current = async () => (await ready()).pushManager.getSubscription();

  return {
    supported: () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window,
    permission: () => ('Notification' in window ? Notification.permission : 'denied'),
    prefs,
    async isOn() { try { return Push.permission() === 'granted' && !!(await current()); } catch { return false; } },
    async enable() {
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') throw new Error(perm === 'denied' ? 'اجازه‌ی اعلان در مرورگر بسته است. از تنظیمات سایت در مرورگر باز کن.' : 'اجازه‌ی اعلان داده نشد.');
      const { publicKey } = await api('/push/key');
      const reg = await ready();
      let sub = await reg.pushManager.getSubscription();
      if (sub && !sameKey(sub, publicKey)) { await sub.unsubscribe(); sub = null; }
      if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key(publicKey) });
      await api('/push/subscribe', 'POST', { subscription: sub.toJSON(), prefs: prefs() });
      store.set('push.on', '1');
    },
    async disable() {
      store.set('push.on', '0');
      const sub = await current().catch(() => null);
      if (sub) { await api('/push/unsubscribe', 'POST', { endpoint: sub.endpoint }).catch(() => {}); await sub.unsubscribe().catch(() => {}); }
    },
    async setPref(cat, on) {
      const p = prefs(); p[cat] = on; store.set('push.prefs', JSON.stringify(p));
      const sub = await current().catch(() => null);
      if (sub) await api('/push/prefs', 'POST', { endpoint: sub.endpoint, prefs: p });
    },
    // at every start of the app: keep this device registered for the logged-in user (a server key change or another account on this browser)
    async sync() {
      try {
        if (!Push.supported() || store.get('push.on') !== '1' || Push.permission() !== 'granted') return;
        const sub = await current();
        if (!sub) return store.set('push.on', '0');
        const { publicKey } = await api('/push/key');
        if (!sameKey(sub, publicKey)) { await sub.unsubscribe(); return Push.enable(); }
        await api('/push/subscribe', 'POST', { subscription: sub.toJSON(), prefs: prefs() });
      } catch { /* offline: next time */ }
    },
    test: () => api('/push/test', 'POST'),
  };
})();
