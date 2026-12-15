import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { spaceMobile } from '../phone';
import { leftWindow } from '../focus';

// Edit-in-place field. Click (or Enter) to edit; it saves when you press
// Enter or click away, and Esc cancels. There are no Save buttons in S1.
type Props = {
  value: string | null;
  onSave: (next: string) => void | Promise<void>;
  label: string;                     // for screen readers
  placeholder?: string;
  kind?: 'text' | 'tel' | 'email' | 'money' | 'date';   // date: value is yyyy-mm-dd
  display?: (v: string) => string;   // how the saved value is shown
  editText?: (v: string) => string;  // what the box holds when you start changing it (when that isn't the saved value)
  className?: string;
};

export function Editable({ value, onSave, label, placeholder = 'Add', kind = 'text', display, editText, className = '' }: Props) {
  const [editing, setEditing] = useState(false);
  const shown = editText ? editText(value ?? '') : (value ?? '');   // unchanged from this, nothing is saved
  const [draft, setDraft] = useState(shown);
  const input = useRef<HTMLInputElement>(null);
  const cancelled = useRef(false);
  const sent = useRef<string | null>(null);   // saved on leaving the window, so clicking away later doesn't send it twice

  useEffect(() => { if (!editing) setDraft(shown); }, [shown, editing]);
  useEffect(() => { if (editing) { sent.current = null; input.current?.focus(); input.current?.select(); } }, [editing]);
  // Taken off the page while being typed in (a panel closing, another page): what's typed is saved, as on click-away.
  const live = useRef({ editing, draft, value: shown, onSave });
  live.current = { editing, draft, value: shown, onSave };
  useEffect(() => () => {
    const l = live.current; if (!l.editing || cancelled.current) return;
    const next = kind === 'money' ? l.draft.replace(/[^0-9.]/g, '') : kind === 'tel' ? spaceMobile(l.draft.trim()) : l.draft.trim();
    if (next !== l.value && next !== sent.current) void l.onSave(next);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const commit = () => {
    setEditing(false);
    if (cancelled.current) { cancelled.current = false; return; }
    const next = kind === 'money' ? draft.replace(/[^0-9.]/g, '') : kind === 'tel' ? spaceMobile(draft.trim()) : draft.trim();
    if (next !== shown && next !== sent.current) void onSave(next);
  };
  // Another tab or app: what's typed is saved, and the box stays open to carry on.
  const blur = (e: React.FocusEvent) => {
    if (!leftWindow(e)) { commit(); return; }
    const next = kind === 'money' ? draft.replace(/[^0-9.]/g, '') : kind === 'tel' ? spaceMobile(draft.trim()) : draft.trim();
    if (!cancelled.current && next !== shown && next !== sent.current) { sent.current = next; void onSave(next); }
  };

  if (editing) {
    return (
      <input ref={input} className={'edit-input ' + className} aria-label={label} value={draft}
        type={kind === 'money' ? 'text' : kind} inputMode={kind === 'money' ? 'decimal' : undefined}
        onChange={(e) => setDraft(e.target.value)} onBlur={blur}
        onKeyDown={(e) => {
          if (e.key === 'Enter') input.current?.blur();
          if (e.key === 'Escape') { e.stopPropagation(); cancelled.current = true; input.current?.blur(); }
        }} />
    );
  }
  return (
    <span role="button" tabIndex={0} className={'editable ' + className + (value ? '' : ' unset')} aria-label={`${label}: ${value ? (display ? display(value) : value) : 'not set'}. Edit`}
      onClick={() => setEditing(true)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setEditing(true); } }}>
      {value ? (display ? display(value) : value) : placeholder}
    </span>
  );
}

// The same, for a few lines of text (notes). Saves when you click away;
// Esc cancels; ⌘Enter saves.
export function EditableArea({ value, onSave, label, placeholder = 'Add' }: { value: string | null; onSave: (next: string) => void | Promise<void>; label: string; placeholder?: string }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value ?? '');
  const area = useRef<HTMLTextAreaElement>(null);
  const cancelled = useRef(false);
  const sent = useRef<string | null>(null);
  useEffect(() => { if (!editing) setDraft(value ?? ''); }, [value, editing]);
  const fit = (a: HTMLTextAreaElement) => { a.style.height = 'auto'; a.style.height = a.scrollHeight + 2 + 'px'; };
  useLayoutEffect(() => { if (editing && area.current) fit(area.current); }, [editing]);
  useEffect(() => { if (editing) { sent.current = null; const a = area.current; a?.focus(); a?.setSelectionRange(a.value.length, a.value.length); } }, [editing]);
  // Taken off the page while being typed in: what's typed is saved, as on click-away.
  const live = useRef({ editing, draft, value, onSave });
  live.current = { editing, draft, value, onSave };
  useEffect(() => () => {
    const l = live.current; if (!l.editing || cancelled.current) return;
    if (l.draft.trim() !== (l.value ?? '') && l.draft.trim() !== sent.current) void l.onSave(l.draft.trim());
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const commit = () => {
    setEditing(false);
    if (cancelled.current) { cancelled.current = false; return; }
    if (draft.trim() !== (value ?? '') && draft.trim() !== sent.current) void onSave(draft.trim());
  };
  const blur = (e: React.FocusEvent) => {
    if (!leftWindow(e)) { commit(); return; }
    if (!cancelled.current && draft.trim() !== (value ?? '') && draft.trim() !== sent.current) { sent.current = draft.trim(); void onSave(draft.trim()); }
  };
  if (editing) {
    return (
      // As tall as everything in it (never smaller than what was showing), growing as you type.
      <textarea ref={area} className="edit-area" aria-label={label} value={draft} rows={3} maxLength={4000}
        onChange={(e) => { setDraft(e.target.value); fit(e.target); }} onBlur={blur}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) area.current?.blur();
          if (e.key === 'Escape') { e.stopPropagation(); cancelled.current = true; area.current?.blur(); }
        }} />
    );
  }
  return (
    <span role="button" tabIndex={0} className={'editable area' + (value ? '' : ' unset')} aria-label={`${label}: ${value || 'not set'}. Edit`}
      onClick={() => setEditing(true)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setEditing(true); } }}>
      {value || placeholder}
    </span>
  );
}

export function EditableSelect({ value, options, onSave, label, placeholder = 'Set', names }: {
  value: string | null; options: string[]; onSave: (next: string | null) => void; label: string; placeholder?: string; names?: (o: string) => string;
}) {
  return (
    <select className={'edit-select' + (value ? '' : ' unset')} aria-label={label} value={value ?? ''}
      onChange={(e) => onSave(e.target.value || null)}>
      <option value="">{placeholder}</option>
      {options.map((o) => <option key={o} value={o}>{names ? names(o) : o}</option>)}
    </select>
  );
}
