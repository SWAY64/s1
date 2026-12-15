import { RichBox } from './RichBox';
import { asRichNotes } from '../notes';

// The Notes box on the New Lead / Contact / Company panels: rich text (bold, lists, indents), like the Notes box
// on their page, where it ends up.
export function FieldNotes({ value, onChange, placeholder, glow = '' }: { value: string; onChange: (html: string) => void; placeholder: string; glow?: string }) {
  return (
    <div className="field"><span>Notes</span>
      <RichBox value={value.trim() ? asRichNotes(value) : ''} onChange={onChange} label="Notes" placeholder={placeholder} big className={'ffm-rich ' + glow}
        noImages="Pictures go in a note (Note button), not the Notes box." />
    </div>
  );
}
