import { useState } from 'react';
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type Activity, type Contact, type ContactDetail, type Group, type Rec, type Relationship } from '../api';
import { Editable, EditableArea } from '../components/Editable';
import { DupeBanner } from '../components/DupeBanner';
import { PersonPicker, type Picked } from '../components/PersonPicker';
import { go, opens } from '../router';
import { startCreate } from '../create';
import { toast } from '../toast';

// A contact's profile. Built around who they are linked to: their loans (leads,
// deals, settlements…), the loans they've referred, their company and the
// people around them, plus what's happened lately across all of it.
// Everything editable saves as you go.
const money = (v: string | number | null) => (v == null || v === '' ? '' : '$' + Number(v).toLocaleString('en-AU', { maximumFractionDigits: 0 }));
const short = (n: number) => (n >= 1e6 ? `$${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}m` : n >= 1e3 ? `$${Math.round(n / 1e3)}k` : n ? `$${n}` : '$0');
const day = (d: string) => new Date(d).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' });
const ago = (d: string) => {
  const days = Math.floor((Date.now() - new Date(d).getTime()) / 864e5);
  return days <= 0 ? 'Today' : days === 1 ? 'Yesterday' : days < 7 ? `${days} days ago` : day(d);
};
const initials = (n: string) => n.replace('&', ' ').split(' ').filter(Boolean).map((w) => w[0]).slice(0, 2).join('').toUpperCase();
const LINKS = ['Partner', 'Co-applicant', 'Works at', 'Accountant', 'Solicitor', 'Conveyancer', 'Financial planner', 'Family', 'Referred by', 'Other'];

