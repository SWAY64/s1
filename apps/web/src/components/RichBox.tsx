import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { api, type SearchHit } from '../api';
import { HIGHLIGHTS, PENS, URL_IN_TEXT, atChipNode, linkHref, linkNode, type AtOpt, cleanHtml, highlightOf, indentItem, lineEndAt, outdentItem, pasteRich, penOf, tidyLists } from '../notes';
import { clipboardImage, imgTag, uploadImage } from '../images';
import { toast } from '../toast';

// Notes as rich text: the same keys as the current Fact Find. ⌘B bold, ⌘I italic,
// ⌘U underline, ⌘⇧H highlight, Tab / ⇧Tab indent, "- " or ⌘⇧8 bullets, ⌘⇧7 numbers, Backspace at a line's start steps it back.
// Tables pasted in keep their cells, colours and sizes; Tab / ⇧Tab move between cells (Tab in the last adds a row).
// ⌘K adds a link (pasting a web address over selected words does too; one typed or pasted on its own becomes a link).
// Pasted text is cleaned (no stray fonts or colours).
const HILITE = /255,\s*242,\s*122|fff27a/i;
// images: the person a pasted image is stored with (contact notes); left out, pasting a picture explains it can't go here.
// noImages: what to say then.
// tools: a slim panel at the top right with four highlighters and one pen-colour button (Fact Find's big notes).
// sticky: the panel stays at the top of the screen while a long note scrolls past (editing a note in place).
// toolsIn: put the panel there instead (a new note: full size in the row above the box).
// keepEmpty: empty bullets stay (the Fact Find's Deal Summary starts with one under each heading).
// mentions: typing @ offers contacts and opportunities to tag (suggest: what shows before anything's typed after @).
export function RichBox({ value, onChange, placeholder, label, big, free, autoFocus, className = 'ffm-rich', images, noImages, tools, mentions, sticky, toolsIn, keepEmpty }: {
  value: string; onChange: (html: string) => void; placeholder: string; label: string; big?: boolean; free?: boolean; autoFocus?: boolean; className?: string;
  images?: string | null; noImages?: string; tools?: boolean; mentions?: { suggest?: AtOpt[]; onPick?: (o: AtOpt) => void }; sticky?: boolean; toolsIn?: HTMLElement | null; keepEmpty?: boolean;
}) {
  const el = useRef<HTMLDivElement>(null);
  const endClick = useRef<{ x: number; y: number; end: Range } | null>(null);   // a click beside a line end, waiting for mouse-up
  // @ tagging: what's typed after the @, where to show the list, the choices and which one is picked.
  const [at, setAt] = useState<{ q: string; x: number; y: number } | null>(null);
  const [opts, setOpts] = useState<AtOpt[]>([]);
  const [hi, setHi] = useState(0);
  const atQuery = () => {
    const sel = getSelection(), n = sel?.anchorNode;
    if (!mentions || !sel?.isCollapsed || !n || n.nodeType !== Node.TEXT_NODE || !el.current?.contains(n)) return null;
    const m = /(?:^|[\s\u00a0])@([^\s\u00a0@]{0,24}(?:[ \u00a0][^\s\u00a0@]{0,24})?)$/.exec((n.textContent ?? '').slice(0, sel.anchorOffset));
    return m ? m[1].replace(/\u00a0/g, ' ') : null;
  };
  const lookAt = () => {
    const q = atQuery();
    if (q === null) { setAt(null); return; }
    const r = getSelection()!.getRangeAt(0).getBoundingClientRect();
    setAt({ q, x: r.left, y: r.bottom + 4 });
  };
  useEffect(() => {
    if (!at) return;
    const suggest = mentions?.suggest ?? [];
    const q = at.q.trim().toLowerCase();
    const mine = suggest.filter((o) => !q || o.label.toLowerCase().includes(q));
    if (!q) { setOpts(mine); setHi(0); return; }
    let live = true;
    const t = setTimeout(() => {
      api<SearchHit[]>(`/api/search?q=${encodeURIComponent(at.q.trim())}`).then((hits) => {
        if (!live) return;
        const found: AtOpt[] = hits.slice(0, 6).flatMap((h) => [
          { kind: 'c' as const, id: h.id, label: h.name, sub: 'Contact' },
          ...h.records.slice(0, 3).map((r) => ({ kind: 'o' as const, id: r.id, label: `${h.name} · ${r.grpLabel}`, sub: `Opportunity · ${r.status}` })),
        ]);
        const seen = new Set(mine.map((o) => o.kind + o.id));
        setOpts([...mine, ...found.filter((o) => !seen.has(o.kind + o.id))].slice(0, 8)); setHi(0);
      }).catch(() => { if (live) setOpts(mine); });
    }, 150);
    return () => { live = false; clearTimeout(t); };
  }, [at?.q]); // eslint-disable-line react-hooks/exhaustive-deps
  // Swaps the typed "@name" for the tag's badge, with a space after it to carry on typing.
  const pickAt = (o: AtOpt) => {
    const sel = getSelection(), n = sel?.anchorNode, q = atQuery();
    if (!sel || !n || q === null) { setAt(null); return; }
    const r = document.createRange();
    r.setStart(n, sel.anchorOffset - q.length - 1); r.setEnd(n, sel.anchorOffset); r.deleteContents();
    // Tags that live in the note's header: the typed "@name" just goes, and the tag is handed up.
    if (mentions?.onPick) {
      // (A space left at the end of the line would be swallowed by the browser: it's kept as a fixed space.)
      const t = n as Text, at = r.startOffset;
      if (at > 0 && t.data[at - 1] === ' ') { t.replaceData(at - 1, 1, '\u00a0'); }
      const c = document.createRange(); c.setStart(t, at); c.collapse(true); sel.removeAllRanges(); sel.addRange(c);
      setAt(null); mentions.onPick(o); changed(); return;
    }
    const chip = atChipNode(document, o.kind, o.id, o.label), gap = document.createTextNode('\u00a0');
    r.insertNode(gap); r.insertNode(chip);
    const c = document.createRange(); c.setStartAfter(gap); c.collapse(true); sel.removeAllRanges(); sel.addRange(c);
    setAt(null); changed();
  };
  // Links. ask: the small "add a link" box (where it shows, the selection it applies to, the link being changed);
  // on: the link the cursor is in, for the bubble under it (open, change, remove).
  const [ask, setAsk] = useState<{ x: number; y: number; range: Range | null; a: HTMLAnchorElement | null; url: string } | null>(null);
  const [on, setOn] = useState<{ a: HTMLAnchorElement; x: number; y: number } | null>(null);
  const linkAt = () => {
    const sel = getSelection(), n = sel?.anchorNode, d = el.current;
    const a = (n?.nodeType === Node.ELEMENT_NODE ? n as Element : n?.parentElement)?.closest('a');
    return a && d?.contains(a) ? a as HTMLAnchorElement : null;
  };
  useEffect(() => {
    const look = () => {
      const a = document.activeElement === el.current ? linkAt() : null;
      if (!a) { setOn(null); return; }
      const r = a.getBoundingClientRect();
      setOn({ a, x: r.left, y: r.bottom + 4 });
    };
    document.addEventListener('selectionchange', look);
    return () => document.removeEventListener('selectionchange', look);
  }, []);
  // Every link made in here opens in a new tab, like the ones S1 shows.
  const dressLinks = () => el.current?.querySelectorAll('a').forEach((a) => {
    const href = linkHref(a.getAttribute('href') ?? '');
    if (!href) { a.replaceWith(...a.childNodes); return; }
    a.setAttribute('href', href); a.className = 's1-link'; a.setAttribute('target', '_blank'); a.setAttribute('rel', 'noopener noreferrer');
  });
  // Puts a link on the selected words, or (nothing selected) writes the address itself as a link.
  const putLink = (href: string, range: Range | null, label?: string) => {
    const d = el.current, sel = getSelection();
    if (!d || !sel) return;
    d.focus({ preventScroll: true });
    if (range && d.contains(range.startContainer)) { sel.removeAllRanges(); sel.addRange(range); }
    if (range && !range.collapsed) document.execCommand('createLink', false, href);
    else {
      const a = linkNode(document, href); a.textContent = label ?? href.replace(/^mailto:/, '');
      document.execCommand('insertHTML', false, a.outerHTML + '\u00a0');
    }
    dressLinks(); changed();
  };
  const openAsk = (a: HTMLAnchorElement | null = linkAt()) => {
    const sel = getSelection();
    let range = sel?.rangeCount && el.current?.contains(sel.anchorNode) ? sel.getRangeAt(0).cloneRange() : null;
    if (a) { range = document.createRange(); range.selectNodeContents(a); }
    const r = (a ?? range)?.getBoundingClientRect() ?? el.current!.getBoundingClientRect();
    setOn(null);
    setAsk({ x: r.left, y: r.bottom + 6, range, a, url: a ? (a.getAttribute('href') ?? '').replace(/^mailto:/, '') : '' });
  };
  const unlink = (a: HTMLAnchorElement) => { a.replaceWith(...a.childNodes); setOn(null); changed(); };
  // What's under the cursor (for the panel to show which highlighter and pen are on), and whether the pens are open.
  const [now, setNow] = useState<{ hl?: string; pen?: string; b?: boolean; ul?: boolean }>({});
  const [pens, setPens] = useState(false);
  useEffect(() => {
    if (!tools) return;
    const look = () => {
      const d = el.current, sel = getSelection();
      if (!d || !sel?.anchorNode || !d.contains(sel.anchorNode)) return;
      setNow({ hl: highlightOf(String(document.queryCommandValue('backColor') || '')), pen: penOf(String(document.queryCommandValue('foreColor') || '')),
        b: document.queryCommandState('bold'), ul: document.queryCommandState('insertUnorderedList') });
    };
    document.addEventListener('selectionchange', look);
    return () => document.removeEventListener('selectionchange', look);
  }, [tools]);
  // When the note is long enough to scroll, the panel moves left of the scrollbar instead of sitting on it.
  const [bar, setBar] = useState(0);
  useEffect(() => {
    const d = el.current;
    if (!tools || !d) return;
    const look = () => { const cs = getComputedStyle(d); setBar(Math.max(0, d.offsetWidth - d.clientWidth - parseFloat(cs.borderLeftWidth) - parseFloat(cs.borderRightWidth))); };
    look();
    const ro = new ResizeObserver(look); ro.observe(d);
    const mo = new MutationObserver(look); mo.observe(d, { childList: true, subtree: true, characterData: true });
    return () => { ro.disconnect(); mo.disconnect(); };
  }, [tools]);
  // The pen colours stay open until a click outside them (or Escape).
  const penBox = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!pens) return;
    const away = (e: MouseEvent) => { if (!penBox.current?.contains(e.target as Node)) setPens(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setPens(false); };
    addEventListener('mousedown', away); addEventListener('keydown', esc);
    return () => { removeEventListener('mousedown', away); removeEventListener('keydown', esc); };
  }, [pens]);
  // A fill on a whole cell or block (a pasted box, say) that the selection or cursor is in: the highlighters only
  // reach words, so taking a highlight off clears these too. Spans are left to the browser (it splits them).
  const clearFills = () => {
    const d = el.current, sel = getSelection();
    if (!d || !sel?.rangeCount || !d.contains(sel.anchorNode)) return;
    const r = sel.getRangeAt(0), hit = new Set<HTMLElement>();
    d.querySelectorAll<HTMLElement>('[style]').forEach((x) => { if (r.intersectsNode(x)) hit.add(x); });
    for (let n: Node | null = r.commonAncestorContainer; n && n !== d; n = n.parentNode) if (n instanceof HTMLElement) hit.add(n);
    hit.forEach((x) => {
      if (x.tagName === 'SPAN' || !x.style.backgroundColor) return;
      x.style.backgroundColor = '';
      if (!x.getAttribute('style')?.trim()) x.removeAttribute('style');
    });
  };
  // A highlighter: on the selection (or what's typed next); the one already on comes off again.
  const highlight = (c: string) => {
    document.execCommand('styleWithCSS', false, 'true');
    document.execCommand('hiliteColor', false, now.hl === c ? 'transparent' : c);
    if (now.hl === c) clearFills();
    setNow((o) => ({ ...o, hl: now.hl === c ? undefined : c }));
    changed();
  };
  // Off: the selection (or what's typed next) has no highlight.
  const unhighlight = () => {
    document.execCommand('styleWithCSS', false, 'true');
    document.execCommand('hiliteColor', false, 'transparent');
    clearFills();
    setNow((o) => ({ ...o, hl: undefined }));
    changed();
  };
  const pen = (c: string) => {
    document.execCommand('styleWithCSS', false, 'true');
    document.execCommand('foreColor', false, c);
    setNow((o) => ({ ...o, pen: c }));   // the pens stay open until a click elsewhere
    changed();
  };
  // Typed into here, so React doesn't redraw it (the cursor would jump); outside changes (undo) are copied in.
  // Filled before the screen updates, so the page never shrinks for a moment (which would jump the scroll).
  useLayoutEffect(() => {
    const d = el.current;
    if (d && document.activeElement !== d && d.innerHTML !== value) { d.innerHTML = cleanHtml(value); tidyLists(d, keepEmpty); }   // cleaned first: saved notes are never trusted as-is
  }, [value]);
  // Focused on opening, with the cursor after what's already there (so editing carries on from the end).
  useLayoutEffect(() => {
    const d = el.current;
    if (!autoFocus || !d) return;
    if (d.innerHTML !== value) { d.innerHTML = cleanHtml(value); tidyLists(d, keepEmpty); }
    d.focus({ preventScroll: true });   // the page never jumps to the box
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
  // Tables: Tab goes to the next cell (⇧Tab the one before); Tab in the last cell adds a row.
  const toCell = (back: boolean) => {
    const d = el.current, n = getSelection()?.anchorNode;
    const c = (n?.nodeType === Node.ELEMENT_NODE ? n as Element : n?.parentElement)?.closest('td, th');
    if (!d || !c || !d.contains(c)) return false;
    const table = c.closest('table')!;
    const cells = [...table.querySelectorAll('td, th')].filter((x) => x.closest('table') === table);
    const i = cells.indexOf(c) + (back ? -1 : 1);
    if (i < 0) return true;
    if (i >= cells.length) {
      const row = c.closest('tr')!, add = document.createElement('tr');
      [...row.children].forEach((x) => { const td = document.createElement('td'); const cs = x.getAttribute('colspan'); if (cs) td.setAttribute('colspan', cs); td.appendChild(document.createElement('br')); add.appendChild(td); });
      row.after(add); cells.push(...add.children);
    }
    const r = document.createRange(); r.selectNodeContents(cells[i]);
    if (!cells[i].textContent) r.collapse(true);
    const sel = getSelection(); sel?.removeAllRanges(); sel?.addRange(r);
    changed();
    return true;
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    const mod = e.metaKey || e.ctrlKey, k = e.key.toLowerCase();
    if (at && opts.length && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { e.preventDefault(); setHi((h) => (h + (e.key === 'ArrowDown' ? 1 : opts.length - 1)) % opts.length); return; }
    if (at && opts.length && (e.key === 'Enter' || e.key === 'Tab')) { e.preventDefault(); pickAt(opts[hi] ?? opts[0]); return; }
    if (at && e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setAt(null); return; }
    // A new line starts with no highlight (the pen colour carries on). Chrome carries the highlight into the
    // new, empty line, so it's taken off that line here (a line split in the middle of text is left as it is).
    if (e.key === 'Enter') setTimeout(() => {
      const d = el.current, sel = getSelection();
      if (!d || !sel?.anchorNode || !d.contains(sel.anchorNode)) return;
      const at = sel.anchorNode.nodeType === Node.ELEMENT_NODE ? sel.anchorNode as Element : sel.anchorNode.parentElement;
      const line = at?.closest('div, p, li, h2, h3, h4');
      if (!line || line === d || !d.contains(line) || (line.textContent ?? '').trim()) return;
      let took = false;
      line.querySelectorAll<HTMLElement>('span').forEach((sp) => {
        if (!sp.style.backgroundColor) return;
        sp.style.backgroundColor = ''; took = true;
        if (!sp.getAttribute('style')?.trim()) sp.replaceWith(...sp.childNodes);
      });
      if (!took && !highlightOf(String(document.queryCommandValue('backColor') || ''))) return;
      if (!line.firstChild) line.appendChild(document.createElement('br'));
      // The cursor goes back inside the line (in the pen-colour span if there is one), and Chrome is told not to
      // highlight what's typed next.
      const into = line.querySelector('span') ?? line;
      const r = document.createRange(); r.selectNodeContents(into); r.collapse(true); sel.removeAllRanges(); sel.addRange(r);
      document.execCommand('styleWithCSS', false, 'true');
      document.execCommand('hiliteColor', false, 'transparent');
      setNow((o) => ({ ...o, hl: undefined }));
      changed();
    }, 0);
    if (mod && !e.shiftKey && k === 'k') { e.preventDefault(); openAsk(); return; }
    if (mod && !e.shiftKey && (k === 'b' || k === 'i' || k === 'u')) { e.preventDefault(); cmd(k === 'b' ? 'bold' : k === 'i' ? 'italic' : 'underline'); }
    else if (mod && e.shiftKey && k === 'h') { e.preventDefault(); cmd('hilite'); }
    else if (mod && e.shiftKey && k === 'x') { e.preventDefault(); cmd('strikeThrough'); }   // ⌘⇧X: strikethrough
    else if (e.key === 'Tab' && !mod && toCell(e.shiftKey)) e.preventDefault();
    else if (e.key === 'Tab') { e.preventDefault(); const box = e.currentTarget as HTMLElement; if (e.shiftKey ? outdentItem(box) : indentItem(box)) changed(); else cmd(e.shiftKey ? 'outdent' : 'indent'); }
    // Lists: "- " at the start of a line makes a bullet ("1. " stays as typed). ⌘⇧8 bullets and
    // ⌘⇧7 numbers too, pressed again to turn off.
    else if (mod && e.shiftKey && (e.code === 'Digit8' || e.code === 'Digit7')) { e.preventDefault(); cmd(e.code === 'Digit8' ? 'insertUnorderedList' : 'insertOrderedList'); }
    else if (e.key === ' ' && !mod) {
      const sel = getSelection(), n = sel?.anchorNode;
      const before = n && n.nodeType === Node.TEXT_NODE ? (n.textContent ?? '').slice(0, sel!.anchorOffset) : '';
      // A web address just typed becomes a link when the space after it goes in.
      const url = n && !n.parentElement?.closest('a') ? before.match(new RegExp('(?:^|[\\s\\u00a0])(' + URL_IN_TEXT.source + ')$', 'i'))?.[1] : null;
      const href = url ? linkHref(url) : null;
      if (href && url) {
        e.preventDefault();
        const r = document.createRange(); r.setStart(n!, sel!.anchorOffset - url.length); r.setEnd(n!, sel!.anchorOffset);
        const a = linkNode(document, href); r.surroundContents(a);
        const gap = document.createTextNode('\u00a0'); a.after(gap);
        const c = document.createRange(); c.setStartAfter(gap); c.collapse(true); sel!.removeAllRanges(); sel!.addRange(c);
        changed();
      } else if ((before === '-' || before === '*') && !n!.parentElement?.closest('li')) {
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
  // A picture resizes by dragging its bottom-right corner (the cursor shows it there). It keeps that width,
  // never wider than the note.
  const CORNER = 16;
  const corner = (img: Element, e: React.MouseEvent) => { const r = img.getBoundingClientRect(); return e.clientX > r.right - CORNER && e.clientY > r.bottom - CORNER; };
  const onImgMove = (e: React.MouseEvent) => {
    const t = e.target as HTMLElement;
    if (t.tagName === 'IMG') { t.style.cursor = corner(t, e) ? 'nwse-resize' : ''; }
  };
  const onImgDown = (e: React.MouseEvent) => {
    const img = e.target as HTMLImageElement, d = el.current;
    if (img.tagName !== 'IMG' || !d || !corner(img, e)) return;
    e.preventDefault();
    const cs = getComputedStyle(d), room = d.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    const x0 = e.clientX, w0 = img.getBoundingClientRect().width;
    img.classList.add('sizing');
    const move = (m: MouseEvent) => img.setAttribute('width', String(Math.round(Math.max(40, Math.min(room, w0 + m.clientX - x0)))));
    const up = () => { removeEventListener('mousemove', move); removeEventListener('mouseup', up); img.classList.remove('sizing'); changed(); };
    addEventListener('mousemove', move); addEventListener('mouseup', up);
  };
  const onPaste = (e: React.ClipboardEvent) => {
    const file = clipboardImage(e.clipboardData);
    // A web address pasted: over selected words it links them; on its own it goes in as a link.
    const plain = e.clipboardData.getData('text/plain').trim(), href = !file && /^(https?:\/\/|www\.|mailto:)\S+$/i.test(plain) ? linkHref(plain) : null;
    if (href) {
      e.preventDefault();
      const sel = getSelection();
      putLink(href, sel?.rangeCount ? sel.getRangeAt(0).cloneRange() : null, plain);
      return;
    }
    if (!file) {
      pasteRich(e); dressLinks();
      // Tags pasted in (copied from another note) go up to the header too.
      if (mentions?.onPick) el.current?.querySelectorAll<HTMLElement>('[data-s1-at]').forEach((sp) => {
        const m = /^([co]):([0-9a-f-]{36})$/i.exec(sp.dataset.s1At ?? '');
        if (m) mentions.onPick!({ kind: m[1].toLowerCase() as 'c' | 'o', id: m[2].toLowerCase(), label: (sp.textContent ?? '').replace(/^@/, '') });
        sp.remove();
      });
      changed(); return;
    }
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
  const box = <div ref={el} className={className + (big ? ' big' : '') + (free ? ' free' : '') + (tools ? ' tooled' : '')} contentEditable suppressContentEditableWarning role="textbox" aria-multiline="true"
    aria-label={label} data-ph={placeholder} spellCheck onInput={() => { changed(); lookAt(); }} onKeyDown={onKeyDown} onPaste={onPaste}
    onMouseMove={(e) => {
      if (images) onImgMove(e);
      // A drag that started beside a line end: it selects from that end (browsers can anchor it at the line's start).
      const c = endClick.current, sel = getSelection();
      if (!c || !(e.buttons & 1) || !sel?.focusNode || Math.hypot(e.clientX - c.x, e.clientY - c.y) <= 3) return;
      if (sel.anchorNode !== c.end.startContainer || sel.anchorOffset !== c.end.startOffset) sel.setBaseAndExtent(c.end.startContainer, c.end.startOffset, sel.focusNode, sel.focusOffset);
    }}
    onMouseDown={(e) => {
      if (images) { onImgDown(e); if (e.defaultPrevented) return; }
      // A plain click in the blank space right of a line: the cursor goes to that line's end (not its start). Set on
      // mouse-up, and only if the mouse didn't move, so a drag that starts there still selects text.
      const d = el.current;
      endClick.current = null;
      if (!d || e.button !== 0 || e.detail !== 1 || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return;
      const end = lineEndAt(d, e.clientX, e.clientY);
      if (end) endClick.current = { x: e.clientX, y: e.clientY, end };
    }}
    onMouseUp={(e) => {
      const c = endClick.current; endClick.current = null;
      const sel = getSelection();
      if (!c || !sel) return;
      if (Math.hypot(e.clientX - c.x, e.clientY - c.y) <= 3) { if (sel.isCollapsed) { sel.removeAllRanges(); sel.addRange(c.end); } return; }
      if (sel.focusNode && (sel.anchorNode !== c.end.startContainer || sel.anchorOffset !== c.end.startOffset)) sel.setBaseAndExtent(c.end.startContainer, c.end.startOffset, sel.focusNode, sel.focusOffset);
    }}
    onClick={(e) => { const a = (e.target as Element).closest('a'); if (a && (e.metaKey || e.ctrlKey)) { e.preventDefault(); window.open(a.href, '_blank', 'noopener,noreferrer'); } }}
    onBlur={() => setAt(null)} {...(mentions ? { 'aria-autocomplete': 'list' as const, 'aria-expanded': !!at && opts.length > 0 } : {})} />;
  const list = at && opts.length > 0 && createPortal(
    <ul className="at-list" role="listbox" aria-label="Tag a contact or opportunity" style={{ left: Math.min(at.x, innerWidth - 300), top: at.y }}>
      {opts.map((o, i) => (
        <li key={o.kind + o.id} role="option" aria-selected={i === hi} className={i === hi ? 'on' : ''}
          onMouseDown={(e) => { e.preventDefault(); pickAt(o); }} onMouseEnter={() => setHi(i)}>
          <span className="at-name">{o.label}</span>{o.sub && <span className="at-sub">{o.sub}</span>}
        </li>
      ))}
    </ul>, document.body);
  const keepFocus = (e: React.MouseEvent) => e.preventDefault();
  const bubble = on && !ask && createPortal(
    <div className="lk-bubble" style={{ left: Math.min(on.x, innerWidth - 340), top: on.y }} onMouseDown={keepFocus}>
      <a href={on.a.href} target="_blank" rel="noopener noreferrer" className="lk-url" title={on.a.href}>{on.a.href.replace(/^(https?:\/\/(www\.)?|mailto:)/, '').replace(/\/$/, '')}</a>
      <button type="button" onClick={() => openAsk(on.a)}>Change</button>
      <button type="button" onClick={() => unlink(on.a)}>Remove</button>
    </div>, document.body);
  const askBox = ask && createPortal(
    <form className="lk-ask" style={{ left: Math.min(ask.x, innerWidth - 340), top: ask.y }}
      onSubmit={(e) => {
        e.preventDefault();
        const href = linkHref(ask.url);
        if (!href) { toast('That doesn’t look like a web or email address.'); return; }
        const { range, a } = ask; setAsk(null);
        if (a) { a.setAttribute('href', href); dressLinks(); changed(); el.current?.focus({ preventScroll: true }); } else putLink(href, range);
      }}>
      <input autoFocus aria-label="Link address" placeholder="Paste or type a link" value={ask.url} spellCheck={false} autoComplete="off"
        onChange={(e) => setAsk({ ...ask, url: e.target.value })}
        onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); const r = ask.range; setAsk(null); el.current?.focus({ preventScroll: true }); if (r) { const s2 = getSelection(); s2?.removeAllRanges(); s2?.addRange(r); } } }}
        onBlur={() => setAsk(null)} />
      <button type="submit" className="btn sm primary" onMouseDown={keepFocus}>Add</button>
    </form>, document.body);
  const extra = <>{list}{bubble}{askBox}</>;
  if (!tools) return <>{box}{extra}</>;
  // The panel's buttons never take the cursor out of the note (mouse down is held back), so the selection stays put.
  const keep = (e: React.MouseEvent) => e.preventDefault();
  const panel = (
      <div className="rb-tools" style={bar && !toolsIn ? { right: 5 + bar } : undefined} role="toolbar" aria-label={`${label}: formatting`}>
        {/* Bold and bullets (also ⌘B, and "- " at a line's start). */}
        <button type="button" className={'rb-fmt' + (now.b ? ' on' : '')} aria-pressed={!!now.b} aria-label="Bold" title="Bold (⌘B)" onMouseDown={keep}
          onClick={() => { cmd('bold'); setNow((o) => ({ ...o, b: document.queryCommandState('bold') })); }}><b aria-hidden="true">B</b></button>
        <button type="button" className={'rb-fmt' + (now.ul ? ' on' : '')} aria-pressed={!!now.ul} aria-label="Bullets" title="Bullets (or type - at the start of a line)" onMouseDown={keep}
          onClick={() => { cmd('insertUnorderedList'); setNow((o) => ({ ...o, ul: document.queryCommandState('insertUnorderedList') })); }}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M10 6h10M10 12h10M10 18h10" /><circle cx="4.5" cy="6" r="1.3" fill="currentColor" stroke="none" /><circle cx="4.5" cy="12" r="1.3" fill="currentColor" stroke="none" /><circle cx="4.5" cy="18" r="1.3" fill="currentColor" stroke="none" /></svg></button>
        <span className="rb-sep" aria-hidden="true" />
        {HIGHLIGHTS.map(([n, c]) => (
          <button key={n} type="button" className={'rb-hl' + (now.hl === c ? ' on' : '')} style={{ background: c }} aria-pressed={now.hl === c}
            aria-label={`${n} highlight`} title={`${n} highlight`} onMouseDown={keep} onClick={() => highlight(c)} />
        ))}
        <button type="button" className="rb-hl rb-off" aria-label="No highlight" title="No highlight" onMouseDown={keep} onClick={unhighlight} />
        <span className="rb-sep" aria-hidden="true" />
        <span className="rb-penbox" ref={penBox}>
          <button type="button" className="rb-pen" aria-haspopup="true" aria-expanded={pens} aria-label="Pen colour" title="Pen colour" onMouseDown={keep} onClick={() => setPens(!pens)}>
            A<i style={{ background: now.pen ?? 'var(--ink)' }} /></button>
          {pens && (
            <span className="rb-pens">
              {PENS.map(([n, c]) => <button key={n} type="button" className={'rb-pencol' + (now.pen === c ? ' on' : '')} style={{ background: c }} aria-label={`${n} pen`} title={n} onMouseDown={keep} onClick={() => pen(c)} />)}
            </span>
          )}
        </span>
      </div>
  );
  return (
    <div className={'rb-wrap' + (sticky ? ' sticky' : '')}>
      {box}{extra}
      {toolsIn ? createPortal(panel, toolsIn) : panel}
    </div>
  );
}
