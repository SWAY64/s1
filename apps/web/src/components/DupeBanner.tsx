import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { go, opens } from '../router';
import { toast } from '../toast';
import type { Match } from './DupeCheck';

const WHY = { name: 'same name', mobile: 'same mobile', email: 'same email' };

// On a contact's page: anyone else in S1 who looks like the same person, with
// a Merge that folds them into this contact (their loans, links, badges and
// any details this one is missing come across; the duplicate is removed).
export function DupeBanner({ id, name }: { id: string; name: string }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['dupes', id], queryFn: () => api<Match[]>(`/api/contacts/${id}/duplicates`) });
  const [asking, setAsking] = useState<Match | null>(null);
  const [busy, setBusy] = useState(false);
  if (!q.data?.length) return null;
  const merge = async (m: Match) => {
    setBusy(true);
    try {
      const r = await api<{ loans: number }>(`/api/contacts/${id}/merge`, { method: 'POST', json: { from: m.id } });
      toast(`Merged into this contact${r.loans ? ` · ${r.loans} loan${r.loans > 1 ? 's' : ''} moved` : ''}`);
      for (const k of ['dupes', 'contact', 'contacts', 'pipeline', 'groups', 'search', 'rels', 'dupe-ids']) qc.invalidateQueries({ queryKey: [k] });
    } catch { toast('Couldn’t merge. Nothing was changed. Try again.'); }
    finally { setBusy(false); setAsking(null); }
  };
  return (
    <div className="dupebanner" role="status">
      <b>Possible duplicate{q.data.length > 1 ? 's' : ''}</b>
      {q.data.map((m) => (
        <div key={m.id} className="dc-row">
          <div className="dc-who">
            <button type="button" className="linkbtn dark" {...opens('contact/' + m.id, () => go('contact/' + m.id))}><b>{m.name}</b></button>
            <span>{[...m.badges, m.business].filter(Boolean).join(' · ') || 'Contact'}</span><em>{m.why.map((w) => WHY[w]).join(', ')}</em>
          </div>
          {asking?.id === m.id ? (
            <span className="dc-confirm">
              <button type="button" className="btn sm" disabled={busy} onClick={() => setAsking(null)}>Cancel</button>
              <button type="button" className="btn sm primary" disabled={busy} onClick={() => void merge(m)}>{busy ? 'Merging…' : 'Yes, merge'}</button>
            </span>
          ) : <button type="button" className="btn sm" onClick={() => setAsking(m)}>Merge into this one</button>}
        </div>
      ))}
      {asking && <span className="dc-sub">The other record’s loans, links, badges and any details missing here move onto this contact, then the other record is removed. This can’t be undone.</span>}
    </div>
  );
}
