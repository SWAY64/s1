import { useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type RecDetail, type SearchHit } from '../api';
import { PersonPicker, type Picked } from './PersonPicker';
import { CreatePanel } from './CreatePanel';
import { useAutoSave, useDraft } from '../draft';
import { toast } from '../toast';

// Call / Note on a client. Saves itself once a client is chosen and there's
// some text; after that every change saves into the same note.
type Rec = { id: string; where: string };
type F = { person: Picked | null; recs: Rec[]; rec: string; body: string };
type Ids = { rec: string; noteId: string };
const INIT: F = { person: null, recs: [], rec: '', body: '' };

export function NewNote({ recordId, onClose }: { recordId?: string; onClose: () => void }) {
  const qc = useQueryClient();
  const d = useDraft<F, Ids>('note', INIT);
  const { f, ids } = d;
  const here = useQuery({ queryKey: ['record', recordId], queryFn: () => api<RecDetail>(`/api/pipeline/${recordId}`), enabled: !!recordId && !d.resumed });
  // On a client's page with no draft waiting: start pointed at them.
  useEffect(() => {
    if (here.data && !f.person) d.setF({ ...f, person: { id: here.data.contact_id, name: here.data.name }, recs: [{ id: here.data.id, where: here.data.status }], rec: here.data.id });
  }, [here.data]); // eslint-disable-line react-hooks/exhaustive-deps

  const pick = (p: Picked, hit: SearchHit) => {
    const recs = hit.records.map((x) => ({ id: x.id, where: `${x.grpLabel} · ${x.status}` }));
    d.setF({ ...f, person: p, recs, rec: recs[0]?.id ?? '' });
  };
  const refresh = (rec: string) => { for (const k of [['activity', rec], ['record', rec]]) qc.invalidateQueries({ queryKey: k }); };
  const saver = useAutoSave([f.rec, f.body], async () => {
    const body = f.body.trim();
    if (ids && (ids.rec !== f.rec || !body)) {          // moved to another loan, or emptied: take it off the old one
      await api(`/api/pipeline/${ids.rec}/activity/${ids.noteId}`, { method: 'DELETE' });
      refresh(ids.rec); d.setIds(null);
      if (!body || !f.rec) return 'draft';
    }
    if (!f.rec || !body) return 'draft';
    if (ids && ids.rec === f.rec) await api(`/api/pipeline/${f.rec}/activity/${ids.noteId}`, { method: 'PATCH', json: { body } });
    else d.setIds({ rec: f.rec, noteId: (await api<{ id: string }>(`/api/pipeline/${f.rec}/activity`, { method: 'POST', json: { body } })).id });
    refresh(f.rec);
    return 'saved';
  });
  const attempt = async () => {
    if (!f.rec) return;
    const r = await api<{ attempts: number }>(`/api/pipeline/${f.rec}/call-attempt`, { method: 'POST' }).catch(() => null);
    for (const k of [['activity', f.rec], ['record', f.rec], ['pipeline'], ['groups']]) qc.invalidateQueries({ queryKey: k });
    toast(r ? `Call attempt ${r.attempts} logged for ${f.person?.name}` : 'Couldn’t log that. Try again.');
  };

  const done = () => { if (ids) d.clear(); onClose(); };
  const discard = () => { d.clear(); d.setF(INIT); onClose(); };
  const noLoan = f.person && !f.recs.length;
  return (
    <CreatePanel empty={d.empty} title="Call / Note" status={saver.status} saved={!!ids}
      hint={!f.person ? (d.empty ? 'Saves itself once there’s a client and some text' : 'Draft · choose the client to save') : noLoan ? 'Draft · they aren’t in the Pipeline yet' : 'Draft · write the note to save'} onDone={done} onDiscard={discard}>
      <div className="two">
        <div className="field"><span id="nn-who">Client</span>
          <PersonPicker value={f.person} onPick={pick} onClear={() => d.setF({ ...f, person: null, recs: [], rec: '' })} labelledBy="nn-who" placeholder="Type a client’s name" />
        </div>
        {f.recs.length > 1 && (
          <label className="field"><span>Which loan</span>
            <select value={f.rec} onChange={(e) => d.setF({ ...f, rec: e.target.value })}>{f.recs.map((r) => <option key={r.id} value={r.id}>{r.where}</option>)}</select>
          </label>
        )}
      </div>
      {noLoan && <p className="imp-problem" style={{ margin: 0 }}>{f.person!.name} isn’t in the Pipeline yet, so there’s nowhere to keep the note. It stays a draft until they are.</p>}
      <label className="field"><span>Note</span><textarea rows={8} autoFocus={!!recordId} value={f.body} onChange={(e) => d.setF({ ...f, body: e.target.value })} maxLength={4000} placeholder="What was said, what’s next" /></label>
      <div><button type="button" className="btn sm" disabled={!f.rec} onClick={() => void attempt()}>Log a call attempt</button></div>
    </CreatePanel>
  );
}
