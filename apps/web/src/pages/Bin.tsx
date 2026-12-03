import { useState } from 'react';
import { createPortal } from 'react-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { go } from '../router';
import { toast } from '../toast';
import { textOf, typeName } from '../components/NoteForm';
import { badgeName } from '../badges';

// Recently deleted: opportunities and contacts that were deleted in the last
// 30 days. Restore puts them back as they were; Delete forever removes them
// now. After 30 days they're removed for good on their own.
type BinRec = { id: string; contact_id: string; name: string; grp: string; grp_label: string | null; status: string; value: string | null; deleted_at: string };
type BinNote = { id: string; contact_id: string; body: string; type: string; at: string; deleted_at: string; name: string; record_id?: string; grp_label?: string | null; grp?: string; status?: string };
type BinContact = { id: string; name: string; business: string | null; badges: string[]; deleted_at: string };
const money = (v: string | null) => (v ? '$' + Number(v).toLocaleString('en-AU', { maximumFractionDigits: 0 }) : '');
const when = (d: string) => {
  const h = Math.floor((Date.now() - new Date(d).getTime()) / 36e5);
  return h < 1 ? 'Deleted just now' : h < 24 ? `Deleted ${h} hour${h > 1 ? 's' : ''} ago` : `Deleted ${new Date(d).toLocaleDateString('en-AU', { day: 'numeric', month: 'short' })}`;
};
const left = (d: string) => { const n = Math.max(0, 30 - Math.floor((Date.now() - new Date(d).getTime()) / 864e5)); return n <= 1 ? 'removed for good tomorrow' : `removed for good in ${n} days`; };

