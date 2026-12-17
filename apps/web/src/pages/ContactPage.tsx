import { Fragment, createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, type Method, type Activity, type Contact, type ContactDetail, type Group, type Rec, type Relationship, type SearchHit } from '../api';
import { Editable, EditableSelect } from '../components/Editable';
import { DupeBanner } from '../components/DupeBanner';
import { PersonPicker, type Picked } from '../components/PersonPicker';
import { cameFrom, go, goBack, opens, opensUnfolded, swapTo, unfoldUsed, useTitle } from '../router';
import { startCreate, useCreate } from '../create';
import { latestFor } from '../latest';
import { vcard, vcardName } from '../vcard';
import { MeetingDialog, type FromFactFind, type Invitee } from '../components/MeetingDialog';
import { NoteComposer } from '../components/NoteComposer';
import { EffiButton } from '../components/EffiButton';
import { QuickliButton } from '../components/QuickliButton';
import { isPhone, usePhone } from '../screen';
import { getNoteBackup } from '../noteBackup';
import { NOTE_TYPES, NoteTags, NoteText, textOf, typeName } from '../components/NoteForm';
import type { NoteType } from '../noteDrafts';
import { DeleteNote, NoteEdit, setNotePin, setNoteType, type NoteRef } from '../components/NoteActions';
import { toast } from '../toast';
import { dobEdit, dobOf, dobShow } from '../dob';
import { copyNote, offsetAt, splitTags, type AtOpt } from '../notes';
import { before, remember } from '../undo';
import { WorkshopPage } from './Workshop';
import { FactFind } from './FactFind';
import { Loans, loansFor } from '../components/Loans';
import { LoanCard } from '../components/LoanCard';
import { useMenu } from '../components/TopActions';
import { MergeBox } from '../components/MergeBox';
import { AutoFillUpdate } from '../components/AutoFillUpdate';
import { RichNotes } from '../components/RichNotes';
import { badgeName, inOrder, PARTNER, TYPE_CHIPS } from '../badges';
import { ContactTypeChips } from '../components/ContactTypeChips';

