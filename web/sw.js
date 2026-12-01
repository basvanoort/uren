// Service worker voor meldingen en de badge op het app-icoon.
// Bewust geen fetch-handler: de app wordt niet gecachet, zodat je altijd de nieuwste versie hebt.

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { /* onleesbaar bericht: toon standaardtekst */ }
  e.waitUntil((async () => {
    let badge;
    try {
      if (!('setAppBadge' in self.navigator)) badge = 'niet ondersteund';
      else if (d.loopt) { await self.navigator.setAppBadge(1); badge = 'gezet'; }
      else { await self.navigator.clearAppBadge(); badge = 'gewist'; }
    } catch (err) { badge = `mislukt: ${err.message}`; }
    // Zelfde tag: de melding "Klok gestopt" vervangt "Klok loopt" op het vergrendelscherm.
    await self.registration.showNotification(d.titel || 'Uren', {
      body: d.tekst || '', tag: 'klok', icon: 'icon-180.png', data: { url: self.registration.scope },
    });
    // Voor de controle onder Beheer → Meldingen: wanneer kwam de laatste melding binnen.
    try {
      const c = await caches.open('uren-diag');
      await c.put('laatste-push', new Response(JSON.stringify({ tijd: Date.now(), titel: d.titel || '', badge })));
    } catch { /* geen opslag */ }
  })());
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil((async () => {
    const vensters = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (vensters.length) return vensters[0].focus();
    return self.clients.openWindow(e.notification.data?.url || './');
  })());
});
