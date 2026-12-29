/** Less than this is rounding, or a browser that is late. The bar above a keyboard alone takes more. */
const KEYBOARD = 40;

/** Whether something under the finger still has a way to go when it moves down (more than 0) or up. */
export function canScroll(from: Element | null, by: number) {
  for (let el = from; el && el !== document.documentElement; el = el.parentElement) {
    const room = el.scrollHeight - el.clientHeight;
    if (room < 1 || !/auto|scroll/.test(getComputedStyle(el).overflowY)) continue;
    if (by > 0 ? el.scrollTop > 0 : el.scrollTop < room - 1) return true;
  }
  return false;
}

/**
 * An iPhone lays its keyboard over the page and lets you drag the page around under it, so Send ends
 * up behind the keys. This tells the app how much of the screen is left, and it fits itself into that.
 * Android makes the page smaller by itself, so nothing happens there.
 */
export function watchKeyboard() {
  const seen = window.visualViewport;
  if (!seen) return;
  const root = document.documentElement;
  let typing = false;
  const fit = () => {
    // Zoomed in, less of the page is seen as well, without a keyboard.
    typing = seen.scale < 1.01 && root.clientHeight - seen.height > KEYBOARD;
    root.toggleAttribute("data-typing", typing);
    if (typing) root.style.setProperty("--seen", `${seen.height}px`);
    else root.style.removeProperty("--seen");
    // It moves the page up to show the field. The field is in what is seen already.
    if (typing && seen.offsetTop > 0) window.scrollTo(0, 0);
  };
  seen.addEventListener("resize", fit);
  seen.addEventListener("scroll", fit);

  // A list that has reached its end would hand the movement to the page.
  let start: Touch | null = null;
  document.addEventListener(
    "touchstart",
    (event) => {
      start = event.touches.length === 1 ? (event.touches[0] ?? null) : null;
    },
    { passive: true },
  );
  document.addEventListener(
    "touchmove",
    (event) => {
      const now = event.touches[0];
      if (!typing || !start || !now || !event.cancelable) return;
      const [x, y] = [now.clientX - start.clientX, now.clientY - start.clientY];
      if (Math.abs(x) > Math.abs(y)) return;
      if (!canScroll(event.target as Element, y)) event.preventDefault();
    },
    { passive: false },
  );
}
