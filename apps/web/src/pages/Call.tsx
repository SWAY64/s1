import { useCallback, useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, type ContactDetail, type Rec, type RecDetail, type Relationship, type SearchHit } from '../api';
import { Editable, EditableSelect } from '../components/Editable';
import { PersonPicker, useDebounced, type Picked } from '../components/PersonPicker';
import { cleanHtml, indentItem, outdentItem, pasteRich, tidyLists, template, toPlainText } from '../notes';
import { openContact } from '../sheet';
import { go, opens, useTitle } from '../router';
import { toast } from '../toast';

// Fact Find (was Initial Call): Sam's call template as one document. The top part (who they
// are, who referred them, co-applicants) is wired to Contacts and the
// Pipeline. Everything below is the notes: rich text, saved as you type,
// encrypted before it reaches the database.
const BUCKETS = ['Fast-Track', 'Pre-Approval', 'Early Stages'];
const money = (v: number) => '$' + Math.round(v).toLocaleString('en-AU');
const clock = (d: Date) => d.toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit' }).replace(' ', '').toLowerCase();
type Status = { state: 'loading' | 'idle' | 'saving' | 'saved' | 'error' | 'conflict'; at?: Date };
type Notes = { html: string; rev: number };

const I = ({ d }: { d: string }) => <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>;
const TOOLS: ([string, string, React.ReactNode] | null)[] = [
  ['bold', 'Bold (⌘B)', <b>B</b>],
  ['italic', 'Italic (⌘I)', <i style={{ fontFamily: 'Georgia, serif' }}>I</i>],
  ['underline', 'Underline (⌘U)', <u>U</u>],
  ['hilite', 'Highlight (⌘⇧H)', <span className="hl">A</span>],
  null,
  ['insertUnorderedList', 'Bullets (or type - then space)', <I d="M9 7h11M9 12h11M9 17h11M5 7h.01M5 12h.01M5 17h.01" />],
  ['insertOrderedList', 'Numbered list', <I d="M4 6h1v4M4 10h2M4 14h2l-2 3h2M9 7h11M9 12h11M9 17h11" />],
  ['outdent', 'Move left (⇧Tab)', <I d="M9 7h11M9 12h11M9 17h11M6 9l-3 3 3 3" />],
  ['indent', 'Move right (Tab)', <I d="M9 7h11M9 12h11M9 17h11M3 9l3 3-3 3" />],
  null,
  ['removeFormat', 'Clear formatting', <I d="M6 4h12M12 4l-4 16M4 20 20 4" />],
];
const HILITE = /255,\s*242,\s*122|fff27a/i;

// id: the person. The Fact Find is theirs, carried across every loan; the lead
// details at the top (purpose, bucket, referrer) are from their latest opportunity.
// The formatting bar (bold, lists, highlight…) is hidden for now; the keyboard
// shortcuts (⌘B, ⌘I, ⌘U, ⌘⇧H, Tab, ⌘⇧8 bullets, ⌘⇧7 numbers) still work. Set to true to bring it back.
const SHOW_TOOLBAR = false;