// A contact's profile. Built around who they are linked to: their loans (leads,
// deals, settlements…), the loans they've referred, their company and the
// people around them, plus what's happened lately across all of it.
// Everything editable saves as you go.
const money = (v: string | number | null) => (v == null || v === '' ? '' : '$' + Number(v).toLocaleString('en-AU', { maximumFractionDigits: 0 }));
// "$1.82M", "$785k", as Reports writes them (Sam, 16 Dec). From 999,500 it's "$1.00M", never "$1000k".
const short = (n: number) => (n >= 999_500 ? `$${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `$${Math.round(n / 1e3)}k` : n ? `$${n}` : '$0');
const day = (d: string) => new Date(d).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' });
// DOB: a date, month and year, year or an age can be typed; the other half works itself out (dob.ts, Sam 15 Dec).
const saveDob = (v: string, put: (d: string | null) => void) => {
  const d = v.trim() ? dobOf(v) : '';
  if (v.trim() && !d) { toast('Type a date (14/07/1988), a year (1988) or an age (34)'); return; }
  put(d || null);
};
const initials = (n: string) => n.replace('&', ' ').split(' ').filter(Boolean).map((w) => w[0]).slice(0, 2).join('').toUpperCase();
// How someone is linked, as seen from this person's page ("Grace: Accountant").
// Connections come in three kinds, each with its own list of links.
const LINK_GROUPS = [
  { k: 'rel', title: 'Relationships', add: 'Link family or partner', empty: 'No family or partner linked.',
    labels: ['Married', 'De facto', 'Ex-partner', 'Mother', 'Father', 'Son', 'Daughter', 'Brother', 'Sister', 'Other family', 'Friend', 'Business partner',
      // older words: shown on links that have them, never offered (Guarantor is the opportunity's now)
      'Spouse', 'Partner', 'Parent', 'Sibling', 'Son / Daughter', 'Family', 'Guarantor', 'Guarantor for', 'Co-applicant', 'Primary applicant', 'Child'] },
  { k: 'ref', title: 'Referrer', add: 'Add who referred them', empty: 'No referrer yet.', labels: ['Referred by', 'Referral'] },
  { k: 'pro', title: 'Professionals', add: 'Link a professional', empty: 'No accountant, solicitor or agent linked.',
    labels: ['Accountant', 'Solicitor', 'Conveyancer', 'Sales agent', 'Buyers agent', 'Financial planner', 'Insurance broker', 'Builder', 'Works at', 'Employee', 'Client', 'Other'] },
] as const;
type LinkGroup = (typeof LINK_GROUPS)[number];
// What can be picked when adding to a group ("Referral" only shows when it's already there).
const NOT_OFFERED = new Set(['Spouse', 'Partner', 'Parent', 'Sibling', 'Son / Daughter', 'Family', 'Guarantor', 'Guarantor for', 'Co-applicant', 'Primary applicant', 'Child', 'Referral']);   // loan roles come from the opportunity now
const offered = (g: LinkGroup) => g.labels.filter((l) => !NOT_OFFERED.has(l));
// Relationships are picked from three groups (headings in the list); other groups are one plain list.
const REL_SETS: [string, string[]][] = [['Partner', ['Married', 'De facto', 'Ex-partner']], ['Family', ['Mother', 'Father', 'Son', 'Daughter', 'Brother', 'Sister', 'Other family']], ['Other', ['Friend', 'Business partner']]];
// Tags show a capital on each word ("Primary Applicant", "Co-Applicant", "Business Partner"); "De facto" stays as is,
// short joining words stay small ("Referred by"). What's stored is unchanged.
const tagCase = (t: string) => t === 'De facto' ? t : t.split(' ').map((w, i) => (i > 0 && ['by', 'for', 'with', 'of'].includes(w) ? w : w.replace(/(^|-)([a-z])/g, (_, p: string, c: string) => p + c.toUpperCase()))).join(' ');
const wordOptions = (g: LinkGroup, words: string[]) => g.k !== 'rel' ? words.map((l) => <option key={l} value={l}>{tagCase(l)}</option>) : <>
  {words.filter((l) => !REL_SETS.some(([, ws]) => ws.includes(l))).map((l) => <option key={l} value={l}>{tagCase(l)}</option>)}
  {REL_SETS.map(([t, ws]) => ws.some((l) => words.includes(l)) && <optgroup key={t} label={t}>{ws.filter((l) => words.includes(l)).map((l) => <option key={l} value={l}>{tagCase(l)}</option>)}</optgroup>)}
</>;
// Anything not listed (an old or typed-in label) sits with Professionals.
const groupOf = (label: string) => LINK_GROUPS.find((g) => (g.labels as readonly string[]).includes(label))?.k ?? 'pro';
// The same link seen from the other side: if Mia is Chris's co-applicant, Chris is Mia's primary applicant.
const REVERSE: Record<string, string> = {
  'Partner': 'Partner', 'Spouse': 'Married', 'Married': 'Married', 'De facto': 'De facto', 'Ex-partner': 'Ex-partner', 'Other family': 'Other family', 'Business partner': 'Business partner', 'Primary applicant': 'Co-applicant', 'Co-applicant': 'Primary applicant',
  'Guarantor': 'Guarantor for', 'Guarantor for': 'Guarantor',
  'Parent': 'Child', 'Child': 'Parent', 'Brother': 'Sibling', 'Sister': 'Sibling', 'Sibling': 'Sibling', 'Family': 'Family', 'Friend': 'Friend',
  'Works at': 'Employee', 'Employee': 'Works at',
  'Accountant': 'Client', 'Solicitor': 'Client', 'Conveyancer': 'Client', 'Financial planner': 'Client', 'Sales agent': 'Client', 'Buyers agent': 'Client',
  'Insurance broker': 'Client', 'Builder': 'Client',
  'Referred by': 'Referral', 'Referral': 'Referred by', 'Other': 'Other',
};
// Family words name the person by what they are, never "Child": Son / Daughter, Mother / Father, Brother / Sister.
// Seen from the other side the word follows that person's gender when S1 knows it (from a word used for them in
// any link), else the neutral one (Parent, Sibling, and "Son / Daughter" as a prompt to pick).
const KIN: Record<string, 'parent' | 'child' | 'sibling'> = { mother: 'parent', father: 'parent', parent: 'parent', son: 'child', daughter: 'child', child: 'child', brother: 'sibling', sister: 'sibling', sibling: 'sibling' };
const KIN_WORD = { parent: ['Mother', 'Father', 'Parent'], child: ['Daughter', 'Son', 'Son / Daughter'], sibling: ['Sister', 'Brother', 'Sibling'] } as const;
const OTHER_SIDE = { parent: 'child', child: 'parent', sibling: 'sibling' } as const;
const seenAs = (x: Relationship, first: string) => {
  const kin = KIN[x.label.toLowerCase()];
  if (kin) {
    const k = x.direction === 'out' ? kin : OTHER_SIDE[kin];
    if (x.direction === 'out' && !['parent', 'child', 'sibling'].includes(x.label.toLowerCase())) return x.label;   // the word chosen for them
    return KIN_WORD[k][x.gender === 'F' ? 0 : x.gender === 'M' ? 1 : 2];
  }
  if (x.label === 'Spouse') return 'Married';   // older links: Married is the word now
  return x.direction === 'out' ? x.label : REVERSE[x.label] ?? `${first} is their ${x.label.toLowerCase()}`;
};
// Loan roles (Primary Applicant, Co-Applicant) aren't picked by hand: they come from the opportunities two people share.
const ROLE_LABELS = new Set(['Co-applicant', 'Primary applicant', 'Guarantor', 'Guarantor for']);

// open: their Fact Find (#/call/<id>) or Workshop (#/workshop/<id>) is open in the middle column.
// A person's tools, opened in the middle column of their page (#/call/<id>, #/docs/<id>…).
export type Tool = 'call' | 'docs' | 'workshop' | 'quickli' | 'scenario' | 'loans';
export const TOOLS = new Set<string>(['call', 'docs', 'workshop', 'quickli', 'scenario', 'loans']);
const TOOL_NAMES: Record<Tool, string> = { call: 'Fact Find', docs: 'Doc Request', workshop: 'Workshop', quickli: 'Quickli', scenario: 'Scenario', loans: 'Loans' };

export function ContactPage({ id, loan, open }: { id: string; loan?: string; open?: Tool }) {
  const qc = useQueryClient();
  // Every opportunity card starts folded (Sam): click one to open it. Coming from the Loan Book or a lead just made,
  // that opportunity's card opens.
  const [openOpps, setOpenOpps] = useState<Set<string>>(() => new Set(opensUnfolded(loan) ? [loan!] : []));
  useEffect(() => { unfoldUsed(); }, []);
  // The note box at the top of the middle column. A note or edit left unfinished here (tab closed
  // before it reached S1) opens again straight away.
  const [resume, setResume] = useState(() => getNoteBackup(id));
  const [writing, setWriting] = useState(() => !!resume);
  const menu = useMenu();
  const [dialog, setDialog] = useState<'merge' | 'delete' | 'autofill' | 'meeting' | null>(null);
  const [fromFf, setFromFf] = useState<FromFactFind | null>(null);   // the Meeting pop-up opened from the Fact Find, with its answers
  const [editName, setEditName] = useState(false);
  const [showBoxes, setShowBoxes] = useState(false);   // a phone: Opportunities, Company… hidden until a tap of the name shows them, with the details (Sam, 18 Dec)   // a phone: the details (job, place, mobile, email) show on a tap of the name (Sam, 18 Dec)
  // The initials circle stays put while the name is edited (Sam, 13 Dec): where it sat, kept from the last plain view.
  const avRef = useRef<HTMLDivElement>(null), avTop = useRef(0);
  useLayoutEffect(() => { if (!editName && avRef.current) avTop.current = avRef.current.getBoundingClientRect().top - avRef.current.parentElement!.getBoundingClientRect().top; });
  // How many applicant columns the open Fact Find has. With 3 or more it takes the right panel's room too:
  // the right panel's cards move under the header, all closed (as when an Add form is open), until the
  // Fact Find closes or drops back to 2 applicants, and then everything goes back as it was.
  const [ffCols, setFfCols] = useState(0);
  const ffWide = (open === 'call' && ffCols >= 3) || open === 'loans';   // Loans always wants the room (its split table is wide)
  const fit = useCols();
  const cols = ffWide && fit === 3 ? 2 : fit;
  const wide = cols === 3;
  // The Workshop board can spread across the whole contact page (the side columns step aside); back to normal on leaving it.
  const [boardWide, setBoardWide] = useState(false);
  useEffect(() => { if (open !== 'workshop') setBoardWide(false); }, [open, id]);
  // A Fact Find with 4 or more applicants spreads the same way (Sam, 12 Dec): the contact's own panel steps aside so
  // every applicant gets a column; back as it was once there are 3 or fewer, or the Fact Find closes.
  const spread = (boardWide && open === 'workshop') || (open === 'call' && ffCols >= 4);
  const contact = useQuery({ queryKey: ['contact', id], queryFn: () => api<ContactDetail>(`/api/contacts/${id}`) });
  // Browser tab: the person's name, plus the tool that's open (Fact Find is short: "Chris Burling · FF").
  useTitle(contact.data ? `${contact.data.first_name} ${contact.data.last_name}`.trim() + (open ? ' · ' + (open === 'call' ? 'FF' : TOOL_NAMES[open]) : '') : null);
  const rels = useQuery({ queryKey: ['rels', id], queryFn: () => api<Relationship[]>(`/api/contacts/${id}/relationships`) });
  const own = useQuery({ queryKey: ['pipeline', { contact: id }], queryFn: () => api<Rec[]>(`/api/pipeline?contact=${id}`) });
  const referred = useQuery({ queryKey: ['pipeline', { referrer: id }], queryFn: () => api<Rec[]>(`/api/pipeline?referrer=${id}`) });
  const groups = useQuery({ queryKey: ['groups'], queryFn: () => api<Group[]>('/api/pipeline/groups') });
  const everyone = useQuery({ queryKey: ['contacts', null], queryFn: () => api<Contact[]>('/api/contacts'), staleTime: 60_000 });
  const acts = useQueries({ queries: (own.data ?? []).map((r) => ({ queryKey: ['activity', r.id], queryFn: () => api<Activity[]>(`/api/pipeline/${r.id}/activity`) })) });
  const cnotes = useQuery({ queryKey: ['cnotes', id], queryFn: () => api<Activity[]>(`/api/contacts/${id}/notes`) });
  // Opportunity notes that @ tag this person, or tag an opportunity they're on (from another opportunity).
  const tagged = useQuery({ queryKey: ['activity', 'tagged', id], queryFn: () => api<Activity[]>(`/api/pipeline/mentions?contact=${id}`) });
  const refActs = useQueries({ queries: (referred.data ?? []).map((r) => ({ queryKey: ['activity', r.id], queryFn: () => api<Activity[]>(`/api/pipeline/${r.id}/activity`) })) });
  const c = contact.data;

  const [effiEdit, setEffiEdit] = useState(false);   // the Effi link being changed (cog → Effi Link…)
  const patch = async (fields: Record<string, unknown>, local: Partial<ContactDetail>, undoing = false) => {
    const was = undoing ? null : before(fields, qc.getQueryData<ContactDetail>(['contact', id]) as Record<string, unknown> | undefined);
    if (was) remember(`${was.what} change`, () => patch(was.fields, was.local as Partial<ContactDetail>, true));
    qc.setQueryData<ContactDetail>(['contact', id], (old) => (old ? { ...old, ...local } : old));
    try { await api(`/api/contacts/${id}`, { method: 'PATCH', json: fields }); }
    catch (e) { toast(e instanceof ApiError && e.status === 400 && ('email' in fields || 'effiEmail' in fields) ? 'That doesn’t look like an email address. Nothing was changed.' : 'Couldn’t save that. Check your connection and try again.'); }
    for (const k of [['contact', id], ['contacts'], ['pipeline'], ['search'], ['dupes', id]]) qc.invalidateQueries({ queryKey: k });
  };
  const effi = <EffiButton url={c?.effi_url ?? null} editing={effiEdit} onEdit={setEffiEdit} onSave={(u) => void patch({ effiUrl: u }, { effi_url: u })} onCopy={async (u) => { toast(await copy(u) ? 'Effi link copied' : 'Couldn’t copy. Try again.'); }} />;
  const field = (label: string, key: keyof ContactDetail, apiKey: string, kind?: 'tel' | 'email', copies = false) => (
    <div><dt>{label}</dt><dd title={(c?.[key] as string | null) ?? undefined}><Editable className={kind === 'tel' ? 'num' : ''} kind={kind} label={label} value={(c?.[key] as string | null) ?? null}
      onSave={(v) => patch({ [apiKey]: v }, { [key]: v || null } as Partial<ContactDetail>)} />{copies && c?.[key] ? <CopyBtn text={String(c[key])} what={label} /> : null}</dd></div>
  );
  // They Are A (the partner ladder) and the Network / Service tags, with undo.
  const setBadges = async (add: string[], remove: string[], undo?: string) => {
    const isP = (b: string) => (PARTNER as readonly string[]).includes(b);
    const had = c?.badges ?? [];
    qc.setQueryData<ContactDetail>(['contact', id], (old) => (old ? { ...old, badges: [...old.badges.filter((b) => !remove.includes(b) && !(add.some(isP) && isP(b))), ...add].sort() } : old));
    try { await api(`/api/contacts/${id}/badges`, { method: 'POST', json: { add, remove } }); }
    catch { toast('Couldn’t save that. Check your connection and try again.'); }
    for (const k of [['contact', id], ['contacts'], ['search']]) qc.invalidateQueries({ queryKey: k });
    // Undo puts back what was taken off (including the partner stage a new one replaced) and takes off what was added.
    if (undo) toast(undo, () => void setBadges(had.filter((b) => remove.includes(b) || (isP(b) && add.some(isP))), add.filter((b) => !had.includes(b))));
  };
  const stage = (grp: string) => groups.data?.find((g) => g.key === grp)?.label ?? grp;
  // An opportunity named as on the Fact Find chips: Lead · TBC · 15 Nov 2026 (· with whoever is primary).
  const oppLabel = (r: Rec) => `${stage(r.grp)} · ${r.status} · ${day(r.received_on)}${r.contact_id && r.contact_id !== id ? ` · with ${r.applicant}` : ''}`;
  const colour = (grp: string, status: string) => groups.data?.find((g) => g.key === grp)?.statuses.find((s) => s.name === status)?.colour ?? '#999';
  const openRecord = (rid: string) => opens('record/' + rid, () => go('record/' + rid));
  const openPerson = (cid: string) => opens('contact/' + cid, () => go('contact/' + cid));

  const phone = usePhone();   // before the early returns: hooks run in the same order every time
  // A phone: this page's top is white, so Safari's own bar above it goes white too, and back to grey on leaving (Sam, 18 Dec).
  useEffect(() => {
    const m = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (!phone || !m) return;
    const was = m.content; m.content = '#FFFFFF';
    return () => { m.content = was; };
  }, [phone]);
  if (contact.isError) return <div className="profile"><p className="empty">That person isn’t here.</p></div>;
  if (!c) return <div className="profile" />;

  const name = `${c.first_name} ${c.last_name}`.trim();
  // Opportunity tiles open to show everything about that opportunity. The one you came from starts open.
  const toggle = (rid: string) => setOpenOpps((s) => { const n = new Set(s); if (n.has(rid)) n.delete(rid); else n.add(rid); return n; });
  const pick = (rid: string) => { setOpenOpps((s) => new Set(s).add(rid)); requestAnimationFrame(() => document.querySelector(`[data-opp="${rid}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })); };
  // Back goes where you came from, and says where that is.
  const back = backLabel(cameFrom(), qc);
  const isReferrer = c.badges.includes('Referrer') || c.badges.includes('JV');
  // A company record: just a name (no last name) that matches its own Company.
  const isCompanyRecord = !c.last_name.trim() && !!c.business && c.business.trim().toLowerCase() === c.first_name.trim().toLowerCase();
  const links = (rels.data ?? []).filter((x) => !(x.direction === 'in' && x.label === 'Referred by'));
  const company = c.business?.trim();
  const where = [c.suburb, c.state].filter(Boolean).join(', ') || c.location || '';
  const t = c.referral_terms;
  const terms = !t ? null : t.fee_type === 'pct' ? `${Number(t.rate_pct)}% of the loan` : t.fee_type === 'flat' ? `${money(t.amount)} flat` : t.fee_type === 'none' ? 'No fee' : 'To be confirmed';
  const settledGrps = new Set(['Settled', 'Client', 'Discharged']);
  const refSettled = (referred.data ?? []).filter((r) => settledGrps.has(r.grp));
  const refVolume = refSettled.reduce((a, r) => a + (r.value ? Number(r.value) : 0), 0);
  // Their opportunities as @ tags, newest first (the first is what a new note starts tagged with).
  const recs: AtOpt[] = [...(own.data ?? [])].sort((a, b) => b.received_on.localeCompare(a.received_on))
    .map((r) => ({ kind: 'o', id: r.id, label: `${r.name} · ${stage(r.grp)}`, sub: `Opportunity · ${r.status}` }));

  // Everything that's happened: on their own loans, and on loans they've referred.
  const feed: Item[] = [
    ...(cnotes.data ?? []).map((a) => ({ a, rec: null, ref: false })),
    ...acts.flatMap((q, i) => (q.data ?? []).map((a) => ({ a, rec: own.data![i], ref: false }))),
    ...refActs.flatMap((q, i) => (q.data ?? []).map((a) => ({ a, rec: referred.data![i], ref: true }))),
    ...(tagged.data ?? []).filter((a) => ![...acts, ...refActs].some((q) => q.data?.some((b) => b.kind === a.kind && b.id === a.id)))
      .map((a) => ({ a, rec: own.data?.find((r) => r.id === (a.kind === 'note' ? a.record_id : '')) ?? null, ref: false })),
  ].sort((x, y) => +new Date(y.a.at) - +new Date(x.a.at));
  const feedLoading = cnotes.isLoading || [...acts, ...refActs].some((q) => q.isLoading);
  const tel = c.mobile?.replace(/\s/g, '');
  // Meeting: a pop-up to set it up, then a new event in Outlook (Microsoft 365) with the applicants on their deal invited:
  // the one you came from, else their latest (never the referrer or guarantors).
  const onDeal = (own.data ?? []).filter((r) => r.contact_id === id || r.co?.some((p) => p.id === id));
  const deal = onDeal.find((r) => r.id === loan) ?? latestFor(onDeal, id);
  const closeMeeting = () => { setDialog(null); setFromFf(null); };
  const meetDeal = (fromFf && own.data?.find((r) => r.id === fromFf.rec)) || deal;
  const meetIds = fromFf ? fromFf.people.map((p) => p.id) : deal ? [deal.contact_id!, ...(deal.co ?? []).map((p) => p.id)] : [id];
  const meetPeople: Invitee[] = fromFf ? fromFf.people : meetIds.map((cid) => {
    const p = cid === id ? c : everyone.data?.find((x) => x.id === cid);
    const nm = p ? `${p.first_name} ${p.last_name}`.trim() : [deal?.applicant, ...(deal?.co ?? []).map((x) => x.name)][meetIds.indexOf(cid)] ?? '';
    return { id: cid, name: nm, email: p?.email?.trim() || null };
  });
  // Quick picks under them: guarantors on the deal, then their connections. Never a referrer: not the deal's, not
  // anyone tagged Referrer or JV, not a "Referred…" link (search still finds them if you want one).
  const refIds = new Set((own.data ?? []).map((r) => r.referrer_contact_id).filter(Boolean));
  const isRef = (cid: string) => refIds.has(cid) || !!everyone.data?.find((x) => x.id === cid)?.badges.some((b) => b === 'Referrer' || b === 'JV');
  const mailFor = (cid: string, given?: string | null) => (given ?? everyone.data?.find((x) => x.id === cid)?.email)?.trim() || null;
  const meetExtra: Invitee[] = [
    ...(meetDeal?.guar ?? []).map((g) => ({ id: g.id, name: g.name, email: mailFor(g.id), role: 'Guarantor' })),
    ...links.filter((x) => !/^referr/i.test(x.label)).map((x) => ({ id: x.contact_id, name: x.name, email: mailFor(x.contact_id, x.email), role: x.label })),
  ].filter((x, i, arr) => !meetIds.includes(x.id) && !isRef(x.id) && arr.findIndex((y) => y.id === x.id) === i);

  // Save to Contacts (cog): a .vcf for the Mac / iPhone Contacts app. Company is whoever referred them: the
  // deal's referrer, else their "Referred by" link.
  const saveCard = () => {
    const refId = deal?.referrer_contact_id ?? (own.data ?? []).find((r) => r.referrer_contact_id)?.referrer_contact_id
      ?? (rels.data ?? []).find((x) => x.direction === 'out' && x.label === 'Referred by')?.contact_id;
    const rp = refId ? everyone.data?.find((x) => x.id === refId) : undefined;
    const rl = refId ? rels.data?.find((x) => x.contact_id === refId) : undefined;
    const ref = rp ? { first: rp.first_name, business: rp.business } : rl ? { first: rl.name.split(' ')[0], business: rl.business } : null;
    const text = vcard({ first: c.first_name, last: c.last_name, mobile: c.mobile, phone: c.phone, email: c.email,
      extra: c.methods.map((m) => ({ kind: m.kind, value: m.value })), business: c.business, position: c.position, birthday: c.birthday,
      suburb: c.suburb, state: c.state, url: `${location.origin}/#/contact/${id}` }, ref);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: 'text/vcard;charset=utf-8' }));
    a.download = vcardName(c.first_name, c.last_name);
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
    toast('Contact card downloaded: open it to add to Contacts');
  };

  // The cards down the side, in the order saved for contacts (company pages keep the standard order).
  const linked = <SideCards fixed={isCompanyRecord} items={[
    { k: 'loans', node: <Box k="loans" title="Opportunities" count={own.data?.length} add={{ label: 'New lead', on: () => startCreate('lead', { person: { id, name } }) }}>
            {own.data?.length ? (
              <div className="pf-loans">{own.data.map((r) => {
                const isOpen = openOpps.has(r.id);
                return (
                  <div key={r.id} data-opp={r.id} className={'pf-opp' + (isOpen ? ' open' : '')}>
                    <button type="button" className="pf-loan" aria-expanded={isOpen} onClick={() => toggle(r.id)}>
                      {isOpen ? (
                        <span className="pf-loan-top"><span className="pf-opp-h">{r.grp === 'Lead' ? 'Lead' : 'Deal'}</span><span className="muted">Received {day(r.received_on)}</span><Chev /></span>
                      ) : (<>
                        <span className="pf-loan-top"><span className="chip"><i className="dot" style={{ background: colour(r.grp, r.status) }} />{stage(r.grp)} · {r.status}</span><b className="num">{money(r.value)}</b><Chev /></span>
                        <span className="pf-loan-meta">{[r.purpose, r.bucket, r.referrer && `via ${r.referrer}`].filter(Boolean).join(' · ') || 'No details yet'}</span>
                        <span className="pf-loan-foot"><span className="muted">Received {day(r.received_on)}</span></span>
                      </>)}
                      {r.contact_id && r.contact_id !== id && <span className="pf-loan-co">{(r.guar ?? []).some((p) => p.id === id) ? 'Guarantor for' : 'Co-applicant with'} {r.applicant}</span>}
                    </button>
                    {isOpen && <LoanCard id={r.id} loans={[]} onPick={() => {}} groups={groups.data} compact here={id} />}
                  </div>
                );
              })}
              </div>
            ) : <p className="pf-empty">{own.isLoading ? 'Loading…' : 'No opportunities yet.'}</p>}
          </Box> },
    ...((isReferrer || !!referred.data?.length) ? [{ k: 'refs', node: <Box k="refs" title="Referrals" condenses={!!referred.data?.length} count={referred.data?.length}>{(min) => <>
              {/* Condensed: just who was referred and where they're up to; no totals or amounts (Sam, 16 Dec). */}
              {!min && !!referred.data?.length && (
                <div className="pf-stats">
                  <div><b className="num">{referred.data.length}</b><span>referred</span></div>
                  <div><b className="num">{refSettled.length}</b><span>settled</span></div>
                  <div><b className="num">{short(refVolume)}</b><span>settled volume</span></div>
                  <div><b className="num">{Math.round((refSettled.length / referred.data.length) * 100)}%</b><span>conversion</span></div>
                </div>
              )}
              {referred.data?.length ? (
                <ul className="rows pf-rows">{referred.data.map((r) => (
                  <li key={r.id}><button type="button" {...openRecord(r.id)}>
                    <span className="pf-rw"><b>{r.name}</b><span className="chip"><i className="dot" style={{ background: colour(r.grp, r.status) }} />{stage(r.grp)} · {r.status}</span></span>
                    {!min && <span className="num end">{money(r.value)}</span>}
                  </button></li>))}
                </ul>
              ) : <p className="pf-empty">Nobody referred yet.</p>}
            </>}</Box> }] : []),
    { k: 'company', node: <CompanyCard c={c} everyone={everyone.data ?? []} openPerson={openPerson} patch={patch} /> },
    { k: 'links', node: <Connections loading={rels.isLoading} id={id} first={c.first_name} name={name} links={links} recs={own.data} people={everyone.data} openPerson={openPerson} stage={stage} /> },
  ]} />;
  const cogMenu = (
              <div className="menubox" ref={menu.box}>
                <button type="button" className="pf-cog" aria-haspopup="menu" aria-expanded={menu.open} aria-label="Contact settings" title="Contact settings" onClick={() => menu.setOpen(!menu.open)}>
                  {phone ? <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5.5" cy="12" r="1.7" /><circle cx="12" cy="12" r="1.7" /><circle cx="18.5" cy="12" r="1.7" /></svg> : <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" /></svg>}
                </button>
                {menu.open && (
                  <div className="menu" role="menu" aria-label="Contact settings">
                    {phone && !editName && <button type="button" role="menuitem" onClick={() => { menu.setOpen(false); setEditName(true); }}>
                      <svg viewBox="-0.5 0.5 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16v4z" /><path d="m13.5 6.5 4 4" /></svg>Edit</button>}
                    <button type="button" role="menuitem" onClick={() => { menu.setOpen(false); setDialog('autofill'); }}>
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m12 3 1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z" /><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z" /></svg>Auto-Fill…</button>
                    <button type="button" role="menuitem" onClick={() => { menu.setOpen(false); void copyContact(name, c.mobile, c.email); }}>
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15V6a2 2 0 0 1 2-2h9" /></svg>Copy</button>
                    <button type="button" role="menuitem" onClick={() => { menu.setOpen(false); saveCard(); }}>
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="9" cy="10" r="2.2" /><path d="M5.8 16c.6-1.6 1.8-2.4 3.2-2.4s2.6.8 3.2 2.4M14.5 9h3.5M14.5 13h3.5" /></svg>Save to Contacts</button>
                    {c.effi_url && <button type="button" role="menuitem" onClick={() => { menu.setOpen(false); setEffiEdit(true); }}>
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M10 14a4 4 0 0 0 6 .4l3-3a4 4 0 0 0-5.7-5.7L12 7" /><path d="M14 10a4 4 0 0 0-6-.4l-3 3a4 4 0 0 0 5.7 5.7L12 17" /></svg>Effi Link…</button>}
                    <button type="button" role="menuitem" onClick={() => { menu.setOpen(false); setDialog('merge'); }}>
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 3v6a6 6 0 0 0 6 6h6" /><path d="m15 12 3 3-3 3" /><path d="M18 3v4" /></svg>Merge…</button>
                    <button type="button" role="menuitem" className="danger" onClick={() => { menu.setOpen(false); setDialog('delete'); }}>
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" /></svg>Delete…</button>
                  </div>
                )}
              </div>
  );
  const about = (<>
          <DetailsCard rows={[
            // (Mobile and Email are edited with the name, at the top: Sam, 4 Dec 2026.)
            { k: 'phone', label: 'Phone', empty: !c.phone, node: <Ways c={c} kind="phone" main="phone" patch={patch} /> },
            { k: 'effiEmail', label: 'Effi Email', empty: !c.effi_email, node: field('Effi Email', 'effi_email', 'effiEmail', 'email', true) },
            // (No Company row: the Company card shows and links it. Sam, 3 Dec 2026.)
            { k: 'category', label: 'Category', empty: !c.category, node: field('Category', 'category' as keyof ContactDetail, 'category') },
            { k: 'industry', label: 'Industry', empty: !c.industry, node: field('Industry', 'industry', 'industry') },
            ...(isCompanyRecord ? [] : [{ k: 'position', label: 'Job Title', empty: !c.position, node: field('Job Title', 'position', 'position') }]),
            // What They Do, Website and City on people too (Sam, 11 Dec): each contact type's Details settings can hide them.
            { k: 'businessType', label: 'What They Do', empty: !c.business_type, node: field('What They Do', 'business_type', 'businessType') },
            { k: 'website', label: 'Website', empty: !c.website, node: field('Website', 'website', 'website') },
            { k: 'city', label: 'City', empty: !c.city, node: field('City', 'city', 'city') },
            // Contact Type: what they are to you (They Are A and Tags, merged Dec 2026). Their stage (Lead, Deal, Client)
            // comes from their opportunities and shows at the top, not here.
            { k: 'type', label: 'Contact Type', empty: !TYPE_CHIPS(isCompanyRecord).some((b) => c.badges.includes(b)), node: <div><dt>Contact Type</dt><dd>
                <ContactTypeChips compact badges={c.badges} company={isCompanyRecord}
                  onToggle={(b, on) => void setBadges(on ? [b] : [], on ? [] : [b], `${badgeName(b)} ${on ? 'added' : 'taken off'}`)} /></dd></div> },
            { k: 'suburb', label: 'Suburb', empty: !c.suburb, node: field('Suburb', 'suburb', 'suburb') },
            { k: 'state', label: 'State', empty: !c.state, node: field('State', 'state', 'state') },
            // (No Status row: it only held the WORKFLOW sheet's referrer status; kept in the data, not shown. Sam, 3 Dec 2026.)
            { k: 'birthday', label: 'DOB', empty: !c.birthday, node: <div><dt>DOB</dt><dd><Editable className="num" label="DOB" placeholder="Add" value={c.birthday} display={dobShow} editText={dobEdit} onSave={(v) => saveDob(v, (d) => patch({ birthday: d }, { birthday: d }))} /></dd></div> },
            { k: 'consent', label: 'OK to email', empty: !c.email_consent, node: <div><dt>OK to email</dt><dd>
                <button type="button" className="toggle" role="switch" aria-checked={c.email_consent} aria-label="OK to send marketing email" onClick={() => patch({ emailConsent: !c.email_consent }, { email_consent: !c.email_consent })}><i /></button>
                <span className="toggle-text">{c.email_consent ? `Yes${c.consent_at ? ', since ' + day(c.consent_at) : ''}` : 'No'}</span></dd></div> },
            ...(isReferrer ? [
              { k: 'effi', label: 'In EFFI', empty: !c.in_effi, node: <div><dt>In EFFI</dt><dd>
                  <button type="button" className="toggle" role="switch" aria-checked={c.in_effi} aria-label="In EFFI" onClick={() => patch({ inEffi: !c.in_effi }, { in_effi: !c.in_effi })}><i /></button>
                  <span className="toggle-text">{c.in_effi ? 'Yes' : 'Not yet'}</span></dd></div> },
              { k: 'fee', label: 'Referral fee', empty: !terms, node: <div><dt>Referral fee</dt><dd>{terms ? `${terms}${t!.agreement ? ' · agreed' : ''}${t!.notes ? ` · ${t!.notes}` : ''}` : <span className="muted">Not set</span>}</dd></div> },
            ] : []),
          ]} type={typeOf(c.badges, isCompanyRecord, clientType(own.data, id, c.badges))}
            lead={phone && ((company || c.category || where) || c.email || c.mobile) ? (
              <div className="pf-dlead">
                {(company || c.category || where) && <div className="pf-sub">{[[c.category, company].filter(Boolean).join(' at '), where].filter(Boolean).join(' · ')}</div>}
                {(c.email || c.mobile) && <div className="pf-reach">
                  {c.mobile && <span><Mobile value={c.mobile} /><CopyBtn text={c.mobile} what="Mobile" /></span>}
                  {c.email && <span><a href={`mailto:${c.email}`}>{c.email}</a><CopyBtn text={c.email} what="Email" /></span>}
                </div>}
              </div>) : undefined}
            more={phone ? cogMenu : undefined} />

          <Box k="notes" title="Notes">
            <RichNotes placeholder="Anything worth remembering about them" value={c.notes} onSave={(v) => patch({ notes: v }, { notes: v || null })} />
          </Box>
  </>);

  // The settings cog: in the card's top row, or on a phone (Sam, 18 Dec) at the top right of the details a tap of the name shows, with Edit in its menu.
  return (
    <div className={'profile' + (showBoxes ? ' boxes-on' : '')}>
      {/* A phone (Sam, 18 Dec): the name sits in the app's top bar, between ☰ and +, to save a row; their badges as text under it. */}
      <div className="pf-topname phone-only"><h1>{name}</h1>{c.badges.length > 0 && <p>{inOrder(c.badges).map(badgeName).join(' · ')}</p>}</div>
      <DupeBanner id={id} name={name} />
      {dialog === 'autofill' && <AutoFillUpdate c={c} onClose={() => setDialog(null)} />}
      {dialog === 'meeting' && <MeetingDialog id={id} people={meetPeople} extra={meetExtra} state={c.state} when={fromFf ?? undefined} onClose={closeMeeting} />}
      {(dialog === 'merge' || dialog === 'delete') && <ContactDialog kind={dialog} id={id} name={name} first={c.first_name} own={own.data?.length ?? 0} referred={referred.data?.length ?? 0} onKind={setDialog} onClose={() => setDialog(null)} />}
      <FoldCtx.Provider value={ffWide}>
      <div className={`pf-cols c${cols}` + (spread ? ' pf-spread' : '')}>
        {/* Left: who they are, the quick things you do with a person, and their details. */}
        <aside className="pf-left">
          <header className={'pf-card pf-head' + (editName ? ' showwho' : '')}>
            
            <div className="pf-bar">
              <button type="button" className="pf-backpill" title={`Back to ${back}`} onClick={() => goBack('contacts')}>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6" /></svg><span>{back}</span></button>
              <span className="spacer" />
              {!editName && <button type="button" className="pf-cog" aria-label={isCompanyRecord ? 'Edit company name' : 'Edit name'} title={isCompanyRecord ? 'Edit company name' : 'Edit name'} onClick={() => setEditName(true)}>
                <svg viewBox="-0.5 0.5 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16v4z" /><path d="m13.5 6.5 4 4" /></svg></button>}
              {!phone && cogMenu}
            </div>
            <div className="pf-id">
              <div ref={avRef} className="pf-avatar" aria-hidden="true" style={editName ? { alignSelf: 'flex-start', marginTop: avTop.current } : undefined}>{initials(name || '?')}</div>
              <div className="pf-who">
                {/* The name, with copy beside it. Changed only with the pencil (first and last name on their own lines). */}
                {editName ? <NameEdit company={isCompanyRecord} first={c.first_name} last={c.last_name} mobile={c.mobile ?? ''} email={c.email ?? ''} onCancel={() => setEditName(false)}
                  onSave={(first, last, mobile, email) => { setEditName(false);
                    // Only what changed is saved (one Undo for the lot).
                    const f: Record<string, unknown> = {}, l: Partial<ContactDetail> = {};
                    if (isCompanyRecord) { if (first !== c.first_name) Object.assign(f, { firstName: first, business: first }), Object.assign(l, { first_name: first, business: first }); }
                    else { if (first !== c.first_name) { f.firstName = first; l.first_name = first; } if (last !== c.last_name) { f.lastName = last; l.last_name = last; } }
                    if (mobile !== (c.mobile ?? '')) { f.mobile = mobile; l.mobile = mobile || null; }
                    if (email !== (c.email ?? '')) { f.email = email; l.email = email || null; }
                    if (Object.keys(f).length) void patch(f, l); }} />
                  : <h1 className="pf-name"><span>{name}</span><CopyBtn text={name} what={isCompanyRecord ? 'Company name' : 'Name'} /></h1>}
                {(company || c.category || where) && <div className="pf-sub">{[[c.category, company].filter(Boolean).join(' at '), where].filter(Boolean).join(' · ')}</div>}
                {!editName && c.badges.length > 0 && <div className="pf-badges">{inOrder(c.badges).map((b) => <span key={b} className={'chip ' + (b === 'Client' ? 'ft' : '')}>{badgeName(b)}</span>)}</div>}
              </div>
            </div>
            {!editName && (c.email || c.mobile) && (
              <div className="pf-reach">
                {c.mobile && <span><Mobile value={c.mobile} /><CopyBtn text={c.mobile} what="Mobile" /></span>}
                {c.email && <span><a href={`mailto:${c.email}`}>{c.email}</a><CopyBtn text={c.email} what="Email" /></span>}
              </div>
            )}
            <div className="pf-actions">
              <button type="button" className="pf-act" onClick={() => { setFromFf(null); setDialog('meeting'); }} title="Set up a meeting in Outlook with everyone on the deal">
                <i><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M3 10h18M8 3v4M16 3v4" /></svg></i>Meeting</button>
              <a className={'pf-act' + (c.mobile && CALLS_ON ? '' : ' off')} href={c.mobile && CALLS_ON ? `tel:${tel}` : undefined} aria-disabled={!c.mobile || !CALLS_ON} title={!CALLS_ON ? 'Calls from S1 are off for now' : c.mobile ?? 'No mobile yet'}>
                <i><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2" /></svg></i>Call</a>
              <a className={'pf-act' + (c.mobile ? '' : ' off')} href={c.mobile ? `sms:${tel}` : undefined} aria-disabled={!c.mobile} title={c.mobile ?? 'No mobile yet'}>
                <i><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z" /></svg></i>Text</a>
              <a className={'pf-act' + (c.email ? '' : ' off')} href={c.email ? `mailto:${c.email}` : undefined} aria-disabled={!c.email} title={c.email ?? 'No email yet'}>
                <i><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2" /><path d="m3 7 9 6 9-6" /></svg></i>Email</a>
              <button type="button" className="pf-act" title={`Add a call or note for ${c.first_name}`} aria-pressed={writing} onClick={() => { setWriting(true); if (open) swapTo('contact/' + id); requestAnimationFrame(() => document.querySelector<HTMLElement>('.note-box .note-rich')?.focus()); }}>
                <i><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" /><path d="M14 3v6h6" /><path d="M8 13h8M8 17h5" /></svg></i>Note</button>
              {/* A phone (Sam, 18 Dec): the boxes (Details first, then Opportunities, Company…) take the activity's place under the tool row; the rest stays put. */}
              {phone && (
                <button type="button" className="pf-act pf-info" aria-pressed={showBoxes} aria-label={showBoxes ? 'Hide details' : 'Show details'}
                  onClick={() => setShowBoxes(!showBoxes)}>
                  <i><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M12 11v6" /><path d="M12 7.2h.01" strokeWidth="2.8" /></svg></i>Details
                </button>
              )}
            </div>
          </header>
          {/* A phone (Sam, 18 Dec): Fact Find, Quickli… on one swipeable row under the card, on the grey, screen wide. */}
          {phone && open && <WorkTools id={id} open={open} name={name} recs={own.data} label={oppLabel} effi={effi} />}

          {!wide && linked}
          {about}
        </aside>

        {/* Middle: what's happened, newest first, or their Fact Find or Workshop when one is open. */}
        {open ? <main className="pf-mid pf-ff" onScroll={(e) => e.currentTarget.classList.toggle('scrolled', e.currentTarget.scrollTop > 0)}>{!phone && <WorkTools id={id} open={open} name={name} recs={own.data} label={oppLabel} effi={effi} />}{open === 'call' ? <FactFindSwitch id={id} name={name} recs={own.data} loan={loan} stage={stage} colour={colour} onCols={setFfCols} onMeet={(m) => { setFromFf(m); setDialog('meeting'); }} /> : open === 'loans' ? <LoansSwitch id={id} recs={own.data} loan={loan} stage={stage} colour={colour} /> : open === 'workshop' ? <WorkshopPage id={id} embedded wide={spread} onWide={setBoardWide} /> : <ComingSoon what={TOOL_NAMES[open]} />}</main>
          : <ActivityFeed contactId={id} first={c.first_name} items={feed} loading={feedLoading} stage={stage} openRecord={openRecord} pick={pick} manyLoans={(own.data?.length ?? 0) > 1}
              under={phone ? <WorkTools id={id} name={name} recs={own.data} label={oppLabel} effi={effi} /> : undefined}
              top={<>{!phone && <WorkTools id={id} name={name} recs={own.data} label={oppLabel} effi={effi} />}{writing && <NoteComposer contact={{ id, name }} recs={recs} startRec={loan} resume={resume} onClose={() => { setWriting(false); setResume(null); }} />}</>} />}

        {/* Right: what they're linked to. On a laptop this sits under the header instead. */}
        {wide && <aside className="pf-right">
          {linked}
        </aside>}
      </div>
      </FoldCtx.Provider>
    </div>
  );
}

