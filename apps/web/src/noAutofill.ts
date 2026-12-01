// Chrome's own autofill (saved names, emails, addresses) pops up over S1's boxes,
// covering S1's search lists. Chrome ignores autocomplete="off" on name, email and
// address boxes but skips a box whose autocomplete value it doesn't recognise, so every
// box gets one as soon as it appears. (Sign-in is through Google: S1 has no password boxes.)
const NONE = 's1-no-autofill';
const SKIP = /^(password|checkbox|radio|file|hidden|range|color|submit|button)$/;
const tag = (root: ParentNode) => {
  for (const el of root.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(`input:not([autocomplete="${NONE}"]), textarea:not([autocomplete="${NONE}"])`)) {
    if (el instanceof HTMLInputElement && SKIP.test(el.type)) continue;
    el.setAttribute('autocomplete', NONE);
  }
};
let queued = false;
new MutationObserver(() => {
  if (queued) return;
  queued = true;
  queueMicrotask(() => { queued = false; tag(document); });
}).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['autocomplete'] });
tag(document);
