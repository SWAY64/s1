import { cleanHtml } from './notes';

// Turns an old Fact Find (one rich text page, from Sam's call template) into the new Fact Find's
// answers. Lines the template labels ("Current Banking: Westpac") go into their own questions; the
// rest of each part of the page goes into that section's notes, formatting kept. Anything before
// the first heading, or under a heading the new Fact Find doesn't have, goes to the bottom of Call
// Notes under "From the old Fact Find: not placed". The template's own empty prompts are dropped.
// Nothing typed is lost: the old page itself is also kept with the Fact Find (legacy).
export type Vals = Record<string, string>;

type Part = 'deal' | 'call' | 'prop' | 'emp' | 'debt' | 'loose';
const partOf = (heading: string): Part => {
  const h = heading.toLowerCase();
  if (/deal summary|lending summary|goals|objective/.test(h)) return 'deal';
  if (/call notes/.test(h)) return 'call';
  if (/propert/.test(h)) return 'prop';
  if (/income|employment/.test(h)) return 'emp';
  if (/debts|liabilit/.test(h)) return 'debt';
  return 'loose';
};

const norm = (t: string) => t.replace(/ /g, ' ').replace(/\s+/g, ' ').trim();
const key = (t: string) => norm(t).toLowerCase().replace(/[:\s$]+$/, '');
// The template's own words: prompts and empty answers. Dropped, not carried across.
const TEMPLATE = new Set([
  '*anything interesting about your payslip? deductions.. etc', 'sole traders: tax returns & noa',
  'company: itr, ctr, financials? any trust structures? liabilities?', 'other income',
  'payments, tax benefits, significant assets, recreational vehicles, shares, managed funds, additional super contributions.',
  '*confirm meeting, and doc completion', 'name: occupation', '+ super', '$ + super', 'occupation', '(1) ppr', 'address',
  'x (dob: )', 'dependants', 'guarantor: gov / family',
].map(key));
const EMPTY = new Set(['', '$', '$ p.w.', 'p.w.', 'gov / family', '$ (monthly repayment: )', '$ limit (balance: )', 'x (dob: )', '$ + super']);
const blank = (value: string) => EMPTY.has(norm(value).toLowerCase());