// "Pipeline", "Leads", "Mark Ellison"… for the page you came from (Contacts if you opened this directly).
const PAGES: Record<string, string> = { pipeline: 'Pipeline', contacts: 'Contacts', reports: 'Reports', import: 'Import', call: 'Fact Find', workshop: 'Workshop' };
function backLabel(path: string | null, qc: ReturnType<typeof useQueryClient>): string {
  if (!path) return 'Contacts';
  const [page, pid] = path.split('/');
  // A person's page, with or without their Fact Find or Workshop open: their name.
  if ((page === 'contact' || TOOLS.has(page)) && pid) { const p = qc.getQueryData<ContactDetail>(['contact', pid]); if (p) return `${p.first_name} ${p.last_name}`.trim(); }
  if (page === 'record' && pid) { const r = qc.getQueryData<{ name: string }>(['record', pid]); if (r) return r.name; }
  if (page === 'pipeline' && pid) { const g = qc.getQueryData<Group[]>(['groups'])?.find((x) => x.key === pid); if (g) return g.label; }
  return PAGES[page] ?? 'Back';
}

const Chev = () => <svg className="pf-chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>;

// Copy to the clipboard, with a toast to say it worked.
async function copy(plain: string, html?: string) {
  try {
    if (html && 'ClipboardItem' in window) await navigator.clipboard.write([new ClipboardItem({ 'text/plain': new Blob([plain], { type: 'text/plain' }), 'text/html': new Blob([html], { type: 'text/html' }) })]);
    else await navigator.clipboard.writeText(plain);
    return true;
  } catch {
    // Older browsers: copy from a hidden selection instead.
    const d = document.createElement('div');
    d.contentEditable = 'true'; d.style.cssText = 'position:fixed;left:-9999px;white-space:pre';
    if (html) d.innerHTML = html; else d.textContent = plain;
    document.body.appendChild(d);
    const r = document.createRange(); r.selectNodeContents(d);
    const sel = getSelection(); sel?.removeAllRanges(); sel?.addRange(r);
    let ok = false; try { ok = document.execCommand('copy'); } catch { /* not allowed */ }
    sel?.removeAllRanges(); d.remove();
    return ok;
  }
}
const esc = (t: string) => t.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]!));
// Editing a name: first and last name on their own lines (a company has just its name). Enter saves, Esc cancels.
// The header's edit: name (first and last, or the company name), mobile and email, saved together.
function NameEdit({ company, first, last, mobile, email, onSave, onCancel }: { company: boolean; first: string; last: string; mobile: string; email: string; onSave: (first: string, last: string, mobile: string, email: string) => void; onCancel: () => void }) {
  const [f, setF] = useState(first), [l, setL] = useState(last), [m, setM] = useState(mobile), [e2, setE] = useState(email);
  const save = () => { if (f.trim()) onSave(f.trim(), l.trim(), m.trim(), e2.trim()); };
  const keys = (e: React.KeyboardEvent) => { if (e.key === 'Enter') { e.preventDefault(); save(); } if (e.key === 'Escape') { e.preventDefault(); onCancel(); } };
  return (
    <div className="pf-nameedit">
      <label className="field"><span>{company ? 'Company Name' : 'First Name'}</span><input autoFocus value={f} maxLength={80} onChange={(e) => setF(e.target.value)} onKeyDown={keys} /></label>
      {!company && <label className="field"><span>Last Name</span><input value={l} maxLength={80} onChange={(e) => setL(e.target.value)} onKeyDown={keys} /></label>}
      <label className="field"><span>Mobile</span><input type="tel" inputMode="tel" value={m} maxLength={30} onChange={(e) => setM(e.target.value)} onKeyDown={keys} /></label>
      <label className="field"><span>Email</span><input type="email" value={e2} maxLength={200} onChange={(e) => setE(e.target.value)} onKeyDown={keys} /></label>
      <div className="pf-nameedit-btns">
        <button type="button" className="btn sm" onClick={onCancel}>Cancel</button>
        <button type="button" className="btn sm primary" disabled={!f.trim()} onClick={save}>Save</button>
      </div>
    </div>
  );
}
// Calls off the site are switched off for now (Sam, 3 Dec 2026): mobile numbers are plain text (copy still
// works) and the Call button is greyed out. Set to true to make numbers tap-to-call again.
const CALLS_ON = false;
// A mobile number: tap-to-call while calls are on, plain text while they're off.
function Mobile({ value }: { value: string }) {
  return CALLS_ON ? <a className="num" href={`tel:${value.replace(/[^\d+]/g, '')}`}>{value}</a> : <span className="num pf-tel">{value}</span>;
}
function CopyBtn({ text, what }: { text: string; what: string }) {
  return (
    <button type="button" className="pf-copy" aria-label={`Copy ${what.toLowerCase()}`} title={`Copy ${what.toLowerCase()}`} onClick={async () => toast(await copy(text) ? `${what} copied` : 'Couldn’t copy. Try again.')}>
      <svg viewBox="0.5 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15V6a2 2 0 0 1 2-2h9" /></svg>
    </button>
  );
}
// Name in bold, then mobile and email, ready to paste into an email or text.
async function copyContact(name: string, mobile: string | null, email: string | null) {
  const rest = [mobile, email].filter(Boolean) as string[];
  const ok = await copy([name, ...rest].join('\n'), [`<b>${esc(name)}</b>`, ...rest.map(esc)].join('<br>'));
  toast(ok ? 'Contact details copied' : 'Couldn’t copy. Try again.');
}

