// A light tap felt in the hand (Sam, 18 Dec). Android has navigator.vibrate. iPhone Safari has no haptics for web
// pages, except one: flipping a switch-style checkbox (iOS 18 and later) gives the system's own click, so a hidden
// one is flipped. Elsewhere nothing happens.
let sw: HTMLLabelElement | null = null;

export function haptic() {
  try {
    if (typeof navigator.vibrate === 'function' && navigator.vibrate(10)) return;
    if (!sw) {
      sw = document.createElement('label');
      sw.setAttribute('aria-hidden', 'true');
      sw.style.cssText = 'position:fixed;left:-100px;top:0;width:1px;height:1px;overflow:hidden;opacity:0;pointer-events:none';
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.setAttribute('switch', '');
      input.tabIndex = -1;
      sw.appendChild(input);
      document.body.appendChild(sw);
    }
    sw.click();
  } catch { /* no haptics here */ }
}
