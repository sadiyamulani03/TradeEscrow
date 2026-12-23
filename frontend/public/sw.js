// TradeEscrow push notification service worker.
// Handles push events from the FCM-compatible Push API and shows notifications.
self.addEventListener("push", (event) => {
  const data = event.data ? event.data.json() : {};
  const title = data.title || "TradeEscrow";
  const options = {
    body: data.body || "You have a new deal update.",
    icon: "/favicon.svg",
    badge: "/favicon.svg",
    tag: data.dealId || "tradeescrow-deal",
    data: { dealId: data.dealId, url: data.url || "/deals" },
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const dealId = event.notification.data?.dealId;
  const url = dealId ? `/deals/${dealId}` : "/dashboard";
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if (client.url.includes(url) && "focus" in client) return client.focus();
      }
      if (self.clients.openWindow) return self.clients.openWindow(url);
    }),
  );
});
