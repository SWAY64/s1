import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api, type Rec } from '../api';
import { ConfirmX } from './ConfirmX';
import { toast } from '../toast';

// Quickli on the tools row: links to the scenarios worked up in Quickli, saved on the opportunity (so every applicant
// sees them). No link: the button asks for one. One link (the usual case): the button opens it, the ▾ manages.
// Several: the button shows how many and opens a short list.
export type QLink = { name: string; url: string };
const QUICKLI_HOST = /(^|\.)quickli\.(com\.au|com)$/i;   // same rule as the API
const okUrl = (v: string) => {
  try { const u = new URL(v.trim()); return u.protocol === 'https:' && QUICKLI_HOST.test(u.hostname) && !u.username && !u.password; } catch { return false; }
};
const openLink = (url: string) => window.open(url, '_blank', 'noopener,noreferrer');

export function QuickliButton({ recs, label, icon }: { recs?: Rec[]; label: (r: Rec) => string; icon: React.ReactNode }) {
  const qc = useQueryClient();
  const [menu, setMenu] = useState(false);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);   // `${recId}:${index}`
  const box = useRef<HTMLSpanElement>(null);
  const opps = [...(recs ?? [])].sort((a, b) => b.received_on.localeCompare(a.received_on));
  const all = opps.flatMap((r) => (r.quickli ?? []).map((l, i) => ({ r, l, i })));
  const n = all.length;

  useEffect(() => {
    if (!menu) return;
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node) && !(e.target as Element).closest?.('.toast')) close(); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    document.addEventListener('mousedown', away); document.addEventListener('keydown', key);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', key); };
  }, [menu]);
  const close = () => { setMenu(false); setAdding(false); setEditing(null); };

  const save = async (r: Rec, links: QLink[], done?: string, undo?: QLink[]) => {
    try {
      await api(`/api/pipeline/${r.id}/quickli`, { method: 'PUT', json: { links } });
      await qc.invalidateQueries({ queryKey: ['pipeline'] });
      if (done) toast(done, undo ? () => void save(r, undo) : undefined);
      return true;
    } catch { toast("Couldn't save the Quickli link"); return false; }
  };

  const main = () => {
    if (n === 1) return openLink(all[0].l.url);
    setMenu(!menu); setAdding(n === 0 && opps.length > 0);
  };
  const many = opps.length > 1;   // name each opportunity's links only when the contact has more than one

  return (
    <span className="ql" ref={box}>
      <button type="button" className={'btn sm' + (n ? ' filled' : '') + (n === 1 ? ' ql-split' : '') + (menu ? ' on' : '')} onClick={main} aria-expanded={n === 1 ? undefined : menu}
        title={n === 1 ? `Open ${all[0].l.name} in Quickli` : undefined}>
        {icon}<span className="pf-tl">Quickli{n > 1 ? ` · ${n}` : ''}</span>
      </button>
      {n === 1 && (
        <button type="button" className={'btn sm filled ql-caret' + (menu ? ' on' : '')} aria-label="Quickli links" aria-expanded={menu} onClick={() => { setMenu(!menu); setAdding(false); }}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m7 9.5 5 5 5-5" /></svg>
        </button>
      )}
      {menu && (
        <div className="menu ql-menu" role="dialog" aria-label="Quickli links">
          {!opps.length && <p className="menu-note">Quickli links are saved on an opportunity. Add a Lead first.</p>}
          {opps.map((r) => {
            const links = r.quickli ?? [];
            if (!links.length) return null;
            return (
              <div key={r.id} className="ql-group">
                {many && <div className="ql-h">{label(r)}</div>}
                {links.map((l, i) => editing === `${r.id}:${i}` ? (
                  <LinkForm key={i} start={l} onCancel={() => setEditing(null)}
                    onSave={async (v) => { if (await save(r, links.map((x, j) => (j === i ? v : x)))) setEditing(null); }} />
                ) : (
                  <div key={i} className="ql-row">
                    <a href={l.url} target="_blank" rel="noopener noreferrer" onClick={close}>
                      <b>{l.name}</b><span>{shortUrl(l.url)}</span>
                    </a>
                    <button type="button" className="pf-copy" aria-label={`Edit ${l.name}`} title="Edit" onClick={() => { setEditing(`${r.id}:${i}`); setAdding(false); }}>
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16z" /><path d="m13.5 6.5 4 4" /></svg>
                    </button>
                    <ConfirmX label={`Remove ${l.name}`} confirm="Remove" onConfirm={() => void save(r, links.filter((_, j) => j !== i), `Removed ${l.name}`, links)} />
                  </div>
                ))}
              </div>
            );
          })}
          {opps.length > 0 && (adding ? (
            <LinkForm opps={opps} label={label} onCancel={n ? () => setAdding(false) : close}
              nameFor={(r) => `Scenario ${(r.quickli ?? []).length + 1}`}
              prefill={(r) => ((r.quickli ?? []).length ? '' : (r.purpose ?? '').trim().slice(0, 40))}
              onSave={async (v, r) => { const links = r!.quickli ?? []; if (await save(r!, [v, ...links], `Added ${v.name}`, links)) { setAdding(false); if (!n) close(); } }} />
          ) : (
            <button type="button" className="ql-add" onClick={() => { setAdding(true); setEditing(null); }}>+ Add link</button>
          ))}
        </div>
      )}
    </span>
  );
}

