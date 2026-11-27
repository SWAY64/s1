import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, type SearchHit } from '../api';

// Pick someone already in Contacts by typing part of their name.
export type Picked = { id: string; name: string };
export const useDebounced = (v: string, ms = 180) => { const [d, setD] = useState(v); useEffect(() => { const t = setTimeout(() => setD(v), ms); return () => clearTimeout(t); }, [v, ms]); return d; };

export function PersonPicker({ value, onPick, onClear, badge, labelledBy, placeholder = 'Type a name', none = 'Nobody by that name.' }: {
  value: Picked | null; onPick: (p: Picked, hit: SearchHit) => void; onClear: () => void; badge?: string; labelledBy?: string; placeholder?: string; none?: string;
}) {
  const [q, setQ] = useState('');
  const dq = useDebounced(q.trim());
  const res = useQuery({
    queryKey: ['search', dq, badge ?? ''], enabled: !value && dq.length >= 2, staleTime: 10_000,
    queryFn: () => api<SearchHit[]>(`/api/search?q=${encodeURIComponent(dq)}${badge ? `&badge=${badge}` : ''}`),
  });
  if (value) {
    return <div className="pickedchip">{value.name}<button type="button" aria-label={`Remove ${value.name}`} onClick={() => { setQ(''); onClear(); }}>×</button></div>;
  }
  return (
    <div className="typeahead">
      <input aria-labelledby={labelledBy} placeholder={placeholder} value={q} onChange={(e) => setQ(e.target.value)} autoComplete="off"
        onKeyDown={(e) => { if (e.key === 'Enter' && dq.length >= 2 && res.data?.[0]) { e.preventDefault(); onPick({ id: res.data[0].id, name: res.data[0].name }, res.data[0]); } }} />
      {dq.length >= 2 && res.data && (
        <ul className="results small">
          {res.data.slice(0, 5).map((p) => <li key={p.id} onMouseDown={(e) => e.preventDefault()} onClick={() => onPick({ id: p.id, name: p.name }, p)}><b>{p.name}</b><span>{p.business ?? p.badges.join(' · ')}</span></li>)}
          {!res.data.length && <li className="none">{none}</li>}
        </ul>
      )}
    </div>
  );
}