// Labels the template uses, and where their answers go now.
const PROFILE: [RegExp, string][] = [
  [/^current bank/i, 'snap.bank'],
  [/^(australian )?citizen/i, 'app.cit.0'],   // the primary's Citizenship
  [/^(hold a )?dl\b|passport/i, 'snap.ids'],
  [/^net cash/i, 'snap.cash'],
  [/^deposit/i, 'snap.dep'],
  [/^(desired )?purchase price|^desired purchase/i, 'snap.price'],
  [/^guarantor/i, 'snap.guar'],
];
// Debts & Liabilities lines: which tick they are now.
const DEBT: [RegExp, string][] = [
  [/vehicle|car loan/i, 'Car loan'], [/credit card/i, 'Credit card'], [/personal loan/i, 'Personal loan'],
  [/hecs|study debt/i, 'HECS'], [/tax debt/i, 'Tax debt'], [/buy now|bnpl|afterpay/i, 'Buy now pay later'], [/^rent/i, 'Rent'],
  [/child support/i, 'Child support'], [/school fees/i, 'School fees'], [/private health/i, 'Private health'],
];
// Property lines: the first property's answers.
const PROPERTY: [RegExp, string][] = [[/client estimate|^\(?val/i, 'value'], [/^lender/i, 'lender'], [/loan balance/i, 'owing']];

// A money answer the new Fact Find keeps as digits: only when it's plainly one amount ("$500,000", "500k").
const amount = (t: string) => {
  const m = norm(t).match(/^\$?\s*(\d[\d,]*(?:\.\d+)?)\s*(k|m)?$/i);
  if (!m) return '';
  const n = Number(m[1].replace(/,/g, '')) * (m[2]?.toLowerCase() === 'k' ? 1e3 : m[2] ? 1e6 : 1);
  return Math.round(n).toLocaleString('en-AU');
};

export function mapLegacy(html: string): Vals {
  const vals: Vals = {};
  const src = new DOMParser().parseFromString(`<!doctype html><body>${cleanHtml(html)}`, 'text/html');
  const body = src.body;
  // Lines broken with <br> become one paragraph each, so each line can be placed on its own.
  for (const p of [...body.querySelectorAll('p, div')]) {
    if (!p.querySelector('br') || p.querySelector('p, div, ul, ol')) continue;
    const lines: Node[][] = [[]];
    for (const n of [...p.childNodes]) { if (n.nodeName === 'BR') lines.push([]); else lines[lines.length - 1].push(n); }
    for (const l of lines) { const np = src.createElement('p'); l.forEach((n) => np.appendChild(n)); p.before(np); }
    p.remove();
  }
  const parts: Record<Part, string[]> = { deal: [], call: [], prop: [], emp: [], debt: [], loose: [] };
  const extra: Record<Part, string[]> = { deal: [], call: [], prop: [], emp: [], debt: [], loose: [] };
  const debts = new Set<string>();
  let part: Part = 'loose';
  let props = 0;
  const put = (k: string, v: string) => { vals[k] = vals[k] ? `${vals[k]}; ${v}` : v; };

  // One line of the page (a paragraph, or a list item's own words). True when it was placed in a question
  // (or was only the template's words), so it's taken out of the notes.
  const place = (text: string, nested = false): boolean => {
    const t = norm(text);
    if (!t) return true;
    if (/^\(\d+\)/.test(t)) props++;   // "(1) PPR", "(2) INV": a property starts
    if (TEMPLATE.has(key(t))) return true;
    const m = t.match(/^([^:]{2,48}):\s*([\s\S]*)$/);
    if (!m) return false;
    const label = m[1], value = norm(m[2]);
    if (blank(value)) {
      // "Study Debt/HECS:" with its details in sub-points: ticked, and kept (with them) in the notes.
      if (!nested) return true;
      const d = DEBT.find(([re]) => re.test(label));
      if (d) debts.add(d[1]);
      return false;
    }
    for (const [re, k] of PROFILE) if (re.test(label)) {
      if (k === 'app.cit.0') { put(k, /^yes\b\.?$/i.test(value) ? 'Australian citizen' : value); return true; }
      if (k === 'snap.guar' && /^(no|nil|none)\.?$/i.test(value)) { put(k, 'No'); return true; }
      put(k, value.replace(/^\$\s*/, '')); return true;
    }
    if (/^other income/i.test(label)) { extra.emp.push(`<p><b>Other income</b>: ${esc(value)}</p>`); return true; }
    if (part === 'debt' || DEBT.some(([re]) => re.test(label))) {
      const d = DEBT.find(([re]) => re.test(label));
      // Ticked; in the Debts part the line stays where it was in the notes, elsewhere it's moved into them.
      if (d) { if (!/^(no|nil|none|n\/a)\.?$/i.test(value)) debts.add(d[1]); if (part === 'debt') return false; extra.debt.push(`<p><b>${esc(label)}</b>: ${esc(value)}</p>`); return true; }
    }
    if (part === 'prop' && props <= 1) {
      const pr = PROPERTY.find(([re]) => re.test(label));
      const a = pr && amount(value);
      if (pr && (pr[1] === 'lender' || a)) {
        vals[`prop.list.0.${pr[1]}`] = pr[1] === 'lender' ? value : a || '';
        if (pr[1] !== 'value') vals['prop.list.0.loan'] = 'Has a loan';
        return true;
      }
    }
    return false;
  };
  const esc = (t: string) => t.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!);

  // A list: each item's own words are a line; items placed in a question come out, nested lists stay.
  const doList = (list: Element) => {
    for (const li of [...list.children]) {
      const nested = [...li.children].filter((c) => /^(UL|OL)$/.test(c.tagName));
      const own = [...li.childNodes].filter((n) => !nested.includes(n as Element));
      const words = own.map((n) => n.textContent ?? '').join('');
      nested.forEach(doList);
      if (place(words, nested.some((n) => n.isConnected && !!n.textContent?.trim()))) {
        own.forEach((n) => n.parentNode?.removeChild(n));
        if (!li.textContent?.trim()) li.remove();
        else if (nested.length) li.replaceWith(...nested.flatMap((ul) => [...ul.children]));   // its sub-items move up
      }
    }
    if (!list.children.length) list.remove();
  };

  for (const el of [...body.children]) {
    const tag = el.tagName;
    const words = norm(el.textContent ?? '');
    // A heading (or a line that's only a bold title) starts a part of the page.
    // ("Call Notes (Ongoing)" in bold at the start of a line counts too.)
    const lead = tag === 'P' && /^(B|STRONG)$/.test(el.firstElementChild?.tagName ?? '') && words.startsWith(norm(el.firstElementChild!.textContent ?? '')) ? norm(el.firstElementChild!.textContent ?? '') : '';
    const titled = !!lead && partOf(lead) !== 'loose' && words.length < 60 && !words.includes(':');
    if (/^H[2-4]$/.test(tag) || titled) {
      const next = partOf(words);
      if (next !== 'loose' || /^H/.test(tag)) {
        part = next;
        if (part === 'prop') props = 0;
        // Call Notes headings carry the date (or "Ongoing"): kept as a bold line at that point in the notes.
        if (part === 'call' && /\d|ongoing/i.test(words)) parts.call.push(`<p><b>${esc(words)}</b></p>`);
        if (part === 'loose') parts.loose.push(`<p><b>${esc(words)}</b></p>`);
        continue;
      }
    }
    if (tag === 'UL' || tag === 'OL') { doList(el); if (body.contains(el)) parts[part].push(el.outerHTML); continue; }
    if (place(el.textContent ?? '')) continue;
    if (words) parts[part].push(el.outerHTML);
  }

  const join = (p: Part) => [...parts[p], ...extra[p]].join('');
  const added: string[] = [];
  if (join('deal')) vals['deal.note'] = join('deal');
  if (join('emp')) { vals['emp.0.note'] = join('emp'); vals['emp.0.note#open'] = '1'; }
  if (join('prop') || Object.keys(vals).some((k) => k.startsWith('prop.'))) {
    added.push('prop');
    vals['prop.list#'] = '1';
    if (join('prop')) { vals['prop.list.0.note'] = join('prop'); vals['prop.list.0.note#open'] = '1'; }
  }
  if (debts.size || join('debt')) {
    added.push('debt');
    if (debts.size) vals['debt.kinds'] = [...debts].join('|');
    if (join('debt')) vals['debt.note'] = join('debt');
  }
  // A Call Notes date with nothing under it (the template's empty heading) isn't kept.
  if (parts.call.every((h) => /^<p><b>[^<]*<\/b><\/p>$/.test(h)) && !extra.call.length) parts.call = [];
  let call = join('call');
  if (join('loose')) call += `<p><b>From the old Fact Find: not placed</b></p>${join('loose')}`;
  if (call) vals['call.text'] = call;
  if (added.length) vals['#added'] = added.join('|');
  return vals;
}

