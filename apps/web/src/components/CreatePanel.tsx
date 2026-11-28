import { useEffect } from 'react';
import { clock, type Status } from '../draft';

// The side panel the "Create new" choices open in, from the right.
export function CreatePanel({ title, status, hint, saved, empty, onDone, onDiscard, children }: {
  title: string; status: Status; hint: string; saved: boolean; empty: boolean; onDone: () => void; onDiscard: () => void; children: React.ReactNode;
}) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape' && !document.querySelector('.results')) onDone(); };
    addEventListener('keydown', key);
    return () => removeEventListener('keydown', key);
  }, [onDone]);
  const text = status.state === 'error' ? status.why : status.state === 'saving' ? 'Saving…' : saved ? `Saved${status.at ? ' ' + clock(status.at) : ''}` : hint;
  return (
    <div className="sheet-wrap">
      <div className="sheet-scrim light" onClick={onDone} />
      <aside className="sheet cpanel" role="dialog" aria-modal="true" aria-label={title}>
        <header className="sheet-h">
          <b>{title}</b>
          <span className={'saved ' + (status.state === 'error' ? 'error' : saved ? 'saved' : 'draftstate')} role="status" aria-live="polite">
            {saved || status.state === 'error' || status.state === 'saving' ? <i /> : null}{text}
          </span>
          <span className="spacer" />
          <button type="button" className="iconbtn" aria-label="Close" onClick={onDone}>×</button>
        </header>
        <div className="sheet-b cpanel-b">{children}</div>
        <footer className="modal-f">
          {!saved && !empty && <button type="button" className="btn" onClick={onDiscard}>Discard draft</button>}
          <span className="spacer" />
          <button type="button" className="btn primary" onClick={onDone}>Done</button>
        </footer>
      </aside>
    </div>
  );
}
