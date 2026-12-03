import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, type SearchHit } from '../api';
import { toast } from '../toast';
import { badgeName } from '../badges';

// Pick anyone in Contacts by typing part of their name. If they aren't there,
// "Create … as a new contact" adds them on the spot (checked for duplicates
// first: if someone similar exists you're shown them to pick instead), so
// people are always kept as contacts rather than typed in as loose text.
export type Picked = { id: string; name: string };
export const useDebounced = (v: string, ms = 180) => { const [d, setD] = useState(v); useEffect(() => { const t = setTimeout(() => setD(v), ms); return () => clearTimeout(t); }, [v, ms]); return d; };
type Match = { id: string; name: string; business: string | null; badges: string[]; why: string[] };
const hitFrom = (m: { id: string; name: string; business?: string | null; badges?: string[] }): SearchHit =>
  ({ id: m.id, name: m.name, business: m.business ?? null, category: null, mobile: null, email: null, badges: m.badges ?? [], records: [] });
const WHY: Record<string, string> = { name: 'same name', mobile: 'same mobile', email: 'same email' };

export function PersonPicker({ value, onPick, onClear, badge, newBadge, labelledBy, placeholder = 'Type a name', none = 'Nobody by that name.', create = true }: {
  value: Picked | null; onPick: (p: Picked, hit: SearchHit) => void; onClear: () => void;
  badge?: string;        // only search people with this badge
  newBadge?: string;     // badge given to someone created here (e.g. Referrer)
  labelledBy?: string; placeholder?: string; none?: string;
  create?: boolean;      // offer "Create … as a new contact" (off where only existing people make sense, like merging)
}) {
  const qc = useQueryClient();
  const [q, setQ] = useState('');
  const [similar, setSimilar] = useState<Match[] | null>(null);
  const [busy, setBusy] = useState(false);
  const dq = useDebounced(q.trim());
  const res = useQuery({
    queryKey: ['search', dq, badge ?? ''], enabled: !value && dq.length >= 2, staleTime: 10_000,
    queryFn: () => api<SearchHit[]>(`/api/search?q=${encodeURIComponent(dq)}${badge ? `&badge=${badge}` : ''}`),
  });
  useEffect(() => setSimilar(null), [dq]);
  if (value) {
    return <div className="pickedchip">{value.name}<button type="button" aria-label={`Remove ${value.name}`} onClick={() => { setQ(''); onClear(); }}>×</button></div>;
  }

  // "Mike Jones" → first name Mike, last name Jones; capitalised as people write names.
  const typed = q.trim().replace(/\s+/g, ' ');
  const cap = (w: string) => (w === w.toLowerCase() ? w.replace(/(^|[-'’])([a-z])/g, (_, a, b) => a + b.toUpperCase()) : w);
  const words = typed.split(' ').map(cap);
  const nice = words.join(' ');
  const pick = (m: { id: string; name: string; business?: string | null; badges?: string[] }) => { setQ(''); setSimilar(null); onPick({ id: m.id, name: m.name }, hitFrom(m)); };
  const make = async (confirmNew = false) => {
    if (!words[0]) return;
    setBusy(true);
    try {
      const r = await api<{ id: string }>('/api/contacts', { method: 'POST', json: { firstName: words[0], lastName: words.slice(1).join(' '), badges: newBadge ? [newBadge] : [], confirmNew } });
      for (const k of [['contacts'], ['search'], ['dupe-ids']]) qc.invalidateQueries({ queryKey: k });
      toast(`${nice} added to Contacts`);
      pick({ id: r.id, name: nice, badges: newBadge ? [newBadge] : [] });
    } catch (e) {
      const body = e instanceof ApiError ? (e.body as { matches?: Match[] } | undefined) : undefined;
      if (body?.matches?.length) setSimilar(body.matches);
      else toast('Couldn’t add them. Try again.');
    } finally { setBusy(false); }
  };

  const hits = res.data ?? [];
  const exact = hits.some((h) => h.name.toLowerCase() === typed.toLowerCase());
  return (
    <div className="typeahead">
      <input aria-labelledby={labelledBy} placeholder={placeholder} value={q} onChange={(e) => setQ(e.target.value)} autoComplete="off"
        onKeyDown={(e) => { if (e.key === 'Enter' && dq.length >= 2 && hits[0]) { e.preventDefault(); pick(hits[0]); } }} />
      {dq.length >= 2 && res.data && (
        <ul className="results small">
          {similar ? (<>
            <li className="none">Already in S1? Pick them, or add {nice} anyway.</li>
            {similar.map((m) => <li key={m.id} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(m)}><b>{m.name}</b><span>{m.why.map((w) => WHY[w] ?? w).join(', ')}</span></li>)}
            <li className="pp-new" onMouseDown={(e) => e.preventDefault()} onClick={() => !busy && void make(true)}>
              <i aria-hidden="true">+</i><b>No, add {nice} as someone new</b></li>
          </>) : (<>
            {hits.slice(0, 5).map((p) => <li key={p.id} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(p)}><b>{p.name}</b><span>{p.business ?? p.badges.map(badgeName).join(' · ')}</span></li>)}
            {!hits.length && !create && <li className="none">{none}</li>}
            {create && !exact && (
              <li className="pp-new" onMouseDown={(e) => e.preventDefault()} onClick={() => !busy && void make()}>
                <i aria-hidden="true">+</i><b>{busy ? 'Adding…' : <>Create <q>{nice}</q> as a new contact</>}</b>{newBadge && <span>{newBadge}</span>}</li>
            )}
          </>)}
        </ul>
      )}
    </div>
  );
}