// People already linked as co-applicants (or a spouse) become the Applicants answers, linked to them.
export type Rel = { id: string; contact_id: string; name: string; label: string };
export function applicantsFrom(rels: Rel[], have: Vals): Vals {
  if (have['app.p_name'] || have['app.more#']) return {};
  const vals: Vals = {};
  const isPartner = (l: string) => /spouse|wife|husband|de ?facto|partner|engaged|fianc/i.test(l);
  const applying = rels.filter((r) => /^(co-applicant|primary applicant)/i.test(r.label) || /^(spouse|de facto)$/i.test(r.label));
  const partner = applying.find((r) => isPartner(r.label));
  if (partner) {
    Object.assign(vals, { 'app.status': /de ?facto|partner|engaged|fianc/i.test(partner.label) ? 'De facto' : 'Married', 'app.joint': 'Yes', 'app.p_name': partner.name, 'app.p_name#ok': partner.name, 'app.p_name#id': partner.contact_id, 'app.p_name#rel': partner.id });
  }
  const more = applying.filter((r) => r !== partner);
  more.forEach((r, i) => {
    const rel = r.label.match(/\(([^)]+)\)/)?.[1] ?? '';
    const pick = /parent|mum|dad|mother|father/i.test(rel) ? 'Parent' : /son|daughter|child/i.test(rel) ? 'Child' : /brother|sister|sibling/i.test(rel) ? 'Sibling' : /friend/i.test(rel) ? 'Friend' : /business/i.test(rel) ? 'Business partner' : rel ? 'Other' : '';
    Object.assign(vals, { [`app.more.${i}.name`]: r.name, [`app.more.${i}.name#ok`]: r.name, [`app.more.${i}.name#id`]: r.contact_id, [`app.more.${i}.name#rel`]: r.id, ...(pick ? { [`app.more.${i}.rel`]: pick } : {}) });
  });
  if (more.length) vals['app.more#'] = String(more.length);
  return vals;
}

// The old page's "Additional Applicants" (or Applicants / Co-applicants / Spouse) part: each person's
// relationship, name, mobile and email. Nothing is linked here; the Fact Find shows Link or + Create beside each.
export type OldApplicant = { name: string; rel: string; spouse: boolean; mobile: string; email: string };
const PHONE = /(?:\+?61\s?|0)4(?:[\s-]?\d){8}/, EMAIL = /[^\s@<>()]+@[^\s@<>()]+\.[a-z]{2,}/i;
const relOf = (t: string) => /wife|husband|spouse|partner|de ?facto|fianc/i.test(t) ? 'Spouse' : /\b(mum|mom|mother|dad|father|parent)s?\b/i.test(t) ? 'Parent'
  : /\b(son|daughter|child)\b/i.test(t) ? 'Child' : /\b(brother|sister|sibling)\b/i.test(t) ? 'Sibling' : /friend/i.test(t) ? 'Friend' : /business/i.test(t) ? 'Business partner' : '';
