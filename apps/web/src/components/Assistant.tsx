import { useEffect } from 'react';

// The assistant: a chat window that floats over the page. The window is in
// place; the assistant behind it is not connected yet.
export function Assistant({ onClose }: { onClose: () => void }) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape' && !(e.target as HTMLElement | null)?.closest?.('input, textarea, select, [contenteditable]')) onClose(); };
    addEventListener('keydown', key);
    return () => removeEventListener('keydown', key);
  }, [onClose]);
  return (
    <aside className="chat" role="dialog" aria-label="Assistant">
      <header className="chat-h">
        <b>Assistant</b><span className="chat-tag">Not connected yet</span>
        <span className="spacer" />
        <button type="button" className="iconbtn" aria-label="Close" onClick={onClose}>×</button>
      </header>
      <div className="chat-b">
        <p className="chat-msg">This is where you’ll ask Claude about your clients and pipeline, in plain words.</p>
        <p className="chat-msg">It isn’t switched on yet. It needs its own key, and a decision on what it may see and do.</p>
      </div>
      <form className="chat-f" onSubmit={(e) => e.preventDefault()}>
        <input disabled placeholder="Ask about a client, a status, a number…" aria-label="Message" />
        <button type="submit" className="btn primary sm" disabled>Send</button>
      </form>
    </aside>
  );
}
