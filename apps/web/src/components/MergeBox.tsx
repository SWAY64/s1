import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type Activity, type ContactDetail, type Rec, type Relationship } from '../api';
import { PersonPicker, type Picked } from './PersonPicker';
import { go } from '../router';
import { toast } from '../toast';
import { notesText } from '../notes';
import { badgeName } from '../badges';
import { dobShow } from '../dob';

// Merging two contacts, laid out so you can see what you'll end up with:
// the two records side by side (pick which one stays), a choice for each
// detail where they differ, and a preview of the merged contact. Loans,
// notes, links and badges from both always come across.
type Side = 'a' | 'b';
const FIELDS: [key: string, col: keyof ContactDetail, label: string][] = [
  ['firstName', 'first_name', 'First name'], ['lastName', 'last_name', 'Last name'],
  ['mobile', 'mobile', 'Mobile'], ['phone', 'phone', 'Phone'], ['email', 'email', 'Email'],
  ['business', 'business', 'Company'], ['category', 'category' as keyof ContactDetail, 'Category'], ['industry', 'industry', 'Industry'],
  ['suburb', 'suburb', 'Suburb'], ['state', 'state', 'State'], ['status', 'status', 'Status'], ['birthday', 'birthday', 'DOB'],
];
const val = (c: ContactDetail | undefined, col: keyof ContactDetail) => ((c?.[col] as string | null) ?? '').trim();
const full = (c?: ContactDetail) => (c ? `${c.first_name} ${c.last_name}`.trim() : '');
const plural = (n: number, w: string) => `${n} ${n === 1 ? w : w.endsWith('y') ? w.slice(0, -1) + 'ies' : w + 's'}`;

function useCounts(id?: string) {
  const on = { enabled: !!id };
  const own = useQuery({ queryKey: ['pipeline', { contact: id }], queryFn: () => api<Rec[]>(`/api/pipeline?contact=${id}`), ...on });
  const ref = useQuery({ queryKey: ['pipeline', { referrer: id }], queryFn: () => api<Rec[]>(`/api/pipeline?referrer=${id}`), ...on });
  const notes = useQuery({ queryKey: ['cnotes', id], queryFn: () => api<Activity[]>(`/api/contacts/${id}/notes`), ...on });
  const rels = useQuery({ queryKey: ['rels', id], queryFn: () => api<Relationship[]>(`/api/contacts/${id}/relationships`), ...on });
  return { loans: own.data?.length ?? 0, referred: ref.data?.length ?? 0, notes: notes.data?.length ?? 0, links: rels.data?.length ?? 0 };
}

