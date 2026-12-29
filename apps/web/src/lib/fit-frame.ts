/** Smaller than this can't be read. Mail that is wider still slides sideways inside its own frame. */
const SMALLEST = 0.45;

/**
 * Newsletters are often drawn 600 pixels wide or more. On a narrower screen the whole mail is made
 * smaller until it fits, as other mail apps do. Returns the height it takes up then.
 */
export function fitFrame(page: Document) {
  const { documentElement: root, body } = page;
  Object.assign(body.style, { width: "", transform: "", transformOrigin: "" });
  root.style.overflow = "";
  const scale = Math.max(root.clientWidth / root.scrollWidth, SMALLEST);
  if (!(scale < 1)) return body.scrollHeight;
  // It is laid out as wide as it wants to be, and then drawn smaller.
  Object.assign(body.style, {
    width: `${100 / scale}%`,
    transform: `scale(${scale})`,
    transformOrigin: "0 0",
  });
  if (scale > SMALLEST) root.style.overflow = "hidden";
  return Math.ceil(body.scrollHeight * scale);
}