// embedded: shown in the middle column of their contact page, with a close button instead of Back.
export function CallPage({ id, embedded }: { id: string; embedded?: boolean }) {
  const qc = useQueryClient();
  const cid = id;
  const contact = useQuery({ queryKey: ['contact', cid], queryFn: () => api<ContactDetail>(`/api/contacts/${cid}`), retry: false });
  const own = useQuery({ queryKey: ['pipeline', { contact: cid }], queryFn: () => api<Rec[]>(`/api/pipeline?contact=${cid}`) });
  const latest = latestFor(own.data, cid);
  const rec = useQuery({ queryKey: ['record', latest?.id], queryFn: () => api<RecDetail>(`/api/pipeline/${latest!.id}`), enabled: !!latest, retry: false });
  const recId = latest?.id, rid = rec.data?.referrer_contact_id;
  const name = contact.data ? `${contact.data.first_name} ${contact.data.last_name}`.trim() : '';
  useTitle(!embedded && name ? `${name} · FF` : null);
  // An old address (#/call/<opportunity>) goes to that person's Fact Find.
  useEffect(() => {
    if (!contact.isError) return;
    api<RecDetail>(`/api/pipeline/${id}`).then((r) => go('call/' + r.contact_id)).catch(() => {});
  }, [contact.isError, id]);
  const referrer = useQuery({ queryKey: ['contact', rid], queryFn: () => api<ContactDetail>(`/api/contacts/${rid}`), enabled: !!rid });
  const rels = useQuery({ queryKey: ['rels', cid], queryFn: () => api<Relationship[]>(`/api/contacts/${cid}/relationships`), enabled: !!cid });

  const editor = useRef<HTMLDivElement>(null);
  const st = useRef({ rev: 0, dirty: false, saving: false, loaded: false, html: '', timer: 0 as ReturnType<typeof setTimeout> | 0 });
  const [status, setStatus] = useState<Status>({ state: 'loading' });
  const [outline, setOutline] = useState<string[]>([]);
  const [active, setActive] = useState<Record<string, boolean>>({});
  const [adding, setAdding] = useState(false);
  const url = `/api/contacts/${cid}/fact-find`;

  const readOutline = () => setOutline([...(editor.current?.querySelectorAll('h2, h3, h4') ?? [])].map((h) => (h.textContent ?? '').split(/[–:]/)[0].trim()).filter(Boolean));
  const show = (n: Notes) => {
    st.current.rev = n.rev; st.current.dirty = false; st.current.loaded = true;
    if (editor.current) { editor.current.innerHTML = cleanHtml(n.html) || template(new Date()); tidyLists(editor.current); st.current.html = editor.current.innerHTML; }
    setStatus({ state: n.rev ? 'saved' : 'idle' });
    readOutline();
  };

  const save = useCallback(async (force = false) => {
    const s = st.current;
    if (!s.loaded || s.saving) return;
    s.saving = true; s.dirty = false;
    setStatus({ state: 'saving' });
    try {
      const r = await api<{ rev: number }>(url, { method: 'PUT', json: { html: cleanHtml(s.html), ...(force ? {} : { rev: s.rev }) } });
      s.rev = r.rev;
      setStatus({ state: 'saved', at: new Date() });
    } catch (e) {
      s.dirty = true;
      if (e instanceof ApiError && e.status === 409) { s.saving = false; setStatus({ state: 'conflict' }); return; }
      setStatus({ state: 'error' });
      s.timer = setTimeout(() => void save(), 5000);   // keep trying: nothing typed is lost while the page is open
      s.saving = false;
      return;
    }
    s.saving = false;
    if (s.dirty) void save();                            // typed more while saving
  }, [url]);

  const changed = () => {
    const s = st.current;
    if (!s.loaded || !editor.current) return;
    s.html = editor.current.innerHTML; s.dirty = true;
    clearTimeout(s.timer as number);
    if (status.state !== 'conflict') s.timer = setTimeout(() => void save(), 900);
  };

  // Load once. Leaving the page (or closing the tab) sends anything not yet saved.
  useEffect(() => {
    let gone = false;
    api<Notes>(url).then((n) => { if (!gone) show(n); }).catch(() => { if (!gone) setStatus({ state: 'error' }); });
    const s = st.current;
    const flush = () => {
      if (!s.dirty || !s.loaded) return;
      s.dirty = false; clearTimeout(s.timer as number);
      void fetch(url, { method: 'PUT', keepalive: true, credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ html: cleanHtml(s.html), rev: s.rev }) });
    };
    // Coming back to this tab: pick up anything saved from another device.
    const focus = () => { if (s.loaded && !s.dirty && !s.saving) api<Notes>(url).then((n) => { if (!gone && !s.dirty && n.rev !== s.rev) show(n); }).catch(() => {}); };
    const hidden = () => { if (document.visibilityState === 'hidden') flush(); };
    addEventListener('pagehide', flush); addEventListener('focus', focus); document.addEventListener('visibilitychange', hidden);
    return () => { gone = true; flush(); removeEventListener('pagehide', flush); removeEventListener('focus', focus); document.removeEventListener('visibilitychange', hidden); };
  }, [url]); // eslint-disable-line react-hooks/exhaustive-deps

  const sync = () => {
    const on: Record<string, boolean> = {};
    for (const t of TOOLS) {
      if (!t) continue;
      try { on[t[0]] = t[0] === 'hilite' ? HILITE.test(String(document.queryCommandValue('hiliteColor') || document.queryCommandValue('backColor'))) : ['bold', 'italic', 'underline', 'insertUnorderedList', 'insertOrderedList'].includes(t[0]) && document.queryCommandState(t[0]); } catch { /* not supported: leave off */ }
    }
    setActive(on);
  };
  const cmd = (c: string) => {
    editor.current?.focus();
    document.execCommand('styleWithCSS', false, c === 'hilite' ? 'true' : 'false');
    if (c === 'hilite') {
      const on = HILITE.test(String(document.queryCommandValue('hiliteColor') || document.queryCommandValue('backColor')));
      document.execCommand('hiliteColor', false, on ? 'transparent' : '#FFF27A');
    } else document.execCommand(c, false);
    changed(); sync();
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    const mod = e.metaKey || e.ctrlKey;
    if (e.key === 'Tab') { e.preventDefault(); const box = e.currentTarget as HTMLElement; if (e.shiftKey ? outdentItem(box) : indentItem(box)) changed(); else cmd(e.shiftKey ? 'outdent' : 'indent'); }
    else if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'h') { e.preventDefault(); cmd('hilite'); }
    // Lists: "- " at the start of a line makes a bullet ("1. " stays as typed). ⌘⇧8 bullets and
    // ⌘⇧7 numbers too, pressed again to turn off.
    else if (mod && e.shiftKey && (e.code === 'Digit8' || e.code === 'Digit7')) { e.preventDefault(); cmd(e.code === 'Digit8' ? 'insertUnorderedList' : 'insertOrderedList'); }
    else if (e.key === ' ' && !mod) {
      const sel = getSelection(), n = sel?.anchorNode;
      const before = n && n.nodeType === Node.TEXT_NODE ? (n.textContent ?? '').slice(0, sel!.anchorOffset) : '';
      if ((before === '-' || before === '*') && !n!.parentElement?.closest('li')) {
        e.preventDefault();
        // Take the dash out with the editor's own delete (keeps the cursor on this line), then make it a bullet.
        document.execCommand('delete');
        cmd('insertUnorderedList');
      }
    }
    // Backspace at the start of a line steps it back one level: an indent comes out, a
    // bullet inside a bullet moves out, and a top-level bullet becomes a normal line.
    else if (e.key === 'Backspace' && !mod) {
      const sel = getSelection();
      const at = sel?.isCollapsed ? (sel.anchorNode?.nodeType === Node.ELEMENT_NODE ? sel.anchorNode as Element : sel.anchorNode?.parentElement) : null;
      const box = (e.currentTarget as HTMLElement);
      const line = at?.closest('li, blockquote, div, p');
      if (sel && line && box.contains(line) && line !== box) {
        const r = document.createRange(); r.selectNodeContents(line); r.setEnd(sel.anchorNode!, sel.anchorOffset);
        if (!r.toString().length) {
          const li = at!.closest('li');
          // A bullet inside a bullet: its list sits in another list (or in another bullet).
          const outer = li?.parentElement?.parentElement;
          const nested = !!li && !!outer && box.contains(outer) && outer !== box && (/^(UL|OL)$/.test(outer.tagName) || !!outer.closest('li'));
          const indented = !li && at!.closest('blockquote') && box.contains(at!.closest('blockquote'));
          if (li && !nested) { e.preventDefault(); cmd(li.parentElement?.tagName === 'OL' ? 'insertOrderedList' : 'insertUnorderedList'); }
          else if (nested) { e.preventDefault(); outdentItem(box); changed(); }
          else if (indented) { e.preventDefault(); cmd('outdent'); }
        }
      }
    }
  };
  const onPaste = (e: React.ClipboardEvent) => { pasteRich(e); changed(); };

  if (contact.isLoading) return null;
  if (contact.error || !contact.data) return <div className="empty">That person isn’t here. <button className="linkbtn dark" onClick={() => go('contacts')}>Back to Contacts</button></div>;
  const r = rec.data, c = contact.data;

  const patchRec = async (fields: Record<string, unknown>, local: Partial<RecDetail>) => {
    if (!recId) return;
    qc.setQueryData<RecDetail>(['record', recId], (old) => (old ? { ...old, ...local } : old));
    try { await api(`/api/pipeline/${recId}`, { method: 'PATCH', json: fields }); } catch { toast('Couldn’t save that. Check your connection and try again.'); }
    for (const k of [['record', recId], ['pipeline'], ['rels', cid]]) qc.invalidateQueries({ queryKey: k });
  };
  const patchContact = async (fields: Record<string, unknown>) => {
    try { await api(`/api/contacts/${cid}`, { method: 'PATCH', json: fields }); } catch { toast('Couldn’t save that. Check the email address, then try again.'); }
    for (const k of [['contact', cid], ['contacts'], ['search']]) qc.invalidateQueries({ queryKey: k });
  };
  const applicants = (rels.data ?? []).filter((x) => x.label.startsWith('Co-applicant'));
  const unlink = async (x: Relationship) => {
    await api(`/api/contacts/${cid}/relationships/${x.id}`, { method: 'DELETE' }).catch(() => toast('Couldn’t remove that. Try again.'));
    qc.invalidateQueries({ queryKey: ['rels', cid] });
    toast(`${x.name} is no longer a co-applicant`, async () => { await api(`/api/contacts/${cid}/relationships`, { method: 'POST', json: { label: x.label, toId: x.contact_id } }); qc.invalidateQueries({ queryKey: ['rels', cid] }); });
  };

  const terms = referrer.data?.referral_terms;
  const est = r?.value && terms?.fee_type === 'pct' && terms.rate_pct ? Number(r.value) * Number(terms.rate_pct) / 100 : terms?.fee_type === 'flat' && terms.amount ? Number(terms.amount) : null;
  const termsText = !terms ? 'No fee terms saved for them yet' : terms.fee_type === 'pct' ? `${Number(terms.rate_pct)}% of the loan` : terms.fee_type === 'flat' ? `${money(Number(terms.amount))} flat` : terms.fee_type === 'none' ? 'No fee' : 'Terms to be confirmed';

  const copy = async () => {
    const head = [
      [name, r?.purpose, r?.bucket].filter(Boolean).join(' – '),
      `- Mobile: ${c?.mobile ?? ''}`, `- Email: ${c?.email ?? ''}`, '',
      'Referred by:', `- ${r?.referrer ? [r.referrer, referrer.data?.business].filter(Boolean).join(', ') : ''}`, '',
      'Additional Applicants', ...(applicants.length ? applicants.map((a) => `- ${a.name}${a.label.includes('(') ? ' ' + a.label.slice(a.label.indexOf('(')) : ''}`) : ['- ']),
    ].join('\n');
    const text = `${head}\n\n${editor.current ? toPlainText(editor.current) : ''}\n`;
    try { await navigator.clipboard.writeText(text); toast('Copied as clean text, ready to paste into EFFI'); }
    catch { toast('Copying is blocked in this browser. Select the notes and copy them instead.'); }
  };
  const loadTheirs = () => { setStatus({ state: 'loading' }); api<Notes>(url).then(show).catch(() => setStatus({ state: 'error' })); };

  // How saving is going: shown in the bar above the notes (or inside them when on the contact page).
  const saved = (
    <span className={'saved ' + (status.state === 'error' || status.state === 'conflict' ? 'error' : status.state)} role="status" aria-live="polite">
      {status.state === 'loading' ? 'Opening…' : status.state === 'idle' ? 'Saves as you type' : <><i />{
        status.state === 'saving' ? 'Saving…' : status.state === 'error' ? 'Not saved yet. Trying again…' : status.state === 'conflict' ? 'Not saved' : `Saved${status.at ? ' ' + clock(status.at) : ''}${embedded ? '' : ' · on all your devices'}`}</>}
    </span>
  );

  return (
    <div className={'call' + (embedded ? ' embedded' : '')}>
      {!embedded && (
      <div className="callbar">
        <button type="button" className="back" onClick={() => go('contact/' + cid)}>← {name}</button>
        <span className="callmeta">Fact Find</span>
        <span className="spacer" />
        {saved}
        <button type="button" className="btn sm" onClick={() => void copy()}>
          <I d="M9 9h10v11H9zM5 15V4h10" />Copy for EFFI
        </button>
      </div>
      )}

      {status.state === 'conflict' && (
        <div className="imp-problem conflict" role="alert">
          These notes were changed on another device since you opened them.
          <button type="button" className="btn sm" onClick={loadTheirs}>Show that version</button>
          <button type="button" className="btn sm" onClick={() => void save(true)}>Keep what’s here</button>
        </div>
      )}

      <div className="doc-wrap">
        <article className="doc">
          {embedded && (
            <div className="doc-bar">
              {saved}
              <button type="button" className="btn sm" onClick={() => void copy()}><I d="M9 9h10v11H9zM5 15V4h10" />Copy for EFFI</button>
            </div>
          )}
          <div className="doc-title">
            <b>{name}</b>{r && <> –
            <Editable className="pillish" label="Purpose" placeholder="Purpose" value={r.purpose} onSave={(v) => patchRec({ purpose: v }, { purpose: v || null })} /> –
            <EditableSelect label="Bucket" value={r.bucket} options={BUCKETS} placeholder="Bucket" onSave={(v) => patchRec({ bucket: v }, { bucket: v })} /></>}
          </div>
          <ul>
            <li><b>Mobile</b>: <Editable className="num" kind="tel" label="Mobile" value={c?.mobile ?? null} onSave={(v) => patchContact({ mobile: v })} /></li>
            <li><b>Email</b>: <Editable kind="email" label="Email" value={c?.email ?? null} onSave={(v) => patchContact({ email: v })} /></li>
          </ul>

          {r && (<>
          <h4>Referred by:</h4>
          <div className="doc-ref">
            <PersonPicker newBadge="Referrer" placeholder="Type who referred them"
              value={r.referrer_contact_id && r.referrer ? { id: r.referrer_contact_id, name: [r.referrer, referrer.data?.business].filter(Boolean).join(', ') } : null}
              onPick={(p) => patchRec({ referrerId: p.id }, { referrer_contact_id: p.id, referrer: p.name })}
              onClear={() => patchRec({ referrerId: null }, { referrer_contact_id: null, referrer: null })} />
            {r.referrer_contact_id && <button type="button" className="linkbtn dark" {...opens('contact/' + r.referrer_contact_id, () => openContact(r.referrer_contact_id!))}>Open</button>}
          </div>
          {r.referrer_contact_id && (
            <div className={'feebox' + (r.referral_fee_payable ? '' : ' off')}>
              <label><input type="checkbox" checked={r.referral_fee_payable} onChange={(e) => patchRec({ referralFeePayable: e.target.checked }, { referral_fee_payable: e.target.checked })} /> Referral fee payable</label>
              {r.referral_fee_payable && <span>{termsText}{est != null && <> · <b className="num">{money(est)}</b>{terms?.fee_type === 'pct' ? ` on ${money(Number(r.value))}` : ''}</>}</span>}
            </div>
          )}

          </>)}

          <h4>Additional Applicants</h4>
          <ul className="applicants">
            {applicants.map((a) => (
              <li key={a.id}>
                <button type="button" className="linkbtn dark" {...opens('contact/' + a.contact_id, () => openContact(a.contact_id))}>{a.name}</button>
                {a.label.includes('(') && <span className="muted"> {a.label.slice(a.label.indexOf('('))}</span>}
                <button type="button" className="x" aria-label={`Remove ${a.name} as a co-applicant`} onClick={() => void unlink(a)}>×</button>
              </li>
            ))}
            {!applicants.length && !adding && <li className="muted">None yet.</li>}
          </ul>
          {adding
            ? <AddApplicant contactId={cid!} onDone={() => { setAdding(false); qc.invalidateQueries({ queryKey: ['rels', cid] }); qc.invalidateQueries({ queryKey: ['contacts'] }); }} />
            : <button type="button" className="btn sm ghost" onClick={() => setAdding(true)}>+ Add applicant</button>}

          {SHOW_TOOLBAR && <div className="rtbar" role="toolbar" aria-label="Formatting" onMouseDown={(e) => e.preventDefault()}>
            {TOOLS.map((t, i) => t ? <button key={t[0]} type="button" aria-label={t[1]} title={t[1]} aria-pressed={!!active[t[0]]} onClick={() => cmd(t[0])}>{t[2]}</button> : <span key={i} className="sep" />)}
          </div>}
          <div ref={editor} className="rt" contentEditable={status.state !== 'loading'} suppressContentEditableWarning role="textbox" aria-multiline="true" aria-label="Fact Find notes" spellCheck
            onInput={() => { changed(); readOutline(); }} onKeyDown={onKeyDown} onKeyUp={sync} onMouseUp={sync} onPaste={onPaste} />
        </article>

        <nav className="outline" aria-label="Sections">
          <div className="label">Sections</div>
          <ul>{outline.map((h, i) => <li key={i}><button type="button" onClick={() => editor.current?.querySelectorAll('h2, h3, h4')[i]?.scrollIntoView({ behavior: 'smooth', block: 'start' })}>{h}</button></li>)}</ul>
          <p className="enc">The notes are encrypted before they’re stored. Opening them is logged.</p>
        </nav>
      </div>
    </div>
  );
}

