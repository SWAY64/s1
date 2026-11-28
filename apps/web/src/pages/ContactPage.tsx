import { ContactBody } from '../components/ContactSheet';

// A contact's own page: the same details as the side panel, with room to grow
// into a full profile (a person can be linked to a company and to any number
// of leads, deals and settlements).
export function ContactPage({ id }: { id: string }) {
  return <div className="cpage"><ContactBody key={id} id={id} page /></div>;
}
