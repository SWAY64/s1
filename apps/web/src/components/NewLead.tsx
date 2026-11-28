import { useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, type SearchHit } from '../api';
import { PersonPicker, useDebounced, type Picked } from './PersonPicker';
import { CreatePanel } from './CreatePanel';
import { AutoFill } from './AutoFill';
import type { Found } from '../autofill';
import { useAutoSave, useDraft, looksLikeEmail } from '../draft';
import { go } from '../router';

// New lead: the person and their lead. Saves itself once there's a first name
// (or someone already in S1 is picked); every change after that saves as you type.
type F = { firstName: string; lastName: string; mobile: string; email: string; source: string; note: string; existing: Picked | null; referrer: Picked | null };
type Ids = { recordId: string; contactId: string; noteId?: string; sent: Partial<F> };
const INIT: F = { firstName: '', lastName: '', mobile: '', email: '', source: '', note: '', existing: null, referrer: null };

export function NewLead({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const d = useDraft<F, Ids>('lead', INIT);
  const { f, ids } = d;
  const set = (k: keyof F) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => d.setF({ ...f, [k]: e.target.value });
  const nameQ = useDebounced(`${f.firstName} ${f.lastName}`.trim());
  const same = useQuery({ queryKey: ['search', nameQ, ''], queryFn: () => api<SearchHit[]>(`/api/search?q=${encodeURIComponent(nameQ)}`), enabled: !ids && !f.existing && nameQ.length >= 3, staleTime: 10_000 });

  const refresh = () => { for (const k of ['pipeline', 'groups', 'contacts', 'search']) qc.invalidateQueries({ queryKey: [k] }); };
  const saver = useAutoSave([f], async () => {
    if (!ids) {
      if (!f.existing && !f.firstName.trim()) return 'draft';
      if (!looksLikeEmail(f.email)) throw new ApiError(400, 'email');
      const r = await api<{ id: string; contactId: string }>('/api/pipeline/leads', { method: 'POST', json: {
        ...(f.existing ? { contactId: f.existing.id } : { firstName: f.firstName, lastName: f.lastName, mobile: f.mobile, email: f.email.trim() }),
        source: f.source.trim() || (f.referrer ? 'Referral' : ''), ...(f.referrer ? { referrerId: f.referrer.id } : {}) } });
      let noteId: string | undefined;
      if (f.note.trim()) noteId = (await api<{ id: string }>(`/api/pipeline/${r.id}/activity`, { method: 'POST', json: { body: f.note.trim() } })).id;
      d.setIds({ recordId: r.id, contactId: r.contactId, noteId, sent: { ...f } });
      refresh();
      return 'saved';
    }
    const was = ids.sent, now: Ids = { ...ids, sent: { ...f } };
    const person: Record<string, string> = {};
    if (!f.existing) for (const k of ['firstName', 'lastName', 'mobile'] as const) if (f[k] !== was[k] && (k !== 'firstName' || f[k].trim())) person[k] = f[k];
    if (!f.existing && f.email !== was.email) { if (!looksLikeEmail(f.email)) throw new ApiError(400, 'email'); person.email = f.email.trim(); }
    if (Object.keys(person).length) await api(`/api/contacts/${ids.contactId}`, { method: 'PATCH', json: person });
    const rec: Record<string, unknown> = {};
    if (f.source !== was.source) rec.source = f.source;
    if (f.referrer?.id !== was.referrer?.id) rec.referrerId = f.referrer?.id ?? null;
    if (Object.keys(rec).length) await api(`/api/pipeline/${ids.recordId}`, { method: 'PATCH', json: rec });
    if (f.note !== was.note) {
      const body = f.note.trim();
      if (ids.noteId && body) await api(`/api/pipeline/${ids.recordId}/activity/${ids.noteId}`, { method: 'PATCH', json: { body } });
      else if (ids.noteId) { await api(`/api/pipeline/${ids.recordId}/activity/${ids.noteId}`, { method: 'DELETE' }); now.noteId = undefined; }
      else if (body) now.noteId = (await api<{ id: string }>(`/api/pipeline/${ids.recordId}/activity`, { method: 'POST', json: { body } })).id;
    }
    d.setIds(now);
    refresh();
    return 'saved';
  });

  // Auto-Fill only fills empty fields; the note gets only what the message adds.
  // The fields it filled glow for a moment, so you can see what changed.
  // Picking a referrer fills Source with their company, unless you've typed your own source.
  const srcFrom = useRef('');
  const pickReferrer = (p: Picked | null, company: string | null) => {
    const mine = f.source.trim() !== '' && f.source !== srcFrom.current;   // a source you typed yourself stays
    const next = mine ? f.source : company?.trim() || '';
    srcFrom.current = mine ? srcFrom.current : next;
    d.setF({ ...f, referrer: p, source: next });
    if (!mine && next) { setGlow(new Set(['source'])); clearTimeout(glowT.current); glowT.current = window.setTimeout(() => setGlow(new Set()), 1800); }
  };
  const [glow, setGlow] = useState<Set<string>>(new Set());
  const glowT = useRef(0);
  const g = (k: string) => (glow.has(k) ? 'glow' : undefined);
  const autoFill = (x: Found) => {
    const next = { ...f }, got: string[] = [], keys: string[] = [];
    if (!f.existing) for (const [k, label] of [['firstName', 'first name'], ['lastName', 'last name'], ['mobile', 'mobile'], ['email', 'email']] as const)
      if (x[k] && !f[k].trim()) { next[k] = x[k]; got.push(label); keys.push(k); }
    if (x.note) { next.note = f.note.trim() ? `${f.note.trim()}\n\n${x.note}` : x.note; got.push('the note'); keys.push('note'); }
    d.setF(next);
    setGlow(new Set(keys)); clearTimeout(glowT.current); glowT.current = window.setTimeout(() => setGlow(new Set()), 1800);
    return got.length ? `Filled ${got.length > 1 ? got.slice(0, -1).join(', ') + ' and ' + got.at(-1) : got[0]}. Check them over.` : 'Nothing new to fill in.';
  };

  const done = () => { if (ids) { d.clear(); onClose(); go('record/' + ids.recordId); } else onClose(); };
  const discard = () => { d.clear(); d.setF(INIT); onClose(); };
  return (
    <CreatePanel empty={d.empty} title="New lead" status={saver.status} saved={!!ids} hint={d.empty ? 'Saves itself once there’s a first name' : 'Draft · add a first name to save'} onDone={done} onDiscard={discard} top={<AutoFill onFound={autoFill} />}>
      {f.existing ? (
        <p className="picked">A new lead for <b>{f.existing.name}</b>, who is already in S1. {!ids && <button type="button" className="linkbtn dark" onClick={() => d.setF({ ...f, existing: null })}>Someone else</button>}</p>
      ) : (
        <>
          <div className="two">
            <label className="field"><span>First name</span><input autoFocus className={g('firstName')} value={f.firstName} onChange={set('firstName')} maxLength={80} autoComplete="off" /></label>
            <label className="field"><span>Last name</span><input className={g('lastName')} value={f.lastName} onChange={set('lastName')} maxLength={80} autoComplete="off" /></label>
          </div>
          {!ids && !!same.data?.length && (
            <div className="already"><span className="label">Already in S1?</span>
              {same.data.slice(0, 3).map((p) => <button key={p.id} type="button" onClick={() => d.setF({ ...f, existing: { id: p.id, name: p.name } })}><b>{p.name}</b><span>{[...p.badges, p.business].filter(Boolean).join(' · ')}</span><em>Use</em></button>)}
            </div>
          )}
          <div className="two">
            <label className="field"><span>Mobile</span><input type="tel" className={g('mobile')} value={f.mobile} onChange={set('mobile')} maxLength={30} autoComplete="off" /></label>
            <label className="field"><span>Email</span><input inputMode="email" className={g('email')} value={f.email} onChange={set('email')} maxLength={200} autoComplete="off" /></label>
          </div>
        </>
      )}
      <div className="two">
        <div className="field"><span id="nl-ref">Referrer</span>
          <PersonPicker value={f.referrer} onPick={(p, hit) => pickReferrer(p, hit.business)} onClear={() => pickReferrer(null, null)} badge="Referrer" labelledBy="nl-ref" none="No referrer by that name." />
        </div>
        <label className="field"><span>Source</span><input className={g('source')} value={f.source} onChange={set('source')} maxLength={80} placeholder={f.referrer ? 'Referral' : ''} autoComplete="off" /></label>
      </div>
      <label className="field"><span>Note</span><textarea rows={4} className={g('note')} value={f.note} onChange={set('note')} maxLength={4000} placeholder="Anything worth remembering from the first contact" /></label>
    </CreatePanel>
  );
}
