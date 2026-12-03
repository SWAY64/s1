import { useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type ContactDetail, type Group, type Rec, type Relationship } from '../api';
import { Editable } from './Editable';
import { closeSheet, openContact, sheetBack, useSheet } from '../sheet';
import { go, opens } from '../router';
import { toast } from '../toast';
import { DupeBanner } from './DupeBanner';
import { RichNotes } from './RichNotes';
import { badgeName } from '../badges';

// One person: their details (edit in place, saved as you go), their loans,
// who they've referred, and who they're linked to.
const money = (v: string | null) => (v == null ? '' : '$' + Number(v).toLocaleString('en-AU', { maximumFractionDigits: 0 }));
const day = (d: string) => new Date(d).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' });
const initials = (n: string) => n.replace('&', ' ').split(' ').filter(Boolean).map((w) => w[0]).slice(0, 2).join('').toUpperCase();

export function ContactSheet() {
  const stack = useSheet();
  const id = stack[stack.length - 1];
  useEffect(() => {
    if (!id) return;
    const key = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.key === 'Escape' && !document.querySelector('.wheel') && !t?.closest?.('input, textarea, select')) closeSheet();
    };
    addEventListener('keydown', key);
    addEventListener('hashchange', closeSheet);
    return () => { removeEventListener('keydown', key); removeEventListener('hashchange', closeSheet); };
  }, [id]);
  if (!id) return null;
  return (
    <div className="sheet-wrap">
      <div className="sheet-scrim" onClick={closeSheet} />
      <aside className="sheet" role="dialog" aria-modal="true" aria-label="Contact">
        <ContactBody key={id} id={id} canBack={stack.length > 1} />
      </aside>
    </div>
  );
}

