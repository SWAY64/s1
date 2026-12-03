import { useState } from 'react';
import { ConfirmX } from './ConfirmX';

// A field that links to a record already in S1 (Referrer: a contact; Source: a company), or holds plain text
// that links nothing (shown "Not linked", and not counted in reports). Search, then pick someone from the list,
// or "Use … as text". Clicking away or Esc closes the search. Removing takes two steps (ConfirmX).
export type LinkOpt = { id: string; name: string; sub?: string | null };
export function LinkOrText({ what, linked, text, options, placeholder, onLink, onText, onClear, onOpen }: {
  what: string; linked: LinkOpt | null; text: string | null; options: LinkOpt[]; placeholder: string;
  onLink: (o: LinkOpt) => void; onText: (t: string) => void; onClear: () => void; onOpen: (id: string) => void;
}) {
  const [edit, setEdit] = useState(false);
  const [q, setQ] = useState('');
  const open = () => { setQ(linked?.name ?? text ?? ''); setEdit(true); };
  const typed = q.trim(), low = typed.toLowerCase();
  const hits = typed.length >= 1 ? options.filter((o) => o.name.toLowerCase().includes(low)).sort((a, b) => Number(b.name.toLowerCase().startsWith(low)) - Number(a.name.toLowerCase().startsWith(low))).slice(0, 6) : [];
  const exact = hits.find((o) => o.name.toLowerCase() === low);
  const pick = (o: LinkOpt) => { setEdit(false); onLink(o); };
  const useText = () => { setEdit(false); if (typed && typed !== (text ?? '')) onText(typed); };
  const pen = (
    <button type="button" className="pf-copy lc-refpen" aria-label={`Change the ${what.toLowerCase()}`} title={`Change ${what.toLowerCase()}`} onClick={open}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16z" /><path d="m13.5 6.5 4 4" /></svg></button>
  );
  if (edit) return (
    <span className="lc-ref lc-refsearch" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setEdit(false); }}
      onKeyDown={(e) => { if (e.key === 'Escape') setEdit(false); }}>
      <span className="typeahead">
        <input autoFocus autoComplete="s1-no-autofill" aria-label={what} placeholder={placeholder} value={q} onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (exact) pick(exact); else if (typed) useText(); } }} />
        {typed && (
          <ul className="results small">
            {hits.map((o) => <li key={o.id} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(o)}><b>{o.name}</b>{o.sub && <span>{o.sub}</span>}</li>)}
            {!exact && <li className="pp-new lc-astext" onMouseDown={(e) => e.preventDefault()} onClick={useText}><i aria-hidden="true">Aa</i><b>Use <q>{typed}</q> as text</b><span>Not linked</span></li>}
          </ul>
        )}
      </span>
    </span>
  );
  if (linked) return (
    <span className="lc-ref"><button type="button" className="linkbtn dark" onClick={() => onOpen(linked.id)}>{linked.name}</button>{pen}
      <ConfirmX className="lc-refpen" label={`Remove the ${what.toLowerCase()}`} confirm={`Remove ${what.toLowerCase()}`} onConfirm={onClear} /></span>
  );
  if (text) return (
    <span className="lc-ref"><span>{text}</span><i className="lc-unlinked" title="Typed in: not linked to a record, so not counted in reports">Not linked</i>{pen}
      <ConfirmX className="lc-refpen" label={`Remove the ${what.toLowerCase()}`} confirm={`Remove ${what.toLowerCase()}`} onConfirm={onClear} /></span>
  );
  return <button type="button" className="linkbtn dark lc-refadd" onClick={open}>Add</button>;
}
