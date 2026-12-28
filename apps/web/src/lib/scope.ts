/** Which mailbox is in view on this device. Null is all of them together. */
const KEY = "mailbox";

export function readMailbox() {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

export function saveMailbox(id: string | null) {
  try {
    if (id) localStorage.setItem(KEY, id);
    else localStorage.removeItem(KEY);
  } catch {}
}
