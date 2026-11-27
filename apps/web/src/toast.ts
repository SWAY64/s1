// One toast at a time, bottom centre, with an optional Undo.
// S1 prefers Undo over "Are you sure?" pop-ups.
let timer: ReturnType<typeof setTimeout> | undefined;

export function toast(message: string, undo?: () => void) {
  document.querySelector('.toast')?.remove();
  const t = document.createElement('div');
  t.className = 'toast';
  t.setAttribute('role', 'status');
  const span = document.createElement('span');
  span.textContent = message; // textContent: never treats client names as HTML
  t.appendChild(span);
  if (undo) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = 'Undo';
    b.onclick = () => { undo(); t.remove(); };
    t.appendChild(b);
  }
  document.body.appendChild(t);
  clearTimeout(timer);
  timer = setTimeout(() => t.remove(), undo ? 6000 : 3200);
}
