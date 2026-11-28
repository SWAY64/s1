import { useEffect, useRef, useState } from 'react';
import { parseMessage, readImage, type Found } from '../autofill';

// Auto-Fill box at the top of a Create panel. Paste (⌘V) a screenshot or the
// text of an agent's message, or drop an image on it, and the fields fill in.
// A screenshot pasted anywhere in the panel works too. Read on this device only.
export function AutoFill({ onFound }: { onFound: (f: Found) => string }) {
  const [state, setState] = useState<{ s: 'idle' | 'reading' | 'done' | 'error'; msg?: string; p?: number }>({ s: 'idle' });
  const box = useRef<HTMLDivElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const busy = state.s === 'reading';
  const latest = useRef(onFound); latest.current = onFound;   // reading takes a few seconds; fill into the fields as they are by then

  const fromText = (t: string) => {
    if (!t.trim()) { setState({ s: 'error', msg: 'No text found in that.' }); return; }
    setState({ s: 'done', msg: latest.current(parseMessage(t)) });
  };
  const fromImage = async (img: Blob) => {
    setState({ s: 'reading', p: 0 });
    try { fromText(await readImage(img, (p) => setState({ s: 'reading', p }))); }
    catch { setState({ s: 'error', msg: 'Couldn’t read that image. Try pasting the text instead.' }); }
  };

  // A screenshot pasted anywhere in the panel (fields can't take images anyway).
  useEffect(() => {
    const panel = box.current?.closest('.cpanel');
    if (!panel) return;
    const paste = (e: Event) => {
      const cd = (e as ClipboardEvent).clipboardData;
      const img = cd && [...cd.files].find((f) => f.type.startsWith('image/'));
      if (img) { e.preventDefault(); if (!busy) void fromImage(img); }
      else if (e.target === box.current && cd) { e.preventDefault(); fromText(cd.getData('text/plain')); }
    };
    panel.addEventListener('paste', paste);
    return () => panel.removeEventListener('paste', paste);
  });

  return (
    <div ref={box} className={'autofill' + (busy ? ' busy' : '')} tabIndex={0} role="button"
      aria-label="Auto-Fill: paste a screenshot or text of the message"
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); file.current?.click(); } }}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => { e.preventDefault(); const f = [...e.dataTransfer.files].find((x) => x.type.startsWith('image/')); if (f) void fromImage(f); else fromText(e.dataTransfer.getData('text/plain')); }}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m12 3 1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z" /><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z" /></svg>
      <div className="af-t">
        <b>Auto-Fill</b>
        <span role="status" aria-live="polite">
          {state.s === 'reading' ? `Reading the screenshot… ${Math.round((state.p ?? 0) * 100)}%`
            : state.s === 'idle' ? <>Click here and paste (⌘V) a screenshot or text from an agent, or drop an image.</>
            : state.msg}
        </span>
      </div>
      <button type="button" className="linkbtn dark" disabled={busy} onClick={() => file.current?.click()}>Choose image</button>
      <input ref={file} type="file" accept="image/*" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void fromImage(f); }} />
    </div>
  );
}