// Merge and Delete, from the cog on the person's card.
function ContactDialog({ kind, id, name, first, own, referred, onKind, onClose }: {
  kind: 'merge' | 'delete'; id: string; name: string; first: string; own: number; referred: number; onKind: (k: 'merge' | 'delete') => void; onClose: () => void;
}) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    box.current?.querySelector<HTMLElement>('input, .btn')?.focus();
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape' && !box.current?.querySelector('.results')) onClose(); };
    addEventListener('keydown', key); return () => removeEventListener('keydown', key);
  }, [kind, onClose]);
  const refresh = () => { for (const k of ['dupes', 'contact', 'contacts', 'pipeline', 'groups', 'search', 'rels', 'dupe-ids', 'cnotes']) qc.invalidateQueries({ queryKey: [k] }); };
  const remove = async () => {
    setBusy(true);
    try {
      await api(`/api/contacts/${id}`, { method: 'DELETE' });
      toast(`${name} moved to Recently deleted`, async () => { await api(`/api/contacts/${id}/restore`, { method: 'POST' }); refresh(); go('contact/' + id); });
      refresh(); go('contacts');
    } catch { toast('Couldn’t delete. Nothing was changed.'); setBusy(false); }
  };
  const blocked = own + referred > 0;
  if (kind === 'merge') return <MergeBox id={id} onClose={onClose} />;
  const loansText = [own && `${own} opportunit${own > 1 ? 'ies' : 'y'} of their own`, referred && `referred ${referred} opportunit${referred > 1 ? 'ies' : 'y'}`].filter(Boolean).join(' and ');
  return (
    <div className="pf-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={box} className="pf-dialog" role="dialog" aria-modal="true" aria-labelledby="pfd-h">
        {blocked ? (<>
          <h2 id="pfd-h">{name} can’t be deleted</h2>
          <p>{first} has {loansText}. Deleting them would leave {own + referred > 1 ? 'those opportunities' : 'that opportunity'} with nobody attached. If this is a duplicate, merge it into the right contact instead.</p>
          <footer><button type="button" className="btn" onClick={onClose}>Close</button><button type="button" className="btn primary" onClick={() => onKind('merge')}>Merge instead</button></footer>
        </>) : (<>
          <h2 id="pfd-h">Delete {name}?</h2>
          <p>{first} moves to Recently deleted, where you can restore them for 30 days. After that they’re removed for good.</p>
          <footer><button type="button" className="btn" onClick={onClose}>Cancel</button><button type="button" className="btn dangerbtn" disabled={busy} onClick={() => void remove()}>{busy ? 'Deleting…' : 'Delete'}</button></footer>
        </>)}
      </div>
    </div>
  );
}

// Three columns when there's room; otherwise two, or one on a narrow screen.
function useCols(): 1 | 2 | 3 {
  // Measured from the space the page actually has (a Create panel open beside it takes some).
  const pick = (w: number) => (w >= 1080 ? 3 : w >= 700 ? 2 : 1);
  const [cols, setCols] = useState<1 | 2 | 3>(() => pick((document.querySelector('.view')?.clientWidth ?? innerWidth) - 32));
  useEffect(() => {
    const view = document.querySelector('.view');
    if (!view) return;
    const ro = new ResizeObserver(() => setCols(pick(view.clientWidth - 32)));
    ro.observe(view); return () => ro.disconnect();
  }, []);
  return cols;
}

// Mobile, Phone and Email rows: the main one with its label, then any extras
// (each labelled, with Make main and Remove), and + Add to put in another.
const PHONE_LABELS = ['Mobile', 'Work', 'Personal', 'Home', 'Other'];
const EMAIL_LABELS = ['Work', 'Personal', 'Other'];
// Labels on the main mobile and email, and adding a second phone or email: switched off for now (Sam, 3 Dec 2026,
// to be looked at later). Extras a contact already has still show. Set to true to bring both back.
const SECONDARY_ON = false;
function Ways({ c, kind, main, patch }: { c: ContactDetail; kind: 'email' | 'phone'; main: 'mobile' | 'phone' | 'email'; patch: (f: Record<string, unknown>, l: Partial<ContactDetail>) => Promise<void> }) {
  const qc = useQueryClient();
  const [adding, setAdding] = useState(false);
  const [label, setLabel] = useState(kind === 'email' ? 'Personal' : 'Mobile');
  const [value, setValue] = useState('');
  const labels = kind === 'email' ? EMAIL_LABELS : PHONE_LABELS;
  const title = main === 'mobile' ? 'Mobile' : main === 'phone' ? 'Phone' : 'Email';
  const labelKey = `${main}_label` as 'mobile_label' | 'phone_label' | 'email_label';
  const extras = main === 'phone' ? [] : c.methods.filter((m) => m.kind === kind);   // extra phones sit under Mobile
  const refresh = () => { for (const k of [['contact', c.id], ['contacts'], ['search'], ['dupes', c.id], ['dupe-ids']]) qc.invalidateQueries({ queryKey: k }); };
  const run = async (work: () => Promise<unknown>, fail: string) => { try { await work(); refresh(); return true; } catch { toast(fail); return false; } };
  const add = async () => {
    const v = value.trim(); if (!v) return;
    let made = '';
    if (await run(async () => { made = (await api<{ id: string }>(`/api/contacts/${c.id}/methods`, { method: 'POST', json: { kind, label, value: v } })).id; }, kind === 'email' ? 'That doesn’t look like an email address.' : 'That doesn’t look like a phone number.')) {
      setAdding(false); setValue('');
      remember(`added ${v}`, async () => { await api(`/api/contacts/${c.id}/methods/${made}`, { method: 'DELETE' }); refresh(); });
    }
  };
  const edit = (m: Method, f: { label?: string; value?: string }) => run(() => api(`/api/contacts/${c.id}/methods/${m.id}`, { method: 'PATCH', json: f }), 'Couldn’t save that.')
    .then((ok) => { if (ok) remember(`${m.value} change`, async () => { await api(`/api/contacts/${c.id}/methods/${m.id}`, { method: 'PATCH', json: { label: m.label, value: m.value } }); refresh(); }); return ok; });
  // Making an extra the main one swaps them; doing it again swaps them back.
  const mainOf = (m: Method) => run(() => api(`/api/contacts/${c.id}/methods/${m.id}/main`, { method: 'POST' }), 'Couldn’t change the main one.')
    .then((ok) => ok && toast(`${m.value} is now the main ${kind === 'email' ? 'email' : 'mobile'}`, async () => { await api(`/api/contacts/${c.id}/methods/${m.id}/main`, { method: 'POST' }); refresh(); }));
  const remove = (m: Method) => run(() => api(`/api/contacts/${c.id}/methods/${m.id}`, { method: 'DELETE' }), 'Couldn’t remove that.')
    .then((ok) => ok && toast(`${m.value} removed`, async () => { await api(`/api/contacts/${c.id}/methods`, { method: 'POST', json: { kind: m.kind, label: m.label, value: m.value } }); refresh(); }));
  const mainValue = c[main];
  const vKind = kind === 'phone' ? 'tel' : 'email';
  const addLink = SECONDARY_ON && main !== 'phone' && !adding && (mainValue || extras.length > 0)
    ? <button type="button" className="linkbtn dark way-more" onClick={() => setAdding(true)}>+ Add {kind === 'email' ? 'email' : 'phone'}</button> : null;
  return (<>
    <div className="way-row"><dt>{title}{SECONDARY_ON && mainValue && <EditableSelect label={`${title} label`} value={c[labelKey]} options={labels} placeholder="Add label" onSave={(v) => patch({ [`${main}Label`]: v }, { [labelKey]: v } as Partial<ContactDetail>)} />}</dt>
      <dd title={mainValue ?? undefined}><Editable className={kind === 'phone' ? 'num' : ''} kind={vKind} label={title} value={mainValue} onSave={(v) => patch({ [main]: v }, { [main]: v || null } as Partial<ContactDetail>)} />
        {!extras.length && addLink}</dd></div>
    {extras.map((m, i) => (
      <div key={m.id} className="way-row extra"><dt>{title}<EditableSelect label={`${m.value} label`} value={m.label} options={labels} onSave={(v) => { if (v) void edit(m, { label: v }); }} /></dt>
        <dd title={m.value}><Editable className={kind === 'phone' ? 'num' : ''} kind={vKind} label={`${m.label} ${kind}`} value={m.value} onSave={(v) => { if (v) void edit(m, { value: v }); else void remove(m); }} />
          <span className="way-acts">
            <button type="button" className="pf-copy" aria-label={`Make ${m.value} the main ${kind === 'email' ? 'email' : 'mobile'}`} title={`Make main ${kind === 'email' ? 'email' : 'mobile'}`} onClick={() => void mainOf(m)}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z" /></svg></button>
            <button type="button" className="pf-copy" aria-label={`Remove ${m.value}`} title="Remove" onClick={() => void remove(m)}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg></button>
          </span>
          {i === extras.length - 1 && addLink}</dd></div>
    ))}
    {adding && (
      <div className="way-row"><dt /><dd>
        <form className="way-add" onSubmit={(e) => { e.preventDefault(); void add(); }}>
          <input autoFocus type={vKind} value={value} onChange={(e) => setValue(e.target.value)} placeholder={kind === 'email' ? 'name@example.com' : '0400 000 000'} aria-label={`New ${kind}`}
            onKeyDown={(e) => { if (e.key === 'Escape') { setAdding(false); setValue(''); } }} />
          <select className="edit-select" value={label} onChange={(e) => setLabel(e.target.value)} aria-label="Label">{labels.map((l) => <option key={l}>{l}</option>)}</select>
          <span className="way-add-btns"><button type="button" className="btn sm" onClick={() => { setAdding(false); setValue(''); }}>Cancel</button><button type="submit" className="btn sm primary" disabled={!value.trim()}>Add</button></span>
        </form>
      </dd></div>
    )}
  </>);
}

// The Details card. The eye shows or hides empty fields; the cog opens Edit
// properties (which properties show, and in what order), saved to the account, so
// every contact's card follows the same settings, on any device.
type Row = { k: string; label: string; empty: boolean; node: React.ReactNode };
type DSettings = { order: string[]; hidden: string[]; hideEmpty: boolean };
const PROPS: [string, string][] = [['phone', 'Phone'], ['effiEmail', 'Effi Email'], ['category', 'Category'], ['industry', 'Industry'],
  ['position', 'Job Title'], ['businessType', 'What They Do'], ['website', 'Website'], ['city', 'City'], ['type', 'Contact Type'],
  ['suburb', 'Suburb'], ['state', 'State'], ['birthday', 'DOB'], ['consent', 'OK to email'], ['effi', 'In EFFI'], ['fee', 'Referral fee']];
const REFERRER_ONLY = new Set(['effi', 'fee']);
const STANDARD: DSettings = { order: PROPS.map(([k]) => k), hidden: [], hideEmpty: false };
// The Details card can be set up differently for each type of contact. A contact's type is their "They Are A"
// stage, then where they're up to as a client, then their tags (Service, Network…), else a plain Contact; a company
// page is a Company. The client ones are never picked: they follow the person's opportunities (Sam, 16 Dec).
const TYPES: [string, string][] = [['contact', 'Contact'], ['prospect', 'Opportunity'], ['active', 'Active Client'], ['past', 'Past Client'], ['personal', 'Personal'], ['business', 'Industry'], ['network', 'Network'], ['service', 'Service'],
  ['target', 'Target Partner'], ['referrer', 'Referral Partner'], ['jv', 'JV Partner'], ['company', 'Company']];
const CLIENT = new Set(['prospect', 'active', 'past']);
// Active: a loan has settled with us and is still going. Opportunity (prospect): nothing settled, but a lead or deal, whatever its status.
// Past: only discharged loans. A guarantor isn't a client. While their opportunities load, their label at the top says.
const clientType = (recs: Rec[] | undefined, id: string, badges: string[]) => {
  if (!recs) return badges.includes('Client') ? 'active' : badges.includes('Lead') || badges.includes('Deal') ? 'prospect' : '';
  const at = recs.filter((r) => !(r.guar ?? []).some((p) => p.id === id)).map((r) => r.grp);
  return at.some((g) => g === 'Settled' || g === 'Client') ? 'active' : at.some((g) => g !== 'Discharged') ? 'prospect' : at.length ? 'past' : '';
};
const typeOf = (badges: string[], company: boolean, client: string) => company ? 'company' : badges.includes('JV') ? 'jv' : badges.includes('Referrer') ? 'referrer' : badges.includes('Target') ? 'target'
  : client ? client : badges.includes('Business') ? 'business' : badges.includes('Service') ? 'service' : badges.includes('Network') ? 'network' : badges.includes('Personal') ? 'personal' : 'contact';
type AllSettings = Record<string, DSettings | undefined>;
// A type's settings: its own once saved; until then the card as it was before types (plain Contacts leave out
// Category and Industry, which are for businesses).
// Effi Email starts ticked for an Opportunity or client and unticked for everyone else (Sam, 16 Dec), until that type's
// properties are saved with it in the list.
const settingsFor = (all: AllSettings | undefined, t: string): { set: DSettings; custom: boolean } => {
  const { set, custom } = savedFor(all, t);
  if (custom && set.order.includes('effiEmail')) return { set, custom };
  const rest = set.hidden.filter((k) => k !== 'effiEmail');
  return { set: { ...set, hidden: CLIENT.has(t) ? rest : [...rest, 'effiEmail'] }, custom };
};
const savedFor = (all: AllSettings | undefined, t: string): { set: DSettings; custom: boolean } => {
  const own = all?.[`details-${t}`];
  if (own) return { set: own, custom: true };
  if (CLIENT.has(t)) return { set: savedFor(all, 'contact').set, custom: false };   // until set up, as plain Contacts are
  const base = all?.details ?? STANDARD;
  return { set: t === 'contact' ? { ...base, hidden: [...new Set([...base.hidden, 'category', 'industry'])] } : base, custom: false };
};
const contactTypeName = (t: string) => TYPES.find(([k]) => k === t)?.[1] ?? 'Contact';
const ordered = (order: string[]) => { const at = (k: string) => { const i = order.indexOf(k); return i < 0 ? 100 + PROPS.findIndex(([x]) => x === k) : i; }; return [...PROPS].sort((x, y) => at(x[0]) - at(y[0])); };

// lead / more (a phone, Sam 18 Dec): the person's job, place, mobile and email above the fields, and their ⋯ menu (Edit…) beside the box's own tools.
function DetailsCard({ rows, type, lead, more }: { rows: Row[]; type: string; lead?: React.ReactNode; more?: React.ReactNode }) {
  const q = useQuery({ queryKey: ['card-settings'], queryFn: () => api<AllSettings>('/api/contacts/card-settings'), staleTime: 60_000 });
  const { set } = settingsFor(q.data, type);
  const [editing, setEditing] = useState(false);
  // The eye. Empty fields are hidden each time a contact's page opens; shown, they stay while you're on it (Sam, 16 Dec).
  const [hideEmpty, setHideEmpty] = useState(true);
  const menu = useMenu();
  const byKey = new Map(rows.map((r) => [r.k, r]));
  const chosen = ordered(set.order).map(([k]) => byKey.get(k)).filter((r): r is Row => !!r && !set.hidden.includes(r.k));
  const shown = hideEmpty ? chosen.filter((r) => !r.empty) : chosen;
  const blanks = chosen.filter((r) => r.empty).length;
  const tools = (
    <>{more}<div className="menubox pf-toolset" ref={menu.box}>
      <button type="button" className={'pf-cog sm' + (hideEmpty ? ' on' : '')} aria-pressed={hideEmpty} aria-label={hideEmpty ? `Show empty fields (${blanks} hidden)` : 'Hide empty fields'} title={hideEmpty ? `Show empty fields (${blanks} hidden)` : 'Hide empty fields'} onClick={() => setHideEmpty(!hideEmpty)}>
        {hideEmpty
          ? <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M10.6 5.1A10.4 10.4 0 0 1 12 5c6.5 0 10 7 10 7a17.6 17.6 0 0 1-3.2 4.1M6.6 6.6C3.8 8.4 2 12 2 12s3.5 7 10 7a9.7 9.7 0 0 0 5.4-1.6" /><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" /><path d="m3 3 18 18" /></svg>
          : <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></svg>}
      </button>
      <button type="button" className="pf-cog sm" aria-haspopup="menu" aria-expanded={menu.open} aria-label="Details settings" title="Details settings" onClick={() => menu.setOpen(!menu.open)}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" /></svg>
      </button>
      {menu.open && (
        <div className="menu" role="menu" aria-label="Details settings">
          <button type="button" role="menuitem" onClick={() => { menu.setOpen(false); setEditing(true); }}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 6h10M4 12h16M4 18h7" /><circle cx="17" cy="6" r="2" /><circle cx="14" cy="18" r="2" /></svg>Edit properties…</button>
        </div>
      )}
    </div></>
  );
  return (
    <Box k="details" title="Details" tools={tools}>
      {lead}
      {shown.length ? <dl className="kv wide pf-kv">{shown.map((r) => <Fragment key={r.k}>{r.node}</Fragment>)}</dl> : <p className="pf-empty">Nothing filled in yet.</p>}
      {editing && createPortal(<EditProperties all={q.data} startType={type} onClose={() => setEditing(false)} />, document.body)}
    </Box>
  );
}

