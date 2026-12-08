import { useEffect, useRef } from 'react';
import type { Preset } from '../create';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, type SearchHit } from '../api';
import { PersonPicker, useDebounced, type Picked } from './PersonPicker';
import { CreatePanel } from './CreatePanel';
import { AutoFill, filledMsg, useGlow } from './AutoFill';
import { DupeCheck, dupesFrom, fillInto, type Match } from './DupeCheck';
import { useState } from 'react';
import type { Found } from '../autofill';
import { useAutoSave, useDraft, looksLikeEmail } from '../draft';
import { go, goUnfolded } from '../router';
import { toast } from '../toast';
import { RICH, asRichNotes } from '../notes';
import { badgeName } from '../badges';

// New lead: the person and their lead. Saves itself once there's a first name
// (or someone already in S1 is picked); every change after that saves as you type.
type F = { firstName: string; lastName: string; mobile: string; email: string; source: string; note: string; existing: Picked | null; referrer: Picked | null; confirmNew?: boolean };
// base: the Notes the person already had (someone already in S1), kept above what's typed here.
// Their Notes box: what was there, a blank line, then this note (cut to the box's 4,000 characters).
// The note goes after what's in their Notes box already (as a new paragraph when the box is rich text).
const joinNotes = (base: string, note: string) => {
  const b = base.trim(), n = note.trim();
  if (!b || !n) return b || n;
  return RICH.test(b) ? b + asRichNotes(n) : `${b}\n\n${n}`;
};
type Ids = { recordId: string; contactId: string; noteId?: string; base?: string; sent: Partial<F> };
const INIT: F = { firstName: '', lastName: '', mobile: '', email: '', source: '', note: '', existing: null, referrer: null };

