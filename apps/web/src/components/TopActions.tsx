import { useEffect, useRef, useState } from 'react';
import { go } from '../router';
import { hasDraft } from '../draft';
import { startCreate } from '../create';
import { draftTitle, useNoteDrafts } from '../noteDrafts';

// The buttons at the right of the top row: Add (+) and the account.
export type AddKind = 'lead' | 'contact' | 'company' | 'note';

// vb: a viewBox moved so a lopsided drawing sits dead centre in its button.
const I = ({ children, vb = '0 0 24 24' }: { children: React.ReactNode; vb?: string }) => <svg viewBox={vb} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{children}</svg>;
const ADD: { kind: AddKind | 'task'; label: string; icon: React.ReactNode }[] = [
  { kind: 'lead', label: 'Lead', icon: <I><circle cx="10" cy="8" r="3.5" /><path d="M3.5 20a6.5 6.5 0 0 1 13 0M19 8v6M16 11h6" /></I> },
  { kind: 'contact', label: 'Contact', icon: <I><circle cx="12" cy="8" r="3.5" /><path d="M5 20a7 7 0 0 1 14 0" /></I> },
  { kind: 'company', label: 'Company', icon: <I><path d="M4 20V6l8-3v17M12 9l8 2v9M3 20h18M8 9v.01M8 13v.01M8 17v.01M16 14v.01M16 17v.01" /></I> },
  { kind: 'note', label: 'Note', icon: <I><path d="M4 20h4L19 9l-4-4L4 16z" /><path d="m13.5 6.5 4 4" /></I> },
  { kind: 'task', label: 'Task', icon: <I><path d="m5 12 4.5 4.5L19 7" /></I> },
];

// A button that opens a small menu under it. Arrow keys move, Enter picks, Esc closes.
export function useMenu() {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { setOpen(false); box.current?.querySelector<HTMLElement>('button')?.focus(); }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const items = [...(box.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)') ?? [])];
        if (!items.length) return;
        e.preventDefault();
        const at = items.indexOf(document.activeElement as HTMLElement);
        items[(at + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus();
      }
    };
    addEventListener('mousedown', away); addEventListener('keydown', key);
    return () => { removeEventListener('mousedown', away); removeEventListener('keydown', key); };
  }, [open]);
  return { open, setOpen, box };
}

