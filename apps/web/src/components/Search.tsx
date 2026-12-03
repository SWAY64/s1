import { useEffect, useRef, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { api, type SearchHit } from '../api';
import { go, newTab } from '../router';
import { openContact } from '../sheet';
import { badgeName } from '../badges';

// The search bar: always there. Type a name, business, email or phone number;
// arrow keys move, Enter opens. A client opens their record; anyone else
// opens in the contact panel. ⌘K jumps here from anywhere.
type Item = { key: string; title: string; sub: string; open: () => void; path: string };
const OTHER = ['Business', 'Target', 'Referrer', 'JV', 'Service', 'Network'];

export function Search() {
  const input = useRef<HTMLInputElement>(null);
  const [q, setQ] = useState('');
  const [dq, setDq] = useState('');
  const [open, setOpen] = useState(false);
  const [sel, setSel] = useState(0);
  useEffect(() => { const t = setTimeout(() => setDq(q.trim()), 150); return () => clearTimeout(t); }, [q]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); input.current?.focus(); input.current?.select(); } };
    addEventListener('keydown', key);
    return () => removeEventListener('keydown', key);
  }, []);
  const ready = dq.length >= 2;
  const res = useQuery({ queryKey: ['search', dq], queryFn: () => api<SearchHit[]>(`/api/search?q=${encodeURIComponent(dq)}`), enabled: ready, placeholderData: keepPreviousData, staleTime: 10_000 });

  const items: Item[] = !ready ? [] : (res.data ?? []).flatMap((p) => {
    const out: Item[] = p.records.map((r) => ({ key: r.id, title: p.name, sub: `${r.grpLabel} · ${r.status}`, open: () => go('record/' + r.id), path: 'record/' + r.id }));
    const other = p.badges.filter((b) => OTHER.includes(b));
    if (!out.length || other.length) out.push({ key: p.id, title: p.name, sub: [...(other.length ? other : p.badges).map(badgeName), p.business].filter(Boolean).join(' · ') || 'Contact', open: () => openContact(p.id), path: 'contact/' + p.id });
    return out;
  });
  useEffect(() => { setSel(0); }, [dq]);
  const choose = (i: Item) => { setOpen(false); setQ(''); setDq(''); input.current?.blur(); i.open(); };
  const show = open && q.trim().length >= 2;

  return (
    <div className="searchbox">
      <input ref={input} className={'search' + (q ? ' has' : '')} placeholder="Search clients and contacts" aria-label="Search clients and contacts" autoComplete="off" spellCheck={false}
        role="combobox" aria-expanded={show} aria-controls="search-results" aria-activedescendant={show && items[sel] ? 'sr-' + items[sel].key : undefined}
        value={q} onChange={(e) => { setQ(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)} onBlur={() => setOpen(false)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setSel((s) => Math.min(s + 1, items.length - 1)); }
          if (e.key === 'ArrowUp') { e.preventDefault(); setSel((s) => Math.max(s - 1, 0)); }
          if (e.key === 'Enter' && show && items[sel]) { e.preventDefault(); choose(items[sel]); }
          if (e.key === 'Escape') { setOpen(false); input.current?.blur(); }
        }} />
      {/* With anything typed, the magnifying glass becomes a clear button. */}
      {q && (
        <button type="button" className="searchclear" aria-label="Clear search" title="Clear"
          onMouseDown={(e) => e.preventDefault()} onClick={() => { setQ(''); setDq(''); setSel(0); input.current?.focus(); }}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
        </button>
      )}
      {show && (
        <ul id="search-results" className="results" role="listbox" aria-label="Search results">
          {items.map((i, k) => (
            <li key={i.key} id={'sr-' + i.key} role="option" aria-selected={k === sel} onMouseEnter={() => setSel(k)}
              onMouseDown={(e) => e.preventDefault()} onClick={(e) => { if (e.metaKey || e.ctrlKey) { newTab(i.path); return; } choose(i); }} onAuxClick={(e) => { if (e.button === 1) { e.preventDefault(); newTab(i.path); } }}>
              <b>{i.title}</b><span>{i.sub}</span>
            </li>
          ))}
          {!items.length && <li className="none">{!ready || res.isFetching ? 'Searching…' : res.isError ? 'Search isn’t working right now.' : 'Nobody by that name.'}</li>}
        </ul>
      )}
    </div>
  );
}