export function ContactBody({ id, canBack = false, page = false }: { id: string; canBack?: boolean; page?: boolean }) {
  const qc = useQueryClient();
  const contact = useQuery({ queryKey: ['contact', id], queryFn: () => api<ContactDetail>(`/api/contacts/${id}`) });
  const rels = useQuery({ queryKey: ['rels', id], queryFn: () => api<Relationship[]>(`/api/contacts/${id}/relationships`) });
  const own = useQuery({ queryKey: ['pipeline', { contact: id }], queryFn: () => api<Rec[]>(`/api/pipeline?contact=${id}`) });
  const referred = useQuery({ queryKey: ['pipeline', { referrer: id }], queryFn: () => api<Rec[]>(`/api/pipeline?referrer=${id}`) });
  const groups = useQuery({ queryKey: ['groups'], queryFn: () => api<Group[]>('/api/pipeline/groups') });
  const c = contact.data;

  const patch = async (fields: Record<string, unknown>, local: Partial<ContactDetail>) => {
    qc.setQueryData<ContactDetail>(['contact', id], (old) => (old ? { ...old, ...local } : old));
    try { await api(`/api/contacts/${id}`, { method: 'PATCH', json: fields }); }
    catch { toast('Couldn’t save that. Check your connection and try again.'); }
    for (const k of [['contact', id], ['contacts'], ['pipeline'], ['search']]) qc.invalidateQueries({ queryKey: k });
  };
  const text = (label: string, key: keyof ContactDetail, field: string, opts: { kind?: 'tel' | 'email'; num?: boolean } = {}) => (
    <div><dt>{label}</dt><dd><Editable className={opts.num ? 'num' : ''} kind={opts.kind} label={label} value={(c?.[key] as string | null) ?? null}
      onSave={(v) => patch({ [field]: v }, { [key]: v || null } as Partial<ContactDetail>)} /></dd></div>
  );
  const label = (grp: string) => groups.data?.find((g) => g.key === grp)?.label ?? grp;
  const colour = (grp: string, status: string) => groups.data?.find((g) => g.key === grp)?.statuses.find((s) => s.name === status)?.colour ?? '#999';
  const openRecord = (rid: string) => opens('record/' + rid, () => { closeSheet(); go('record/' + rid); });
  const openPerson = (cid: string) => opens('contact/' + cid, () => (page ? go('contact/' + cid) : openContact(cid)));
  // People this person referred are listed with their loans above, so they aren't repeated as links.
  const links = (rels.data ?? []).filter((x) => !(x.direction === 'in' && x.label === 'Referred by'));
  const name = c ? `${c.first_name} ${c.last_name}`.trim() : '';
  const isReferrer = !!c?.badges.includes('Referrer') || !!c?.badges.includes('JV');
  const t = c?.referral_terms;
  const terms = !t ? null : t.fee_type === 'pct' ? `${Number(t.rate_pct)}% of the loan` : t.fee_type === 'flat' ? `${money(t.amount)} flat` : t.fee_type === 'none' ? 'No fee' : 'To be confirmed';

  return (
    <>
      <header className="sheet-h">
        {canBack && <button type="button" className="iconbtn" aria-label="Back" onClick={sheetBack}>←</button>}
        {page && <button type="button" className="iconbtn" aria-label="Back to Contacts" title="Contacts" onClick={() => go('contacts')}>←</button>}
        <div className="avatar lg"><span className="ink">{initials(name || '?')}</span></div>
        {c && (
          <h1 className="sheet-title">
            <Editable label="First name" value={c.first_name} onSave={(v) => { if (v) void patch({ firstName: v }, { first_name: v }); }} />{' '}
            <Editable label="Last name" placeholder="Last name" value={c.last_name || null} onSave={(v) => patch({ lastName: v }, { last_name: v })} />
          </h1>
        )}
        <span className="spacer" />
        {!page && <button type="button" className="iconbtn" aria-label="Open full page" title="Open full page" {...opens('contact/' + id, () => { closeSheet(); go('contact/' + id); })}>
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M14 4h6v6M20 4l-8 8M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" /></svg>
        </button>}
        {!page && <button type="button" className="iconbtn" aria-label="Close" autoFocus onClick={closeSheet}>×</button>}
      </header>
      <div className="sheet-b">
        {contact.isError ? <p className="empty">That person isn’t here.</p> : !c ? null : (
          <>
            <DupeBanner id={id} name={name} />
            {c.badges.length > 0 && <div className="sheet-badges">{c.badges.map((b) => <span key={b} className={'chip ' + (b === 'Client' ? 'ft' : '')}>{badgeName(b)}</span>)}</div>}

            <dl className="kv wide">
              {text('Mobile', 'mobile', 'mobile', { kind: 'tel', num: true })}
              {text('Phone', 'phone', 'phone', { kind: 'tel', num: true })}
              {text('Email', 'email', 'email', { kind: 'email' })}
              {text('Company', 'business', 'business')}
              {text('Category', 'category', 'category')}
              {text('Industry', 'industry', 'industry')}
              {text('Suburb', 'suburb', 'suburb')}
              {text('State', 'state', 'state')}
              {c.location && text('Location', 'location', 'location')}
              {text('Status', 'status', 'status')}
              {isReferrer && <div><dt>In EFFI</dt><dd>
                <button type="button" className="toggle" role="switch" aria-checked={c.in_effi} aria-label="In EFFI" onClick={() => patch({ inEffi: !c.in_effi }, { in_effi: !c.in_effi })}><i /></button>
                <span className="toggle-text">{c.in_effi ? 'Yes' : 'Not yet'}</span></dd></div>}
              {isReferrer && terms && <div><dt>Referral fee</dt><dd>{terms}{t!.agreement ? ' · agreed' : ''}{t!.notes ? ` · ${t!.notes}` : ''}</dd></div>}
              <div><dt>OK to email</dt><dd>
                <button type="button" className="toggle" role="switch" aria-checked={c.email_consent} aria-label="OK to send marketing email" onClick={() => patch({ emailConsent: !c.email_consent }, { email_consent: !c.email_consent })}><i /></button>
                <span className="toggle-text">{c.email_consent ? `Yes${c.consent_at ? ', since ' + day(c.consent_at) : ''}` : 'No'}</span></dd></div>
              <div className="tall"><dt>Notes</dt><dd><RichNotes placeholder="Add a note" value={c.notes} onSave={(v) => patch({ notes: v }, { notes: v || null })} /></dd></div>
            </dl>

            {!!own.data?.length && (
              <section className="sheet-sec">
                <h2 className="label">Their opportunities <span className="num">{own.data.length}</span></h2>
                <ul className="rows">{own.data.map((r) => (
                  <li key={r.id}><button type="button" {...openRecord(r.id)}>
                    <span className="chip"><i className="dot" style={{ background: colour(r.grp, r.status) }} />{label(r.grp)} · {r.status}</span>
                    <span className="num">{money(r.value)}</span>
                    <span className="num muted end">{day(r.received_on)}</span>
                  </button></li>))}
                </ul>
              </section>
            )}

            {!!referred.data?.length && (
              <section className="sheet-sec">
                <h2 className="label">People they’ve referred <span className="num">{referred.data.length}</span></h2>
                <ul className="rows">{referred.data.map((r) => (
                  <li key={r.id}><button type="button" {...openRecord(r.id)}>
                    <b>{r.name}</b>
                    <span className="chip"><i className="dot" style={{ background: colour(r.grp, r.status) }} />{label(r.grp)} · {r.status}</span>
                    <span className="num end">{money(r.value)}</span>
                  </button></li>))}
                </ul>
              </section>
            )}

            {!!links.length && (
              <section className="sheet-sec">
                <h2 className="label">Linked people <span className="num">{links.length}</span></h2>
                <ul className="rows">{links.map((x) => (
                  <li key={x.id + x.direction}><button type="button" {...openPerson(x.contact_id)}>
                    <div className="avatar"><span className="ink">{initials(x.name)}</span></div>
                    <b>{x.name}</b>
                    <span className="muted end">{x.label}{x.business ? ` · ${x.business}` : ''}</span>
                  </button></li>))}
                </ul>
              </section>
            )}
          </>
        )}
      </div>
    </>
  );
}
