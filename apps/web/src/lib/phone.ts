import { useEffect, useState, useSyncExternalStore } from "react";
import type { Person } from "./trpc";

/* The app as an app: installing it, notifications on this device, and what was sent to it. */

type InstallPrompt = Event & { prompt: () => Promise<{ outcome: "accepted" | "dismissed" }> };
let prompt: InstallPrompt | null = null;
const listeners = new Set<() => void>();
const changed = () => {
  for (const listener of listeners) listener();
};
const listen = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** Called once when the page starts. The browser offers installing only at that moment. */
export function startPhone() {
  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    prompt = event as InstallPrompt;
    changed();
  });
  window.addEventListener("appinstalled", () => {
    prompt = null;
    changed();
  });
  navigator.serviceWorker?.register("/sw.js").catch(() => {});
}

export const isInstalled = () =>
  window.matchMedia("(display-mode: standalone)").matches ||
  (navigator as { standalone?: boolean }).standalone === true;
export const isApple = () =>
  /iPhone|iPad/.test(navigator.userAgent) ||
  (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

/** A way to install it with one press, where the browser has one. */
export function useInstall() {
  const ready = useSyncExternalStore(listen, () => prompt);
  return (
    ready &&
    (async () => {
      const { outcome } = await ready.prompt();
      if (outcome === "accepted") prompt = null;
      changed();
    })
  );
}

const DEVICE = "push-device";
export const thisDevice = () => localStorage.getItem(DEVICE);
export const canNotify = () =>
  "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

/** "Chrome on Android", so a list of devices can be told apart. */
export function deviceName(agent = navigator.userAgent) {
  const system = /Android/.test(agent)
    ? "Android"
    : /iPhone/.test(agent)
      ? "iPhone"
      : /iPad/.test(agent)
        ? "iPad"
        : /Mac/.test(agent)
          ? "Mac"
          : /Windows/.test(agent)
            ? "Windows"
            : "this device";
  const browser = /Edg\//.test(agent)
    ? "Edge"
    : /Firefox\//.test(agent)
      ? "Firefox"
      : /Chrome\//.test(agent)
        ? "Chrome"
        : "Safari";
  return `${browser} on ${system}`;
}

const bytes = (text: string) =>
  Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

export class NotAllowed extends Error {}

/** Asks for permission and gives what the server needs to reach this device. */
export async function agreeToPush(publicKey: string) {
  if ((await Notification.requestPermission()) !== "granted") throw new NotAllowed();
  const registration = await navigator.serviceWorker.ready;
  // One that was made for other keys, such as another server on this address, is no use here.
  await (await registration.pushManager.getSubscription())?.unsubscribe();
  const made = await registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: bytes(publicKey),
  });
  const { endpoint, keys } = made.toJSON();
  if (!endpoint || !keys?.p256dh || !keys.auth) throw new Error("The browser gave no address.");
  return { endpoint, p256dh: keys.p256dh, auth: keys.auth, name: deviceName() };
}
export const rememberDevice = (id: string) => localStorage.setItem(DEVICE, id);
export async function stopPush() {
  localStorage.removeItem(DEVICE);
  const registration = await navigator.serviceWorker?.getRegistration();
  await (await registration?.pushManager?.getSubscription())?.unsubscribe();
}

export type Arrived =
  { do: "write"; to: Person[]; cc: Person[]; subject: string; text: string } | { do: "search" };

const people = (list: string) =>
  list
    .split(",")
    .map((address) => decodeURIComponent(address).trim())
    .filter((address) => address.includes("@"))
    .map((address) => ({ name: "", address }));

/** What another app handed over: a shared text, an address to write to, or a long press on the icon. */
export function readArrived(search: string): Arrived | null {
  const params = new URLSearchParams(search);
  const mailto = params.get("mailto");
  if (mailto) {
    const [to = "", rest = ""] = mailto.replace(/^mailto:/i, "").split("?");
    // Here a plus is a plus, unlike in the address of a page.
    const more = new URLSearchParams(rest.replace(/\+/g, "%2B"));
    return {
      do: "write",
      to: people(to),
      cc: people(more.get("cc") ?? ""),
      subject: more.get("subject") ?? "",
      text: more.get("body") ?? "",
    };
  }
  const [title, text, url] = ["title", "text", "url"].map((k) => params.get(`share_${k}`) ?? "");
  if (title || text || url)
    return {
      do: "write",
      to: [],
      cc: [],
      subject: title ?? "",
      text: [text, url && !text?.includes(url) ? url : ""].filter(Boolean).join("\n\n"),
    };
  const wanted = params.get("do");
  if (wanted === "search") return { do: "search" };
  return wanted === "write" ? { do: "write", to: [], cc: [], subject: "", text: "" } : null;
}
// Read at once, because the router tidies the address right after.
let arrived = typeof window === "undefined" ? null : readArrived(window.location.search);
export function takeArrived() {
  const now = arrived;
  arrived = null;
  return now;
}

/** Whether there is a connection, as far as the browser knows. */
export function useOnline() {
  const [online, setOnline] = useState(() => navigator.onLine);
  useEffect(() => {
    const look = () => setOnline(navigator.onLine);
    window.addEventListener("online", look);
    window.addEventListener("offline", look);
    return () => {
      window.removeEventListener("online", look);
      window.removeEventListener("offline", look);
    };
  }, []);
  return online;
}

const narrow = "(width < 56rem)";
/** True while only one side fits on the screen. */
export function useIsPhone() {
  return useSyncExternalStore(
    (listener) => {
      const query = window.matchMedia(narrow);
      query.addEventListener("change", listener);
      return () => query.removeEventListener("change", listener);
    },
    () => window.matchMedia(narrow).matches,
  );
}

/** On a phone, Back closes what lies on top before it goes back a page. */
export function useBackCloses(open: boolean, close: () => void) {
  useEffect(() => {
    if (!open || !window.matchMedia(narrow).matches) return;
    let pushed = false;
    let byBack = false;
    // A moment later, so something that opens and closes at once leaves no trace.
    const timer = setTimeout(() => {
      pushed = true;
      window.history.pushState({ ...window.history.state, over: true }, "");
    });
    const back = () => {
      byBack = true;
      close();
    };
    window.addEventListener("popstate", back);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("popstate", back);
      // Closed another way, so the step that was added for it goes too. After moving on to another
      // page it is not the current one any more, and stays.
      if (pushed && !byBack && window.history.state?.over) window.history.back();
    };
  }, [open, close]);
}