// Edit properties: tick what shows, drag to reorder, for one type of contact at a time (the one you came from
// to start with). Each type keeps its own.
function EditProperties({ all, startType, onClose }: { all: AllSettings | undefined; startType: string; onClose: () => void }) {
  const qc = useQueryClient();
  const [type, setType] = useState(startType);
  const { set: current, custom } = settingsFor(all, type);
  const listOf = (c: DSettings) => ordered(c.order).map(([k, label]) => ({ k, label, on: !c.hidden.includes(k) }));
  const [list, setList] = useState(() => listOf(current));
  const pickType = (t: string) => { setType(t); setList(listOf(settingsFor(all, t).set)); };
  const key = `details-${type}`;
  const hideEmpty = current.hideEmpty;   // kept as saved, but no longer read: the eye starts afresh on each visit
  const [drag, setDrag] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const ul = useRef<HTMLUListElement>(null);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    box.current?.querySelector<HTMLElement>('input')?.focus();
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    addEventListener('keydown', key); return () => removeEventListener('keydown', key);
  }, [onClose]);
  const move = (from: number, to: number) => setList((l) => { if (to < 0 || to >= l.length || to === from) return l; const n = [...l]; const [x] = n.splice(from, 1); n.splice(to, 0, x); return n; });
  // Dragging by the handle: the row follows the pointer up and down the list.
  const onMove = (e: React.PointerEvent) => {
    if (drag === null || !ul.current) return;
    const items = [...ul.current.children] as HTMLElement[];
    const to = items.findIndex((li) => { const r = li.getBoundingClientRect(); return e.clientY < r.top + r.height / 2; });
    const target = to < 0 ? items.length - 1 : to > drag ? to - 1 : to;
    if (target !== drag) { move(drag, target); setDrag(target); }
  };
  const done = () => { for (const k of [['card-settings']]) qc.invalidateQueries({ queryKey: k }); onClose(); };
  const save = async () => {
    setBusy(true);
    try {
      await api(`/api/contacts/card-settings/${key}`, { method: 'PUT', json: { order: list.map((x) => x.k), hidden: list.filter((x) => !x.on).map((x) => x.k), hideEmpty } });
      const was = current, wasCustom = custom;
      toast(`Properties saved for ${contactTypeName(type)}`, () => (wasCustom ? api(`/api/contacts/card-settings/${key}`, { method: 'PUT', json: was }) : api(`/api/contacts/card-settings/${key}`, { method: 'DELETE' })).then(() => qc.invalidateQueries({ queryKey: ['card-settings'] }))); done();
    } catch { toast('Couldn’t save. Try again.'); setBusy(false); }
  };
  const reset = async () => {
    setBusy(true);
    try { await api(`/api/contacts/card-settings/${key}`, { method: 'DELETE' }); toast(`${contactTypeName(type)}: back to the standard properties`); done(); }
    catch { toast('Couldn’t reset. Try again.'); setBusy(false); }
  };
  return (
    <div className="pf-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={box} className="pf-dialog ep" role="dialog" aria-modal="true" aria-labelledby="ep-h">
        <h2 id="ep-h">Edit properties</h2>
        <p>Choose what the Details card shows, and in what order, for each type of contact.</p>
        <label className="ep-type"><span>Contact Type</span>
          <select className="edit-select" value={type} onChange={(e) => pickType(e.target.value)}>{TYPES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
        <ul ref={ul} className="ep-list" onPointerMove={onMove} onPointerUp={() => setDrag(null)} onPointerCancel={() => setDrag(null)}>
          {list.map((x, i) => (
            <li key={x.k} className={(drag === i ? 'dragging ' : '') + (x.on ? '' : 'off')}>
              <button type="button" className="ep-grip" aria-label={`Move ${x.label} (or use arrow keys)`} title="Drag to reorder"
                onPointerDown={(e) => { e.preventDefault(); (e.currentTarget.closest('ul') as HTMLElement).setPointerCapture(e.pointerId); setDrag(i); }}
                onKeyDown={(e) => { if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); const to = i + (e.key === 'ArrowUp' ? -1 : 1); move(i, to); requestAnimationFrame(() => (ul.current?.children[to]?.querySelector('.ep-grip') as HTMLElement | null)?.focus()); } }}>
                <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="9" cy="6" r="1.6" /><circle cx="15" cy="6" r="1.6" /><circle cx="9" cy="12" r="1.6" /><circle cx="15" cy="12" r="1.6" /><circle cx="9" cy="18" r="1.6" /><circle cx="15" cy="18" r="1.6" /></svg>
              </button>
              <label><input type="checkbox" checked={x.on} onChange={(e) => setList((l) => l.map((y) => (y.k === x.k ? { ...y, on: e.target.checked } : y)))} />{x.label}{REFERRER_ONLY.has(x.k) && <span className="muted"> · referrers only</span>}</label>
            </li>
          ))}
        </ul>
        <footer>
          {custom && <button type="button" className="linkbtn dark ep-reset" disabled={busy} onClick={() => void reset()}>Back to standard</button>}
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="button" className="btn primary" disabled={busy} onClick={() => void save()}>{busy ? 'Saving…' : 'Save'}</button>
        </footer>
      </div>
    </div>
  );
}

// Side cards you can drag into your own order. The order is saved to the
// account and used on every contact's page. Company pages aren't changed.
// While dragging (Sam, 16 Dec) the card itself moves with the pointer and the others slide aside, leaving a dashed space
// where it'll land. All of that is moved with transforms from where the cards were at the start; the real order changes
// once, after the card has settled.
type SideDrag = { k: string; y0: number; y: number; scroll: HTMLElement; s0: number; slots: { el: HTMLElement; top: number; h: number }[]; from: number; to: number; raf: number; done: boolean };
const SIDE = ['loans', 'refs', 'company', 'links'];
const GripCtx = createContext<((k: string, title: string) => React.ReactNode) | null>(null);
function SideCards({ items, fixed }: { items: { k: string; node: React.ReactNode }[]; fixed: boolean }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['card-settings'], queryFn: () => api<{ side?: { order: string[] } }>('/api/contacts/card-settings'), staleTime: 60_000 });
  const saved = fixed ? SIDE : [...(q.data?.side?.order ?? []).filter((k) => SIDE.includes(k)), ...SIDE.filter((k) => !(q.data?.side?.order ?? []).includes(k))];
  const [live, setLive] = useState<string[] | null>(null);   // the new order until it's saved
  const [drag, setDrag] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const full = live ?? saved;
  const shown = full.map((k) => items.find((x) => x.k === k)).filter((x): x is { k: string; node: React.ReactNode } => !!x);
  // Put the visible cards back into the full order, leaving any hidden ones (like Referrals) where they were.
  const merge = (visible: string[]) => { const out = [...full]; const at = out.map((k, i) => (visible.includes(k) ? i : -1)).filter((i) => i >= 0); at.forEach((i, n) => { out[i] = visible[n]; }); return out; };
  const save = async (order: string[], undoing = false) => {
    const was = saved;
    if (!undoing) remember('card order', () => save(was, true));
    qc.setQueryData(['card-settings'], (old: object | undefined) => ({ ...old, side: { order } }));
    setLive(order);
    try { await api('/api/contacts/card-settings/side', { method: 'PUT', json: { order } }); }
    catch { toast('Couldn’t save the card order.'); qc.invalidateQueries({ queryKey: ['card-settings'] }); }
    setLive((l) => (l === order ? null : l));
  };
  const move = (k: string, to: number) => {
    const vis = shown.map((x) => x.k); const from = vis.indexOf(k);
    if (from < 0 || to < 0 || to >= vis.length || to === from) return null;
    vis.splice(from, 1); vis.splice(to, 0, k); return merge(vis);
  };
  const d = useRef<SideDrag | null>(null);
  // Where everything sits for the pointer's position now.
  const place = () => {
    const g = d.current; if (!g || g.done || !box.current) return;
    const { slots, from } = g, me = slots[from], last = slots[slots.length - 1];
    const gap = slots.length > 1 ? slots[1].top - slots[0].top - slots[0].h : 0;
    const dy = Math.max(-me.top, Math.min(last.top + last.h - me.h - me.top, g.y - g.y0 + g.scroll.scrollTop - g.s0));
    const top = me.top + dy, foot = top + me.h;
    // It takes another card's place once its leading edge passes that card's middle.
    const above = slots.findIndex((x, n) => n < from && top < x.top + x.h / 2);
    g.to = above >= 0 ? above : slots.reduce((to, x, n) => (n > from && foot > x.top + x.h / 2 ? n : to), from);
    slots.forEach((x, n) => {
      const by = n === from ? dy : n > from && n <= g.to ? -(me.h + gap) : n < from && n >= g.to ? me.h + gap : 0;
      x.el.style.transform = by ? `translateY(${by}px)` : '';
    });
    box.current.style.setProperty('--land', `${landing(g)}px`);
  };
  const landing = ({ slots, from, to }: SideDrag) => (to > from ? slots[to].top + slots[to].h - slots[from].h : slots[to].top);
  const start = (e: React.PointerEvent, k: string) => {
    const b = box.current; if (!b || d.current || e.button !== 0) return;
    e.preventDefault(); b.setPointerCapture(e.pointerId);
    let scroll = b.parentElement;
    while (scroll && !(scroll.scrollHeight > scroll.clientHeight && /auto|scroll/.test(getComputedStyle(scroll).overflowY))) scroll = scroll.parentElement;
    const at = b.getBoundingClientRect().top, sc = scroll ?? document.documentElement;
    const slots = ([...b.children] as HTMLElement[]).map((el) => { const r = el.getBoundingClientRect(); return { el, top: r.top - at, h: r.height }; });
    const from = slots.findIndex((x) => x.el.dataset.k === k);
    d.current = { k, y0: e.clientY, y: e.clientY, scroll: sc, s0: sc.scrollTop, slots, from, to: from, raf: 0, done: false };
    b.style.setProperty('--land-h', `${slots[from].h}px`);
    place(); setDrag(k);
    // Held near the top or bottom of the column, it scrolls.
    const tick = () => {
      const g = d.current; if (!g || g.done) return;
      const r = scroll ? scroll.getBoundingClientRect() : { top: 0, bottom: innerHeight };
      const by = g.y < r.top + 40 ? -8 : g.y > r.bottom - 40 ? 8 : 0;
      if (by) { g.scroll.scrollTop += by; place(); }
      g.raf = requestAnimationFrame(tick);
    };
    d.current.raf = requestAnimationFrame(tick);
  };
  const onMove = (e: React.PointerEvent) => { if (d.current) { d.current.y = e.clientY; place(); } };
  // Let go: the card settles into its space, then the order changes for real. Esc puts it back.
  const end = (keep: boolean) => {
    const g = d.current; if (!g || g.done) return;
    if (!keep) { g.y = g.y0; g.s0 = g.scroll.scrollTop; place(); }
    g.done = true; cancelAnimationFrame(g.raf);
    const me = g.slots[g.from], order = move(g.k, g.to);
    me.el.classList.add('settling');
    me.el.style.transform = `translateY(${landing(g) - me.top}px)`;
    setTimeout(() => {
      d.current = null;
      flushSync(() => { setDrag(null); if (order) setLive(order); });
      for (const x of g.slots) { x.el.style.transform = ''; x.el.classList.remove('settling'); }
      if (order) void save(order);
    }, 170);
  };
  const endRef = useRef(end); endRef.current = end;
  useEffect(() => {
    if (!drag) return;
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); endRef.current(false); } };
    addEventListener('keydown', key); return () => removeEventListener('keydown', key);
  }, [drag]);
  useEffect(() => () => { if (d.current) cancelAnimationFrame(d.current.raf); }, []);
  const grip = (k: string, title: string) => fixed ? null : (
    <button type="button" className="pf-grip" aria-label={`Move the ${title} card (arrow keys)`} title="Drag to reorder (applies to every contact)"
      onPointerDown={(e) => start(e, k)}
      onKeyDown={(e) => { if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); const at = shown.findIndex((x) => x.k === k); const next = move(k, at + (e.key === 'ArrowUp' ? -1 : 1)); if (next) { void save(next); requestAnimationFrame(() => (box.current?.querySelector(`[data-k="${k}"] .pf-grip`) as HTMLElement | null)?.focus()); } } }}>
      <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="9" cy="6" r="1.6" /><circle cx="15" cy="6" r="1.6" /><circle cx="9" cy="12" r="1.6" /><circle cx="15" cy="12" r="1.6" /><circle cx="9" cy="18" r="1.6" /><circle cx="15" cy="18" r="1.6" /></svg>
    </button>
  );
  return (
    <GripCtx.Provider value={grip}>
      <div ref={box} className={'pf-sidecards' + (drag ? ' dragging' : '')} onPointerMove={onMove} onPointerUp={() => end(true)} onPointerCancel={() => end(false)}>
        {shown.map((x) => <div key={x.k} data-k={x.k} className={'pf-slot' + (drag === x.k ? ' moving' : '')}>{x.node}</div>)}
      </div>
    </GripCtx.Provider>
  );
}

// A card whose body folds away. Every card is open (condensed, if it can be) each time a contact's page opens: what's
// folded or opened up lasts only while you're on that page (Sam, 16 Dec).
// FoldCtx: true while the page lends its right panel to a wide Fact Find (every card starts closed then).
const FoldCtx = createContext(false);
// condenses: a click on the title goes between condensed and open in full, never closed (Connections, Referrals; Sam,
// 16 Dec). The content is then given whether it's condensed.
// A phone (Sam, 18 Dec): these start closed.
const PHONE_SHUT = new Set(['loans', 'company']);
function Box({ k, title, count, add, tools, condenses, children }: { k: string; title: string; count?: number; condenses?: boolean; add?: { label: string; on: () => void }; tools?: React.ReactNode; children: React.ReactNode | ((min: boolean) => React.ReactNode) }) {
  const grip = useContext(GripCtx)?.(k, title);
  const [kept, setOpen] = useState(() => !(isPhone() && PHONE_SHUT.has(k)));
  const [small, setSmall] = useState(true);
  // While an Add form is open beside the page, every card starts closed (open one to peek); when the form
  // closes they go back to how they were.
  const formOpen = !!useCreate().kind || useContext(FoldCtx);
  const [peek, setPeek] = useState(false);
  useEffect(() => { setPeek(false); }, [formOpen]);
  const open = formOpen ? peek : kept;
  const min = !!condenses && open && small && !formOpen;
  const flip = () => {
    if (formOpen) { setPeek(!peek); return; }
    if (condenses) { setOpen(true); setSmall(!min); } else setOpen(!kept);
  };
  return (
    <section className={'pf-card pf-box' + (open ? '' : ' shut') + (min ? ' min' : '')} data-box={k}>
      <h2 className="pf-h">
        {grip}
        <button type="button" className="pf-fold" aria-expanded={open && !min} title={condenses ? (!open || min ? 'Open' : formOpen ? 'Close' : 'Condense') : undefined} onClick={flip}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
          {title}{count !== undefined && <span className={'num' + (count ? '' : ' zero')}>{count}</span>}
        </button>
        {(add || tools) && (
          <span className="pf-tools">
            {add && <button type="button" className="pf-cog sm" aria-label={add.label} title={add.label} onClick={add.on}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg></button>}
            {tools}
          </span>
        )}
      </h2>
      {open && <div className="pf-box-b">{typeof children === 'function' ? children(min) : children}</div>}
    </section>
  );
}

