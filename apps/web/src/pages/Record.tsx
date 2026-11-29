import { useQuery } from '@tanstack/react-query';
import { api, ApiError, type RecDetail } from '../api';
import { go } from '../router';
import { ContactPage } from './ContactPage';

// A loan's address (#/record/<id>) opens the person's page with that loan
// shown. Every person has one page; their loans live on it.
export function RecordPage({ id }: { id: string }) {
  const rec = useQuery({ queryKey: ['record', id], queryFn: () => api<RecDetail>(`/api/pipeline/${id}`), retry: false });
  if (rec.isLoading) return null;
  if (rec.error || !rec.data) {
    const gone = rec.error instanceof ApiError && (rec.error.status === 404 || rec.error.status === 400);
    return <div className="empty">{gone ? 'That opportunity isn’t here.' : 'Couldn’t load this opportunity.'} <button className="linkbtn dark" onClick={() => go('pipeline')}>Back to Pipeline</button></div>;
  }
  return <ContactPage key={rec.data.contact_id} id={rec.data.contact_id} loan={id} />;
}
