import { useEffect, useRef, useState } from 'react';
import { RichBox } from './RichBox';
import { asRichNotes, notesText } from '../notes';
import { leftWindow } from '../focus';

// The contact's Notes box, in rich text (bold, lists, indents) like the Fact Find's notes. It's always the size of
// what's in it. Saved when you click away (if anything changed); emptied, it saves as blank.
export function RichNotes({ value, placeholder, onSave }: { value: string | null; placeholder: string; onSave: (v: string) => void }) {
  const start = asRichNotes(value ?? '');
  const [html, setHtml] = useState(start);
  const cur = useRef(start), base = useRef(start), inside = useRef(false);
  // Saved elsewhere (or undone) while not being typed in: show that.
  useEffect(() => { if (!inside.current) { const h = asRichNotes(value ?? ''); setHtml(h); cur.current = h; base.current = h; } }, [value]);
  // Taken off the page while being typed in: saved, as on click-away.
  const saveRef = useRef<() => void>(() => {});
  useEffect(() => () => { if (inside.current) saveRef.current(); }, []);
  const save = () => {
    inside.current = false;
    const h = cur.current, next = notesText(h).trim() ? h : '';
    if (next === base.current || (!next && !base.current)) return;
    base.current = next;
    onSave(next);
  };
  saveRef.current = save;
  return (
    <div className="pf-richnotes" onFocus={() => { inside.current = true; }} onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) { const away = leftWindow(e); save(); if (away) inside.current = true; } }}>
      <RichBox value={html} label="Notes" placeholder={placeholder} noImages="Pictures go in a note (Note button), not the Notes box."
        onChange={(h) => { cur.current = h; setHtml(h); }} />
    </div>
  );
}
