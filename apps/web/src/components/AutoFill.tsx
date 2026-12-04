import { useEffect, useRef, useState } from 'react';
import { isStaleBuild, parseMessage, readImage, type Found } from '../autofill';

// Auto-Fill box at the top of a Create panel. Paste (⌘V) a screenshot or the
// text of an agent's message, or drop an image on it, and the fields fill in.
// A screenshot pasted anywhere in the panel works too. Read on this device only.
//
// So a paste feels like it landed: the screenshot appears in the box straight
// away, a light sweeps over it while it's read, the box turns green with a tick
// when done, and the fields that were filled glow briefly.
// The fields Auto-Fill just filled glow for a moment, so you can see what changed.
export function useGlow() {
  const [on, setOn] = useState<Set<string>>(new Set());
  const t = useRef(0);
  return {
    g: (k: string) => (on.has(k) ? 'glow' : undefined),
    flash: (keys: string[]) => { setOn(new Set(keys)); clearTimeout(t.current); t.current = window.setTimeout(() => setOn(new Set()), 1800); },
  };
}
// "Filled first name, mobile and email."
export const filledMsg = (got: string[], extra = 'Check them over.') =>
  got.length ? `Filled ${got.length > 1 ? got.slice(0, -1).join(', ') + ' and ' + got.at(-1) : got[0]}. ${extra}` : 'Nothing new to fill in.';

type St = { s: 'idle' | 'reading' | 'done' | 'error'; msg?: string; p?: number; thumb?: string; text?: boolean };
const asDataUrl = (b: Blob) => new Promise<string>((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.onerror = no; r.readAsDataURL(b); });

export function AutoFill({ onFound }: { onFound: (f: Found) => string | { now: string; later: Promise<string> } }) {
  const [state, setState] = useState<St>({ s: 'idle' });
  const [over, setOver] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const busy = state.s === 'reading';
  const latest = useRef(onFound); latest.current = onFound;   // reading takes a few seconds; fill into the fields as they are by then

  const fromText = (t: string, thumb?: string) => {
    if (!t.trim()) { setState({ s: 'error', msg: 'No text found in that.', thumb }); return; }
    const r = latest.current(parseMessage(t));
    if (typeof r === 'string') { setState({ s: 'done', msg: r, thumb, text: !thumb }); return; }
    // Some panels finish in two steps (a call note looks up the client in S1 afterwards).
    setState({ s: 'done', msg: r.now, thumb, text: !thumb });
    void r.later.then((msg) => setState((st) => (st.s === 'done' ? { ...st, msg } : st)));
  };
  const fromImage = async (img: Blob) => {
    let thumb: string | undefined;
    try { thumb = await asDataUrl(img); } catch { /* no preview, still read it */ }
    setState({ s: 'reading', p: 0, thumb });
    let text: string;
    try { text = await readImage(img, (p) => setState({ s: 'reading', p, thumb })); }
    catch (e) {
      // The reason, in a few words, so a picture that won't read can be looked into.
      const why = (e instanceof Error ? e.message : String(e ?? '')).replace(/\s+/g, ' ').slice(0, 80);
      console.error('Auto-Fill: reading the picture failed', e);
      setState({ s: 'error', msg: isStaleBuild(e) ? 'S1 was updated since this page opened. Refresh the page (⌘R), then try the picture again.'
        : `Couldn’t read that picture${why ? ` (${why})` : ''}. Click here and paste the message text instead.`, thumb });
      box.current?.focus();
      return;
    }
    try { fromText(text, thumb); }
    catch (e) { console.error('Auto-Fill: filling the form failed', e); setState({ s: 'error', msg: 'Read it, but couldn’t fill the form. Try again.', thumb }); }
  };

  // A screenshot pasted anywhere in the panel (fields can't take images anyway).
  useEffect(() => {
    const panel = box.current?.closest('.cpanel, .afu');
    if (!panel) return;
    const paste = (e: Event) => {
      const cd = (e as ClipboardEvent).clipboardData;
      const img = cd && [...cd.files].find((f) => f.type.startsWith('image/'));
      if (img) { e.preventDefault(); if (!busy) void fromImage(img); }
      else if (cd && (e.target === box.current || !(e.target as HTMLElement).closest?.('input, textarea, select, [contenteditable="true"]')) && cd.getData('text/plain').trim()) { e.preventDefault(); fromText(cd.getData('text/plain')); }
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
      ) : null}
      <div className="af-t">
        <b className="af-h"><span className="af-ic" key={state.s}>{icon}</span>{over ? 'Drop to fill' : 'Auto-Fill'}</b>
        <span role="status" aria-live="polite">
          {state.s === 'reading' ? `Reading the screenshot… ${Math.round((state.p ?? 0) * 100)}%`
            : state.s === 'idle' ? 'Click, then paste a screenshot or text'
            : state.msg}
        </span>
        {busy && <span className="af-bar" aria-hidden="true"><i style={{ width: `${Math.max(6, Math.round((state.p ?? 0) * 100))}%` }} /></span>}
      </div>
      <button type="button" className="af-pick" disabled={busy} title="Choose an image from this computer" onClick={(e) => { e.stopPropagation(); file.current?.click(); }}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 15V4" /><path d="m7.5 8.5 4.5-4.5 4.5 4.5" /><path d="M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3" /></svg>
        Upload
      </button>
      <input ref={file} type="file" accept="image/*" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void fromImage(f); }} />
    </div>
  );
}
