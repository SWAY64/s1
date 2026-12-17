import { useQuery } from '@tanstack/react-query';
import { api, type Contact } from '../api';
import { openContact } from '../sheet';
import { opens } from '../router';
import { usePlace } from '../place';
import { badgeName } from '../badges';

// The filters along the top: the client ladder, the partner ladder, then the tags.
const BADGES: [string, string][] = [['Lead', 'Leads'], ['Deal', 'Deals'], ['Client', 'Clients'], ['Personal', 'Personal'], ['Business', 'Industry'], ['Target', 'Target Partners'],
  ['Referrer', 'Referral Partners'], ['JV', 'JV Partners'], ['Service', 'Service'], ['Network', 'Network']];
const place = (c: Contact) => [c.suburb, c.state].filter(Boolean).join(', ') || c.location || '';

// Everyone is a contact; badges say what they are. Click a row to open the person.
export function Contacts() {
  const [badge, setBadge] = usePlace<string | null>('s1.contacts.badge', null);
  const dupes = badge === 'dupes';
  const q = useQuery({ queryKey: ['contacts', dupes ? null : badge], queryFn: () => api<Contact[]>(`/api/contacts${badge && !dupes ? `?badge=${badge}` : ''}`) });
  // People who look like someone else in S1 (same name, mobile or email).
  const dupeIds = useQuery({ queryKey: ['dupe-ids'], queryFn: () => api<string[]>('/api/contacts/duplicates') });
  // How many under each filter, shown on its pill.
  const counts = useQuery({ queryKey: ['contacts', 'counts'], queryFn: () => api<{ total: number; badges: Record<string, number> }>('/api/contacts/counts') });
  const n = (v: number | undefined) => v === undefined ? null : <span className="n num">{v}</span>;
  const rows = dupes ? q.data?.filter((c) => dupeIds.data?.includes(c.id)).sort((a, b) => `${a.first_name} ${a.last_name}`.localeCompare(`${b.first_name} ${b.last_name}`)) : q.data;
  return (
    <div className="contacts">
      <div className="filters" role="group" aria-label="Show">
        <button type="button" className="seg" aria-pressed={badge === null} onClick={() => setBadge(null)}>Everyone{n(counts.data?.total)}</button>
        {BADGES.map(([b, label]) => <button key={b} type="button" className="seg" aria-pressed={badge === b} onClick={() => setBadge(b)}>{label}{n(counts.data ? counts.data.badges[b] ?? 0 : undefined)}</button>)}
        {!!dupeIds.data?.length && <button type="button" className="seg warn" aria-pressed={dupes} onClick={() => setBadge('dupes')}>Duplicates{n(dupeIds.data.length)}</button>}
        <span className="muted num count">{rows ? `${rows.length}${rows.length === 500 ? '+' : ''}` : ''}</span>
      </div>
      <div className="tablewrap">
        <table>
          <thead><tr><th>Name</th><th>Badges</th><th>Company</th><th>Category</th><th>Mobile</th><th>Email</th><th>Where</th></tr></thead>
          <tbody>
            {rows?.length ? rows.map((c) => (
              <tr key={c.id} className="rowlink" tabIndex={0} {...opens('contact/' + c.id, () => openContact(c.id))} onKeyDown={(e) => { if (e.key === 'Enter') openContact(c.id); }}>
                <td className="name">{c.first_name} {c.last_name}</td>
                <td><span style={{ display: 'inline-flex', gap: 4 }}>{c.badges.map((b) => <span key={b} className={'chip ' + (b === 'Client' ? 'ft' : '')}>{badgeName(b)}</span>)}</span></td>
                <td>{c.business ?? <span className="muted">–</span>}</td>
                <td>{c.category ?? <span className="muted">–</span>}</td>
                <td className="num">{c.mobile}</td>
                <td>{c.email}</td>
                <td>{place(c)}</td>
              </tr>
            )) : <tr><td colSpan={7} className="empty">{q.isLoading ? 'Loading…' : 'Nobody here yet.'}</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}
