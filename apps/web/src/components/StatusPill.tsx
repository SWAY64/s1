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

export function StatusPill({ grp, status, attempts, groups, full, onChange }: Props) {
  const ref = useRef<HTMLButtonElement>(null);
  const [preview, setPreview] = useState<Sel | null>(null);
  const shown = preview ?? { grp, status };
  const colour = groups?.find((g) => g.key === shown.grp)?.statuses.find((s) => s.name === shown.status)?.colour ?? '#999';

  const open = (e: React.MouseEvent) => {
    e.stopPropagation(); e.preventDefault();
    if (!groups || !ref.current) return;
    const from = { grp, status };
    openWheel({
      anchor: ref.current, groups, current: from,
      onPreview: setPreview,
      onDone: (to) => { setPreview(null); if (to && (to.grp !== from.grp || to.status !== from.status)) onChange(to, from); },
    });
  };

  return (
    <button ref={ref} type="button" className="stpill" aria-haspopup="listbox" onClick={open}
      aria-label={`${full ? GRP1[shown.grp] + ', ' : ''}Status: ${shown.status}${shown.status === 'Attempting' ? `, ${attempts || 1} call attempts` : ''}. Change`}>
      <span className={'chip' + (full ? ' full' : '')}>
        {full && <span className="grp-pre"><span className="ink">{GRP1[shown.grp] ?? shown.grp}</span></span>}
        <i className="dot" style={{ background: colour }} />
        {shown.status}
        {shown.status === 'Attempting' && <b className="cnt" title={`${attempts || 1} call attempts`}><span className="ink">{attempts || 1}</span></b>}
      </span>
    </button>
  );
}
