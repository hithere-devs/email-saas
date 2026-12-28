/*
 * Runs behind the app: opens it without a connection, and shows notifications.
 * It keeps the app itself and never any mail.
 */
const SHELL = "shell-1";
const ASSETS = "assets-1";
const KEEP = 250;

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(SHELL)
      .then((cache) => cache.addAll(["/", "/theme.js", "/icon.svg"]))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(
        names.filter((n) => n !== SHELL && n !== ASSETS).map((n) => caches.delete(n)),
      );
      await self.clients.claim();
    })(),
  );
});

const PATIENCE = 3000;
/**
 * The newest page when the server answers, and otherwise the one from last time. A connection that
 * is there but gets nowhere, like in a train, counts as none.
 */
async function page(request) {
  const cache = await caches.open(SHELL);
  const last = await cache.match("/");
  const fresh = fetch(request).then(async (answer) => {
    // While the server restarts, the app itself can still open and try again by itself.
    if (answer.status >= 502 && last) return last;
    if (answer.ok && (answer.headers.get("content-type") ?? "").includes("text/html"))
      await cache.put("/", answer.clone());
    return answer;
  });
  if (!last) return fresh;
  const enough = new Promise((resolve) => setTimeout(() => resolve(last), PATIENCE));
  return Promise.race([fresh.catch(() => last), enough]);
}

/** Built files never change under the same name, so once is enough. */
async function asset(request) {
  const cache = await caches.open(ASSETS);
  const known = await cache.match(request);
  if (known) return known;
  const answer = await fetch(request);
  if (answer.ok) {
    await cache.put(request, answer.clone());
    const all = await cache.keys();
    await Promise.all(all.slice(0, Math.max(0, all.length - KEEP)).map((old) => cache.delete(old)));
  }
  return answer;
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/t/")) return;
  if (request.mode === "navigate") event.respondWith(page(request));
  else if (url.pathname.startsWith("/assets/")) event.respondWith(asset(request));
});

/* Notifications */

// Safari takes the permission away when a message arrives and nothing is shown.
const mustShow =
  /iPhone|iPad|Macintosh.*Safari/.test(navigator.userAgent) &&
  !/Chrome|Firefox/.test(navigator.userAgent);

async function show(news) {
  if (typeof news.badge === "number" && navigator.setAppBadge)
    await (news.badge ? navigator.setAppBadge(news.badge) : navigator.clearAppBadge()).catch(
      () => {},
    );
  const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  const looking = windows.find((w) => w.visibilityState === "visible" && w.focused);
  // Someone who is looking at the app sees it there already.
  if (looking && news.tag !== "test") {
    looking.postMessage({ type: "news" });
    if (!mustShow) return;
  }
  await self.registration.showNotification(news.title, {
    body: news.body,
    tag: news.tag,
    renotify: Boolean(news.tag),
    icon: "/icons/192.png",
    badge: "/icons/badge.png",
    timestamp: Date.now(),
    data: { url: news.url, threadId: news.threadId },
    actions: news.actions ?? [],
  });
}

self.addEventListener("push", (event) => {
  let news;
  try {
    news = event.data.json();
  } catch {
    return;
  }
  event.waitUntil(show(news));
});

/** Calls the server the way the app does. */
const call = (name, json, meta) =>
  fetch(`/api/trpc/${name}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(meta ? { json, meta } : { json }),
  });

async function act(action, threadId) {
  const ids = [threadId];
  if (action === "done") return call("updateThreads", { ids, patch: { status: "done" } });
  if (action === "read") return call("updateThreads", { ids, patch: { unread: false } });
  const morning = new Date();
  morning.setDate(morning.getDate() + 1);
  morning.setHours(9, 0, 0, 0);
  return call(
    "updateThreads",
    { ids, patch: { snoozedUntil: morning.toISOString() } },
    { values: { "patch.snoozedUntil": ["Date"] } },
  );
}

async function open(url) {
  const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  const [app] = windows.filter((w) => new URL(w.url).pathname.startsWith("/mail"));
  if (!app) return self.clients.openWindow(url);
  await app.focus();
  app.postMessage({ type: "go", url });
}

self.addEventListener("notificationclick", (event) => {
  const { url = "/mail/today", threadId } = event.notification.data ?? {};
  event.notification.close();
  event.waitUntil(
    event.action && threadId
      ? act(event.action, threadId)
          .then((answer) => {
            if (!answer.ok) throw new Error();
          })
          .catch(() =>
            self.registration.showNotification("That was not saved", {
              body: "Open the app and try it there.",
              tag: "not-saved",
              badge: "/icons/badge.png",
              data: { url },
            }),
          )
      : open(url),
  );
});

// Browsers renew the address for messages now and then.
self.addEventListener("pushsubscriptionchange", (event) => {
  event.waitUntil(
    (async () => {
      const next =
        event.newSubscription ??
        (await self.registration.pushManager.subscribe(event.oldSubscription.options));
      const { endpoint, keys } = next.toJSON();
      await call("phone.addDevice", { endpoint, ...keys, name: "Renewed device" });
    })(),
  );
});