// The activity column: tabs by kind, a search, grouped by month.
type Item = { a: Activity; rec: Rec | null; ref: boolean };   // rec null: a note on the person themselves
type Tab = 'all' | 'note' | 'meeting' | 'email' | 'call' | 'sms' | 'status' | 'ref';
// A note says what it was: a note, a meeting, a call, an SMS or an email. Call attempts count as calls; Meeting Booked
// notes (from the Meeting pop-up) as meetings.
const tabOf = (a: Activity): string => (a.kind === 'note' ? (a.type === 'booked' ? 'meeting' : a.type ?? 'note') : a.kind);
// An open (or editing) note's ⋯ button: Pin (to the top of the activity) or Unpin, Copy (with its formatting), Delete.
function NoteMore({ pinned, onPin, onCopy, onDelete }: { pinned: boolean; onPin: () => void; onCopy: () => void; onDelete: () => void }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); } };
    addEventListener('mousedown', away); addEventListener('keydown', esc, true);
    return () => { removeEventListener('mousedown', away); removeEventListener('keydown', esc, true); };
  }, [open]);
  return (
    <span ref={box} className="pf-morebox">
      <button type="button" className="pf-more" aria-haspopup="menu" aria-expanded={open} aria-label="More" title="More" onClick={() => setOpen(!open)}>
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="6" cy="12" r="1.6" /><circle cx="12" cy="12" r="1.6" /><circle cx="18" cy="12" r="1.6" /></svg>
      </button>
      {open && (
        <div className="menu pf-moremenu" role="menu">
          <button type="button" role="menuitem" onClick={() => { setOpen(false); onPin(); }}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 17v5M9 3h6l-1 7 4 3v2H6v-2l4-3-1-7Z" /></svg>{pinned ? 'Unpin' : 'Pin'}</button>
          <button type="button" role="menuitem" onClick={() => { setOpen(false); onCopy(); }}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15V5a1 1 0 0 1 1-1h10" /></svg>Copy</button>
          <button type="button" role="menuitem" className="danger" onClick={() => { setOpen(false); onDelete(); }}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" /></svg>Delete</button>
        </div>
      )}
    </span>
  );
}

// An open note's label (Note, Call, SMS, Email): click it to re-categorise the note. Saved straight away.
function TypeLabel({ note }: { note: NoteRef }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); } };
    addEventListener('mousedown', away); addEventListener('keydown', esc, true);
    return () => { removeEventListener('mousedown', away); removeEventListener('keydown', esc, true); };
  }, [open]);
  const cur = note.type ?? 'note';
  const pick = async (t: NoteType) => {
    setOpen(false);
    if (t === cur) return;
    try { await setNoteType(note, t); } catch { toast('Couldn’t change it. Try again.'); return; }
    for (const k of [['activity'], ['cnotes']]) qc.invalidateQueries({ queryKey: k });
  };
  return (
    <span ref={box} className="pf-kindbox">
      <button type="button" className={'pf-kind pick ' + cur} aria-haspopup="menu" aria-expanded={open} title="Change what it was" onClick={() => setOpen(!open)}>
        {typeName(cur)}<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
      </button>
      {open && (
        <div className="menu left pf-kindmenu" role="menu">
          {NOTE_TYPES.map(([t, l]) => (
            <button key={t} type="button" role="menuitemradio" aria-checked={t === cur} onClick={() => void pick(t)}><i className={'pf-kind ' + t} aria-hidden="true" /><b>{l}</b></button>
          ))}
        </div>
      )}
    </span>
  );
}

function ActivityFeed({ items, loading, stage, openRecord, pick, manyLoans, top, under, first, contactId }: {
  contactId: string; first: string; items: Item[]; loading: boolean; stage: (g: string) => string; openRecord: (rid: string) => ReturnType<typeof opens>; pick: (rid: string) => void; manyLoans: boolean; top?: React.ReactNode; under?: React.ReactNode;   // under: right below the activity bar (a phone's tool row, Sam 18 Dec)
}) {
  const [tab, setTab] = useState<Tab>('all');
  const [q, setQ] = useState('');
  const [finding, setFinding] = useState(false);   // a phone: the search opens from an icon (Sam, 18 Dec)
  // Click a note to open it (Delete shows on it); click its text again to edit (Escape, or its top strip, closes it).
  const [sel, setSel] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [caretAt, setCaretAt] = useState<number | null>(null);   // where in the note the editing click was
  const [deleting, setDeleting] = useState<NoteRef | null>(null);
  // An open note closes again on a click anywhere outside it (not while it's being edited, or Delete is asking).
  useEffect(() => {
    if (!sel || editing || deleting) return;
    const away = (e: MouseEvent) => { const t = e.target as Element; if (!t.closest?.('.pf-ev.on, .pf-dialog, .pf-ctx, .toast, .lk-ask, .lk-bubble, .at-list')) setSel(null); };
    addEventListener('mousedown', away);
    return () => removeEventListener('mousedown', away);
  }, [sel, editing, deleting]);
  // Right-click on a note: a small menu with Copy (with its formatting). Closes on any click, Escape or scroll.
  const [menu, setMenu] = useState<{ x: number; y: number; body: string } | null>(null);
  useEffect(() => {
    if (!menu) return;
    const shut = () => setMenu(null), key = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenu(null); };
    addEventListener('mousedown', shut); addEventListener('scroll', shut, true); addEventListener('keydown', key);
    return () => { removeEventListener('mousedown', shut); removeEventListener('scroll', shut, true); removeEventListener('keydown', key); };
  }, [menu]);
  // A note tagging this person can belong to someone else (contact_id) or another opportunity (record_id).
  const refOf = (x: Item): NoteRef | null => (x.a.kind === 'note' ? { id: x.a.id, at: x.a.at, written: x.a.written, body: x.a.body, type: x.a.type, recordId: x.a.record_id ?? x.rec?.id ?? null, contactId: x.a.contact_id ?? contactId, draft: x.a.draft ?? null, pinned: !!x.a.pinned_at } : null);
  const qc = useQueryClient();
  const pin = async (note: NoteRef) => {
    try { await setNotePin(note, !note.pinned); } catch { toast('Couldn’t change that. Try again.'); return; }
    for (const k of [['activity'], ['cnotes']]) await qc.invalidateQueries({ queryKey: k });
    toast(note.pinned ? 'Note unpinned' : 'Note pinned to the top');
  };
  const hasRefs = items.some((x) => x.ref);
  const tabs: [Tab, string][] = [['all', 'All activities'], ['note', 'Notes'], ['meeting', 'Meetings'], ['email', 'Emails'], ['call', 'Calls'], ['sms', 'SMS'], ['status', 'Stage moves'], ...(hasRefs ? [['ref', 'Referrals'] as [Tab, string]] : [])];
  const inTab = (x: Item, t: Tab) => t === 'all' || (t === 'ref' ? x.ref : !x.ref && tabOf(x.a) === t);
  const words = (x: Item) => (x.a.kind === 'note' ? typeName(x.a.type) + ' ' + textOf(x.a.body) : x.a.kind === 'call' ? 'call attempt' : `${stage(x.a.to_grp)} ${x.a.to_status}`) + ' ' + (x.rec?.name ?? '');
  // An edited note moves to the top with its new time, once you click away: while it's being edited it stays put
  // (its place and month as they were when editing began).
  const keyOf = (x: Item) => x.a.kind + x.a.id;
  const frozen = useRef<{ order: string[]; at: Map<string, string> } | null>(null);
  if (editing && !frozen.current) frozen.current = { order: items.map(keyOf), at: new Map(items.map((x) => [keyOf(x), x.a.at])) };
  if (!editing) frozen.current = null;
  const fz = frozen.current;
  const ordered = fz ? [...items].sort((p, q) => fz.order.indexOf(keyOf(p)) - fz.order.indexOf(keyOf(q))) : items;
  const atOf = (x: Item) => fz?.at.get(keyOf(x)) ?? x.a.at;
  const shown = ordered.filter((x) => inTab(x, tab) && (!q.trim() || words(x).toLowerCase().includes(q.trim().toLowerCase())));
  // Pinned notes first (as many as you like, newest note first), then everything else by month.
  const pinOf = (x: Item) => (x.a.kind === 'note' ? x.a.pinned_at ?? '' : '');
  const pinned = shown.filter(pinOf);   // (already newest first)
  const months: [string, Item[]][] = pinned.length ? [['Pinned', pinned]] : [];
  for (const x of shown.filter((y) => !pinOf(y))) {
    const m = new Date(atOf(x)).toLocaleDateString('en-AU', { month: 'long', year: 'numeric' });
    if (months.at(-1)?.[0] === m) months.at(-1)![1].push(x); else months.push([m, [x]]);
  }
  return (
    <main className="pf-mid">
      {top}
      <div className={'pf-card pf-acts' + (finding || q ? ' finding' : '')}>
        <div className="pf-tabs" role="tablist" aria-label="Activity">
          {tabs.map(([k, l]) => {
            const n = items.filter((x) => inTab(x, k)).length;
            return <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}{n ? <span className="num">{n}</span> : null}</button>;
          })}
        </div>
        <button type="button" className="pf-findbtn phone-only" aria-label="Search activity" aria-expanded={finding || !!q}
          onClick={() => { if (finding || q) { setFinding(false); setQ(''); } else { setFinding(true); requestAnimationFrame(() => document.querySelector<HTMLInputElement>('.pf-acts .pf-search input')?.focus()); } }}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5" /><path d="m20 20-4.2-4.2" /></svg>
        </button>
        <div className={'pf-search' + (q ? ' has' : '')}>
          <input type="text" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search activity" aria-label="Search activity" />
          {q && <button type="button" className="pf-qx" aria-label="Clear search" onClick={() => setQ('')}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg></button>}
        </div>
      </div>
      {under}
      {months.length ? months.map(([m, xs]) => (
        <section key={m} className={'pf-month' + (m === 'Pinned' && xs === pinned ? ' pinned' : '')}>
          <h3>{m}</h3>
          {xs.map((x) => { const { a, rec, ref } = x; const k = a.kind + a.id, note = refOf(x), on = sel === k, edit = editing === k; return (
            // A note: the first click opens it; a second click on its text starts editing, with the cursor where you
            // clicked (a click on its top strip closes it again). Right-click: Copy, with its formatting.
            <article key={k} className={'pf-card pf-ev' + (note ? ' pickable' : '') + (on ? ' on' : '') + (edit ? ' editing' : '')}
              {...(note && !edit ? { tabIndex: 0, 'aria-expanded': on, title: on ? undefined : 'Click to open',
                onClick: (e: React.MouseEvent) => {
                  if ((e.target as HTMLElement).closest('button, a') || getSelection()?.toString()) return;
                  if (!on) { setSel(k); return; }
                  if ((e.target as HTMLElement).closest('header')) { setSel(null); return; }
                  const txt = (e.currentTarget as HTMLElement).querySelector<HTMLElement>('.pf-note');
                  // (Focus comes off the card first: React would hand it back to the card while editing starts, and focusing
                  // a tall card scrolls the page to its top.)
                  (e.currentTarget as HTMLElement).blur();
                  setCaretAt(txt ? offsetAt(txt, e.clientX, e.clientY) : null); setEditing(k);
                },
                onContextMenu: (e: React.MouseEvent) => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY, body: note.draft ?? note.body }); },
                onKeyDown: (e: React.KeyboardEvent) => { if (e.target !== e.currentTarget) return; if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (on) { (e.currentTarget as HTMLElement).blur(); setCaretAt(null); setEditing(k); } else setSel(k); } else if (e.key === 'Escape') setSel(null); } } : {})}>
              <header>
                {note && (on || edit) && !ref ? <TypeLabel note={note} />
                  : <span className={'pf-kind ' + (a.kind === 'note' ? a.type ?? 'note' : tabOf(a))}>{ref ? 'Referral' : a.kind === 'note' ? typeName(a.type) : a.kind === 'call' ? 'Call' : a.from_status ? 'Stage move' : 'New opportunity'}</span>}
                {a.kind === 'note' && <span className="pf-tags">{!edit && <NoteTags tags={splitTags(a.draft ?? a.body).tags} />}</span>}
                <span className="muted pf-when">{a.kind === 'note' && a.pinned_at && <span className="pf-pin" title="Pinned" aria-label="Pinned"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 17v5M9 3h6l-1 7 4 3v2H6v-2l4-3-1-7Z" /></svg></span>}<span className="pf-time" title={a.kind === 'note' && a.written && a.written !== a.at ? `Edited. First written ${when(a.written)}` : undefined}>{when(edit ? atOf(x) : a.at)}</span>{edit && <span className="pf-savedslot" />}</span>
                {edit && <span className="note-toolslot pf-headtools" />}
                {note && (on || edit) && <NoteMore pinned={!!note.pinned} onPin={() => void pin(note)} onCopy={async () => toast(await copyNote(note.draft ?? note.body) ? 'Note copied, with its formatting' : 'Couldn’t copy. Try again.')} onDelete={() => setDeleting(note)} />}
              </header>
              {a.kind === 'call'
                ? <p className="pf-move">{ref && rec ? <><b>{rec.name}</b> · </> : null}Call attempt logged</p>
                : a.kind === 'note'
                ? <>{ref && rec && <p className="pf-move"><b>{rec.name}</b></p>}{edit && note ? <NoteEdit note={note} caretAt={caretAt} onDone={() => { setEditing(null); setSel(null); }} /> : <NoteText className={'pf-note' + (on ? ' full' : '')} body={splitTags(a.draft ?? a.body).rest} />}</>
                : <p className="pf-move">{ref && rec ? <><b>{rec.name}</b> {a.from_status ? 'moved to' : 'added as'} </> : a.from_status ? 'Moved to ' : 'Added as '}<b>{stage(a.to_grp)} · {a.to_status}</b>{a.from_status ? <span className="muted"> from {a.from_grp && a.from_grp !== a.to_grp ? `${stage(a.from_grp)} · ` : ''}{a.from_status}</span> : null}</p>}
              {rec && (ref || manyLoans) && <button type="button" className="linkbtn dark pf-evlink" {...(ref ? openRecord(rec.id) : { onClick: () => pick(rec.id) })}>{ref ? 'Open their page' : `Show the ${stage(rec.grp)} opportunity`}</button>}
            </article>
          ); })}
        </section>
      )) : (
        <p className="pf-empty pf-none">{loading ? 'Loading…' : q ? 'Nothing matches that search.' : {
          note: 'No notes yet.',
          meeting: 'No meetings yet. Book one with Meeting, or pick Meeting when you add a note.',
          email: `No emails logged yet. Pick Email when you add a note (S1 isn’t connected to email yet).`,
          call: `No calls logged yet. Calls with ${first} will show here.`,
          sms: `No SMS logged yet. Pick SMS when you add a note.`,
          status: 'No stage moves yet.',
          ref: 'Nothing on their referrals yet.',
          all: 'Nothing has happened yet. Notes, calls and stage moves on their opportunities show here.',
        }[tab]}</p>
      )}
      {deleting && <DeleteNote note={deleting} onClose={(gone) => { setDeleting(null); if (gone) setSel(null); }} />}
      {menu && createPortal(
        <div className="menu pf-ctx" role="menu" style={{ left: Math.min(menu.x, innerWidth - 160), top: Math.min(menu.y, innerHeight - 60) }} onMouseDown={(e) => e.stopPropagation()}>
          <button type="button" role="menuitem" autoFocus onClick={async () => { const b = menu.body; setMenu(null); toast(await copyNote(b) ? 'Note copied, with its formatting' : 'Couldn’t copy. Try again.'); }}>
            <svg viewBox="0.5 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15V6a2 2 0 0 1 2-2h9" /></svg>Copy</button>
        </div>, document.body)}
    </main>
  );
}
const when = (d: string) => {
  const t = new Date(d), days = Math.floor((Date.now() - t.getTime()) / 864e5);
  const hm = t.toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit' });
  return days <= 0 ? `Today ${hm}` : days === 1 ? `Yesterday ${hm}` : `${day(d)} ${hm}`;
};