// A co-applicant becomes their own contact, linked to the client. If they are
// already in S1, pick them instead of adding them twice.
function AddApplicant({ contactId, onDone }: { contactId: string; onDone: () => void }) {
  const [f, setF] = useState({ firstName: '', lastName: '', relation: '', mobile: '', email: '' });
  const [existing, setExisting] = useState<Picked | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });
  const nameQ = useDebounced(`${f.firstName} ${f.lastName}`.trim());
  const same = useQuery({ queryKey: ['search', nameQ, ''], queryFn: () => api<SearchHit[]>(`/api/search?q=${encodeURIComponent(nameQ)}`), enabled: !existing && nameQ.length >= 3, staleTime: 10_000 });
  const others = (same.data ?? []).filter((p) => p.id !== contactId).slice(0, 3);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (!existing && !f.firstName.trim()) return setError('Add a first name.');
    setBusy(true); setError('');
    const label = f.relation.trim() ? `Co-applicant (${f.relation.trim().slice(0, 40)})` : 'Co-applicant';
    try {
      await api(`/api/contacts/${contactId}/relationships`, { method: 'POST', json: existing ? { label, toId: existing.id } : { label, firstName: f.firstName, lastName: f.lastName, mobile: f.mobile, email: f.email.trim() } });
      onDone();
    } catch (err) {
      setError(err instanceof ApiError && err.status === 400 ? 'Check the email address: it doesn’t look right.' : 'Couldn’t add them. Try again.');
      setBusy(false);
    }
  };
  return (
    <form className="addapp" onSubmit={submit}>
      {existing ? <p className="picked"><b>{existing.name}</b> is already in S1 and will be linked. <button type="button" className="linkbtn dark" onClick={() => setExisting(null)}>Someone else</button></p> : (
        <>
          <div className="two">
            <label className="field"><span>First name</span><input autoFocus value={f.firstName} onChange={set('firstName')} maxLength={80} autoComplete="off" /></label>
            <label className="field"><span>Last name</span><input value={f.lastName} onChange={set('lastName')} maxLength={80} autoComplete="off" /></label>
          </div>
          {!!others.length && (
            <div className="already"><span className="label">Already in S1?</span>
              {others.map((p) => <button key={p.id} type="button" onClick={() => setExisting({ id: p.id, name: p.name })}><b>{p.name}</b><span>{[...p.badges, p.business].filter(Boolean).join(' · ')}</span><em>Use</em></button>)}
            </div>
          )}
          <div className="two">
            <label className="field"><span>Mobile</span><input type="tel" value={f.mobile} onChange={set('mobile')} maxLength={30} autoComplete="off" /></label>
            <label className="field"><span>Email</span><input inputMode="email" value={f.email} onChange={set('email')} maxLength={200} autoComplete="off" /></label>
          </div>
        </>
      )}
      <div className="two">
        <label className="field"><span>Relationship (optional)</span><input value={f.relation} onChange={set('relation')} maxLength={40} placeholder="wife, brother, business partner" autoComplete="off" /></label>
        <div className="addapp-f">
          <button type="button" className="btn sm" onClick={onDone}>Cancel</button>
          <button type="submit" className="btn sm primary" disabled={busy}>{busy ? 'Adding…' : 'Add applicant'}</button>
        </div>
      </div>
      {error && <p className="imp-problem" role="alert" style={{ margin: 0 }}>{error}</p>}
    </form>
  );
}

// Their latest opportunity: one of their own first, then one they're co-applying on.
export const latestFor = (recs: Rec[] | undefined, id: string) =>
  [...(recs ?? [])].sort((x, y) => Number(y.contact_id === id) - Number(x.contact_id === id) || +new Date(y.received_on) - +new Date(x.received_on))[0];