export function TopActions({ name, email, onAdd, onChat, chatOpen, onSignOut }: { name: string; email: string; onAdd: (k: AddKind) => void; onChat: () => void; chatOpen: boolean; onSignOut: () => void }) {
  const add = useMenu();
  const notes = useNoteDrafts();
  const set = useMenu();
  const me = useMenu();
  const burger = useMenu();   // a phone's menu, in place of the assistant, settings and account (Sam, 18 Dec)
  const [photo, setPhoto] = useState(true);            // falls back to initials if there is no picture
  const initials = name.replace(/\(.*?\)/g, '').split(/\s+/).filter(Boolean).map((w) => w[0]).slice(0, 2).join('').toUpperCase();
  const only = (m: { setOpen: (o: boolean) => void; open: boolean }) => { for (const x of [add, set, me, burger]) if (x !== m) x.setOpen(false); m.setOpen(!m.open); };
  return (
    <div className="topacts">
      <div className="menubox" ref={add.box}>
        <button type="button" className="addbtn" aria-haspopup="menu" aria-expanded={add.open} aria-label="Create new" title="Create new" onClick={() => only(add)}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
        </button>
        {add.open && (
          <div className="menu" role="menu" aria-label="Create new">
            {ADD.map((a) => (
              <button key={a.kind} type="button" role="menuitem" disabled={a.kind === 'task'} title={a.kind === 'task' ? 'Coming later' : undefined} onClick={() => { add.setOpen(false); if (a.kind !== 'task') onAdd(a.kind); }}>
                {a.icon}<b>{a.label}</b>{a.kind !== 'task' && a.kind !== 'note' && hasDraft(a.kind) && <span className="drafttag">Draft</span>}
              </button>
            )).flatMap((b, i) => ADD[i].kind !== 'note' ? [b] : [b, ...notes.map((d) => (
              // Notes started without anyone chosen, kept on this device: each opens again from here.
              <button key={d.id} type="button" role="menuitem" className="menu-sub" title="Open this draft note" onClick={() => { add.setOpen(false); startCreate('note', { draft: d.id }); }}>
                <span className="drafttag">Draft</span><span className="menu-sub-t">{draftTitle(d)}</span>
              </button>
            ))])}
          </div>
        )}
      </div>
      {/* A phone: one menu (☰, top left) holds the assistant, settings and account; the buttons after it are hidden there. */}
      <div className="menubox burgerbox phone-only" ref={burger.box}>
        <button type="button" className="topicon" aria-haspopup="menu" aria-expanded={burger.open} aria-label="Menu" onClick={() => only(burger)}>
          <I><path d="M4 7h16M4 12h16M4 17h16" /></I>
        </button>
        {burger.open && (
          <div className="menu" role="menu" aria-label="Menu">
            <div className="menu-who"><b>{name}</b><span>{email}</span></div>
            <button type="button" role="menuitem" onClick={() => { burger.setOpen(false); onChat(); }}>
              <I vb="0.3 0.45 24 24"><path d="M20 12a7.5 7.5 0 0 1-11 6.6L4.5 20l1.3-4.2A7.5 7.5 0 1 1 20 12Z" /><path d="M9.5 11h5M9.5 14h3" /></I><b>{chatOpen ? 'Close assistant' : 'Assistant'}</b></button>
            <button type="button" role="menuitem" onClick={() => { burger.setOpen(false); go('import'); }}>
              <I><path d="M12 16V4m0 0-4 4m4-4 4 4" /><path d="M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3" /></I><b>Import</b></button>
            <button type="button" role="menuitem" onClick={() => { burger.setOpen(false); go('bin'); }}>
              <I><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" /></I><b>Recently deleted</b></button>
            <button type="button" role="menuitem" onClick={() => { burger.setOpen(false); onSignOut(); }}>
              <I><path d="M10 4H5v16h5M14 8l4 4-4 4M18 12H9" /></I><b>Sign out</b></button>
          </div>
        )}
      </div>
      <button type="button" className="topicon chat-ic" aria-pressed={chatOpen} aria-label="Assistant" title="Assistant" onClick={onChat}>
        <I vb="0.3 0.45 24 24"><path d="M20 12a7.5 7.5 0 0 1-11 6.6L4.5 20l1.3-4.2A7.5 7.5 0 1 1 20 12Z" /><path d="M9.5 11h5M9.5 14h3" /></I>
      </button>
      <div className="menubox" ref={set.box}>
        <button type="button" className="topicon" aria-haspopup="menu" aria-expanded={set.open} aria-label="Settings" title="Settings" onClick={() => only(set)}>
          <I><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" /><circle cx="12" cy="12" r="3" /></I>
        </button>
        {set.open && (
          <div className="menu" role="menu" aria-label="Settings">
            <div className="menu-h label">Settings</div>
            <button type="button" role="menuitem" onClick={() => { set.setOpen(false); go('bin'); }}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" /></svg>Recently deleted</button>
            <p className="menu-note">Statuses, team and the rest will live here.</p>
          </div>
        )}
      </div>
      <span className="topsep" aria-hidden="true" />
      <div className="menubox" ref={me.box}>
        <button type="button" className="mebtn" aria-haspopup="menu" aria-expanded={me.open} aria-label={`Account: ${name}`} onClick={() => only(me)}>
          <span className="face">{photo ? <img src="/avatar.jpg" alt="" onError={() => setPhoto(false)} /> : <span className="ink">{initials}</span>}</span>
          <span className="who">{name}</span>
        </button>
        {me.open && (
          <div className="menu" role="menu" aria-label="Account">
            <div className="menu-who"><b>{name}</b><span>{email}</span></div>
            <button type="button" role="menuitem" onClick={onSignOut}>
              <I><path d="M10 4H5v16h5M14 8l4 4-4 4M18 12H9" /></I><b>Sign out</b>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
