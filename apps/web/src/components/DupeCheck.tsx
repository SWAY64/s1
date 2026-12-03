import { api, ApiError, type ContactDetail } from '../api';
import { go } from '../router';
import { badgeName } from '../badges';

// Shown in a Create panel when the person being added looks like someone
// already in S1 (same name, mobile or email). Nothing new is created until you
// merge into the existing person, or say this is someone new.
//   Merge (primary): what you've entered goes onto the existing person: their
//     empty fields are filled in, and if they matched on mobile or email (not
//     name) they take the name you entered. Anything already saved from this
//     panel is folded into them.
//   Open (secondary): their page, in the main view. The panel stays open.
export type Match = { id: string; name: string; business: string | null; badges: string[]; why: ('name' | 'mobile' | 'email')[] };
export const dupesFrom = (e: unknown): Match[] | null => (e instanceof ApiError && e.status === 409 && e.body?.error === 'possible_duplicate' ? e.body.matches : null);

const WHY = { name: 'same name', mobile: 'same mobile', email: 'same email' };

export type Typed = { firstName?: string; lastName?: string; mobile?: string; email?: string; business?: string; category?: string };
// Put what was typed onto the existing contact (blanks only, plus the name when it matched on something else).
export async function fillInto(m: Match, t: Typed, mergeFrom?: string) {
  if (mergeFrom) await api(`/api/contacts/${m.id}/merge`, { method: 'POST', json: { from: mergeFrom } });
  const c = await api<ContactDetail>(`/api/contacts/${m.id}`);
  const patch: Record<string, string> = {};
  const blank = (v: string | null | undefined) => !v || !v.trim();
  for (const [k, have] of [['mobile', c.mobile], ['email', c.email], ['business', c.business], ['category', (c as any).category]] as const) {
    const v = t[k]?.trim(); if (v && blank(have)) patch[k] = v;
  }
  if (!m.why.includes('name') && t.firstName?.trim()) { patch.firstName = t.firstName.trim(); patch.lastName = (t.lastName ?? '').trim(); }
  if (Object.keys(patch).length) await api(`/api/contacts/${m.id}`, { method: 'PATCH', json: patch });
}

export function DupeCheck({ matches, onMerge, onNew, onDiscard, saved = false }: { matches: Match[]; onMerge: (m: Match) => void; onNew: () => void; onDiscard?: () => void; saved?: boolean }) {
  return (
    <div className="dupecheck" role="alert">
      <b>Already in S1?</b>
      <span className="dc-sub">{saved ? 'This now looks like someone you already have. Merge, and what you’ve entered moves onto them.' : 'This looks like someone you already have, so it hasn’t been saved yet.'}</span>
      {matches.map((m) => (
        <div key={m.id} className="dc-row">
          <div className="dc-who"><b>{m.name}</b><span>{[...m.badges.map(badgeName), m.business].filter(Boolean).join(' · ') || 'Contact'}</span><em>{m.why.map((w) => WHY[w]).join(', ')}</em></div>
          <span className="dc-acts">
            <button type="button" className="btn sm" onClick={() => go('contact/' + m.id)}>Open</button>
            <button type="button" className="btn sm primary" title={m.why.includes('name') ? 'Add what you’ve entered to them' : `Add what you’ve entered to them; they’ll take the name you entered`} onClick={() => onMerge(m)}>Merge</button>
          </span>
        </div>
      ))}
      <div className="dc-foot">
        <button type="button" className="linkbtn dark" onClick={onNew}>No, this is someone new</button>
        {onDiscard && <button type="button" className="linkbtn dark" onClick={onDiscard}>Discard</button>}
      </div>
    </div>
  );
}
