// Should camera moves and fades jump instead of animating?
// Yes when the person asks for reduced motion (prefers-reduced-motion), and under browser automation (navigator.webdriver),
// so a test that switches view and waits one frame sees the final camera, not a frame of a glide.

let mq = null;
export function instantMotion() {
  try {
    if (typeof navigator !== 'undefined' && navigator.webdriver) return true;
    if (!mq && typeof matchMedia === 'function') mq = matchMedia('(prefers-reduced-motion: reduce)');
    return !!(mq && mq.matches);
  } catch { return false; }
}
