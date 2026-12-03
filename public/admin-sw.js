// Minimal service worker so the admin CRM installs as a home-screen app and
// receives sale alerts. No caching: the CRM always needs live data.
//
// No fetch handler on purpose. Re-fetching every request from the worker
// broke sign-in redirects and form posts in the home-screen app; without one,
// the browser loads pages normally.
self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

// Sale / new-order alerts pushed from the server (src/lib/push/send.ts).
self.addEventListener("push", (event) => {
  if (!event.data) return;
  let data = {};
  try {
    data = event.data.json();
  } catch {
    data = { title: "ACCSHOPP CRM", body: event.data.text() };
  }
  event.waitUntil(
    self.registration.showNotification(data.title || "ACCSHOPP CRM", {
      body: data.body || "",
      icon: "/admin/icon-192.png",
      badge: "/admin/icon-192.png",
      data: { url: data.url },
    }),
  );
});

// Focus an already-open admin tab if there is one, otherwise open the URL.
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = event.notification.data?.url ?? "/admin/orders";
  event.waitUntil(
    self.clients
      .matchAll({ type: "window", includeUncontrolled: true })
      .then((clients) => {
        for (const client of clients) {
          if (client.url.includes("/admin") && "focus" in client) {
            client.navigate(url);
            return client.focus();
          }
        }
        return self.clients.openWindow(url);
      }),
  );
});
