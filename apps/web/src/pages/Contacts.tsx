import { useQuery } from '@tanstack/react-query';
import { api, type Contact } from '../api';

export function Contacts() {
  const q = useQuery({ queryKey: ['contacts'], queryFn: () => api<Contact[]>('/api/contacts') });
  return (
    <div className="tablewrap">
      <table>
        <thead><tr><th>Name</th><th>Badges</th><th>Business</th><th>Category</th><th>Mobile</th><th>OK to email</th></tr></thead>
        <tbody>
          {q.data?.map((c) => (
            <tr key={c.id}>
              <td className="name">{c.first_name} {c.last_name}</td>
              <td><span style={{ display: 'inline-flex', gap: 4 }}>{c.badges.map((b) => <span key={b} className={'chip ' + (b === 'Client' ? 'ft' : '')}>{b}</span>)}</span></td>
              <td>{c.business ?? <span className="muted">–</span>}</td>
              <td>{c.category ?? <span className="muted">–</span>}</td>
              <td className="num">{c.mobile}</td>
              <td>{c.email_consent ? 'Yes' : <span className="muted">No</span>}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