export function ContactPage({ id }: { id: string }) {
  const qc = useQueryClient();
  const contact = useQuery({ queryKey: ['contact', id], queryFn: () => api<ContactDetail>(`/api/contacts/${id}`) });
  const rels = useQuery({ queryKey: ['rels', id], queryFn: () => api<Relationship[]>(`/api/contacts/${id}/relationships`) });
  const own = useQuery({ queryKey: ['pipeline', { contact: id }], queryFn: () => api<Rec[]>(`/api/pipeline?contact=${id}`) });
  const referred = useQuery({ queryKey: ['pipeline', { referrer: id }], queryFn: () => api<Rec[]>(`/api/pipeline?referrer=${id}`) });
  const groups = useQuery({ queryKey: ['groups'], queryFn: () => api<Group[]>('/api/pipeline/groups') });
  const everyone = useQuery({ queryKey: ['contacts', null], queryFn: () => api<Contact[]>('/api/contacts'), staleTime: 60_000 });
  const acts = useQueries({ queries: (own.data ?? []).map((r) => ({ queryKey: ['activity', r.id], queryFn: () => api<Activity[]>(`/api/pipeline/${r.id}/activity`) })) });
  const c = contact.data;

  const patch = async (fields: Record<string, unknown>, local: Partial<ContactDetail>) => {
    qc.setQueryData<ContactDetail>(['contact', id], (old) => (old ? { ...old, ...local } : old));
    try { await api(`/api/contacts/${id}`, { method: 'PATCH', json: fields }); }
    catch { toast('Couldn’t save that. Check your connection and try again.'); }
    for (const k of [['contact', id], ['contacts'], ['pipeline'], ['search'], ['dupes', id]]) qc.invalidateQueries({ queryKey: k });
  };
  const field = (label: string, key: keyof ContactDetail, apiKey: string, kind?: 'tel' | 'email') => (
    <div><dt>{label}</dt><dd><Editable className={kind === 'tel' ? 'num' : ''} kind={kind} label={label} value={(c?.[key] as string | null) ?? null}
      onSave={(v) => patch({ [apiKey]: v }, { [key]: v || null } as Partial<ContactDetail>)} /></dd></div>
  );
  const stage = (grp: string) => groups.data?.find((g) => g.key === grp)?.label ?? grp;
  const colour = (grp: string, status: string) => groups.data?.find((g) => g.key === grp)?.statuses.find((s) => s.name === status)?.colour ?? '#999';
  const openRecord = (rid: string) => opens('record/' + rid, () => go('record/' + rid));
  const openPerson = (cid: string) => opens('contact/' + cid, () => go('contact/' + cid));

  if (contact.isError) return <div className="profile"><p className="empty">That person isn’t here.</p></div>;
  if (!c) return <div className="profile" />;

  const name = `${c.first_name} ${c.last_name}`.trim();
  const isReferrer = c.badges.includes('Referrer');
  const links = (rels.data ?? []).filter((x) => !(x.direction === 'in' && x.label === 'Referred by'));
  const company = c.business?.trim();
  const sameCompany = company ? (everyone.data ?? []).filter((p) => p.id !== id && p.business?.trim().toLowerCase() === company.toLowerCase() && !links.some((l) => l.contact_id === p.id)) : [];
  const where = [c.suburb, c.state].filter(Boolean).join(', ') || c.location || '';
  const t = c.referral_terms;
  const terms = !t ? null : t.fee_type === 'pct' ? `${Number(t.rate_pct)}% of the loan` : t.fee_type === 'flat' ? `${money(t.amount)} flat` : t.fee_type === 'none' ? 'No fee' : 'To be confirmed';
  const settledGrps = new Set(['Settled', 'Client', 'Discharged']);
  const refSettled = (referred.data ?? []).filter((r) => settledGrps.has(r.grp));
  const refVolume = refSettled.reduce((a, r) => a + (r.value ? Number(r.value) : 0), 0);
  const recs = (own.data ?? []).map((r) => ({ id: r.id, where: `${stage(r.grp)} · ${r.status}` }));

  // Recent activity across all their loans, newest first.
  const feed = acts.flatMap((q, i) => (q.data ?? []).map((a) => ({ a, rec: own.data![i] })))
    .sort((x, y) => +new Date(y.a.at) - +new Date(x.a.at)).slice(0, 12);

  return (
    <div className="profile">
      <nav className="pf-crumb"><button type="button" className="linkbtn dark" onClick={() => go('contacts')}>Contacts</button><span aria-hidden="true">/</span><span>{name}</span></nav>
      <DupeBanner id={id} name={name} />

      {/* Who they are, and the quick things you do with a person. */}
      <header className="pf-card pf-head">
        <div className="pf-avatar" aria-hidden="true">{initials(name || '?')}</div>
        <div className="pf-who">
          <h1 className="pf-name">
            <Editable label="First name" value={c.first_name} onSave={(v) => { if (v) void patch({ firstName: v }, { first_name: v }); }} />{' '}
            <Editable label="Last name" placeholder="Last name" value={c.last_name || null} onSave={(v) => patch({ lastName: v }, { last_name: v })} />
          </h1>
          <div className="pf-sub">
            {company && <span>{company}</span>}
            {c.category && <span>{c.category}</span>}
            {where && <span>{where}</span>}
          </div>
          {c.badges.length > 0 && <div className="pf-badges">{c.badges.map((b) => <span key={b} className={'chip ' + (b === 'Client' ? 'ft' : '')}>{b}</span>)}</div>}
        </div>
        <div className="pf-actions">
          <a className={'pf-act' + (c.mobile ? '' : ' off')} href={c.mobile ? `tel:${c.mobile.replace(/\s/g, '')}` : undefined} aria-disabled={!c.mobile} title={c.mobile ?? 'No mobile yet'}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2" /></svg>Call</a>
          <a className={'pf-act' + (c.mobile ? '' : ' off')} href={c.mobile ? `sms:${c.mobile.replace(/\s/g, '')}` : undefined} aria-disabled={!c.mobile} title={c.mobile ?? 'No mobile yet'}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z" /></svg>Text</a>
          <a className={'pf-act' + (c.email ? '' : ' off')} href={c.email ? `mailto:${c.email}` : undefined} aria-disabled={!c.email} title={c.email ?? 'No email yet'}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2" /><path d="m3 7 9 6 9-6" /></svg>Email</a>
          <button type="button" className="pf-act" disabled={!recs.length} title={recs.length ? 'Add a call or note to one of their loans' : 'They have no loans yet'} onClick={() => startCreate('note', { person: { id, name, recs } })}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16z" /><path d="m13.5 6.5 4 4" /></svg>Note</button>
          <button type="button" className="pf-act primary" onClick={() => startCreate('lead', { person: { id, name } })}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>New lead</button>
        </div>
      </header>

      <div className="pf-grid">
        {/* A referrer with no loans of their own: what they've referred comes first. */}
        <main className={'pf-main' + (isReferrer && !own.data?.length && referred.data?.length ? ' refs-first' : '')}>
          {/* Their own loans, newest first. */}
          <section className="pf-card">
            <h2 className="pf-h">Loans <span className="num">{own.data?.length || ''}</span></h2>
            {own.data?.length ? (
              <div className="pf-loans">{own.data.map((r) => (
                <button key={r.id} type="button" className="pf-loan" {...openRecord(r.id)}>
                  <span className="pf-loan-top"><span className="chip"><i className="dot" style={{ background: colour(r.grp, r.status) }} />{stage(r.grp)} · {r.status}</span><b className="num">{money(r.value)}</b></span>
                  <span className="pf-loan-meta">{[r.purpose, r.bucket, r.referrer && `via ${r.referrer}`].filter(Boolean).join(' · ') || 'No details yet'}</span>
                  <span className="pf-loan-foot"><span className="muted">Received {day(r.received_on)}</span>{r.next_step && <span className="pf-next">Next: {r.next_step}</span>}</span>
                </button>))}
              </div>
            ) : <p className="pf-empty">{own.isLoading ? 'Loading…' : 'No loans yet.'} <button type="button" className="linkbtn dark" onClick={() => startCreate('lead', { person: { id, name } })}>Start a lead for {c.first_name}</button></p>}
          </section>

          {/* Loans they've sent through, for referrers (or anyone who has referred). */}
          {(isReferrer || !!referred.data?.length) && (
            <section className="pf-card pf-refs">
              <h2 className="pf-h">Referred by {c.first_name} <span className="num">{referred.data?.length || ''}</span></h2>
              {!!referred.data?.length && (
                <div className="pf-stats">
                  <div><b className="num">{referred.data.length}</b><span>referred</span></div>
                  <div><b className="num">{refSettled.length}</b><span>settled</span></div>
                  <div><b className="num">{short(refVolume)}</b><span>settled volume</span></div>
                  <div><b className="num">{referred.data.length ? Math.round((refSettled.length / referred.data.length) * 100) : 0}%</b><span>conversion</span></div>
                </div>
              )}
              {referred.data?.length ? (
                <ul className="rows">{referred.data.map((r) => (
                  <li key={r.id}><button type="button" {...openRecord(r.id)}>
                    <b>{r.name}</b>
                    <span className="chip"><i className="dot" style={{ background: colour(r.grp, r.status) }} />{stage(r.grp)} · {r.status}</span>
                    <span className="num end">{money(r.value)}</span>
                  </button></li>))}
                </ul>
              ) : <p className="pf-empty">Nobody referred yet.</p>}
            </section>
          )}

          {/* What's happened lately across their loans. */}
          {!!own.data?.length && (
            <section className="pf-card">
              <h2 className="pf-h">Recent activity</h2>
              {feed.length ? (
                <ol className="pf-feed">{feed.map(({ a, rec }) => (
                  <li key={a.kind + a.id}>
                    <i className={'pf-dot ' + a.kind} aria-hidden="true" />
                    <div>
                      <div className="pf-feed-h"><b>{a.kind === 'note' ? 'Note' : `Moved to ${stage(a.to_grp)} · ${a.to_status}`}</b><span className="muted">{ago(a.at)}</span>
                        {own.data!.length > 1 && <button type="button" className="linkbtn dark" {...openRecord(rec.id)}>{stage(rec.grp)}</button>}</div>
                      {a.kind === 'note' && <p className="pf-note">{a.body}</p>}
                    </div>
                  </li>))}
                </ol>
              ) : <p className="pf-empty">{acts.some((q) => q.isLoading) ? 'Loading…' : 'Nothing yet.'}</p>}
            </section>
          )}
        </main>

        <aside className="pf-side">
          <section className="pf-card">
            <h2 className="pf-h">Details</h2>
            <dl className="kv wide pf-kv">
              {field('Mobile', 'mobile', 'mobile', 'tel')}
              {field('Phone', 'phone', 'phone', 'tel')}
              {field('Email', 'email', 'email', 'email')}
              {field('Company', 'business', 'business')}
              {field('Category', 'category' as keyof ContactDetail, 'category')}
              {field('Industry', 'industry', 'industry')}
              {field('Suburb', 'suburb', 'suburb')}
              {field('State', 'state', 'state')}
              {field('Status', 'status', 'status')}
              <div><dt>OK to email</dt><dd>
                <button type="button" className="toggle" role="switch" aria-checked={c.email_consent} aria-label="OK to send marketing email" onClick={() => patch({ emailConsent: !c.email_consent }, { email_consent: !c.email_consent })}><i /></button>
                <span className="toggle-text">{c.email_consent ? `Yes${c.consent_at ? ', since ' + day(c.consent_at) : ''}` : 'No'}</span></dd></div>
              {isReferrer && <div><dt>In EFFI</dt><dd>
                <button type="button" className="toggle" role="switch" aria-checked={c.in_effi} aria-label="In EFFI" onClick={() => patch({ inEffi: !c.in_effi }, { in_effi: !c.in_effi })}><i /></button>
                <span className="toggle-text">{c.in_effi ? 'Yes' : 'Not yet'}</span></dd></div>}
              {isReferrer && <div><dt>Referral fee</dt><dd>{terms ? `${terms}${t!.agreement ? ' · agreed' : ''}${t!.notes ? ` · ${t!.notes}` : ''}` : <span className="muted">Not set</span>}</dd></div>}
            </dl>
          </section>

          <Connections id={id} first={c.first_name} links={links} company={company} sameCompany={sameCompany} openPerson={openPerson} />

          <section className="pf-card">
            <h2 className="pf-h">Notes</h2>
            <EditableArea label="Notes" placeholder="Anything worth remembering about them" value={c.notes} onSave={(v) => patch({ notes: v }, { notes: v || null })} />
          </section>
        </aside>
      </div>
    </div>
  );
}

