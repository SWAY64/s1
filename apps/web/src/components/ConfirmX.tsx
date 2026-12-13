import { useState } from 'react';

// A remove ×, in two steps: the × turns into a "Remove …" button, and only that removes. Clicking anywhere else
// (or Esc) cancels. Used wherever × takes something away (Connections, the opportunity's referrer, co-applicants).
// icon: a bin instead of the × (a whole block, Sam 13 Dec), or a link, in red (unlinks a partner's dependant, Sam 13 Dec).
export function ConfirmX({ label, confirm, onConfirm, className = '', icon = 'x' }: { label: string; confirm: string; onConfirm: () => void; className?: string; icon?: 'x' | 'trash' | 'unlink' }) {
  const [ask, setAsk] = useState(false);
  if (ask) return (
    <button type="button" className="pf-rmconfirm" autoFocus onBlur={() => setAsk(false)} onKeyDown={(e) => { if (e.key === 'Escape') setAsk(false); }}
      onClick={() => { setAsk(false); onConfirm(); }}>{confirm}</button>
  );
  return (
    <button type="button" className={'pf-copy ' + className} aria-label={label} title={icon === 'unlink' ? 'Unlink' : 'Remove'} onClick={() => setAsk(true)}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">{icon === 'trash' ? <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6" />
        : icon === 'unlink' ? <path d="M14 8h2a4 4 0 0 1 0 8h-2M10 16H8a4 4 0 0 1 0-8h2M9.5 12h5" />
        : <path d="M6 6l12 12M18 6 6 18" />}</svg></button>
  );
}
