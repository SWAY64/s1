import { useState } from 'react';
import { badgeName, PARTNER, TYPE_CHIPS, TYPE_HELP } from '../badges';

const isP = (b: string) => (PARTNER as readonly string[]).includes(b);
// Contact Type as chips: any that apply, and one partner step at most (picking another replaces it).
// Compact (the Details card): only the picked ones show, with + to bring out the rest.
export function ContactTypeChips({ badges, company, onToggle, compact }: {
  badges: string[]; company: boolean; onToggle: (b: string, on: boolean) => void; compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const all = TYPE_CHIPS(company), picked = all.filter((b) => badges.includes(b)), rest = all.filter((b) => !badges.includes(b));
  const chip = (b: string, on: boolean) => (
    <button key={b} type="button" className={'ffm-chip ct-chip' + (on ? ' on' : '') + (isP(b) ? ' ct-partner' : '')} aria-pressed={on} title={TYPE_HELP[b]}
      onClick={() => { onToggle(b, !on); setOpen(false); }}>{badgeName(b)}</button>
  );
  if (!compact) return <div className="pf-tags ct-chips">{all.map((b) => chip(b, badges.includes(b)))}</div>;
  return (
    <div className="pf-tags ct-chips" onKeyDown={(e) => { if (e.key === 'Escape') setOpen(false); }}>
      {picked.map((b) => chip(b, true))}
      {open ? <>{rest.map((b) => chip(b, false))}
        <button type="button" className="ffm-chip ct-add" aria-label="Close" title="Close" onClick={() => setOpen(false)}>×</button></>
        : rest.length > 0 && <button type="button" className="ffm-chip ct-add" aria-label="Add a contact type" title="Add a contact type" onClick={() => setOpen(true)}>{picked.length ? '+' : '+ Add'}</button>}
    </div>
  );
}
