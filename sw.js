// sw.js: maneja los botones de la notificación, aunque la página esté cerrada.
importScripts('core.js?v=5');

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

async function show(c, last, lines, opts) {
  const n = buildNotification(c, last, lines, opts);
  await self.registration.showNotification(n.title, n.options);
}
async function tellPages() {
  const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  list.forEach(cl => cl.postMessage({ type: 'changed' }));
}
async function openPage() {
  const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  for (const cl of list) if ('focus' in cl) return cl.focus();
  return self.clients.openWindow(BASE_URL);
}

async function handle(action, data) {
  if (!configured) return;
  if (data.state === 'login') return openPage();
  let c = null;
  try {
    c = await getCurrent();
    const last = await getLast();

    if (action === 'drop' || action === 'keep') {
      // Protección: si la canción cambió desde que se mostró la notificación, no se mueve nada.
      if (!c || c.uri !== data.uri || c.source !== data.source) {
        return show(c, last, ['La canción cambió. Ahora se muestra la que está sonando.']);
      }
      if (isDecided(c, last)) return show(c, last);
      await show(c, last, [], { busy: 'Guardando…' });
      const was = await shuffleNow();
      let res;
      try {
        res = await decide(c, action);
      } catch (e) {
        if (e instanceof NeedLogin) throw e;
        await show(c, await getLast(), [], { error: e.message || String(e) });
        await tellPages();
        await keepShuffle(was);
        return;
      }
      await show(c, res.last, res.notes);
      await tellPages();
      const warn = await keepShuffle(was);
      if (warn) await show(c, res.last, res.notes.concat([warn]));
      await tellPages();
      return;
    }

    if (action === 'undo') {
      await show(c, last, [], { busy: 'Deshaciendo…' });
      const was = await shuffleNow();
      let msg;
      try {
        msg = await undoLast();
      } catch (e) {
        if (e instanceof NeedLogin) throw e;
        await show(c, await getLast(), [], { error: e.message || String(e) });
        await tellPages();
        await keepShuffle(was);
        return;
      }
      const now = await getCurrent();
      await show(now, await getLast(), msg ? [msg] : []);
      await tellPages();
      const warn = await keepShuffle(was);
      if (warn) await show(now, await getLast(), (msg ? [msg] : []).concat([warn]));
      await tellPages();
      return;
    }

    // "Actualizar" (botón o tocar la notificación).
    return show(c, last);
  } catch (e) {
    if (e instanceof NeedLogin) return show(null, null, [], { login: true });
    return show(c, null, [], { error: e.message || String(e) });
  }
}

self.addEventListener('notificationclick', event => {
  const action = event.action || 'refresh';
  const data = (event.notification && event.notification.data) || {};
  event.waitUntil(handle(action, data));
});