// Who they're linked to: people and firms, with the link in words, plus anyone
// else at the same company. Links can be added and removed here.
function Connections({ loading, id, first, name, links: linked, recs, people, openPerson, stage }: { loading: boolean;
  id: string; first: string; name: string; links: Relationship[]; recs?: Rec[]; people?: Contact[]; openPerson: (cid: string) => ReturnType<typeof opens>; stage: (g: string) => string;
}) {
  // Linking a co-applicant or primary applicant: offer to put the co-applicant on the primary's opportunities.
  const [offer, setOffer] = useState<{ co: { id: string; name: string }; primary: { id: string; name: string } } | null>(null);
  const qc = useQueryClient();
  // Everyone on an opportunity with this contact shows in Relationships even with no link between them (just their
  // loan role, in blue): applicants on one file always see each other.
  const shared = [...new Map((recs ?? []).flatMap((r) => [{ id: r.contact_id ?? '', name: r.applicant ?? '' }, ...(r.co ?? []), ...(r.guar ?? [])])
    .filter((p) => p.id && p.id !== id && !linked.some((l) => l.contact_id === p.id)).map((p) => [p.id, p] as const)).values()];
  const links: Relationship[] = [...linked, ...shared.map((p) => {
    const who = people?.find((c) => c.id === p.id);
    return { id: 'opp:' + p.id, label: '', direction: 'out' as const, contact_id: p.id, name: p.name || (who ? `${who.first_name} ${who.last_name}`.trim() : ''), business: who?.business ?? null, mobile: who?.mobile ?? null, email: who?.email ?? null };
  })];
  const onlyShared = (xs: Relationship[]) => xs.every((r) => r.id.startsWith('opp:'));
  const [adding, setAdding] = useState<LinkGroup | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [dropping, setDropping] = useState<string | null>(null);   // one badge picked to remove, waiting for "Remove Married"   // the connection whose × was clicked, waiting for "Unlink"
  const [who, setWho] = useState<Picked | null>(null);
  const [label, setLabel] = useState('');
  const startAdd = (g: LinkGroup) => { setAdding(g); setWho(null); setLabel(offered(g)[0]); };
  const refresh = () => { qc.invalidateQueries({ queryKey: ['rels'] }); };
  const add = async () => {
    if (!who) return;
    try {
      const r = await api<{ id: string; existed?: boolean }>(`/api/contacts/${id}/relationships`, { method: 'POST', json: { toId: who.id, label } }); setAdding(null); setWho(null); refresh();
      // Already linked that way: nothing new was added (and Undo mustn't take the existing link away).
      if (r.existed) { toast(`${who.name} is already linked as ${label}`); return; }
      if (label === 'Co-applicant') setOffer({ co: who, primary: { id, name } });
      if (label === 'Primary applicant') setOffer({ co: { id, name }, primary: who });
      remember(`link to ${who.name}`, async () => { await api(`/api/contacts/${id}/relationships/${r.id}`, { method: 'DELETE' }); refresh(); });
    }
    catch { toast('Couldn’t add that link. Try again.'); }
  };
  const relabel = async (x: Relationship, next: string) => {
    setEditing(null);
    if (next === seenAs(x, first)) return;
    // Family both ways: naming them from this side (Father) adds this side's word and keeps theirs (Daughter), so each
    // page shows the word chosen for that person and S1 still knows both genders.
    if (x.direction === 'in' && KIN[x.label.toLowerCase()] && KIN[next.toLowerCase()]) {
      try {
        const r = await api<{ id: string }>(`/api/contacts/${id}/relationships`, { method: 'POST', json: { toId: x.contact_id, label: next } }); refresh(); toast(`${x.name}: ${next}`);
        remember(`${x.name} link change`, async () => { await api(`/api/contacts/${id}/relationships/${r.id}`, { method: 'DELETE' }); refresh(); });
      } catch { toast('Couldn’t change that link.'); }
      return;
    }
    try {
      await api(`/api/contacts/${id}/relationships/${x.id}`, { method: 'PATCH', json: { label: next, mine: true } }); refresh(); toast(`${x.name}: ${next}`);
      // Put it back exactly: the old label, running the way it did.
      remember(`${x.name} link change`, async () => { await api(`/api/contacts/${x.direction === 'out' ? id : x.contact_id}/relationships/${x.id}`, { method: 'PATCH', json: { label: x.label, mine: true } }); refresh(); });
    }
    catch { toast('Couldn’t change that link.'); }
  };
  // Take one word off (Married, Friend…), keeping the person and their other links. Undo puts it back.
  const dropOne = async (x: Relationship) => {
    setDropping(null);
    try {
      await api(`/api/contacts/${id}/relationships/${x.id}`, { method: 'DELETE' }); refresh();
      toast(`${tagCase(seenAs(x, first))} taken off ${x.name}`, async () => { await api(`/api/contacts/${x.direction === 'out' ? id : x.contact_id}/relationships`, { method: 'POST', json: { toId: x.direction === 'out' ? x.contact_id : id, label: x.label } }); refresh(); });
    }
    catch { toast('Couldn’t take that off. Try again.'); refresh(); }
  };
  // Take a loan role off (Co-applicant or Guarantor): they come off every opportunity shared here, and the Fact Find
  // drops them next time it opens. Their other words stay; with none left they leave Connections. Undo puts them back.
  const [roleDrop, setRoleDrop] = useState<string | null>(null);   // "<contact id>|<role>" waiting for the red confirm
  const dropRole = async (cid: string, who: string, role: string, olds: Relationship[]) => {
    setRoleDrop(null);
    const guar = role === 'Guarantor', path = guar ? 'guarantors' : 'applicants';
    const on = (recs ?? []).filter((r) => (guar ? r.guar : r.co)?.some((p) => p.id === cid)).map((r) => r.id);
    const again = () => { qc.invalidateQueries({ queryKey: ['pipeline'] }); qc.invalidateQueries({ queryKey: ['record'] }); refresh(); };
    try {
      for (const rid of on) await api(`/api/pipeline/${rid}/${path}/${cid}`, { method: 'DELETE' });
      for (const x of olds) await api(`/api/contacts/${id}/relationships/${x.id}`, { method: 'DELETE' });   // older hand-set role links
      again();
      toast(`${who} taken off as ${tagCase(role)}`, async () => {
        for (const rid of on) await api(`/api/pipeline/${rid}/${path}`, { method: 'POST', json: { contactId: cid } });
        for (const x of olds) await api(`/api/contacts/${x.direction === 'out' ? id : x.contact_id}/relationships`, { method: 'POST', json: { toId: x.direction === 'out' ? x.contact_id : id, label: x.label } });
        again();
      });
    }
    catch { toast('Couldn’t take that off. Try again.'); again(); }
  };
  // Remove a person from Connections: every link with them here (Undo puts them all back).
  const remove = async (xs: Relationship[]) => {
    try {
      for (const x of xs) await api(`/api/contacts/${id}/relationships/${x.id}`, { method: 'DELETE' });
      refresh();
      toast(`${xs[0].name} removed from Connections`, async () => { for (const x of xs) await api(`/api/contacts/${x.direction === 'out' ? id : x.contact_id}/relationships`, { method: 'POST', json: { toId: x.direction === 'out' ? x.contact_id : id, label: x.label } }); refresh(); });
    }
    catch { toast('Couldn’t remove that link.'); refresh(); }
  };
  // A connection's tile, one per person: their picture top left; beside it the name, then mobile and email (each
  // with copy), then every way they're linked as badges (the same label never twice). Click a badge to change it
  // (a small pencil shows on hover). The picture and name open their page; × removes them from Connections.
  // Their part in the loans this contact shares with them: primary on it, or on it with someone else as primary.
  // Applying (blue) or guaranteeing (amber); applicant roles first.
  const rolesOf = (cid: string) => [...new Set((recs ?? []).flatMap((r) => [r.contact_id === cid && 'Primary applicant', (r.co ?? []).some((p) => p.id === cid) && 'Co-applicant',
    (r.guar ?? []).some((p) => p.id === cid) && 'Guarantor']).filter((l): l is string => !!l))].sort((a, b) => Number(a === 'Guarantor') - Number(b === 'Guarantor'));
  const tile = (xs0: Relationship[], g: LinkGroup) => {
    const x = xs0[0];
    // Older hand-set Co-applicant / Primary applicant links show only when no shared opportunity says it.
    const derived = g.k === 'rel' ? rolesOf(x.contact_id) : [];
    // (An older Guarantor link shows only on the borrower's page, where that person is the guarantor.)
    const oldRoles = xs0.filter((r) => ROLE_LABELS.has(r.label)).map((r) => seenAs(r, first)).filter((l) => l !== 'Guarantor for')
      .map((l) => (l === 'Primary applicant' || l === 'Guarantor' ? l : 'Co-applicant'));
    const roles = derived.length ? derived : [...new Set(oldRoles)];
    // The same word never twice (a link made from both sides, before they were matched up).
    // A family word chosen from this side wins over the one worked out from theirs.
    const ownKin = xs0.some((r) => r.direction === 'out' && KIN[r.label.toLowerCase()]);
    const keep = xs0.filter((r) => !r.id.startsWith('opp:') && !ROLE_LABELS.has(r.label) && !(ownKin && r.direction === 'in' && KIN[r.label.toLowerCase()]));
    const xs = keep.filter((r, i) => keep.findIndex((o) => seenAs(o, first) === seenAs(r, first)) === i);
    const has = new Set(xs.map((r) => seenAs(r, first)));
    // The card takes its badge's colour (a little): applicants blue, guarantors amber, referrers violet; others plain.
    const kind = g.k === 'ref' ? ' pf-ct-ref' : roles.some((l) => l !== 'Guarantor') ? ' pf-ct-app' : roles.includes('Guarantor') ? ' pf-ct-guar' : '';
    return (
      // Only the name opens their page (the card itself doesn't).
      <li key={x.contact_id} className={'pf-tile pf-ctile' + kind}>
        <span className="pf-cav" aria-hidden="true"><span className="avatar"><span className="ink">{initials(x.name)}</span></span></span>
        <div className="pf-cbody">
          <button type="button" className="pf-cname" {...openPerson(x.contact_id)}><b>{x.name}</b>{x.business && <span>{x.business}</span>}</button>
          {x.mobile && <span className="pf-cline"><Mobile value={x.mobile} /><CopyBtn text={x.mobile} what="Mobile" /></span>}
          {x.email && <span className="pf-cline"><a href={`mailto:${x.email}`}>{x.email}</a><CopyBtn text={x.email} what="Email" /></span>}
          <span className="pf-rels">{roles.map((l) => {
            const cls = 'pf-rel pf-role' + (l === 'Guarantor' ? ' pf-guar' : ''), key = x.contact_id + '|' + l;
            // The primary applicant owns the opportunity, so that one can't come off here.
            if (l === 'Primary applicant') return <i key={l} className={cls} title="From the opportunity they share">{tagCase(l)}</i>;
            const olds = derived.length ? [] : xs0.filter((r) => ROLE_LABELS.has(r.label) && (r.label === 'Guarantor' ? 'Guarantor' : 'Co-applicant') === l);
            // Asked once more, with what else it does: "Remove Co-Applicant" has to be clicked (anywhere else cancels).
            return roleDrop === key ? (
              <span key={l} className="pf-rmrole">
                <button type="button" className="pf-rel pf-rmbadge" autoFocus onBlur={() => setRoleDrop(null)} onKeyDown={(e) => { if (e.key === 'Escape') setRoleDrop(null); }}
                  onClick={() => void dropRole(x.contact_id, x.name, l, olds)}>Remove {tagCase(l)}</button>
                <span className="pf-rmwarn">Also off the loan and Fact Find</span>
              </span>
            ) : <button key={l} type="button" className={cls + ' pf-relbtn'} aria-label={`${tagCase(l)}: take ${x.name} off`} title={`Take off as ${tagCase(l)}`} onClick={() => setRoleDrop(key)}>{tagCase(l)}</button>;
          })}{xs.map((r) => editing === r.id ? (
            // Changing the word: the list, with a red bin beside it to take this word off instead (asked once more).
            <span key={r.id} className="pf-reledit">
              <select className="edit-select pf-relabel" autoFocus aria-label={`How ${x.name} is linked`} defaultValue={seenAs(r, first)}
                onChange={(e) => void relabel(r, e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') setEditing(null); }}
                onBlur={(e) => { if (!(e.relatedTarget as Element | null)?.classList.contains('pf-relbin')) setEditing(null); }}>
                {wordOptions(g, [...new Set([seenAs(r, first), ...offered(g).filter((l) => !has.has(l))])])}
              </select>
              <button type="button" className="pf-cog sm pf-relbin" aria-label={`Remove ${seenAs(r, first)}`} title={`Remove ${seenAs(r, first)}`}
                onBlur={(e) => { if (!(e.relatedTarget as Element | null)?.classList.contains('pf-relabel')) setEditing(null); }}
                onClick={() => { setEditing(null); setDropping(r.id); }}>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" /></svg>
              </button>
            </span>
          ) : dropping === r.id ? (
            // Asked once more: "Remove Married" has to be clicked (anywhere else cancels).
            <button key={r.id} type="button" className="pf-rel pf-rmbadge" autoFocus onBlur={() => setDropping(null)} onKeyDown={(e) => { if (e.key === 'Escape') setDropping(null); }}
              onClick={() => void dropOne(r)}>Remove {tagCase(seenAs(r, first))}</button>
          ) : <button key={r.id} type="button" className={'pf-rel pf-relbtn' + (g.k === 'ref' ? ' pf-refb' : '')} aria-label={`${seenAs(r, first)}: change how ${x.name} is linked`} title="Change link" onClick={() => setEditing(r.id)}>{tagCase(seenAs(r, first))}</button>)}</span>
        </div>
        {/* × asks once more: "Unlink" has to be clicked to remove them (clicking anywhere else cancels). */}
        {confirming === x.contact_id ? (
          <span className="pf-rowacts on">
            <button type="button" className="pf-rmconfirm" autoFocus onBlur={() => setConfirming(null)} onKeyDown={(e) => { if (e.key === 'Escape') setConfirming(null); }}
              onClick={() => { setConfirming(null); void remove(xs0); }}>Unlink</button>
          </span>
        ) : !onlyShared(xs0) && !xs0.some((r) => editing === r.id) && (
          <span className="pf-rowacts">
            <button type="button" className="pf-copy" aria-label={`Remove ${x.name} from Connections`} title="Remove" onClick={() => setConfirming(x.contact_id)}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg></button>
          </span>
        )}
      </li>
    );
  };
  // Each group's links, gathered per person (in the order they first appear).
  const byPerson = (rs: Relationship[]) => [...rs.reduce((m, r) => m.set(r.contact_id, [...(m.get(r.contact_id) ?? []), r]), new Map<string, Relationship[]>()).values()];
  return (
    <Box k="links" title="Connections" condenses count={new Set(links.map((x) => x.contact_id)).size}>{(min) => <>
      {offer && createPortal(<ShareOpportunities co={offer.co} primary={offer.primary} stage={stage} onClose={() => setOffer(null)} />, document.body)}
      {min && !links.length && <p className="pf-empty">{loading ? 'Loading…' : 'No connections yet.'}</p>}
      {LINK_GROUPS.map((g) => {
        const mine = byPerson(links.filter((x) => (x.id.startsWith('opp:') ? 'rel' : groupOf(seenAs(x, first))) === g.k));
        // Relationships: applicants first (primary, then co-applicants), then guarantors, then everyone else (order kept).
        if (g.k === 'rel') {
          const rank = (xs: Relationship[]) => {
            const r = [...rolesOf(xs[0].contact_id), ...xs.filter((x) => ROLE_LABELS.has(x.label)).map((x) => seenAs(x, first))];
            return r.includes('Primary applicant') ? 0 : r.includes('Co-applicant') ? 1 : r.includes('Guarantor') ? 2 : 3;
          };
          mine.sort((a, b) => rank(a) - rank(b));
        }
        const open = adding?.k === g.k;
        // Condensed: just the people, one short row each (styles.css .min); no headings, lines or empty groups.
        if (min) return mine.length ? <ul key={g.k} className="pf-people">{mine.map((xs) => tile(xs, g))}</ul> : null;
        return (
          <div key={g.k} className="pf-lg">
            <h3 className="pf-lg-h">
              {g.title}{mine.length > 0 && <span className="num">{mine.length}</span>}
              {!open && <button type="button" className="pf-cog sm" aria-label={g.add} title={g.add} onClick={() => startAdd(g)}>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg></button>}
            </h3>
            {open && (
              <div className="pf-link">
                <PersonPicker value={who} onPick={(p) => setWho(p)} onClear={() => setWho(null)} placeholder={g.k === 'ref' ? 'Who referred them?' : 'Who?'} />
                {offered(g).length > 1 && <select value={label} onChange={(e) => setLabel(e.target.value)} aria-label="How they’re linked">{wordOptions(g, offered(g))}</select>}
                <span className="pf-link-btns"><button type="button" className="btn sm" onClick={() => { setAdding(null); setWho(null); }}>Cancel</button><button type="button" className="btn sm primary" disabled={!who} onClick={() => void add()}>Add</button></span>
              </div>
            )}
            {mine.length ? <ul className="pf-people">{mine.map((xs) => tile(xs, g))}</ul> : !open && <p className="pf-empty">{g.empty}</p>}
          </div>
        );
      })}
    </>}</Box>
  );
}

// "Add Mia to Chris's opportunities?": each of the primary's opportunities with a
// tick box (active ones ticked to start). Not every opportunity is shared, so it's a choice.
const DONE_GRPS = new Set(['Settled', 'Client', 'Discharged']);
function ShareOpportunities({ co, primary, stage, onClose }: { co: { id: string; name: string }; primary: { id: string; name: string }; stage: (g: string) => string; onClose: () => void }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['pipeline', { contact: primary.id }], queryFn: () => api<Rec[]>(`/api/pipeline?contact=${primary.id}`) });
  const theirs = (q.data ?? []).filter((r) => r.contact_id === primary.id && !(r.co ?? []).some((x) => x.id === co.id));
  const [pick, setPick] = useState<Record<string, boolean>>({});
  const ticked = (r: Rec) => pick[r.id] ?? !DONE_GRPS.has(r.grp);
  const chosen = theirs.filter(ticked);
  const [busy, setBusy] = useState(false);
  const firstOf = (n: string) => n.split(' ')[0];
  useEffect(() => { if (q.isSuccess && !theirs.length) onClose(); }, [q.isSuccess, theirs.length, onClose]);
  const add = async () => {
    setBusy(true);
    try {
      for (const r of chosen) await api(`/api/pipeline/${r.id}/applicants`, { method: 'POST', json: { contactId: co.id } });
      for (const k of [['pipeline'], ['record']]) qc.invalidateQueries({ queryKey: k });
      toast(`${firstOf(co.name)} added to ${chosen.length} opportunit${chosen.length > 1 ? 'ies' : 'y'}`, async () => {
        for (const r of chosen) await api(`/api/pipeline/${r.id}/applicants/${co.id}`, { method: 'DELETE' });
        for (const k of [['pipeline'], ['record']]) qc.invalidateQueries({ queryKey: k });
      });
      onClose();
    } catch { toast('Couldn’t add them to every opportunity. Check the cards.'); setBusy(false); }
  };
  if (!q.isSuccess || !theirs.length) return null;
  const n = chosen.length;
  return (
    <div className="pf-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }} onKeyDown={(e) => { if (e.key === 'Escape') onClose(); }}>
      <div className="pf-dialog share" role="dialog" aria-modal="true" aria-labelledby="sh-h">
        <h2 id="sh-h">Add {firstOf(co.name)} to {firstOf(primary.name)}’s opportunities?</h2>
        <p>{co.name} will show as a co-applicant on the ones you tick. Untick any they aren’t part of.</p>
        <ul className="share-list">{theirs.map((r) => (
          <li key={r.id}><label>
            <input type="checkbox" checked={ticked(r)} onChange={(e) => setPick({ ...pick, [r.id]: e.target.checked })} />
            <span><b>{stage(r.grp)} · {r.status}</b><span>{[r.value && '$' + Number(r.value).toLocaleString('en-AU', { maximumFractionDigits: 0 }), r.purpose, `received ${new Date(r.received_on).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' })}`].filter(Boolean).join(' · ')}</span></span>
          </label></li>))}
        </ul>
        <footer><button type="button" className="btn" onClick={onClose}>Not now</button><button type="button" className="btn primary" disabled={!n || busy} onClick={() => void add()}>{busy ? 'Adding…' : n ? `Add to ${n} opportunit${n === 1 ? 'y' : 'ies'}` : 'Add'}</button></footer>
      </div>
    </div>
  );
}

