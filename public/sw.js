self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("push", (event) => {
  if (!event.data) return;

  let payload = {};
  try {
    payload = event.data.json();
  } catch {
    payload = { title: "Book Club 98", body: event.data.text() };
  }

  const rawTitle = payload.title || "📚 새 리뷰가 등록됐어요!";
  const rawBody = payload.body || "모임에 새로운 독서 기록이 올라왔습니다.";
  const targetUrl = payload.url || "/";

  const isChat =
    payload.type === "chat" ||
    rawTitle.includes("불판") ||
    (typeof payload.tag === "string" && payload.tag.startsWith("chat"));

  event.waitUntil(
    (async () => {
      if (isChat) {
        const tag = payload.group
          ? `bookclub-chat-${payload.group}`
          : "bookclub-chat";

        const existing = await self.registration.getNotifications({ tag });
        const prevCount = existing[0]?.data?.count || 0;
        const count = prevCount + 1;

        const title = count > 1 ? `🔥 불판 새 메시지 ${count}개` : rawTitle;

        await self.registration.showNotification(title, {
          body: rawBody,
          icon: "/icons/icon-192x192.png",
          badge: "/icons/icon-192x192.png",
          tag,
          renotify: true,
          data: { url: targetUrl, count },
        });
        return;
      }

      await self.registration.showNotification(rawTitle, {
        body: rawBody,
        icon: "/icons/icon-192x192.png",
        badge: "/icons/icon-192x192.png",
        data: { url: targetUrl },
      });
    })()
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const targetUrl = event.notification.data?.url || "/";

  event.waitUntil(
    self.clients
      .matchAll({ type: "window", includeUncontrolled: true })
      .then((clientList) => {
        for (const client of clientList) {
          if ("focus" in client) {
            client.focus();
            if ("navigate" in client && targetUrl !== "/") {
              return client.navigate(targetUrl);
            }
            return;
          }
        }
        if (self.clients.openWindow) {
          return self.clients.openWindow(targetUrl);
        }
      })
  );
});
