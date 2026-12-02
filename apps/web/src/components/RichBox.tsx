import { useEffect, useRef } from 'react';
import { cleanHtml, indentItem, outdentItem, pasteRich, tidyLists } from '../notes';
import { clipboardImage, imgTag, uploadImage } from '../images';
import { toast } from '../toast';

// Notes as rich text: the same keys as the current Fact Find. ⌘B bold, ⌘I italic,
// ⌘U underline, ⌘⇧H highlight, Tab / ⇧Tab indent, "- " or ⌘⇧8 bullets, ⌘⇧7 numbers, Backspace at a line's start steps it back.
// Pasted text is cleaned (no stray fonts or colours).
const HILITE = /255,\s*242,\s*122|fff27a/i;
// images: the person a pasted image is stored with (contact notes); left out, pasting a picture explains it can't go here.
// noImages: what to say then.
export function RichBox({ value, onChange, placeholder, label, big, free, autoFocus, className = 'ffm-rich', images, noImages }: {
  value: string; onChange: (html: string) => void; placeholder: string; label: string; big?: boolean; free?: boolean; autoFocus?: boolean; className?: string;
  images?: string | null; noImages?: string;
}) {
  const el = useRef<HTMLDivElement>(null);
  // Typed into here, so React doesn't redraw it (the cursor would jump); outside changes (undo) are copied in.
  useEffect(() => {
    const d = el.current;
    if (d && document.activeElement !== d && d.innerHTML !== value) { d.innerHTML = cleanHtml(value); tidyLists(d); }   // cleaned first: saved notes are never trusted as-is
  }, [value]);
  // Focused on opening, with the cursor after what's already there (so editing carries on from the end).
  useEffect(() => {
    const d = el.current;
    if (!autoFocus || !d) return;
    if (d.innerHTML !== value) { d.innerHTML = cleanHtml(value); tidyLists(d); }
    d.focus();
    const r = document.createRange(); r.selectNodeContents(d); r.collapse(false);
    const sel = getSelection(); sel?.removeAllRanges(); sel?.addRange(r);
  }, [autoFocus]); // eslint-disable-line react-hooks/exhaustive-deps
  const changed = () => { const d = el.current; if (d) onChange(d.textContent?.trim() || d.querySelector('li, img') ? d.innerHTML : ''); };
  const cmd = (c: string) => {
    document.execCommand('styleWithCSS', false, c === 'hilite' ? 'true' : 'false');
    if (c === 'hilite') {
      const on = HILITE.test(String(document.queryCommandValue('hiliteColor') || document.queryCommandValue('backColor')));
      document.execCommand('hiliteColor', false, on ? 'transparent' : '#FFF27A');
    } else document.execCommand(c, false);
    changed();
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    const mod = e.metaKey || e.ctrlKey, k = e.key.toLowerCase();
    if (mod && !e.shiftKey && (k === 'b' || k === 'i' || k === 'u')) { e.preventDefault(); cmd(k === 'b' ? 'bold' : k === 'i' ? 'italic' : 'underline'); }
    else if (mod && e.shiftKey && k === 'h') { e.preventDefault(); cmd('hilite'); }
    else if (e.key === 'Tab') { e.preventDefault(); const box = e.currentTarget as HTMLElement; if (e.shiftKey ? outdentItem(box) : indentItem(box)) changed(); else cmd(e.shiftKey ? 'outdent' : 'indent'); }
    // Lists: "- " at the start of a line makes a bullet ("1. " stays as typed). ⌘⇧8 bullets and
    // ⌘⇧7 numbers too, pressed again to turn off.
    else if (mod && e.shiftKey && (e.code === 'Digit8' || e.code === 'Digit7')) { e.preventDefault(); cmd(e.code === 'Digit8' ? 'insertUnorderedList' : 'insertOrderedList'); }
    else if (e.key === ' ' && !mod) {
      const sel = getSelection(), n = sel?.anchorNode;
      const before = n && n.nodeType === Node.TEXT_NODE ? (n.textContent ?? '').slice(0, sel!.anchorOffset) : '';
      if ((before === '-' || before === '*') && !n!.parentElement?.closest('li')) {
        e.preventDefault();
        // Take the dash out with the editor's own delete (keeps the cursor on this line), then make it a bullet.
        document.execCommand('delete');
        cmd('insertUnorderedList');
      }
    }
    // Backspace at the start of a line steps it back one level: an indent comes out, a
    // bullet inside a bullet moves out, and a top-level bullet becomes a normal line.
    else if (e.key === 'Backspace' && !mod) {
      const sel = getSelection();
      const at = sel?.isCollapsed ? (sel.anchorNode?.nodeType === Node.ELEMENT_NODE ? sel.anchorNode as Element : sel.anchorNode?.parentElement) : null;
      const box = (e.currentTarget as HTMLElement);
      const line = at?.closest('li, blockquote, div, p');
      if (sel && line && box.contains(line) && line !== box) {
        const r = document.createRange(); r.selectNodeContents(line); r.setEnd(sel.anchorNode!, sel.anchorOffset);
        if (!r.toString().length) {
          const li = at!.closest('li');
          // A bullet inside a bullet: its list sits in another list (or in another bullet).
          const outer = li?.parentElement?.parentElement;
          const nested = !!li && !!outer && box.contains(outer) && outer !== box && (/^(UL|OL)$/.test(outer.tagName) || !!outer.closest('li'));
          const indented = !li && at!.closest('blockquote') && box.contains(at!.closest('blockquote'));
          if (li && !nested) { e.preventDefault(); cmd(li.parentElement?.tagName === 'OL' ? 'insertOrderedList' : 'insertUnorderedList'); }
          else if (nested) { e.preventDefault(); outdentItem(box); changed(); }
          else if (indented) { e.preventDefault(); cmd('outdent'); }
        }
      }
    }
  };
  const onPaste = (e: React.ClipboardEvent) => {
    const file = clipboardImage(e.clipboardData);
    if (!file) { pasteRich(e); changed(); return; }
    // A picture: shrunk, stored (encrypted) with the person, then put where the cursor was.
    e.preventDefault();
    if (!images) { toast(noImages ?? 'Pictures can’t be pasted here.'); return; }
    const sel = getSelection(), at = sel?.rangeCount ? sel.getRangeAt(0).cloneRange() : null;
    uploadImage(images, file).then(({ id }) => {
      const d = el.current;
      if (!d) return;
      d.focus();
      if (at && d.contains(at.startContainer)) { const s2 = getSelection(); s2?.removeAllRanges(); s2?.addRange(at); }
      document.execCommand('insertHTML', false, imgTag(id) + '<br>');
      changed();
    }).catch((err) => toast(String(err?.message) === 'too big' ? 'That picture is too big, even shrunk. Try a smaller one.' : 'Couldn’t add the picture. Try again.'));
  };
  return <div ref={el} className={className + (big ? ' big' : '') + (free ? ' free' : '')} contentEditable suppressContentEditableWarning role="textbox" aria-multiline="true"
    aria-label={label} data-ph={placeholder} spellCheck onInput={changed} onKeyDown={onKeyDown} onPaste={onPaste} />;
}
