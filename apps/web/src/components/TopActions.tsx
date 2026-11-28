import { useEffect, useRef, useState } from 'react';

// The buttons at the right of the top row: Add (+) and the account.
export type AddKind = 'lead' | 'contact' | 'company' | 'note';

const I = ({ children }: { children: React.ReactNode }) => <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{children}</svg>;
const ADD: { kind: AddKind | 'task'; label: string; hint: string; icon: React.ReactNode }[] = [
  { kind: 'lead', label: 'Lead', hint: 'A new enquiry', icon: <I><circle cx="10" cy="8" r="3.5" /><path d="M3.5 20a6.5 6.5 0 0 1 13 0M19 8v6M16 11h6" /></I> },
  { kind: 'note', label: 'Call / Note', hint: 'On a client', icon: <I><path d="M5 4h10l4 4v12H5z" /><path d="M9 12h6M9 16h4" /></I> },
  { kind: 'contact', label: 'Contact', hint: 'A person', icon: <I><circle cx="12" cy="8" r="3.5" /><path d="M5 20a7 7 0 0 1 14 0" /></I> },
  { kind: 'company', label: 'Company', hint: 'A business', icon: <I><path d="M4 20V6l8-3v17M12 9l8 2v9M3 20h18M8 9v.01M8 13v.01M8 17v.01M16 14v.01M16 17v.01" /></I> },
  { kind: 'task', label: 'Task', hint: 'Coming later', icon: <I><path d="m5 12 4.5 4.5L19 7" /></I> },
];

// A button that opens a small menu under it. Arrow keys move, Enter picks, Esc closes.
function useMenu() {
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

export function TopActions({ name, email, onAdd, onSignOut }: { name: string; email: string; onAdd: (k: AddKind) => void; onSignOut: () => void }) {
  const add = useMenu();
  const me = useMenu();
  const initials = name.replace(/\(.*?\)/g, '').split(/\s+/).filter(Boolean).map((w) => w[0]).slice(0, 2).join('').toUpperCase();
  return (
    <div className="topacts">
      <div className="menubox" ref={add.box}>
        <button type="button" className="addbtn" aria-haspopup="menu" aria-expanded={add.open} aria-label="Add" title="Add" onClick={() => { me.setOpen(false); add.setOpen(!add.open); }}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
        </button>
        {add.open && (
          <div className="menu" role="menu" aria-label="Add">
            <div className="menu-h label">Add</div>
            {ADD.map((a) => (
              <button key={a.kind} type="button" role="menuitem" disabled={a.kind === 'task'} onClick={() => { add.setOpen(false); if (a.kind !== 'task') onAdd(a.kind); }}>
                {a.icon}<b>{a.label}</b><span>{a.hint}</span>
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="menubox" ref={me.box}>
        <button type="button" className="mebtn" aria-haspopup="menu" aria-expanded={me.open} aria-label={`Account: ${name}`} title={name} onClick={() => { add.setOpen(false); me.setOpen(!me.open); }}>
          <span className="ink">{initials}</span>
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