export function BinPage() {
  const qc = useQueryClient();
  const recs = useQuery({ queryKey: ['bin', 'pipeline'], queryFn: () => api<BinRec[]>('/api/pipeline/bin') });
  const people = useQuery({ queryKey: ['bin', 'contacts'], queryFn: () => api<BinContact[]>('/api/contacts/bin') });
  const recNotes = useQuery({ queryKey: ['bin', 'rec-notes'], queryFn: () => api<BinNote[]>('/api/pipeline/note-bin') });
  const personNotes = useQuery({ queryKey: ['bin', 'person-notes'], queryFn: () => api<BinNote[]>('/api/contacts/note-bin') });
  const notes = [...(recNotes.data ?? []).map((n) => ({ ...n, kind: 'pipeline' as const })), ...(personNotes.data ?? []).map((n) => ({ ...n, kind: 'contacts' as const }))]
    .sort((a, b) => +new Date(b.deleted_at) - +new Date(a.deleted_at));
  const [forever, setForever] = useState<{ kind: 'pipeline' | 'contacts'; id: string; name: string; note?: boolean } | null>(null);
  const refresh = () => { for (const k of ['bin', 'pipeline', 'groups', 'contacts', 'contact', 'record', 'search', 'activity', 'cnotes']) qc.invalidateQueries({ queryKey: [k] }); };

  const restore = async (kind: 'pipeline' | 'contacts', id: string, name: string, open: string) => {
    try { await api(`/api/${kind}/${id}/restore`, { method: 'POST' }); refresh(); toast(`${name} restored`); go(open); }
    catch { toast('Couldn’t restore that. Try again.'); }
  };
  const removeForever = async () => {
    if (!forever) return;
    const f = forever; setForever(null);
    try { await api(f.note ? `/api/${f.kind}/note-bin/${f.id}` : `/api/${f.kind}/${f.id}/forever`, { method: 'DELETE' }); refresh(); toast(`${f.name} removed for good`); }
    catch { toast('Couldn’t remove that. Try again.'); }
  };

  const restoreNote = async (kind: 'pipeline' | 'contacts', id: string, open: string) => {
    try { await api(`/api/${kind}/note-bin/${id}/restore`, { method: 'POST' }); refresh(); toast('Note restored'); go(open); }
    catch { toast('Couldn’t restore that. Try again.'); }
  };
  const loading = recs.isLoading || people.isLoading || recNotes.isLoading || personNotes.isLoading;
  const none = !loading && !recs.data?.length && !people.data?.length && !notes.length;
  return (
    <div className="bin">
      <header className="bin-h">
        <h1>Recently deleted</h1>
        <p>Deleted opportunities, contacts and notes stay here for 30 days. Restore puts them back exactly as they were.</p>
      </header>
      {loading ? <p className="pf-empty">Loading…</p> : none ? <div className="pf-card bin-none">Nothing has been deleted in the last 30 days.</div> : (<>
        {!!recs.data?.length && (
          <section className="pf-card">
            <h2 className="pf-h">Opportunities <span className="num">{recs.data.length}</span></h2>
            <ul className="bin-list">{recs.data.map((r) => (
              <li key={r.id}>
                <span className="bin-what"><b>{r.name}</b><span>{[`${r.grp_label ?? r.grp} · ${r.status}`, money(r.value)].filter(Boolean).join(' · ')}</span></span>
                <span className="bin-when">{when(r.deleted_at)} · {left(r.deleted_at)}</span>
                <span className="bin-acts">
                  <button type="button" className="btn sm" onClick={() => setForever({ kind: 'pipeline', id: r.id, name: `${r.name}’s ${r.grp_label ?? r.grp} opportunity` })}>Delete forever</button>
                  <button type="button" className="btn sm primary" onClick={() => void restore('pipeline', r.id, `${r.name}’s ${r.grp_label ?? r.grp} opportunity`, 'record/' + r.id)}>Restore</button>
                </span>
              </li>))}
            </ul>
          </section>
        )}
        {!!people.data?.length && (
          <section className="pf-card">
            <h2 className="pf-h">Contacts <span className="num">{people.data.length}</span></h2>
            <ul className="bin-list">{people.data.map((p) => (
              <li key={p.id}>
                <span className="bin-what"><b>{p.name}</b><span>{[p.business, ...p.badges.map(badgeName)].filter(Boolean).join(' · ') || 'Contact'}</span></span>
                <span className="bin-when">{when(p.deleted_at)} · {left(p.deleted_at)}</span>
                <span className="bin-acts">
                  <button type="button" className="btn sm" onClick={() => setForever({ kind: 'contacts', id: p.id, name: p.name })}>Delete forever</button>
                  <button type="button" className="btn sm primary" onClick={() => void restore('contacts', p.id, p.name, 'contact/' + p.id)}>Restore</button>
                </span>
              </li>))}
            </ul>
          </section>
        )}
        {!!notes.length && (
          <section className="pf-card">
            <h2 className="pf-h">Notes <span className="num">{notes.length}</span></h2>
            <ul className="bin-list">{notes.map((n) => {
              const where = n.kind === 'pipeline' ? `${n.grp_label ?? n.grp} · ${n.status}` : 'On the contact';
              const label = `${typeName(n.type)} on ${n.name}`;
              return (
                <li key={n.kind + n.id}>
                  <span className="bin-what"><b>{label}</b><span>{where}</span><span className="bin-note">{textOf(n.body)}</span></span>
                  <span className="bin-when">{when(n.deleted_at)} · {left(n.deleted_at)}</span>
                  <span className="bin-acts">
                    <button type="button" className="btn sm" onClick={() => setForever({ kind: n.kind, id: n.id, name: `This ${n.type === "sms" ? "SMS" : typeName(n.type).toLowerCase()} note on ${n.name}`, note: true })}>Delete forever</button>
                    <button type="button" className="btn sm primary" onClick={() => void restoreNote(n.kind, n.id, 'contact/' + n.contact_id)}>Restore</button>
                  </span>
                </li>
              );
            })}
            </ul>
          </section>
        )}
      </>)}
      <button type="button" className="linkbtn dark bin-back" onClick={() => go('pipeline')}>Back to Pipeline</button>
      {forever && createPortal(
        <div className="pf-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) setForever(null); }} onKeyDown={(e) => { if (e.key === 'Escape') setForever(null); }}>
          <div className="pf-dialog" role="alertdialog" aria-modal="true" aria-labelledby="bin-h2">
            <h2 id="bin-h2">Delete forever?</h2>
            <p>{forever.name} will be removed for good{forever.note ? '' : ', with everything attached to it'}. This can’t be undone.</p>
            <footer><button type="button" className="btn" autoFocus onClick={() => setForever(null)}>Cancel</button><button type="button" className="btn dangerbtn" onClick={() => void removeForever()}>Delete forever</button></footer>
          </div>
        </div>, document.body)}
    </div>
  );
}
