import { ApiError } from '../api';

// Shown in a Create panel when the person being added looks like someone
// already in S1 (same name, mobile or email). Nothing is created until you
// either use the existing person or say this is someone new.
export type Match = { id: string; name: string; business: string | null; badges: string[]; why: ('name' | 'mobile' | 'email')[] };
export const dupesFrom = (e: unknown): Match[] | null => (e instanceof ApiError && e.status === 409 && e.body?.error === 'possible_duplicate' ? e.body.matches : null);

const WHY = { name: 'same name', mobile: 'same mobile', email: 'same email' };

export function DupeCheck({ matches, useLabel, onUse, onNew, saved = false }: { matches: Match[]; useLabel: string; onUse: (m: Match) => void; onNew: () => void; saved?: boolean }) {
  return (
    <div className="dupecheck" role="alert">
      <b>Already in S1?</b>
      <span className="dc-sub">{saved ? 'This now looks like someone you already have. Use them, and what you’ve entered moves onto them.' : 'This looks like someone you already have, so it hasn’t been saved yet.'}</span>
      {matches.map((m) => (
        <div key={m.id} className="dc-row">
          <div className="dc-who"><b>{m.name}</b><span>{[...m.badges, m.business].filter(Boolean).join(' · ') || 'Contact'}</span><em>{m.why.map((w) => WHY[w]).join(', ')}</em></div>
          <button type="button" className="btn sm primary" onClick={() => onUse(m)}>{useLabel}</button>
        </div>
      ))}
      <button type="button" className="linkbtn dark dc-new" onClick={onNew}>No, this is someone new</button>
    </div>
  );
}
