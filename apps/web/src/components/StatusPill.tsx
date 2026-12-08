import { useRef, useState } from 'react';
import type { Group } from '../api';
import { openWheel, type Sel } from '../wheel';

// Singular group name for the split pill: DEAL / Docs Missing.
const GRP1: Record<string, string> = { Lead: 'Lead', Deal: 'Deal', Lodged: 'Lodgement', Settled: 'Settlement', Client: 'Active client', Discharged: 'Discharged' };

type Props = {
  grp: string; status: string; attempts?: number; groups: Group[] | undefined;
  full?: boolean;                       // split pill with the group on the navy segment
  onChange: (to: Sel, from: Sel) => void;
};

// Attempting is picked as Attempting 1, 2, 3… (all one status in the Pipeline; the number is the call attempt count,
// set by hand here). The picker lists them as separate rows; they come back as status Attempting + attempts.
const ATT = /^Attempting (\d+)$/;
const toWheel = (s: Sel): Sel => (s.status === 'Attempting' ? { grp: s.grp, status: `Attempting ${s.attempts || 1}` } : s);
const fromWheel = (s: Sel): Sel => { const m = ATT.exec(s.status); return m ? { grp: s.grp, status: 'Attempting', attempts: Number(m[1]) } : s; };
const expand = (groups: Group[], attempts: number) => groups.map((g) => ({
  ...g, statuses: g.statuses.flatMap((s) => (s.name === 'Attempting'
    ? Array.from({ length: Math.max(3, attempts) }, (_, i) => ({ ...s, name: `Attempting ${i + 1}` })) : [s])),
}));

export function StatusPill({ grp, status, attempts, groups, full, onChange }: Props) {
  const ref = useRef<HTMLButtonElement>(null);
  const [preview, setPreview] = useState<Sel | null>(null);
  const shown = preview ?? { grp, status, attempts: attempts || 1 };
  const count = shown.attempts || 1;
  const colour = groups?.find((g) => g.key === shown.grp)?.statuses.find((s) => s.name === shown.status)?.colour ?? '#999';

  const open = (e: React.MouseEvent) => {
    e.stopPropagation(); e.preventDefault();
    if (!groups || !ref.current) return;
    const from: Sel = status === 'Attempting' ? { grp, status, attempts: attempts || 1 } : { grp, status };
    openWheel({
      anchor: ref.current, groups: expand(groups, attempts || 1), current: toWheel(from),
      onPreview: (s) => setPreview(fromWheel(s)),
      onDone: (w) => {
        setPreview(null);
        const to = w && fromWheel(w);
        if (to && (to.grp !== from.grp || to.status !== from.status || (to.attempts ?? 0) !== (from.attempts ?? 0))) onChange(to, from);
      },
    });
  };

  return (
    <button ref={ref} type="button" className="stpill" aria-haspopup="listbox" onClick={open}
      aria-label={`${full ? GRP1[shown.grp] + ', ' : ''}Status: ${shown.status}${shown.status === 'Attempting' ? `, ${count} call attempts` : ''}. Change`}>
      <span className={'chip' + (full ? ' full' : '')}>
        {full && <span className="grp-pre"><span className="ink">{GRP1[shown.grp] ?? shown.grp}</span></span>}
        <i className="dot" style={{ background: colour }} />
        {shown.status}
        {shown.status === 'Attempting' && <b className="cnt" title={`${count} call attempts`}><span className="ink">{count}</span></b>}
      </span>
    </button>
  );
}