// "scenario/KpuFhRS3…": the part after the address, cut short to save space (the edit form shows it all).
const shortUrl = (url: string) => {
  try { const p = new URL(url).pathname.replace(/^\/|\/$/g, ''); return p.length > 18 ? p.slice(0, 17) + '…' : p || new URL(url).hostname; } catch { return url; }
};

// Add or edit one link: Address first (it's what gets pasted), then Name, and which opportunity when there's a choice.
// prefill: the Name it starts with. An opportunity's first link is named after its Fact Find Objective ("OO Buy"),
// which can be changed (Sam, 15 Dec 2026); picking another opportunity swaps it, unless you've typed your own.
function LinkForm({ start, opps, label, nameFor, prefill, onSave, onCancel }: {
  start?: QLink; opps?: Rec[]; label?: (r: Rec) => string; nameFor?: (r: Rec) => string; prefill?: (r: Rec) => string;
  onSave: (v: QLink, r?: Rec) => void; onCancel: () => void;
}) {
  const [url, setUrl] = useState(start?.url ?? '');
  const first = opps?.[0];
  const [name, setName] = useState(start?.name ?? (first && prefill ? prefill(first) : ''));
  const [typed, setTyped] = useState(false);
  const [rid, setRid] = useState(first?.id ?? '');
  const [bad, setBad] = useState(false);
  const rec = opps?.find((r) => r.id === rid);
  const fallback = rec && nameFor ? nameFor(rec) : start?.name ?? 'Scenario';
  const submit = () => {
    if (!okUrl(url)) return setBad(true);
    onSave({ name: name.trim() || fallback, url: url.trim() }, rec);
  };
  return (
    <form className="ql-form" onSubmit={(e) => { e.preventDefault(); submit(); }} onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onCancel(); } }}>
      <label className="field"><span>Quickli Link</span>
        <input autoFocus value={url} onChange={(e) => { setUrl(e.target.value); setBad(false); }} placeholder="https://app.quickli.com.au/…" inputMode="url" aria-invalid={bad} />
      </label>
      {bad && <small className="ql-bad">Only https links to Quickli.</small>}
      <label className="field"><span>Name</span>
        <input value={name} onChange={(e) => { setName(e.target.value); setTyped(true); }} placeholder={fallback} maxLength={40} />
      </label>
      {opps && opps.length > 1 && label && (
        <label className="field"><span>Opportunity</span>
          <select value={rid} onChange={(e) => { setRid(e.target.value); const r = opps.find((x) => x.id === e.target.value); if (!typed && r && prefill) setName(prefill(r)); }}>{opps.map((r) => <option key={r.id} value={r.id}>{label(r)}</option>)}</select>
        </label>
      )}
      <div className="ql-actions">
        <button type="button" className="btn sm" onClick={onCancel}>Cancel</button>
        <button type="submit" className="btn sm primary" disabled={!url.trim()}>Save</button>
      </div>
    </form>
  );
}