// The company they work at: its record, or a button to make one. Colleagues
// are found on the company's own page, where this card lists the people at it.
function CompanyCard({ c, everyone, openPerson, patch }: {
  c: ContactDetail; everyone: Contact[]; openPerson: (cid: string) => ReturnType<typeof opens>;
  patch: (fields: Record<string, unknown>, local: Partial<ContactDetail>) => Promise<void>;
}) {
  const qc = useQueryClient();
  const phone = usePhone();
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const company = c.business?.trim() ?? '';
  const key = company.toLowerCase();
  const isCompany = !!company && !c.last_name.trim() && c.first_name.trim().toLowerCase() === key;
  const record = !company || isCompany ? undefined : everyone.find((p) => p.id !== c.id && !p.last_name.trim() && p.first_name.trim().toLowerCase() === key);
  const people = !isCompany ? [] : everyone.filter((p) => p.id !== c.id && p.id !== record?.id && p.last_name.trim() && p.business?.trim().toLowerCase() === key);
  const make = async () => {
    setBusy(true);
    try {
      await api('/api/contacts', { method: 'POST', json: { firstName: company, lastName: '', business: company } });
      for (const k of [['contacts'], ['search']]) qc.invalidateQueries({ queryKey: k });
      toast(`${company} added as a company`);
    } catch (e) {
      const m = e instanceof ApiError ? (e.body as { matches?: { id: string; name: string }[] } | undefined)?.matches : undefined;
      if (m?.length) toast(`${m[0].name} is already in S1. Open it from Contacts or merge them.`);
      else toast('Couldn’t add the company. Try again.');
    } finally { setBusy(false); }
  };
  const person = (p: Contact) => (
    <li key={p.id} className="pf-tile">
      <button type="button" className="pf-person" {...openPerson(p.id)}>
        <span className="avatar"><span className="ink">{initials(`${p.first_name} ${p.last_name}`)}</span></span>
        <span className="pf-pw"><b>{`${p.first_name} ${p.last_name}`.trim()}</b><span>{[p.category, ...p.badges.map(badgeName)].filter(Boolean).join(' · ') || 'Contact'}</span></span>
      </button>
    </li>
  );
  // On a company's page, + puts someone at this company (their Company field), with undo.
  const addPerson = async (p: Picked, hit: SearchHit) => {
    setAdding(false);
    const was = hit.business ?? null;
    const set = async (v: string | null) => {
      await api(`/api/contacts/${p.id}`, { method: 'PATCH', json: { business: v } });
      for (const k of [['contacts'], ['contact', p.id], ['search']]) qc.invalidateQueries({ queryKey: k });
    };
    try { await set(company); toast(`${p.name} added to ${company}`, () => void set(was)); }
    catch { toast('Couldn’t add them. Try again.'); }
  };
  return (
    <Box k="company" title={isCompany ? 'People' : 'Company'} count={isCompany ? people.length : phone ? (company ? 1 : 0) : undefined}
      add={adding ? undefined : { label: isCompany ? `Add someone at ${company}` : company ? 'Change company' : 'Add company', on: () => setAdding(true) }}>
      {adding && (
        <div className="pf-link">
          {isCompany
            ? <PersonPicker value={null} placeholder={`Who works at ${company}?`} onPick={(p, hit) => void addPerson(p, hit)} onClear={() => {}} />
            : <CompanyPicker everyone={everyone} self={c.id} onPick={(name) => { setAdding(false); void patch({ business: name }, { business: name }); }} />}
          <span className="pf-link-btns"><button type="button" className="btn sm" onClick={() => setAdding(false)}>Cancel</button></span>
        </div>
      )}
      {!company ? !adding && <p className="pf-empty">No company yet.</p> : (<>
        {!isCompany && (record ? (
          <button type="button" className="pf-co" {...openPerson(record.id)}>
            <span className="pf-co-mark" aria-hidden="true">{initials(record.first_name)}</span>
            <span className="pf-pw"><b>{record.first_name}</b><span>{[record.category, record.mobile, record.email].filter(Boolean).join(' · ') || 'Company'}</span></span>
          </button>
        ) : (
          <div className="pf-co none">
            <span className="pf-co-mark" aria-hidden="true">{initials(company)}</span>
            <span className="pf-pw"><b>{company}</b><span>No company record yet</span></span>
            <button type="button" className="btn sm" disabled={busy} onClick={() => void make()}>{busy ? 'Adding…' : 'Create'}</button>
          </div>
        ))}
        {isCompany && people.length > 0 && <ul className="pf-people">{people.map(person)}</ul>}
        {isCompany && !people.length && !adding && <p className="pf-empty">Nobody at {company} yet.</p>}
      </>)}
    </Box>
  );
}

// Pick their company: companies already in S1 first (company records, then names
// other contacts use), or create a new company record. Never free text that misses a match.
function CompanyPicker({ everyone, self, onPick }: { everyone: Contact[]; self: string; onPick: (name: string) => void }) {
  const qc = useQueryClient();
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  // Typed all in lower case: capitalised as company names are written ("harbour realty" → "Harbour Realty").
  const typed = q.trim().replace(/\s+/g, ' ').split(' ').map((w) => (w === w.toLowerCase() ? w.charAt(0).toUpperCase() + w.slice(1) : w)).join(' ');
  const t = typed.toLowerCase();
  const records = everyone.filter((p) => p.id !== self && !p.last_name.trim() && p.business?.trim().toLowerCase() === p.first_name.trim().toLowerCase());
  const names = new Map<string, { name: string; record: boolean; people: number }>();
  for (const r of records) names.set(r.first_name.trim().toLowerCase(), { name: r.first_name.trim(), record: true, people: 0 });
  for (const p of everyone) {
    const b = p.business?.trim(); if (!b || p.id === self) continue;
    const k = b.toLowerCase(), cur = names.get(k);
    if (cur) { if (p.last_name.trim()) cur.people++; } else names.set(k, { name: b, record: false, people: p.last_name.trim() ? 1 : 0 });
  }
  const hits = t.length < 1 ? [] : [...names.values()].filter((n) => n.name.toLowerCase().includes(t))
    .sort((a, b) => Number(b.name.toLowerCase().startsWith(t)) - Number(a.name.toLowerCase().startsWith(t)) || Number(b.record) - Number(a.record) || a.name.localeCompare(b.name)).slice(0, 6);
  const exact = names.has(t);
  const make = async () => {
    setBusy(true);
    try {
      await api('/api/contacts', { method: 'POST', json: { firstName: typed, lastName: '', business: typed } });
      for (const k of [['contacts'], ['search']]) qc.invalidateQueries({ queryKey: k });
      toast(`${typed} added as a company`);
      onPick(typed);
    } catch (e) {
      const m = e instanceof ApiError ? (e.body as { matches?: { id: string; name: string }[] } | undefined)?.matches : undefined;
      if (m?.length) { toast(`${m[0].name} is already in S1, so they’re linked to that.`); onPick(m[0].name); }
      else toast('Couldn’t add the company. Try again.');
    } finally { setBusy(false); }
  };
  return (
    <div className="typeahead">
      <input autoFocus placeholder="Company name" aria-label="Company" value={q} onChange={(e) => setQ(e.target.value)} autoComplete="off"
        onKeyDown={(e) => { if (e.key === 'Enter' && hits[0]) { e.preventDefault(); onPick(hits[0].name); } }} />
      {typed && (
        <ul className="results small">
          {hits.map((h) => <li key={h.name} onMouseDown={(e) => e.preventDefault()} onClick={() => onPick(h.name)}><b>{h.name}</b>
            <span>{[h.record ? 'Company' : 'No company record', h.people ? `${h.people} ${h.people === 1 ? 'person' : 'people'}` : ''].filter(Boolean).join(' · ')}</span></li>)}
          {!exact && <li className="pp-new" onMouseDown={(e) => e.preventDefault()} onClick={() => !busy && void make()}>
            <i aria-hidden="true">+</i><b>{busy ? 'Adding…' : <>Create <q>{typed}</q> as a new company</>}</b></li>}
        </ul>
      )}
    </div>
  );
}

// The Fact Find, in the middle column. It belongs to an opportunity (the same one from every applicant's
// page), so it opens on this person's latest; on several, the chips above say which one is showing.
// With none yet, it offers a New Lead.
function FactFindSwitch({ id, name, recs, loan, stage, colour, onCols, onMeet }: { onMeet: (m: FromFactFind) => void; id: string; name: string; recs?: Rec[]; loan?: string; stage: (g: string) => string; colour: (g: string, s: string) => string; onCols?: (n: number) => void }) {
  const [pick, setPick] = useState<string | null>(null);
  if (!recs) return null;
  if (!recs.length) return (
    <div className="pf-card pf-soon"><b>Fact Find</b>
      <p className="pf-empty">The Fact Find lives on a Lead or Deal, and {name.split(' ')[0] || 'they'} {name ? 'has' : 'have'} none yet.
        <button type="button" className="linkbtn" onClick={() => startCreate('lead', { person: { id, name } })}>New Lead</button></p>
    </div>
  );
  const shown = recs.find((r) => r.id === pick) ?? recs.find((r) => r.id === loan) ?? latestFor(recs, id)!;
  return (<>
    {recs.length > 1 && (
      <div className="ffm-chips ff-opps" role="group" aria-label="Which opportunity's Fact Find">
        {recs.map((r) => (
          <button key={r.id} type="button" className={'ffm-chip' + (r.id === shown.id ? ' on' : '')} aria-pressed={r.id === shown.id} onClick={() => setPick(r.id)}>
            <i className="dot" style={{ background: colour(r.grp, r.status) }} />{stage(r.grp)} · {r.status} · {day(r.received_on)}{r.contact_id && r.contact_id !== id ? ` · with ${r.applicant}` : ''}
          </button>
        ))}
      </div>
    )}
    <FactFind key={shown.id} rec={shown.id} onCols={onCols} onMeet={onMeet} />
  </>);
}

// Loans: the lodgements and splits of one opportunity, full width. Opens from the Loans line on an opportunity
// card; on several opportunities the chips say which one is showing.
function LoansSwitch({ id, recs, loan, stage, colour }: { id: string; recs?: Rec[]; loan?: string; stage: (g: string) => string; colour: (g: string, s: string) => string }) {
  const [pick, setPick] = useState<string | null>(loansFor.id);
  if (!recs) return null;
  const shown = recs.find((r) => r.id === pick) ?? recs.find((r) => r.id === loan) ?? latestFor(recs, id);
  return (<>
    <div className="ln-top">
      <h2>Loans</h2>
      {recs.length > 1 && (
        <div className="ffm-chips ff-opps" role="group" aria-label="Which opportunity's loans">
          {recs.map((r) => (
            <button key={r.id} type="button" className={'ffm-chip' + (r.id === shown?.id ? ' on' : '')} aria-pressed={r.id === shown?.id} onClick={() => setPick(r.id)}>
              <i className="dot" style={{ background: colour(r.grp, r.status) }} />{stage(r.grp)} · {r.status} · {day(r.received_on)}{r.contact_id && r.contact_id !== id ? ` · with ${r.applicant}` : ''}
            </button>
          ))}
        </div>
      )}
      <span className="spacer" />
      <button type="button" className="btn sm" onClick={() => swapTo('contact/' + id)}>Close</button>
    </div>
    {shown ? <Loans key={shown.id} rec={shown.id} /> : <div className="pf-card"><p className="pf-empty">No opportunity yet.</p></div>}
  </>);
}

// Top right of the middle column: their Fact Find and Workshop board (one of each per person).
function WorkTools({ id, open, name = '', recs, label, effi }: { effi: React.ReactNode; id: string; open?: Tool; name?: string; recs?: Rec[]; label: (r: Rec) => string }) {
  // The open one shows pressed; clicking it again closes it. One with something in it is tinted (filled).
  const board = useQuery({ queryKey: ['workshop-filled', id], queryFn: () => api<{ filled: boolean }>(`/api/workshop/${id}/filled`), staleTime: 60_000 });
  const filled: Partial<Record<Tool, boolean>> = { call: recs?.some((r) => r.ff_filled), workshop: board.data?.filled };
  const tool = (k: Tool, icon: React.ReactNode) => (
    <button key={k} className={'btn sm' + (filled[k] ? ' filled' : '') + (open === k ? ' on' : '')} type="button" aria-pressed={open === k} title={filled[k] ? `${TOOL_NAMES[k]}: has info` : undefined}
      {...opens(k + '/' + id, () => swapTo((open === k ? 'contact/' : k + '/') + id))}>{icon}<span className="pf-tl">{TOOL_NAMES[k]}</span></button>
  );
  const svg = (d: React.ReactNode) => <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{d}</svg>;
  return (
    <div className="pf-work">
      {/* The buttons stay together: when the slot's content (a Fact Find's dates) leaves no room, they all go under it. */}
      <span className="pf-work-btns">
      {tool('call', svg(<><path d="M6 3h9l4 4v14H6z" /><path d="M9 12h7M9 16h7M9 8h3" /></>))}
      <QuickliButton recs={recs} label={label} icon={svg(<><rect x="5" y="3" width="14" height="18" rx="2" /><path d="M8 7h8M8.5 12h.01M12 12h.01M15.5 12h.01M8.5 16h.01M12 16h.01M15.5 16h.01" /></>)} />
      {tool('docs', svg(<><path d="M3 3.5h6.5l2 2.5H21v14.5H3z" /><path d="M12 9.5v7M9 13.5l3 3 3-3" /></>))}
      {effi}
      {tool('workshop', svg(<g transform="translate(0 -0.7)"><path d="m7.5 7.5 4.5-4.5 9 9-4.5 4.5z" /><path d="M11.8 11.8 3.6 20a1.4 1.4 0 0 0 2 2l8.2-8.2" /></g>))}
      {tool('scenario', svg(<g transform="translate(0 -1.5)"><path d="M20 11V6a1 1 0 0 0-1-1H4a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1h8" /><path d="m3 6 8.5 6L20 6" /><path d="m17.5 14.5 3 3L16 22h-3v-3z" /></g>))}
      </span>
    </div>
  );
}

// Doc Request, Quickli and Scenario (the initial assessment email, built up as you go): buttons are in place, the tools come later.
function ComingSoon({ what }: { what: string }) {
  return <div className="pf-card pf-soon"><b>{what}</b><p className="pf-empty">Not built yet. This is where it will open.</p></div>;
}
