// BowenBuilder service worker. Keep VERSION identical to BOWENBUILDER_VERSION,
// the bowenbuilder-version meta tag, and the bbBuildVersion footer.
// 7.5 collapses each lot in the RightChoice and Barrow County views.
// The on-hold AI assistant PR #10 was labeled 6.7 and will rebump this
// VERSION (and the three labels in index.html) when it merges.
const VERSION = '7.5';
const CACHE = `bowenbuilder-${VERSION}-duplicate-keep`;

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(Promise.resolve());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

async function networkFirst(request) {
  const cache = await caches.open(CACHE);
  try {
    const fresh = await fetch(request, { cache: 'no-store' });
    if (fresh && fresh.ok && request.method === 'GET') {
      cache.put(request, fresh.clone());
    }
    return fresh;
  } catch (error) {
    const cached = await cache.match(request);
    if (cached) return cached;
    throw error;
  }
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname === '/sw.js') return;
  event.respondWith(networkFirst(request));
});

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch (error) {
    data = { title: 'BowenBuilder', body: event.data ? event.data.text() : 'Open BowenBuilder' };
  }
  const title = data.title || 'BowenBuilder';
  const options = {
    body: data.body || 'Open BowenBuilder',
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    data: {
      url: data.url || '/',
      lotId: data.lotId || '',
      itemId: data.itemId || '',
    },
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

// A tap always opens My Items. The push payload may still name a lot URL.
// That URL is ignored here so the Edge Function does not have to change.
function myItemsUrl(itemId) {
  const url = new URL('/', self.location.origin);
  url.searchParams.set('tab', 'my-items');
  if (itemId) url.searchParams.set('item', itemId);
  return url.href;
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const itemId = String(event.notification?.data?.itemId || '');
  const target = myItemsUrl(itemId);
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of windows) {
      let clientUrl;
      try {
        clientUrl = new URL(client.url);
      } catch (error) {
        continue;
      }
      if (clientUrl.origin !== self.location.origin) continue;
      try {
        client.postMessage({ type: 'bowenbuilder-open-my-items', itemId });
      } catch (error) {
        // An older page may still navigate from the deep link below.
      }
      if ('focus' in client) await client.focus();
      if ('navigate' in client) {
        try {
          await client.navigate(target);
        } catch (error) {
          // The postMessage above still asks the open page to switch tabs.
        }
      }
      return;
    }
    await self.clients.openWindow(target);
  })());
});
