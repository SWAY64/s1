import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api';
import { go, opens } from '../router';
import type { Match } from './DupeCheck';
import { MergeBox } from './MergeBox';
import { badgeName } from '../badges';

const WHY = { name: 'same name', mobile: 'same mobile', email: 'same email' };

// On a contact's page: anyone else in S1 who looks like the same person, with
// a Merge that opens the merge box with them already chosen.
export function DupeBanner({ id, name }: { id: string; name: string }) {
  const q = useQuery({ queryKey: ['dupes', id], queryFn: () => api<Match[]>(`/api/contacts/${id}/duplicates`) });
  const [merging, setMerging] = useState<Match | null>(null);
  const [open, setOpen] = useState(false);   // one line until you choose to review
  if (!q.data?.length) return null;
  return (
    <div className="dupebanner" role="status">
      <div className="db-line">
        <b>{q.data.length > 1 ? `${q.data.length} possible duplicates` : `Possible duplicate: ${q.data[0].name}`}</b>
        {q.data.length === 1 && <span className="dc-sub">{q.data[0].why.map((w) => WHY[w]).join(', ')}</span>}
        <button type="button" className="btn sm" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Hide' : 'Review'}</button>
      </div>
      {open && q.data.map((m) => (
        <div key={m.id} className="dc-row">
          <div className="dc-who">
            <button type="button" className="linkbtn dark" {...opens('contact/' + m.id, () => go('contact/' + m.id))}><b>{m.name}</b></button>
            <span>{[...m.badges.map(badgeName), m.business].filter(Boolean).join(' · ') || 'Contact'}</span><em>{m.why.map((w) => WHY[w]).join(', ')}</em>
          </div>
          <button type="button" className="btn sm" onClick={() => setMerging(m)}>Merge…</button>
        </div>
      ))}
      {merging && <MergeBox id={id} withId={merging.id} onClose={() => setMerging(null)} />}
    </div>
  );
}
