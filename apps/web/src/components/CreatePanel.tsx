import { useEffect, useRef } from 'react';
import { clock, type Status } from '../draft';

// The side panel the "Create new" choices open in, from the right. It sits
// beside the page rather than over it: the rest of S1 stays usable, and the
// panel stays until Close or Done (Escape closes it only while you're in it).
export function CreatePanel({ title, status, hint, saved, empty, onDone, onDiscard, onClose = onDone, children, top, doneLabel = 'Done' }: {
  doneLabel?: string; title: string; status: Status; hint: string; saved: boolean; empty: boolean; onDone: () => void; onDiscard: () => void; onClose?: () => void; children: React.ReactNode; top?: React.ReactNode;
}) {
  // × and Escape just close (an unsaved draft stays on this device); Done also saves what's there.
  const box = useRef<HTMLElement>(null);
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape' && box.current?.contains(document.activeElement) && !box.current.querySelector('.results')) onClose(); };
    addEventListener('keydown', key);
    return () => removeEventListener('keydown', key);
  }, [onClose]);
  const text = status.state === 'error' ? status.why : status.state === 'saving' ? 'Saving…' : saved ? `Saved${status.at ? ' ' + clock(status.at) : ''}` : hint;
  return (
      <aside ref={box} className="cpanel" role="complementary" aria-label={title}>
        <header className="sheet-h">
          {/* The title on its own line, with what's happening (saved, draft, what to do next) under it. */}
          <span className="cph-t">
            <b>{title}</b>
            <span className={'saved ' + (status.state === 'error' ? 'error' : saved ? 'saved' : 'draftstate')} role="status" aria-live="polite">
              {saved || status.state === 'error' || status.state === 'saving' ? <i /> : null}{text}
            </span>
          </span>
          <button type="button" className="iconbtn" aria-label="Close" onClick={onClose}>×</button>
        </header>
        <div className="cpanel-b">{top}{children}</div>
        <footer className="modal-f">
          {!saved && !empty && <button type="button" className="btn" onClick={onDiscard}>Discard draft</button>}
          <span className="spacer" />
          <button type="button" className="btn primary" onClick={onDone}>{doneLabel}</button>
        </footer>
      </aside>
  );
}
