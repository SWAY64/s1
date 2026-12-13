import { useState } from 'react';

// A remove ×, in two steps: the × turns into a "Remove …" button, and only that removes. Clicking anywhere else
// (or Esc) cancels. Used wherever × takes something away (Connections, the opportunity's referrer, co-applicants).
// text: words instead of the × (e.g. "Remove job" in a block's button row).
export function ConfirmX({ label, confirm, onConfirm, className = '', text }: { label: string; confirm: string; onConfirm: () => void; className?: string; text?: string }) {
  const [ask, setAsk] = useState(false);
  if (ask) return (
    <button type="button" className="pf-rmconfirm" autoFocus onBlur={() => setAsk(false)} onKeyDown={(e) => { if (e.key === 'Escape') setAsk(false); }}
      onClick={() => { setAsk(false); onConfirm(); }}>{confirm}</button>
  );
  if (text) return <button type="button" className={className} aria-label={label} onClick={() => setAsk(true)}>{text}</button>;
  return (
    <button type="button" className={'pf-copy ' + className} aria-label={label} title="Remove" onClick={() => setAsk(true)}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg></button>
  );
}
