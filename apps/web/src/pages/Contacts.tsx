import { useQuery } from '@tanstack/react-query';
import { api, type Contact } from '../api';
import { openContact } from '../sheet';
import { opens } from '../router';
import { usePlace } from '../place';

const BADGES = ['Lead', 'Deal', 'Client', 'Referrer', 'Service', 'Network'];
const place = (c: Contact) => [c.suburb, c.state].filter(Boolean).join(', ') || c.location || '';

// Everyone is a contact; badges say what they are. Click a row to open the person.
export function Contacts() {
  const [badge, setBadge] = usePlace<string | null>('s1.contacts.badge', null);
  const q = useQuery({ queryKey: ['contacts', badge], queryFn: () => api<Contact[]>(`/api/contacts${badge ? `?badge=${badge}` : ''}`) });
  return (
    <div className="contacts">
      <div className="filters" role="group" aria-label="Show">
        <button type="button" className="seg" aria-pressed={badge === null} onClick={() => setBadge(null)}>Everyone</button>
        {BADGES.map((b) => <button key={b} type="button" className="seg" aria-pressed={badge === b} onClick={() => setBadge(b)}>{b === 'Network' ? b : b + 's'}</button>)}
        <span className="muted num count">{q.data ? `${q.data.length}${q.data.length === 500 ? '+' : ''}` : ''}</span>
      </div>
      <div className="tablewrap">
        <table>
          <thead><tr><th>Name</th><th>Badges</th><th>Business</th><th>Category</th><th>Mobile</th><th>Email</th><th>Where</th></tr></thead>
          <tbody>
            {q.data?.length ? q.data.map((c) => (
              <tr key={c.id} className="rowlink" tabIndex={0} {...opens('contact/' + c.id, () => openContact(c.id))} onKeyDown={(e) => { if (e.key === 'Enter') openContact(c.id); }}>
                <td className="name">{c.first_name} {c.last_name}</td>
                <td><span style={{ display: 'inline-flex', gap: 4 }}>{c.badges.map((b) => <span key={b} className={'chip ' + (b === 'Client' ? 'ft' : '')}>{b}</span>)}</span></td>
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