export function MergeBox({ id, withId, onClose }: { id: string; withId?: string; onClose: () => void }) {
  const qc = useQueryClient();
  const [other, setOther] = useState<Picked | null>(withId ? { id: withId, name: '' } : null);
  const [keep, setKeep] = useState<Side>('a');
  const [pick, setPick] = useState<Record<string, Side>>({});
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const A = useQuery({ queryKey: ['contact', id], queryFn: () => api<ContactDetail>(`/api/contacts/${id}`) }).data;
  const B = useQuery({ queryKey: ['contact', other?.id], queryFn: () => api<ContactDetail>(`/api/contacts/${other!.id}`), enabled: !!other }).data;
  const ca = useCounts(id), cb = useCounts(other?.id);

  useEffect(() => {
    box.current?.querySelector<HTMLElement>('input, .btn.primary')?.focus();
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape' && !box.current?.querySelector('.results')) onClose(); };
    addEventListener('keydown', key); return () => removeEventListener('keydown', key);
  }, [onClose]);
  // A new duplicate chosen, or the other record set to stay: start from the kept record's details (blanks filled from the other).
  useEffect(() => setPick({}), [other?.id, keep]);

  const rec = (s: Side) => (s === 'a' ? A : B);
  const differ = useMemo(() => FIELDS.filter(([, col]) => B && val(A, col) !== val(B, col)), [A, B]);
  const chosen = (key: string, col: keyof ContactDetail): Side => pick[key] ?? (val(rec(keep), col) ? keep : keep === 'a' ? 'b' : 'a');
  const result = (col: keyof ContactDetail, key: string) => val(rec(chosen(key, col)), col);
  const badges = [...new Set([...(A?.badges ?? []), ...(B?.badges ?? [])])].sort();
  const all = { loans: ca.loans + cb.loans, referred: ca.referred + cb.referred, notes: ca.notes + cb.notes, links: ca.links + cb.links };

  const merge = async () => {
    if (!A || !B) return;
    setBusy(true);
    const keepId = keep === 'a' ? A.id : B.id, fromId = keep === 'a' ? B.id : A.id;
    const set = Object.fromEntries(differ.map(([key, col]) => [key, result(col, key) || null]));
    try {
      const r = await api<{ loans: number }>(`/api/contacts/${keepId}/merge`, { method: 'POST', json: { from: fromId, set } });
      toast(`Merged into ${set.firstName ?? rec(keep)!.first_name} ${set.lastName ?? rec(keep)!.last_name}${r.loans ? ` · ${plural(r.loans, 'opportunity')} moved` : ''}`.trim());
      for (const k of ['dupes', 'contact', 'contacts', 'pipeline', 'groups', 'search', 'rels', 'dupe-ids', 'cnotes', 'record']) qc.invalidateQueries({ queryKey: [k] });
      onClose();
      if (keepId !== id) go('contact/' + keepId);
    } catch { toast('Couldn’t merge. Nothing was changed. Try again.'); setBusy(false); }
  };

  const card = (s: Side) => {
    const c = rec(s), n = s === 'a' ? ca : cb;
    if (s === 'b' && !other) return (
      <div className="mg-rec empty">
        <div className="field"><span id="mg-who">Choose the duplicate</span>
          <PersonPicker create={false} value={null} labelledBy="mg-who" placeholder="Type their name" onPick={(p) => { if (p.id === id) toast('That’s this contact. Choose the duplicate.'); else setOther(p); }} onClear={() => setOther(null)} />
        </div>
      </div>
    );
    return (
      <label className={'mg-rec' + (keep === s ? ' on' : '')}>
        <input type="radio" name="mg-keep" checked={keep === s} onChange={() => setKeep(s)} />
        <span className="mg-rw">
          <b>{full(c) || '…'}</b>
          <span>{c?.email || c?.mobile || 'No email or mobile'}</span>
          {!!c?.badges.length && <span className="mg-badges">{c.badges.map((x) => <i key={x} className="chip">{badgeName(x)}</i>)}</span>}
          <span className="mg-n">{[plural(n.loans, 'opportunity'), n.referred && `${n.referred} referred`, plural(n.notes, 'note'), plural(n.links, 'link')].filter(Boolean).join(' · ')}</span>
          <em>{keep === s ? 'Stays' : 'Removed after merging'}</em>
        </span>
        {s === 'b' && !withId && <button type="button" className="linkbtn dark mg-change" onClick={(e) => { e.preventDefault(); setOther(null); setKeep('a'); }}>Change</button>}
      </label>
    );
  };

  return (
    <div className="pf-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={box} className="mg" role="dialog" aria-modal="true" aria-labelledby="mg-h">
        <header className="mg-head"><h2 id="mg-h">Merge duplicate records</h2><button type="button" className="iconbtn" aria-label="Close" onClick={onClose}>×</button></header>
        <div className="mg-body">
          <div className="mg-left">
            <h3>Which record stays?</h3>
            <div className="mg-pair">{card('a')}{card('b')}</div>
            {B && (<>
              <h3>Details <span className="muted">{differ.length ? `· ${differ.length} to choose, the rest are the same in both` : '· all the same in both'}</span></h3>
              <div className="mg-fields">
                {FIELDS.map(([key, col, label]) => {
                  const isSame = val(A, col) === val(B, col);
                  return (
                    <div key={key} className={'mg-row' + (isSame ? ' same' : '')} role="radiogroup" aria-label={label}>
                      {(['a', 'b'] as Side[]).map((s) => {
                        const on = isSame ? s === keep : chosen(key, col) === s;
                        return (
                          <label key={s} className={'mg-opt' + (on ? ' on' : '')}>
                            <input type="radio" name={'mg-' + key} checked={on} disabled={isSame} onChange={() => setPick({ ...pick, [key]: s })} />
                            <span><small>{label}{isSame && s === 'b' ? <em className="mg-same">Same</em> : null}</small>{(col === 'birthday' ? dobShow(val(rec(s), col)) : val(rec(s), col)) || <span className="muted">Blank</span>}</span>
                          </label>
                        );
                      })}
                    </div>
                  );
                })}
                <div className="mg-row same">
                  {(['a', 'b'] as Side[]).map((s) => (
                    <div key={s} className="mg-opt info"><span><small>OK to email</small>{rec(s)?.email_consent ? 'Yes' : 'No'}</span></div>
                  ))}
                </div>
                <div className="mg-row same">
                  {(['a', 'b'] as Side[]).map((s) => (
                    <div key={s} className="mg-opt info"><span><small>In EFFI</small>{rec(s)?.in_effi ? 'Yes' : 'No'}</span></div>
                  ))}
                </div>
                <div className="mg-row same">
                  {(['a', 'b'] as Side[]).map((s) => (
                    <div key={s} className="mg-opt info"><span><small>Notes box</small>{rec(s)?.notes?.trim() ? <span className="mg-clip">{notesText(rec(s)!.notes!)}</span> : <span className="muted">Blank</span>}</span></div>
                  ))}
                </div>
                <p className="mg-hint">OK to email and In EFFI stay Yes if either record has Yes. The Notes box keeps the text from both.</p>
              </div>
            </>)}
          </div>
          <span className="mg-arrow" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M4 12h15M14 6l6 6-6 6" /></svg></span>
          <aside className="mg-right" aria-label="Merged contact preview">
            <h3>Merged contact</h3>
            {B ? (
              <div className="mg-prev">
                <b className="mg-name">{`${result('first_name', 'firstName')} ${result('last_name', 'lastName')}`.trim()}</b>
                {!!badges.length && <span className="mg-badges">{badges.map((x) => <i key={x} className="chip">{badgeName(x)}</i>)}</span>}
                <dl>
                  {FIELDS.slice(2).map(([key, col, label]) => { const v = result(col, key); return <div key={key} className={key === 'email' || key === 'business' ? 'wide' : undefined}><dt>{label}</dt><dd>{v || <span className="muted">Blank</span>}</dd></div>; })}
                  <div><dt>OK to email</dt><dd>{A?.email_consent || B?.email_consent ? 'Yes' : 'No'}</dd></div>
                  <div><dt>In EFFI</dt><dd>{A?.in_effi || B?.in_effi ? 'Yes' : 'No'}</dd></div>
                </dl>
                <p className="mg-also"><b>Also comes across</b>{[plural(all.loans, 'opportunity'), all.referred && `${all.referred} referred`, plural(all.notes, 'note'), plural(all.links, 'link')].filter(Boolean).join(' · ')}.</p>
              </div>
            ) : <p className="pf-empty">Choose the duplicate to see the result.</p>}
          </aside>
        </div>
        <footer className="mg-foot">
          <span className="mg-warn">{B ? `${full(rec(keep === 'a' ? 'b' : 'a'))} is removed after merging. This can’t be undone.` : ''}</span>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="button" className="btn primary" disabled={!A || !B || busy} onClick={() => void merge()}>{busy ? 'Merging…' : 'Merge'}</button>
        </footer>
      </div>
    </div>
  );
}
