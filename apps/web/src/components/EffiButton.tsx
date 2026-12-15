import { useEffect, useRef, useState } from 'react';

// Effi on the tools row: the person's record in Effi, one link with no name (Sam, 16 Dec 2026). No link: the button asks
// for one. With one: the button opens it and the right half copies it. Changed or removed from the contact's cog.
// Any web address; "broker.…" without the https:// gets it added. Null: not a web address (same rule as the API).
const webUrl = (v: string) => {
  const t = v.trim(), full = /^[a-z][a-z0-9+.-]*:/i.test(t) ? t : `https://${t}`;
  try { const u = new URL(full); return /^https?:$/.test(u.protocol) && u.hostname.includes('.') ? full : null; } catch { return null; }
};

export function EffiButton({ url, editing, onEdit, onSave, onCopy }: {
  url: string | null; editing: boolean; onEdit: (on: boolean) => void; onSave: (url: string | null) => void; onCopy: (url: string) => void;
}) {
  const box = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!editing) return;
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) onEdit(false); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onEdit(false); };
    document.addEventListener('mousedown', away); document.addEventListener('keydown', key);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', key); };
  }, [editing]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <span className="ql" ref={box}>
      <button type="button" className={'btn sm' + (url ? ' filled ql-split' : '') + (editing ? ' on' : '')} title={url ? 'Open in Effi' : undefined} aria-expanded={url ? undefined : editing}
        onClick={() => (url ? window.open(url, '_blank', 'noopener,noreferrer') : onEdit(!editing))}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M14 4h6v6M20 4l-9 9" /><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" /></svg>
        <span className="pf-tl">Effi</span>
      </button>
      {url && (
        <button type="button" className="btn sm filled ql-caret" aria-label="Copy Effi link" title="Copy Effi link" onClick={() => onCopy(url)}>
          <svg viewBox="0.5 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15V6a2 2 0 0 1 2-2h9" /></svg>
        </button>
      )}
      {editing && <EffiForm start={url} onCancel={() => onEdit(false)} onSave={(u) => { onEdit(false); if (u !== url) onSave(u); }} />}
    </span>
  );
}

function EffiForm({ start, onSave, onCancel }: { start: string | null; onSave: (url: string | null) => void; onCancel: () => void }) {
  const [v, setV] = useState(start ?? '');
  const [bad, setBad] = useState(false);
  return (
    <div className="menu ql-menu" role="dialog" aria-label="Effi link">
      <form className="ql-form" onSubmit={(e) => { e.preventDefault(); const u = webUrl(v); if (u) onSave(u); else setBad(true); }}>
        <label className="field"><span>Effi Link</span>
          <input autoFocus value={v} onChange={(e) => { setV(e.target.value); setBad(false); }} placeholder="Paste their Effi link" inputMode="url" aria-invalid={bad} />
        </label>
        {bad && <small className="ql-bad">That isn’t a web address.</small>}
        <div className="ql-actions">
          {start && <button type="button" className="btn sm ql-remove" onClick={() => onSave(null)}>Remove</button>}
          <button type="button" className="btn sm" onClick={onCancel}>Cancel</button>
          <button type="submit" className="btn sm primary" disabled={!v.trim()}>Save</button>
        </div>
      </form>
    </div>
  );
}
