// Switching to another browser tab or app takes focus from whatever you're typing in, as if you had clicked away.
// That isn't finishing: when the window comes back, the browser puts the cursor back where it was.
// True when a box lost focus only because the window did (nothing in the page took it).
export const leftWindow = (e: { relatedTarget: EventTarget | null }) => !e.relatedTarget && (!document.hasFocus() || document.hidden);
