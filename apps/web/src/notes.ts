// Initial Call notes: the starting template, cleaning pasted or loaded text,
// and turning the notes into clean plain text for EFFI.
//
// Notes are rich text. Only plain formatting is allowed: paragraphs, bold,
// italic, underline, lists, headings and the yellow highlight. No attribute
// of any kind survives cleaning, so nothing in a note can run, load or link.
// (The server cleans every save again; this copy is for what is shown.)

const HL = 'background-color: rgb(255, 242, 122);';
const hl = (inner: string) => `<span style="${HL}">${inner}</span>`;

export function template(today: Date): string {
  const d = `${String(today.getDate()).padStart(2, '0')}.${String(today.getMonth() + 1).padStart(2, '0')}.${String(today.getFullYear()).slice(2)}`;
  const li = (label: string, rest = ': ') => `<li><b>${label}</b>${rest}</li>`;
  return [
    '<h4>Deal Summary – <i>Goals &amp; Objectives - Notes for CA / LP’s</i></h4>',
    '<ul><li><br></li></ul>',
    `<h4>Call Notes: ${d}</h4>`,
    '<ul><li><br></li></ul>',
    '<h4>Property Assets</h4>',
    `<ul><li><b>(1) PPR</b><ul><li>Address</li>${li('(Val) Client Estimate', ':')}${li('Lender', ':')}${li('Loan Balance', ': $')}${li('Rental Income', ': $ p.w.')}${li('Title Ownership', ':')}</ul></li></ul>`,
    '<h4>Income/Employment</h4>',
    '<ul><li><b>Name</b>: Occupation<ul><li>$ + Super</li></ul></li></ul>',
    '<p><i>*Anything interesting about your payslip? Deductions.. etc</i><br><i>Sole Traders: Tax Returns &amp; NOA</i><br><i>Company: ITR, CTR, Financials? Any Trust Structures? Liabilities?</i></p>',
    '<p><b>Other income</b>: <br><i>Payments, Tax Benefits, Significant Assets, Recreational Vehicles, Shares, Managed Funds, Additional Super Contributions.</i></p>',
    '<p><b>Current Banking</b>: <br><b>Australian Citizens</b>: <br><b>Hold a DL &amp; Passport</b>: <br><b>Net Cash Position</b>: $<br><b>Desired Purchase Price</b>: $<br><b>Guarantor</b>: Gov / Family</p>',
    '<h4>Debts &amp; Liabilities</h4>',
    `<ul>${li('Vehicle Loans', ': $ (Monthly Repayment: )')}${li('Credit Card', ': $ Limit (Balance: )')}${li('Study Debt/HECS')}${li('Tax Debt')}${li('Child Support')}${li('School Fees')}${li('Private Health Care')}<li><b>Dependants</b>:<ul><li>X (DOB: )</li></ul></li></ul>`,
    `<p>${hl('<i>*Confirm Meeting, and Doc Completion</i>')}</p>`,
  ].join('');
}

const KEEP = new Set(['P', 'DIV', 'BR', 'B', 'STRONG', 'I', 'EM', 'U', 'UL', 'OL', 'LI', 'H2', 'H3', 'H4']);
const DROP = new Set(['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'TEMPLATE', 'SVG', 'MATH', 'NOSCRIPT', 'TITLE', 'TEXTAREA', 'SELECT', 'HEAD', 'META', 'LINK', 'BASE', 'IMG', 'VIDEO', 'AUDIO', 'CANVAS', 'INPUT', 'BUTTON']);
const HEADING: Record<string, string> = { H1: 'h2', H5: 'h4', H6: 'h4' };
const yellow = (c: string) => /rgb\(\s*255,\s*(242|255),\s*(122|0)\s*\)|#fff27a|#ffff00|^yellow$/i.test(c);

// Rebuilds the text from scratch out of allowed pieces only. The input is
// parsed into an inert document: nothing in it runs or loads while we read it.
export function cleanHtml(html: string): string {
  if (!html) return '';
  const src = new DOMParser().parseFromString(`<!doctype html><body>${html}`, 'text/html');
  const doc = src.implementation.createHTMLDocument('');
  const copy = (from: Node, to: Node) => {
    from.childNodes.forEach((n) => {
      if (n.nodeType === Node.TEXT_NODE) { to.appendChild(doc.createTextNode(n.nodeValue ?? '')); return; }
      if (n.nodeType !== Node.ELEMENT_NODE) return;
      const el = n as HTMLElement;
      const tag = el.tagName;
      if (DROP.has(tag)) return;
      let into: Node = to;
      const wrap = (name: string) => { const w = doc.createElement(name); into.appendChild(w); into = w; };
      if (tag === 'SPAN' || tag === 'MARK' || tag === 'FONT') {
        // Pasted text (from Google Docs, say) carries its formatting as styles: keep bold, italic, underline and highlight.
        const s = el.style;
        if (tag === 'MARK' || yellow(s.backgroundColor)) { const w = doc.createElement('span'); w.setAttribute('style', HL); into.appendChild(w); into = w; }
        if (/^(bold|[6-9]00)$/.test(s.fontWeight)) wrap('b');
        if (s.fontStyle === 'italic') wrap('i');
        if (/underline/.test(s.textDecoration + s.textDecorationLine)) wrap('u');
      } else if ((tag === 'B' || tag === 'STRONG') && /^(normal|[1-4]00)$/.test(el.style.fontWeight)) {
        // Google Docs wraps a whole paste in a "bold" tag that isn't bold.
      } else if (KEEP.has(tag)) wrap(tag.toLowerCase());
      else if (HEADING[tag]) wrap(HEADING[tag]);
      else if (tag === 'TR' || tag === 'BLOCKQUOTE' || tag === 'PRE' || tag === 'SECTION' || tag === 'ARTICLE') wrap('div');
      copy(el, into);
      if (tag === 'TD' || tag === 'TH') into.appendChild(doc.createTextNode(' '));
    });
  };
  copy(src.body, doc.body);
  return doc.body.innerHTML;
}

// Clean plain text: headings on their own lines, bullets as dashes, nested
// bullets indented. This is what "Copy for EFFI" puts on the clipboard, so
// the formatting can't break when pasted.
export function toPlainText(root: Node): string {
  const lines: string[] = [];
  let line = '';
  let prefix = '';
  const flush = () => { if (line.trim() || prefix) lines.push((prefix + line.replace(/\s+/g, ' ').trim()).trimEnd()); line = ''; prefix = ''; };
  const walk = (node: Node, depth: number, counter: { n: number } | null) => {
    node.childNodes.forEach((n) => {
      if (n.nodeType === Node.TEXT_NODE) { line += n.nodeValue ?? ''; return; }
      if (n.nodeType !== Node.ELEMENT_NODE) return;
      const tag = (n as Element).tagName;
      if (tag === 'BR') { flush(); return; }
      if (tag === 'UL' || tag === 'OL') { flush(); walk(n, depth + 1, tag === 'OL' ? { n: 0 } : null); flush(); return; }
      if (tag === 'LI') {
        flush();
        prefix = '  '.repeat(Math.max(0, depth - 1)) + (counter ? `${++counter.n}. ` : '- ');
        walk(n, depth, null);
        flush();
        return;
      }
      if (/^H[1-6]$/.test(tag)) { flush(); lines.push(''); walk(n, depth, null); flush(); return; }
      if (tag === 'P' || tag === 'DIV') { flush(); walk(n, depth, null); flush(); return; }
      walk(n, depth, counter);
    });
  };
  walk(root, 0, null);
  flush();
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