export function oldApplicants(html: string): OldApplicant[] {
  if (!html.trim()) return [];
  const body = new DOMParser().parseFromString(`<!doctype html><body>${cleanHtml(html)}`, 'text/html').body;
  const out: OldApplicant[] = [];
  const isHead = (el: Element) => /^H[1-4]$/.test(el.tagName) || (el.tagName === 'P' && /^(B|STRONG)$/.test(el.firstElementChild?.tagName ?? '') && norm(el.textContent ?? '').length < 60 && norm(el.firstElementChild!.textContent ?? '') === norm(el.textContent ?? '').replace(/:$/, ''));
  // One person from their lines: the relationship word, then name / mobile / email in any order.
  const person = (lines: string[], relHint = '') => {
    let rel = relOf(relHint), name = '', mobile = '', email = '';
    for (const raw of lines) {
      let t = norm(raw);
      const ph = t.match(PHONE)?.[0], em = t.match(EMAIL)?.[0];
      if (ph && !mobile) { mobile = ph; t = t.replace(ph, ''); }
      if (em && !email) { email = em; t = t.replace(em, ''); }
      t = t.replace(/\([^)]*\)/g, '').replace(/^[\s\-–:•,]+|[\s\-–:•,]+$/g, '').trim();
      if (!t) continue;
      // "Brother: Declan Smith" or "Brother - Declan Smith"
      const m = t.match(/^([A-Za-z ]{3,20}?)\s*[:\-–]\s*(.+)$/);
      if (m && relOf(m[1])) { rel = rel || relOf(m[1]); t = m[2].trim(); }
      else if (relOf(t) && t.split(' ').length <= 2) { rel = rel || relOf(t); continue; }
      if (!name && /^[A-Za-z'’\-]+(\s+[A-Za-z'’\-]+){1,3}$/.test(t)) name = t;
    }
    if (name) out.push({ name, rel: rel === 'Spouse' ? '' : rel, spouse: rel === 'Spouse', mobile, email });
  };
  const kids = [...body.children];
  for (let i = 0; i < kids.length; i++) {
    if (!isHead(kids[i]) || !/applicant|spouse|partner/i.test(kids[i].textContent ?? '')) continue;
    for (let j = i + 1; j < kids.length && !isHead(kids[j]); j++) {
      const el = kids[j];
      if (/^(UL|OL)$/.test(el.tagName)) {
        for (const li of [...el.children]) {
          const sub = [...li.querySelectorAll(':scope > ul > li, :scope > ol > li')].map((x) => x.textContent ?? '');
          const own = [...li.childNodes].filter((n) => !/^(UL|OL)$/.test(n.nodeName)).map((n) => n.textContent ?? '').join(' ');
          if (sub.length) person(sub, own); else person([own]);
        }
      } else if (norm(el.textContent ?? '')) person([el.textContent ?? '']);
    }
  }
  return out;
}

// Those people as Applicants answers, added to what's there (nobody already named is added twice).
export function addOldApplicants(vals: Vals, people: OldApplicant[]): Vals {
  const out = { ...vals };
  const named = new Set([out['app.p_name'], ...Array.from({ length: Number(out['app.more#'] ?? '0') }, (_, i) => out[`app.more.${i}.name`])].filter(Boolean).map((x) => x!.trim().toLowerCase()));
  let n = Number(out['app.more#'] ?? '0');
  for (const p of people) {
    if (named.has(p.name.toLowerCase())) continue;
    named.add(p.name.toLowerCase());
    if (p.spouse && !out['app.p_name']) {
      if (!out['app.status']) out['app.status'] = 'Married';
      if (!out['app.joint']) out['app.joint'] = 'Yes';
      Object.assign(out, { 'app.p_name': p.name, ...(p.mobile ? { 'app.p_mobile': p.mobile } : {}), ...(p.email ? { 'app.p_email': p.email } : {}) });
      continue;
    }
    Object.assign(out, { [`app.more.${n}.name`]: p.name, ...(p.mobile ? { [`app.more.${n}.mobile`]: p.mobile } : {}), ...(p.email ? { [`app.more.${n}.email`]: p.email } : {}),
      ...(p.rel || p.spouse ? { [`app.more.${n}.rel`]: p.rel || 'Other' } : {}) });
    n++;
  }
  if (n) out['app.more#'] = String(n);
  return out;
}