// Who they're linked to: people and firms, with the link in words, plus anyone
// else at the same company. Links can be added and removed here.
function Connections({ id, first, links, company, sameCompany, openPerson }: {
  id: string; first: string; links: Relationship[]; company?: string; sameCompany: Contact[]; openPerson: (cid: string) => ReturnType<typeof opens>;
}) {
  const qc = useQueryClient();
  const [adding, setAdding] = useState(false);
  const [who, setWho] = useState<Picked | null>(null);
  const [label, setLabel] = useState(LINKS[0]);
  const refresh = () => { qc.invalidateQueries({ queryKey: ['rels'] }); };
  const add = async () => {
    if (!who) return;
    try { await api(`/api/contacts/${id}/relationships`, { method: 'POST', json: { toId: who.id, label } }); setAdding(false); setWho(null); refresh(); }
    catch { toast('Couldn’t add that link. Try again.'); }
  };
  const remove = async (x: Relationship) => {
    try { await api(`/api/contacts/${id}/relationships/${x.id}`, { method: 'DELETE' }); refresh(); toast(`Link to ${x.name} removed`); }
    catch { toast('Couldn’t remove that link.'); }
  };
  return (
    <section className="pf-card">
      <h2 className="pf-h">Connections <span className="num">{links.length + sameCompany.length || ''}</span>
        {!adding && <button type="button" className="linkbtn dark pf-hbtn" onClick={() => setAdding(true)}>Link someone</button>}</h2>
      {adding && (
        <div className="pf-link">
          <PersonPicker value={who} onPick={(p) => setWho(p)} onClear={() => setWho(null)} placeholder="Who?" />
          <select value={label} onChange={(e) => setLabel(e.target.value)} aria-label="How they’re linked">{LINKS.map((l) => <option key={l}>{l}</option>)}</select>
          <span className="pf-link-btns"><button type="button" className="btn sm" onClick={() => { setAdding(false); setWho(null); }}>Cancel</button><button type="button" className="btn sm primary" disabled={!who} onClick={() => void add()}>Add</button></span>
        </div>
      )}
      {links.length || sameCompany.length ? (
        <ul className="pf-people">
          {links.map((x) => (
            <li key={x.id + x.direction}>
              <button type="button" className="pf-person" {...openPerson(x.contact_id)}>
                <span className="avatar"><span className="ink">{initials(x.name)}</span></span>
                <span className="pf-pw"><b>{x.name}</b><span>{x.direction === 'in' ? `${first} is their ${x.label.toLowerCase()}` : x.label}{x.business ? ` · ${x.business}` : ''}</span></span>
              </button>
              {x.direction === 'out' && <button type="button" className="iconbtn pf-x" aria-label={`Remove the link to ${x.name}`} title="Remove link" onClick={() => void remove(x)}>×</button>}
            </li>
          ))}
          {sameCompany.map((p) => (
            <li key={p.id}>
              <button type="button" className="pf-person" {...openPerson(p.id)}>
                <span className="avatar"><span className="ink">{initials(`${p.first_name} ${p.last_name}`)}</span></span>
                <span className="pf-pw"><b>{`${p.first_name} ${p.last_name}`.trim()}</b><span>Also at {company}{p.badges.length ? ` · ${p.badges.join(', ')}` : ''}</span></span>
              </button>
            </li>
          ))}
        </ul>
      ) : !adding && <p className="pf-empty">No connections yet.</p>}
    </section>
  );
}
