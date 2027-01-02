/* Service worker for Household PWA: offline app-shell cache + native iOS Web Push */

const SHELL_CACHE = "household-shell-v10";
const SHELL_ASSETS = ["/", "/manifest.webmanifest", "/apple-touch-icon.png", "/icon-192.png", "/badge-96.png", "/favicon-32.png"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE).then((cache) => cache.addAll(SHELL_ASSETS)).catch(() => {})
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== SHELL_CACHE).map((k) => caches.delete(k)))
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/")) return;
  if (url.searchParams.has("_reload")) return;

  // Network-first with fast 1.5s cache fallback: always serves fresh UI when the server is reachable,
  // while falling back cleanly to the cached shell when offline.
  event.respondWith(
    (async () => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 1500);
      try {
        const res = await fetch(req, { cache: "no-cache", signal: controller.signal });
        clearTimeout(timer);
        if (res && res.ok && res.type === "basic" && (req.mode === "navigate" || SHELL_ASSETS.includes(url.pathname))) {
          const copy = res.clone();
          caches.open(SHELL_CACHE).then((cache) => cache.put(req, copy)).catch(() => {});
        }
        if (res && res.ok) {
          return res;
        }
      } catch (_) {
        clearTimeout(timer);
      }
      const cached = await caches.match(req);
      if (cached) return cached;
      if (req.mode === "navigate") {
        return (await caches.match("/")) || new Response("Offline", { status: 503 });
      }
      return Response.error();
    })()
  );
});

self.addEventListener("push", (event) => {
  let data = { title: "Household", body: "You have an update.", url: "/" };
  if (event.data) {
    try {
      data = Object.assign(data, event.data.json());
    } catch (_) {
      data.body = event.data.text();
    }
  }
  event.waitUntil(
    self.registration.showNotification(data.title, {
      body: data.body,
      icon: "/icon-192.png",
      badge: "/badge-96.png",
      data: { url: data.url || "/" },
    })
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const rawUrl = (event.notification.data && event.notification.data.url) || "/";
  let targetUrl = "/";
  let targetPath = "/";
  try {
    const parsed = new URL(rawUrl, self.location.origin);
    if (parsed.origin === self.location.origin) {
      targetUrl = parsed.href;
      targetPath = parsed.pathname + parsed.search + parsed.hash;
    }
  } catch (_) {
    targetUrl = "/";
    targetPath = "/";
  }
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if ("focus" in client) {
          if (typeof client.postMessage === "function" && targetPath !== "/") {
            try {
              client.postMessage({ type: "hh-open-url", url: targetPath });
            } catch (_) {
              if ("navigate" in client) client.navigate(targetUrl);
            }
          } else if ("navigate" in client) {
            client.navigate(targetUrl);
          }
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
    })
  );
});
