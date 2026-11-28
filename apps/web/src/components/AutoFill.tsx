import { useEffect, useRef, useState } from 'react';
import { parseMessage, readImage, type Found } from '../autofill';

// Auto-Fill box at the top of a Create panel. Paste (⌘V) a screenshot or the
// text of an agent's message, or drop an image on it, and the fields fill in.
// A screenshot pasted anywhere in the panel works too. Read on this device only.
//
// So a paste feels like it landed: the screenshot appears in the box straight
// away, a light sweeps over it while it's read, the box turns green with a tick
// when done, and the fields that were filled glow briefly.
type St = { s: 'idle' | 'reading' | 'done' | 'error'; msg?: string; p?: number; thumb?: string; text?: boolean };
const asDataUrl = (b: Blob) => new Promise<string>((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.onerror = no; r.readAsDataURL(b); });

export function AutoFill({ onFound }: { onFound: (f: Found) => string }) {
  const [state, setState] = useState<St>({ s: 'idle' });
  const [over, setOver] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const busy = state.s === 'reading';
  const latest = useRef(onFound); latest.current = onFound;   // reading takes a few seconds; fill into the fields as they are by then

  const fromText = (t: string, thumb?: string) => {
    if (!t.trim()) { setState({ s: 'error', msg: 'No text found in that.', thumb }); return; }
    setState({ s: 'done', msg: latest.current(parseMessage(t)), thumb, text: !thumb });
  };
  const fromImage = async (img: Blob) => {
    let thumb: string | undefined;
    try { thumb = await asDataUrl(img); } catch { /* no preview, still read it */ }
    setState({ s: 'reading', p: 0, thumb });
    try { fromText(await readImage(img, (p) => setState({ s: 'reading', p, thumb })), thumb); }
    catch { setState({ s: 'error', msg: 'Couldn’t read that image. Try pasting the text instead.', thumb }); }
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

  const icon = state.s === 'done'
    ? <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5" /></svg>
    : <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m12 3 1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z" /><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z" /></svg>;

  return (
    <div ref={box} className={['autofill', state.s, over && 'over'].filter(Boolean).join(' ')} tabIndex={0} role="button"
      aria-label="Auto-Fill: paste a screenshot or the text of the message"
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); file.current?.click(); } }}
      onDragOver={(e) => { e.preventDefault(); if (!over) setOver(true); }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(false); }}
      onDrop={(e) => { e.preventDefault(); setOver(false); const f = [...e.dataTransfer.files].find((x) => x.type.startsWith('image/')); if (f) void fromImage(f); else fromText(e.dataTransfer.getData('text/plain')); }}>
      {state.thumb ? (
        <span className="af-thumb" aria-hidden="true"><img src={state.thumb} alt="" />{busy && <i className="af-scan" />}{state.s === 'done' && <b className="af-tick">{icon}</b>}</span>
      ) : <span className="af-ic" key={state.s}>{icon}</span>}
      <div className="af-t">
        <b>{over ? 'Drop to fill' : 'Auto-Fill'}</b>
        <span role="status" aria-live="polite">
          {state.s === 'reading' ? `Reading the screenshot… ${Math.round((state.p ?? 0) * 100)}%`
            : state.s === 'idle' ? 'Paste a screenshot or drop an image'
            : state.msg}
        </span>
        {busy && <span className="af-bar" aria-hidden="true"><i style={{ width: `${Math.max(6, Math.round((state.p ?? 0) * 100))}%` }} /></span>}
      </div>
      <button type="button" className="iconbtn af-pick" disabled={busy} aria-label="Choose an image" title="Choose an image" onClick={(e) => { e.stopPropagation(); file.current?.click(); }}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2.5" /><circle cx="9" cy="10" r="1.6" /><path d="m21 16-5-5-9 9" /></svg>
      </button>
      <input ref={file} type="file" accept="image/*" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void fromImage(f); }} />
    </div>
  );
}