export function NewLead({ onClose, preset }: { onClose: () => void; preset?: Preset }) {
  const qc = useQueryClient();
  const d = useDraft<F, Ids>('lead', INIT);
  const { f, ids } = d;
  // Opened from someone's page: a new lead for them (unless a draft is waiting).
  useEffect(() => { if (preset?.person && d.empty) d.setF({ ...INIT, existing: { id: preset.person.id, name: preset.person.name } }); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (k: keyof F) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => d.setF({ ...f, [k]: e.target.value });
  const nameQ = useDebounced(`${f.firstName} ${f.lastName}`.trim());
  const same = useQuery({ queryKey: ['search', nameQ, ''], queryFn: () => api<SearchHit[]>(`/api/search?q=${encodeURIComponent(nameQ)}`), enabled: !ids && !f.existing && nameQ.length >= 3, staleTime: 10_000 });

  const refresh = () => { for (const k of ['pipeline', 'groups', 'contacts', 'search']) qc.invalidateQueries({ queryKey: [k] }); };
  const saver = useAutoSave([f], async () => {
    if (!ids) {
      if (!f.existing && !f.firstName.trim()) return 'draft';
      if (!f.existing && !finishing.current && !f.lastName.trim() && !f.mobile.trim() && !f.email.trim()) return 'draft';   // a first name alone waits (or Done)
      if (f.existing && !finishing.current && !f.source.trim() && !f.note.trim() && !f.referrer) return 'draft';            // someone already in S1: waits for Done, or a source, referrer or note
      if (!looksLikeEmail(f.email)) throw new ApiError(400, 'email');
      let r: { id: string; contactId: string };
      try {
        r = await api<{ id: string; contactId: string }>('/api/pipeline/leads', { method: 'POST', json: {
        ...(f.existing ? { contactId: f.existing.id } : { firstName: f.firstName, lastName: f.lastName, mobile: f.mobile, email: f.email.trim(), ...(f.confirmNew ? { confirmNew: true } : {}) }),
        source: f.source.trim() || (f.referrer ? 'Referral' : ''), ...(f.referrer ? { referrerId: f.referrer.id } : {}) } });
      } catch (e) { const m = dupesFrom(e); if (m) { setDupes(m); return 'draft'; } throw e; }
      setDupes(null);
      // The Note goes in the Notes box on their page (under anything already there for someone in S1).
      const base = f.existing ? ((await api<{ notes: string | null }>(`/api/contacts/${r.contactId}`).catch(() => null))?.notes ?? '').trim() : '';
      if (f.note.trim()) await api(`/api/contacts/${r.contactId}`, { method: 'PATCH', json: { notes: joinNotes(base, f.note) } });
      made.current = { recordId: r.id, contactId: r.contactId, base, sent: { ...f } };
      d.setIds(made.current);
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
      // A draft saved the old way (a note on the opportunity) keeps that note up to date; otherwise it's their Notes box.
      const body = f.note.trim();
      if (ids.noteId && body) await api(`/api/pipeline/${ids.recordId}/activity/${ids.noteId}`, { method: 'PATCH', json: { body } });
      else if (ids.noteId) { await api(`/api/pipeline/${ids.recordId}/activity/${ids.noteId}`, { method: 'DELETE' }); now.noteId = undefined; }
      else await api(`/api/contacts/${ids.contactId}`, { method: 'PATCH', json: { notes: joinNotes(ids.base ?? '', f.note) || null } });
    }
    d.setIds(now);
    refresh();
    if (Object.keys(person).length && !f.confirmNew) await recheck(ids.contactId);
    return 'saved';
  });
  // Saved early (on the first name), then the rest typed: check again for a match.
  async function recheck(contactId: string) {
    const m = await api<Match[]>(`/api/contacts/${contactId}/duplicates`).catch(() => []);
    setDupes(m.length ? m : null);
  }
  // "Use them": fold the person just made into the one already in S1. The new lead moves with them.
  const useExisting = async (m: Match) => {
    try {
      await fillInto(m, { firstName: f.firstName, lastName: f.lastName, mobile: f.mobile, email: f.email }, ids?.contactId);
      const name = !m.why.includes('name') && f.firstName.trim() ? `${f.firstName} ${f.lastName}`.trim() : m.name;
      setDupes(null);
      if (ids) d.setIds({ ...ids, contactId: m.id, sent: { ...ids.sent, existing: { id: m.id, name } } });
      d.setF({ ...f, existing: { id: m.id, name } });      // not saved yet: the lead is made for them on the next save
      refresh(); qc.invalidateQueries({ queryKey: ['contact', m.id] }); qc.invalidateQueries({ queryKey: ['dupe-ids'] });
      toast(`Merged into ${name}`);
    } catch { toast('Couldn’t merge. Try again.'); }
  };

  // Auto-Fill only fills empty fields; the note gets only what the message adds.
  // The fields it filled glow for a moment, so you can see what changed.
  // Picking a referrer fills Source with their company, unless you've typed your own source.
  const srcFrom = useRef('');
  const pickReferrer = (p: Picked | null, company: string | null) => {
    const mine = f.source.trim() !== '' && f.source !== srcFrom.current;   // a source you typed yourself stays
    const next = mine ? f.source : company?.trim() || '';
    srcFrom.current = mine ? srcFrom.current : next;
    d.setF({ ...f, referrer: p, source: next });
    if (!mine && next) flash(['source']);
  };
  const { g, flash } = useGlow();
  const [dupes, setDupes] = useState<Match[] | null>(null);
  const autoFill = (x: Found) => {
    const next = { ...f }, got: string[] = [], keys: string[] = [];
    if (!f.existing) for (const [k, label] of [['firstName', 'first name'], ['lastName', 'last name'], ['mobile', 'mobile'], ['email', 'email']] as const)
      if (x[k] && !f[k].trim()) { next[k] = x[k]; got.push(label); keys.push(k); }
    if (x.note) { next.note = f.note.trim() ? `${f.note.trim()}\n\n${x.note}` : x.note; got.push('the note'); keys.push('note'); }
    d.setF(next);
    flash(keys);
    return filledMsg(got);
  };

  // Done: a lead with just a first name is saved now; if it matches someone, the panel stays for your decision.
  const finishing = useRef(false), made = useRef<Ids | null>(null), dupesNow = useRef<Match[] | null>(null);
  dupesNow.current = dupes;
  const done = async () => {
    if (!ids && (f.existing || f.firstName.trim())) { finishing.current = true; await saver.flush(); finishing.current = false; }
    const got = ids ?? made.current;
    if (got) { d.clear(); onClose(); goUnfolded(got.recordId); } else if (!dupesNow.current) onClose();
  };
  const discard = () => { d.clear(); d.setF(INIT); onClose(); };
  return (
    <CreatePanel empty={d.empty} title="New Lead" status={saver.status} saved={!!ids} hint={d.empty ? 'Saves itself once there’s a name and a mobile, email or last name' : dupes ? 'Waiting for your decision before saving' : f.existing ? 'Press Done to add the lead (or add a source, referrer or note)' : f.firstName.trim() ? 'Draft · add a last name, mobile or email to save (or press Done)' : 'Draft · add a first name to save'} onDone={() => void done()} onClose={() => (ids ? void done() : onClose())} onDiscard={discard} top={<AutoFill onFound={autoFill} />}>
      {f.existing ? (
        <p className="picked">A new lead for <b>{f.existing.name}</b>, who is already in S1. {!ids && <button type="button" className="linkbtn dark" onClick={() => d.setF({ ...f, existing: null })}>Someone else</button>}</p>
      ) : (
        <>
          <div className="two">
            <label className="field"><span>First Name</span><input autoFocus className={g('firstName')} value={f.firstName} onChange={set('firstName')} maxLength={80} autoComplete="off" /></label>
            <label className="field"><span>Last Name</span><input className={g('lastName')} value={f.lastName} onChange={set('lastName')} maxLength={80} autoComplete="off" /></label>
          </div>
          {dupes && !f.existing && <DupeCheck matches={dupes} saved={!!ids} onDiscard={ids ? undefined : discard} onMerge={(m) => void useExisting(m)} onNew={() => { setDupes(null); d.setF({ ...f, confirmNew: true }); }} />}
          {!ids && !dupes && !f.confirmNew && !!same.data?.length && (
            <div className="already"><span className="label">Already in S1?</span>
              {same.data.slice(0, 3).map((p) => <button key={p.id} type="button" onClick={() => d.setF({ ...f, existing: { id: p.id, name: p.name } })}><b>{p.name}</b><span>{[...p.badges.map(badgeName), p.business].filter(Boolean).join(' · ')}</span><em>Use</em></button>)}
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
          <PersonPicker value={f.referrer} onPick={(p, hit) => pickReferrer(p, hit.business)} onClear={() => pickReferrer(null, null)} newBadge="Referrer" labelledBy="nl-ref" placeholder="Type who referred them" />
        </div>
        <label className="field"><span>Source</span><input className={g('source')} value={f.source} onChange={set('source')} maxLength={80} placeholder={f.referrer ? 'Referral' : ''} autoComplete="off" /></label>
      </div>
      <label className="field"><span>Notes</span><textarea rows={4} className={g('note')} value={f.note} onChange={set('note')} maxLength={4000} placeholder="Anything worth remembering from the first contact" /></label>
    </CreatePanel>
  );
}
