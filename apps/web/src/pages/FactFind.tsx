import { Fragment, isValidElement, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, type Contact, type ContactDetail, type RecDetail, type Relationship } from '../api';
import { cleanHtml, toPlainText } from '../notes';
import { toast } from '../toast';
import { RichBox } from '../components/RichBox';
import { addOldApplicants, applicantsFrom, mapLegacy, oldApplicants } from '../ffLegacy';
import { badgeName } from '../badges';

// The Fact Find. Free-text call notes at the top; below, short sections that stay closed until
// needed and open further questions depending on the answers. Saved as you type, encrypted with
// the opportunity: one Fact Find per Lead or Deal, the same one whichever applicant opens it, with
// the primary applicant first. A later loan for the same people starts as a copy of their latest.
// People and companies typed in
// are linked (or created) in S1 when you say so: people in Connections, companies on the Company
// card. Money stays in the Fact Find only. An old Fact Find (one page of notes) is made into these
// answers the first time it's opened; the old page is kept with it.

type Vals = Record<string, string>;
type Get = (k: string) => string;
type Q =
  | { t: 'chips' | 'multi'; k: string; label: string; options: string[]; when?: (g: Get) => boolean; alone?: string[]; extra?: string[]; fx?: string; chain?: string[]; inChain?: boolean }   // extra: shown as a dashed "+ …" add-on until picked
  // opens: + buttons beside it that each add another question (when it applies); quiet: added only from such a button.
  | { t: 'money' | 'text' | 'date' | 'number'; k: string; label: string; when?: (g: Get) => boolean; suffix?: string; units?: string[]; pay?: boolean; dollar?: boolean; sources?: boolean; taxret?: boolean; tally?: (g: Get) => React.ReactNode; opens?: [string, string, ((g: Get) => boolean)?][]; quiet?: boolean; addable?: string; to?: 'contact'; link?: 'company' | 'person'; wide?: boolean; hint?: string; fx?: string; addr?: boolean }
  | { t: 'rows'; k: string; label: string; add: string; qs: Q[]; when?: (g: Get) => boolean; title: (g: Get, i: number) => string; named?: boolean; zero?: boolean }
  | { t: 'note'; k: string; label: string; when?: (g: Get) => boolean; big?: boolean; ask?: (g: Get) => string[]; tucked?: boolean }
  | { t: 'title'; k: string; label: string; when?: (g: Get) => boolean }
  | { t: 'pinc'; k: string; label: string; when?: (g: Get) => boolean; kinds?: string[]; noAmt?: boolean; noPer?: boolean; quietAdd?: boolean; add?: string }   // noAmt: just what it is and a note (Benefits, Deductions)
  | { t: 'tick'; k: string; label: string; text: string; when?: (g: Get) => boolean }
  | { t: 'whose'; k: string; label: string; when?: (g: Get) => boolean; always?: boolean }   // always: show even for one applicant
  | { t: 'show'; k: string; label: string; show: (g: Get) => string; fx?: string; when?: (g: Get) => boolean };
type Input = Extract<Q, { t: 'money' | 'text' | 'date' | 'number' }>;
type Section = { k: string; title: string; summary: (g: Get, names: string[], slots: number[]) => string; qs: Q[]; each?: boolean; free?: boolean; optional?: boolean };

const yes = ['Yes', 'No'];
const has = (v: string, o: string) => v.split('|').includes(o);
const coupledG = (g: Get) => g('status') === 'Married' || g('status') === 'De facto';
const spouseOn = (g: Get) => coupledG(g) && g('joint') === 'Yes';
// Amounts get thousands commas as they're typed: 5000 → 5,000 (cents kept if typed).
// In a $ box's words, numbers of 1,000 or more get their commas as they're typed ("50000 savings" → "50,000 savings").
const commasIn = (t: string) => t.replace(/\d[\d,]*(\.\d+)?/g, (m, dec: string | undefined) => {
  const digits = m.slice(0, dec ? -dec.length : undefined).replace(/,/g, '');
  return digits.length < 4 ? m : Number(digits).toLocaleString('en-AU') + (dec ?? '');
});
const commas = (v: string) => {
  const t = v.replace(/[^\d.]/g, '');
  if (!t) return '';
  const [whole, ...rest] = t.split('.');
  return Number(whole || 0).toLocaleString('en-AU') + (rest.length ? '.' + rest.join('').slice(0, 2) : '');
};
// How many of each period in a year (for yield).
const PER_YEAR: Record<string, number> = { '/week': 52, '/fortnight': 26, '/month': 12, '/year': 1 };
const money = (v: string) => (v ? '$' + Number(v.replace(/[^\d.]/g, '') || 0).toLocaleString('en-AU') : '');
// Titles in Title Case ("Net Cash Position"), leaving short joining words and shorthand (DL, CA, NOA) as they are.
const SMALL = new Set(['a', 'an', 'and', 'or', 'of', 'for', 'in', 'to', 'the', 'per', 'on', 'with']);
const tc = (t: string) => t.split(' ').map((w, i) => (i > 0 && SMALL.has(w) ? w : w.replace(/^([(“"]?)([a-z])/, (_, p, c) => p + c.toUpperCase()))).join(' ');
// Choices (buttons and dropdowns) shown in Title Case, hyphenated words too (Self-Employed). What's stored stays as written.
const tco = (t: string) => tc(t).replace(/-([a-z])/g, (_, c: string) => '-' + c.toUpperCase());
// + buttons: the + says "add", so the word itself is left off ("Add a dependant" → "+ Dependant").
const plus = (t: string) => '+ ' + tco(t.replace(/^add (an? )?/i, ''));
const join = (...xs: (string | false | undefined)[]) => xs.filter(Boolean).join(' · ');

// PAYG (a wage), then which: full-time, part-time or casual.
const isPAYG = (g: Get) => g('type') === 'PAYG';
const isSE = (g: Get) => g('type') === 'Self-employed';
// Base pay Calc: how they gave it. Turned into a year's base salary (before tax, plus super), which goes into Base.
// Calc: an amount per hour, week, fortnight or month, and (one or neither) After Tax or Including Super.
const PAY_PER: [string, string, number][] = [['hour', '/hour', 0], ['wk', '/week', 52], ['fn', '/fortnight', 26], ['mo', '/month', 12]];
// Hours worked, per week, fortnight or month (for an hourly rate).
const HRS_PER: [string, string, number][] = [['wk', '/week', 52], ['fn', '/fortnight', 26], ['mo', '/month', 12]];
const SG = 0.12;   // super guarantee, 12% from 1 July 2025
// Tax on a year's pay, 2026–27 resident rates (16% band now 15%), less the low income tax offset, plus 2% Medicare.
const takeHome = (g: number) => {
  const tax = g <= 18200 ? 0 : g <= 45000 ? (g - 18200) * 0.15 : g <= 135000 ? 4020 + (g - 45000) * 0.3 : g <= 190000 ? 31020 + (g - 135000) * 0.37 : 51370 + (g - 190000) * 0.45;
  const lito = g <= 37500 ? 700 : g <= 45000 ? 700 - (g - 37500) * 0.05 : g <= 66667 ? 325 - (g - 45000) * 0.015 : 0;
  return g - Math.max(0, tax - lito) - g * 0.02;
};
// The year's base salary (before tax, not counting super) for an amount given one of the PAY ways.
const yearly = (amt: number, per: string, hours: number, adj: string) => {
  if (!amt) return 0;
  const n = PAY_PER.find(([k]) => k === per)?.[2] || 0;
  const year = amt * (per === 'hour' ? hours : n);   // hours: worked in a year (from the hours box and how often)
  if (adj === 'pkg') return year / (1 + SG);   // including super: take the super out
  if (adj !== 'net') return year;
  let lo = 0, hi = 3_000_000;   // after tax: find the pay that leaves that much a year after tax
  for (let i = 0; i < 60; i++) { const mid = (lo + hi) / 2; if (takeHome(mid) < year) lo = mid; else hi = mid; }
  return hi;
};
const dollars = (n: number) => '$' + Math.round(n).toLocaleString('en-AU');
// The last choice in each "what it is" list (benefits, deductions, rental income): "Other", whose label is typed.
const FREE = 'Other';
// Width of a label in the 13px medium label style, so a list's labels can share one width (their notes line up).
let measureCtx: CanvasRenderingContext2D | null = null;
const labelWidth = (t: string) => {
  measureCtx ??= document.createElement('canvas').getContext('2d');
  if (!measureCtx) return 0;
  measureCtx.font = `500 13px ${getComputedStyle(document.body).fontFamily}`;
  return measureCtx.measureText(t).width;
};
const kindName = (kind: string, typed: string, label: string, first: string) => kind === FREE ? typed.trim() || FREE : tco(kind || first);
const EMPLOYMENT: Q[] = [
  // One line: pick how they earn and it's set as a label, then the next choices appear beside it (and so on).
  { t: 'chips', k: 'type', label: 'Employment', options: ['PAYG', 'Self-employed', 'Not working'], chain: ['basis', 'structure', 'nw', 'retire'] },
  // Under the first choice, before Occupation: PAYG's basis, Self-Employed's structure, or why not working.
  { t: 'chips', k: 'basis', label: 'Basis', options: ['Full-time', 'Part-time', 'Casual', 'Contract'], inChain: true, when: isPAYG },
  // A company and a trust can go together; a sole trader is on their own. Each gets its own name.
  { t: 'multi', k: 'structure', label: 'Structure', options: ['Sole trader', 'Company', 'Trust'], alone: ['Sole trader'], extra: ['Trust'], inChain: true, when: (g) => g('type') === 'Self-employed' },
  { t: 'chips', k: 'nw', label: 'Situation', options: ['Retired', 'Unemployed'], inChain: true, when: (g) => g('type') === 'Not working' },
  { t: 'chips', k: 'retire', label: 'Retirement income', options: ['Age Pension', 'Self-funded'], inChain: true, when: (g) => g('type') === 'Not working' && g('nw') === 'Retired' },
  { t: 'text', k: 'job', label: 'Occupation', opens: [['employer', 'Employer', isPAYG], ['business', 'Business', (g) => isSE(g) && has(g('structure'), 'Sole trader')],
    ['coname', 'Company', (g) => isSE(g) && has(g('structure'), 'Company')], ['trname', 'Trust', (g) => isSE(g) && has(g('structure'), 'Trust')]], when: (g) => !!g('type') && g('type') !== 'Not working' },
  // Employer only when asked for (the "+ Employer" button beside Occupation).
  { t: 'text', k: 'employer', label: 'Employer', link: 'company', addable: 'Add employer', quiet: true, when: isPAYG },
  // Base pay is always a year + super. Calc (beside it) works it out from an hourly rate, a package incl. super, or take-home pay.
  { t: 'money', k: 'base', label: 'Base', pay: true, when: isPAYG },
  // Beside it, an "Industry Tenure" button (styled like Calc) that adds the question below.
  { t: 'text', k: 'years', label: 'Time in Role', hint: 'e.g. 2 years', opens: [['itenure', 'Industry Tenure']], when: isPAYG },
  // Industry tenure only when asked for (the button beside Time in Role), as lenders sometimes want it.
  { t: 'text', k: 'itenure', label: 'Industry Tenure', hint: 'e.g. 8 years', addable: 'Add tenure', quiet: true, when: isPAYG },
  // On top of base pay, and taken out of it: one line each, added as needed.
  { t: 'pinc', k: 'ben', label: 'Benefits', add: 'Add benefits', kinds: ['Bonus', 'Commission', 'Overtime', 'Allowances', 'Shift penalties'], noAmt: true, when: isPAYG },
  { t: 'pinc', k: 'ded', label: 'Deductions', add: 'Add deductions', kinds: ['Salary sacrifice', 'Novated lease', 'Extra super'], noAmt: true, when: isPAYG },
  // Business, company and trust names: each added with its + button beside Occupation.
  { t: 'text', k: 'business', label: 'Business name', link: 'company', addable: 'Add business', quiet: true, when: (g) => g('type') === 'Self-employed' && has(g('structure'), 'Sole trader') },
  { t: 'text', k: 'coname', label: 'Company name', link: 'company', addable: 'Add company', quiet: true, when: (g) => g('type') === 'Self-employed' && has(g('structure'), 'Company') },
  { t: 'text', k: 'trname', label: 'Trust name', link: 'company', addable: 'Add trust', quiet: true, when: (g) => g('type') === 'Self-employed' && has(g('structure'), 'Trust') },
  { t: 'text', k: 'trading', label: 'Trading', hint: 'e.g. 3 years', when: (g) => g('type') === 'Self-employed' },
  // Net profit, then which year (typed, starts "FY") and a Tax Return toggle (done or not); "+ Previous Year" adds the year before.
  { t: 'money', k: 'taxable', label: 'Net profit', taxret: true, opens: [['taxable2', 'Previous year']], when: isSE },
  { t: 'money', k: 'taxable2', label: 'Previous year', taxret: true, addable: 'Add previous year', quiet: true, when: isSE },
  // What to ask on the call, depending on how they earn (Sam's own prompts).
  { t: 'note', k: 'note', label: 'Notes', tucked: true, when: (g) => !!g('type'), ask: (g) => {
    const t = g('type'), st = g('structure');
    if (t === 'PAYG') return ['Anything interesting about the payslip? Deductions or allowances?', ...(g('basis') === 'Casual' ? ['How long casual? Regular hours?'] : [])];
    if (t === 'Self-employed' && !st) return ['Sole trader: tax returns & NOA', 'Company: ITR, CTR, financials', 'Any trust structures? Liabilities?'];
    if (t === 'Self-employed') return [
      ...(has(st, 'Sole trader') ? ['Tax returns & NOA (last 2 years)'] : []),
      ...(has(st, 'Company') ? ['Company: ITR, CTR, financials (P&L, balance sheet, depreciation schedule)?'] : []),
      ...(has(st, 'Trust') ? ['Trust: deed, trust tax returns, financials? Who are the beneficiaries?'] : []),
      'Liabilities?',
    ];
    if (t === 'Not working') {
      const nw = g('nw'), r = g('retire');
      if (nw === 'Retired') return [r === 'Self-funded' ? 'Super balance, drawdowns, investment income?' : 'Pension amount (Centrelink statement)?', 'Age and loan term: exit strategy?'];
      if (nw === 'Unemployed') return ['How are they supported? Any job starting soon (contract signed)?'];
      return ['How are they supported? Any income starting soon?'];
    }
    return [];
  } },
  // Anything beyond their job, for this applicant: added one at a time. (Rent goes with the property in Property.)
      { t: 'rows', k: 'src', label: 'Other income', add: 'Add income source', zero: true, title: (g, i) => g(`src.${i}.kind`) || `Income Source ${i + 1}`, qs: [
        { t: 'chips', k: 'kind', label: 'Type', options: ['Second job', 'Dividends', 'Trust distribution', 'Government', 'Child support', 'Other'] },
        { t: 'money', k: 'amt', label: 'Amount' },
        { t: 'chips', k: 'per', label: 'Per', options: ['Week', 'Fortnight', 'Month', 'Year'] },
        { t: 'text', k: 'what', label: 'Details', wide: true, when: (g) => g('kind') === 'Other' || g('kind') === 'Second job' },
        // A shareholder or beneficiary who doesn't run it: which company or trust it comes from.
        { t: 'text', k: 'from', label: 'From', link: 'company', when: (g) => g('kind') === 'Dividends' || g('kind') === 'Trust distribution' },
        { t: 'note', k: 'note', label: 'Notes', tucked: true },
      ] },
];

// Debts & Liabilities: tick what applies, each one asks for its numbers.
// Assets that don't earn anything (Property covers homes and rentals).
const ASSETS = ['Shares', 'Crypto', 'Super', 'Vehicles', 'Boat / caravan', 'Other'];
// A guarantor who's a person (not "no", and not a government scheme like the First Home Guarantee).
const famGuar = (g: Get) => !!g('guar').trim() && !/^\s*(no|none|nil|n\/a)\b|gov|scheme|home guarantee|fhbg|fhg/i.test(g('guar'));
// Every dollar amount in what was typed, added up: "$80k savings + $20k gift" is 100,000. Amounts need a $ or a
// k/m (or be 1,000 or more), and anything followed by % is skipped ("$100k (20%)" is 100,000).
const dollarsIn = (t: string) => {
  let sum = 0;
  for (const m of t.matchAll(/(\$)?\s*(\d[\d,]*(?:\.\d+)?)\s*(k|m|mil|million)?(?![\d.]|\s*%)/gi)) {
    const n = Number(m[2].replace(/,/g, '')), unit = (m[3] ?? '').toLowerCase();
    const x = n * (unit === 'k' ? 1e3 : unit ? 1e6 : 1);
    if (m[1] || unit || x >= 1000) sum += x;
  }
  return sum;
};
// Short form for the tally: $15k, $1.25m, $10m (trailing zeros after the point dropped, never the 0 in 10).
const dollarsShort = (n: number) => (n >= 1e6 ? `$${(n / 1e6).toFixed(2).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '')}m` : n >= 1e3 ? `$${Math.round(n / 1e3).toLocaleString('en-AU')}k` : `$${Math.round(n)}`);
// A $ box's answer with its $ in front (it's shown in the box, not typed).
// A $ goes in front of a figure only: "Not too sure" stays words.
const withDollar = (t: string) => (/^\s*\d/.test(t) ? '$' + t.trim() : t.trim());
const isFigure = (t: string) => /^\s*\$?\s*\d/.test(t);
// Where a deposit can come from (ticked in the + Source pop-up).
const SOURCES = ['Savings', 'Gift', 'Equity', 'Sale of Property', 'Inheritance', 'Shares', 'First Home Super Saver', 'Grant'];
const DEBTS: [string, string, string?][] = [
  ['Car loan', 'Owing', 'Repayment'], ['Credit card', 'Limit', 'Balance'], ['Personal loan', 'Owing', 'Repayment'], ['HECS', 'Balance'],
  ['Tax debt', 'Owing'], ['Buy now pay later', 'Limit'], ['Rent', 'Weekly'], ['Child support', 'Paid p.m.'], ['School fees', 'Yearly'], ['Private health', 'Monthly'],
];

// The objective is one line in Sam's shorthand ("OO Buy (FHB) + GTR", "INV REFI + CO").
// The follow-up questions read the words in it.
const word = (g: Get, w: string) => new RegExp(`(^|[^a-z])${w}([^a-z]|$)`, 'i').test(g('obj'));
const buying = (g: Get) => word(g, 'buy') || word(g, 'aip') || word(g, 'purchase');

const SECTIONS: Section[] = [
  {
    k: 'deal', title: 'Deal Summary',
    summary: (g) => join(g('obj'), g('when') && tco(g('when'))),
    qs: [
      { t: 'text', k: 'obj', label: 'Objective', wide: true, hint: 'e.g. OO Buy (FHB) + GTR' },   // the opportunity's purpose (saved there too)
      { t: 'chips', k: 'found', label: 'Property', options: ['Found one', 'Still looking'], when: buying },
      { t: 'text', k: 'address', label: 'Address', wide: true, addr: true, when: (g) => buying(g) && g('found') === 'Found one' },
      { t: 'text', k: 'suburbs', label: 'Suburbs', wide: true, when: (g) => buying(g) && g('found') === 'Still looking' },
      { t: 'text', k: 'sell', label: 'Selling', wide: true, addr: true, when: (g) => /sell to buy/i.test(g('obj')) },
      { t: 'text', k: 'lender', label: 'Current lender', when: (g) => word(g, 'refi') },
      { t: 'multi', k: 'why', label: 'Why', options: ['Better rate', 'Consolidate', 'Fixed ending', 'Service'], when: (g) => word(g, 'refi') },
      { t: 'money', k: 'co', label: 'Cash out', when: (g) => word(g, 'co') },
      { t: 'text', k: 'copurpose', label: 'Cash out for', when: (g) => word(g, 'co') },
      // The same three as the opportunity's Bucket, so the answer can set it.
      { t: 'chips', k: 'when', label: 'Timeframe', options: ['Early Stages', 'Pre-Approval', 'Fast-Track'] },
      // Fast-Track: the property they're buying, and whether there's a contract yet.
      { t: 'text', k: 'buying', label: 'Purchasing', wide: true, addr: true, when: (g) => g('when') === 'Fast-Track' },
      { t: 'tick', k: 'contract', label: 'COS', text: 'Signed', when: (g) => g('when') === 'Fast-Track' },
      { t: 'note', k: 'note', label: 'Goals & Objectives', big: true },
    ],
  },
  { k: 'call', title: 'Call Notes', free: true, summary: (g) => plain(g('text')).split('\n').find((l) => l.trim()) ?? '', qs: [] },   // first line, as words (not the formatting)
  {
    k: 'app', title: 'Applicants & Dependants',
    summary: (g, names) => { const kids = Number(g('kids#') || '0');
      const gs = Array.from({ length: Number(g('guar#') || '0') }, (_, i) => g(`guar.${i}.name`).trim()).filter(Boolean);
      return join(names.join(' & '), g('status') && tco(g('status')), gs.length > 0 && `guarantor: ${gs.join(', ')}`, kids > 0 && `${kids} dependant${kids === 1 ? '' : 's'}`); },
    qs: [
      { t: 'chips', k: 'status', label: 'Status', options: ['Single', 'Married', 'De facto', 'Separated'] },
      { t: 'chips', k: 'joint', label: 'Spouse applying?', options: yes, when: coupledG },
      // Spouse fields need both answers: un-picking Married hides them again, even if Yes was picked before.
      { t: 'text', k: 'p_name', label: 'Spouse', link: 'person', when: spouseOn },
      { t: 'text', k: 'p_mobile', label: 'Mobile', when: (g) => spouseOn(g) && !!g('p_name') },
      { t: 'text', k: 'p_email', label: 'Email', when: (g) => spouseOn(g) && !!g('p_name') },
      // Anyone else on the loan (a parent, a sibling, a business partner…), as many as needed.
      { t: 'rows', k: 'more', label: 'More applicants', add: 'Add applicant', zero: true, title: (g, i) => g(`more.${i}.name`).trim() || 'Another applicant', qs: [
        { t: 'text', k: 'name', label: 'Name', link: 'person' },
        { t: 'text', k: 'mobile', label: 'Mobile', when: (g) => !!g('name') },
        { t: 'text', k: 'email', label: 'Email', when: (g) => !!g('name') },
        { t: 'chips', k: 'rel', label: 'Relationship', options: ['Parent', 'Child', 'Sibling', 'Friend', 'Business partner', 'Other'], when: (g) => !!g('name') },
      ] },
      // First home buyer: tap each applicant who is (one tap per person, works for one or many).
      { t: 'whose', k: 'fhb', label: 'First Home Buyer', always: true },
      // Guarantors: none until added (+ Guarantor), each linked as a contact.
      { t: 'rows', k: 'guar', label: 'Guarantors', add: 'Add guarantor', zero: true, title: (g, i) => g(`guar.${i}.name`).trim() || 'Guarantor', qs: [
        { t: 'text', k: 'name', label: 'Name', link: 'person' },
        { t: 'text', k: 'mobile', label: 'Mobile', when: (g) => !!g('name') },
        { t: 'text', k: 'email', label: 'Email', when: (g) => !!g('name') },
      ] },
      // Dependants: none until added. With friends buying together, each child says whose they are.
      { t: 'rows', k: 'kids', label: 'Dependants', add: 'Add dependant', zero: true, named: true, title: (g, i) => g(`kids.${i}.name`).trim() || `Dependant ${i + 1}`, qs: [
        { t: 'date', k: 'dob', label: 'DOB' },
        { t: 'whose', k: 'of', label: 'Whose' },
      ] },
    ],
  },
  {
    k: 'prop', title: 'Property', optional: true,
    summary: (g) => `${Number(g('list#') || '1')} propert${Number(g('list#') || '1') === 1 ? 'y' : 'ies'}`,
    qs: [
      { t: 'rows', k: 'list', label: 'Properties', add: 'Add a property', title: (_, i) => `Property ${i + 1}`, qs: [
        { t: 'text', k: 'use', label: 'Type', hint: 'e.g. PPR, INV, Commercial OO (SMSF)' },
        // What's happening with it; picking one can be undone by clicking it again.
        { t: 'chips', k: 'plan', label: 'Plan', options: ['Keep', 'Selling', 'REFI', 'REFI + CO'] },
        { t: 'money', k: 'sale', label: 'Expected sale price', when: (g) => g('plan') === 'Selling' },
        { t: 'money', k: 'co', label: 'Cash out', when: (g) => g('plan') === 'REFI + CO' },
        { t: 'text', k: 'address', label: 'Address', wide: true, addr: true },
        { t: 'money', k: 'value', label: 'Value (est.)' },
        // Some are unencumbered: lender and balance only when there's a loan.
        { t: 'chips', k: 'loan', label: 'Debt', options: ['Has a loan', 'Unencumbered'] },
        { t: 'text', k: 'lender', label: 'Lender', when: (g) => g('loan') === 'Has a loan' },
        { t: 'money', k: 'owing', label: 'Loan balance', when: (g) => g('loan') === 'Has a loan' },
        // Usually 50/50 for a couple and 100% for one person; pre-picked, change it if not.
        { t: 'title', k: 'title', label: 'Title ownership' },
        // What the property earns, one line each: amount, how often, and what it is.
        { t: 'pinc', k: 'inc', label: 'Income' },
        { t: 'note', k: 'note', label: 'Notes', tucked: true },
      ] },
    ],
  },
  {
    k: 'emp', title: 'Income', each: true,
    summary: (g, names, slots) => join(
      names.map((n, j) => { const i = slots[j]; return g(`${i}.type`) && `${n.split(' ')[0]}: ${join(tco(g(`${i}.type`) === 'PAYG' ? g(`${i}.basis`) || 'PAYG' : g(`${i}.type`) === 'Not working' ? g(`${i}.retire`) || g(`${i}.nw`) || 'Not working' : g(`${i}.type`)), (g(`${i}.base`) || g(`${i}.taxable`)) && money(g(`${i}.base`) || g(`${i}.taxable`)))}`; }).filter(Boolean).join('  ·  '),
      (() => { const n = slots.reduce((a, i) => a + Number(g(`${i}.src#`) || '0'), 0); return n > 0 && `+ ${n} other`; })()),
    qs: EMPLOYMENT,
  },
  {
    k: 'snap', title: 'Profile',
    summary: (g) => join(g('dep') && (isFigure(g('dep')) ? `${withDollar(g('dep'))} deposit` : `deposit: ${g('dep').trim()}`), g('dep#src') && `from ${g('dep#src').split('|').join(', ')}`, g('cash') && (dollarsIn(g('cash')) ? `${dollarsShort(dollarsIn(g('cash')))} cash` : `cash: ${g('cash').trim()}`), g('price') && (isFigure(g('price')) ? `buying at ${withDollar(g('price'))}` : `price: ${g('price').trim()}`), g('bank')),
    // All free text, in their own words. (Guarantors are added under Applicants.)
    qs: [
      { t: 'text', k: 'bank', label: 'Current banking' },
      { t: 'text', k: 'cit', label: 'Any Non-Citizens?', hint: 'e.g. No, or Roger on a 482 visa' },
      { t: 'text', k: 'ids', label: 'DL & passport', hint: 'e.g. Both, or Roger DL only' },
      // Where the deposit's coming from: "+ Source" under it opens a pop-up to tick every source; they show as labels.
      { t: 'text', k: 'dep', label: 'Deposit', dollar: true, hint: 'e.g. 100k (20%)', sources: true },
      // Beside it, a running tally: what's left of their cash once the deposit's taken out.
      { t: 'text', k: 'cash', tally: (g) => {
        const cash = dollarsIn(g('cash')), dep = dollarsIn(g('dep'));
        if (!cash || !dep) return null;
        const left = cash - dep;
        // Surplus (green) once the deposit's covered; Shortfall (red) when it isn't.
        return left >= 0 ? <span className="ffm-tallytag ok">Surplus <b>{dollarsShort(left)}</b></span> : <span className="ffm-tallytag short">Shortfall <b>{dollarsShort(-left)}</b></span>;
      }, label: 'Net cash position', dollar: true, hint: 'e.g. 80k savings + 20k gift' },
      { t: 'text', k: 'price', label: 'Desired purchase', dollar: true, hint: 'e.g. 700–750k' },
    ],
  },
  {
    // Assets that don't earn an income (shares, crypto, super, cars…): tick what they have, each asks its value. Same shape as Debts.
    k: 'asset', title: 'Assets', optional: true,
    summary: (g) => (g('kinds') ? g('kinds').split('|').map(tco).join(', ') : ''),
    qs: [
      { t: 'multi', k: 'kinds', label: 'Any?', options: [...ASSETS, 'None'] },
      { t: 'text', k: 'what', label: 'Other: what', when: (g) => has(g('kinds'), 'Other') },
      ...ASSETS.map((a, i): Q => ({ t: 'money', k: `a${i}`, label: `${a}: value`, when: (g) => has(g('kinds'), a) })),
      { t: 'note', k: 'note', label: 'Notes' },
    ],
  },
  {
    k: 'debt', title: 'Debts & Liabilities', optional: true,
    summary: (g) => (g('kinds') ? g('kinds').split('|').map(tco).join(', ') : ''),
    qs: [
      { t: 'multi', k: 'kinds', label: 'Any?', options: [...DEBTS.map((d) => d[0]), 'None'] },
      ...DEBTS.flatMap(([d, a, b], i): Q[] => [
        { t: 'money', k: `d${i}a`, label: `${d}: ${a.toLowerCase()}`, when: (g) => has(g('kinds'), d) },
        ...(b ? [{ t: 'money', k: `d${i}b`, label: b, suffix: b === 'Repayment' ? 'p.m.' : undefined, when: (g: Get) => has(g('kinds'), d) } as Q] : []),
      ]),
      { t: 'note', k: 'note', label: 'Notes' },
    ],
  },
];

// How wide a box should be for what goes in it (a touch more than needed): amounts and
// years are short, names and employers medium, addresses and the objective the full width.
const SHORT_TEXT = new Set(['p_mobile', 'visa']);
const LONG_TEXT = new Set(['p_email']);
const fit = (f: Input) => f.wide ? 'w-full' : f.units ? 'w-s' : f.t === 'number' ? 'w-xs' : f.t === 'money' || f.t === 'date' || SHORT_TEXT.has(f.k) ? 'w-s' : LONG_TEXT.has(f.k) ? 'w-l' : 'w-m';

type Saved = { html: string; doc: { vals: Vals; legacy?: string } | null; rev: number };
type SaveState = { s: 'loading' | 'idle' | 'saving' | 'saved' | 'error' | 'conflict'; at?: Date };
const clock = (d: Date) => d.toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit' }).replace(' ', '').toLowerCase();

// The opportunity's Fact Find. Written from the primary applicant's side (they're place 0), so it
// reads the same from every applicant's page. A new primary ("Make primary") opens it afresh.
export function FactFind({ rec }: { rec: string }) {
  const r = useQuery({ queryKey: ['record', rec], queryFn: () => api<RecDetail>(`/api/pipeline/${rec}`), retry: false });
  if (r.error) return <div className="pf-card pf-soon"><p className="pf-empty">Couldn’t load this opportunity’s Fact Find.</p></div>;
  if (!r.data) return null;
  return <FactFindDoc key={r.data.contact_id} id={r.data.contact_id} recId={rec} />;
}

function FactFindDoc({ id, recId }: { id: string; recId: string }) {
  const qc = useQueryClient();
  const contact = useQuery({ queryKey: ['contact', id], queryFn: () => api<ContactDetail>(`/api/contacts/${id}`) });
  const everyone = useQuery({ queryKey: ['contacts', null], queryFn: () => api<Contact[]>('/api/contacts'), staleTime: 60_000 });
  const rels = useQuery({ queryKey: ['rels', id], queryFn: () => api<Relationship[]>(`/api/contacts/${id}/relationships`) });
  // The opportunity: Objective is its purpose, Timeframe its bucket (both saved there too).
  const rec = useQuery({ queryKey: ['record', recId], queryFn: () => api<RecDetail>(`/api/pipeline/${recId}`), retry: false });
  const [v, setV] = useState<Vals>({});
  const [open, setOpen] = useState<Set<string>>(new Set(['deal', 'call']));
  // Sections that only matter for some people (property, other income, debts) show once added.
  const [added, setAdded] = useState<Set<string>>(new Set());

  // ---- Saving. The answers (and which extra sections are added) go to S1 as you type, encrypted
  // with the opportunity. Leaving the page or the tab sends anything not yet saved. Each save is numbered,
  // so a second device saving from an older copy is told rather than overwriting.
  const url = `/api/pipeline/${recId}/fact-find`;
  const st = useRef({ rev: 0, loaded: false, saving: false, dirty: false, quiet: false, legacy: '', timer: 0 as ReturnType<typeof setTimeout> | 0 });
  const [saveState, setSaveState] = useState<SaveState>({ s: 'loading' });
  const now = useRef({ v, added });
  now.current = { v, added };
  const payload = () => ({
    ff: 2 as const,
    vals: Object.fromEntries(Object.entries({ ...now.current.v, '#added': [...now.current.added].join('|') }).filter(([, x]) => x !== '')),
    ...(st.current.legacy ? { legacy: st.current.legacy } : {}),
  });
  const save = async (force = false) => {
    const x = st.current;
    if (!x.loaded || x.saving) return;
    x.saving = true; x.dirty = false;
    setSaveState({ s: 'saving' });
    try {
      const r = await api<{ rev: number }>(url, { method: 'PUT', json: { doc: payload(), ...(force ? {} : { rev: x.rev }) } });
      x.rev = r.rev;
      setSaveState({ s: 'saved', at: new Date() });
      qc.invalidateQueries({ queryKey: ['contact', id] });
      qc.invalidateQueries({ queryKey: ['record', recId] });
    } catch (e) {
      x.dirty = true; x.saving = false;
      if (e instanceof ApiError && e.status === 409) { setSaveState({ s: 'conflict' }); return; }
      setSaveState({ s: 'error' });
      x.timer = setTimeout(() => void save(), 5000);   // keep trying: nothing typed is lost while the page is open
      return;
    }
    x.saving = false;
    if (x.dirty) void save();                            // typed more while saving
  };
  // What's saved, shown: the new Fact Find's answers, or an old page made into answers (then saved straight away).
  const show = (n: Saved, first: boolean) => {
    const x = st.current;
    let vals: Vals, made = false;
    if (n.doc) { vals = n.doc.vals; x.legacy = n.doc.legacy ?? ''; }
    else {
      vals = n.html.trim() ? mapLegacy(n.html) : {};
      x.legacy = n.html;
      if (first) vals = { ...vals, ...applicantsFrom(rels.data ?? [], vals) };   // co-applicants already linked
      made = Object.keys(vals).length > 0;
    }
    const { ['#added']: extra = '', ...kept } = vals;
    // Dependants used to be a section of their own (added with + Dependants); they're part of Applicants now.
    const had = extra.split('|').filter(Boolean), rest: Vals = {};
    for (const [k, val] of Object.entries(kept)) {
      if (!k.startsWith('deps.')) rest[k] = val;
      else if (had.includes('deps')) { rest['app.' + k.slice(5)] = val; made = true; }
    }
    if (had.includes('deps')) { if (!rest['app.kids#']) rest['app.kids#'] = '1'; made = true; }
    // The guarantor used to be asked in Profile; they're added under Applicants now (a scheme like the
    // First Home Guarantee, not a person, goes to the Call Notes).
    if (Object.keys(rest).some((k) => k.startsWith('snap.guar'))) {
      const said = (rest['snap.guar'] ?? '').trim(), who = (rest['snap.guarwho'] ?? '').trim(), person = { ...rest };
      const famG = famGuar((k) => person['snap.' + k] ?? '');
      if (who || (said && famG)) {
        for (const [k, val] of Object.entries(rest)) if (k.startsWith('snap.guarwho')) rest['app.guar.0.name' + k.slice('snap.guarwho'.length)] = val;
        if (!who) rest['app.guar.0.name'] = said;
        if (rest['snap.guarmobile']) rest['app.guar.0.mobile'] = rest['snap.guarmobile'];
        if (rest['snap.guaremail']) rest['app.guar.0.email'] = rest['snap.guaremail'];
        rest['app.guar#'] = '1';
      } else if (said && !/^\s*(no|none|nil|n\/a)\b/i.test(said)) {
        rest['call.text'] = (rest['call.text'] ?? '') + `<p>Guarantor: ${said.replace(/[<>&]/g, '')}</p>`;
      }
      for (const k of Object.keys(rest)) if (k.startsWith('snap.guar')) delete rest[k];
      made = true;
    }
    // Once per Fact Find: people named in the old page's Additional Applicants part become applicant rows
    // (Link or + Create beside each). Already-converted Fact Finds pick them up the next time they're opened.
    if (!rest['#appsread'] && x.legacy.trim()) {
      const people = oldApplicants(x.legacy);
      Object.assign(rest, addOldApplicants(rest, people), { '#appsread': '1' });
      made = true;
    }
    // Anyone on the opportunity who isn't in the Fact Find yet (added from the opportunity card) joins
    // under More applicants, already linked, so every applicant is in it.
    const moreKeys = () => Array.from({ length: Number(rest['app.more#'] ?? '0') }, (_, i) => `app.more.${i}.name`);
    for (const p of rec.data?.co ?? []) {
      const there = ['app.p_name', ...moreKeys()].some((k) => rest[k + '#id'] === p.id || (rest[k] ?? '').trim().toLowerCase() === p.name.trim().toLowerCase());
      if (there || p.id === id) continue;
      const i = Number(rest['app.more#'] ?? '0');
      Object.assign(rest, { [`app.more.${i}.name`]: p.name, [`app.more.${i}.name#ok`]: p.name, [`app.more.${i}.name#id`]: p.id, [`app.more.${i}.name#co`]: recId, 'app.more#': String(i + 1) });
      made = true;
    }
    x.quiet = true;
    setAdded(new Set(had.filter((k) => k !== 'deps')));
    setV(rest);
    x.rev = n.rev; x.loaded = true; x.dirty = false;
    setSaveState({ s: n.rev ? 'saved' : 'idle' });
    if (made) { x.dirty = true; clearTimeout(x.timer as number); x.timer = setTimeout(() => void save(), 300); }
  };
  // Open once (after their links and the opportunity's applicants are known, so it can pick up co-applicants).
  useEffect(() => {
    if (!rels.data || !rec.data || st.current.loaded) return;
    let gone = false;
    api<Saved>(url).then((n) => { if (!gone) show(n, true); }).catch(() => { if (!gone) setSaveState({ s: 'error' }); });
    return () => { gone = true; };
  }, [rels.data, rec.data]); // eslint-disable-line react-hooks/exhaustive-deps
  // Each change: saved a moment after typing stops.
  useEffect(() => {
    const x = st.current;
    if (!x.loaded) return;
    if (x.quiet) { x.quiet = false; return; }
    x.dirty = true;
    clearTimeout(x.timer as number);
    if (saveState.s !== 'conflict') x.timer = setTimeout(() => void save(), 900);
  }, [v, added]); // eslint-disable-line react-hooks/exhaustive-deps
  // Leaving (another page, tab hidden or closed): anything not yet saved is sent. Coming back: another device's save is shown.
  useEffect(() => {
    const x = st.current;
    const flush = () => {
      if (!x.dirty || !x.loaded) return;
      x.dirty = false; clearTimeout(x.timer as number);
      void fetch(url, { method: 'PUT', keepalive: true, credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ doc: payload(), rev: x.rev }) });
    };
    const focus = () => { if (x.loaded && !x.dirty && !x.saving) api<Saved>(url).then((n) => { if (!x.dirty && n.rev !== x.rev) show(n, false); }).catch(() => {}); };
    const hidden = () => { if (document.visibilityState === 'hidden') flush(); };
    addEventListener('pagehide', flush); addEventListener('focus', focus); document.addEventListener('visibilitychange', hidden);
    return () => { flush(); removeEventListener('pagehide', flush); removeEventListener('focus', focus); document.removeEventListener('visibilitychange', hidden); };
  }, [url]); // eslint-disable-line react-hooks/exhaustive-deps
  const theirs = () => { setSaveState({ s: 'loading' }); api<Saved>(url).then((n) => show(n, false)).catch(() => setSaveState({ s: 'error' })); };

  // ---- Objective and Timeframe are the opportunity's purpose and bucket: filled from it, and saved to it.
  const r = rec.data;
  useEffect(() => {
    if (!r || !st.current.loaded) return;
    setV((o) => (o['deal.obj'] || o['deal.when'] ? o : { ...o, 'deal.obj': r.purpose ?? '', 'deal.when': r.bucket ?? '' }));
  }, [r?.id, saveState.s === 'loading']); // eslint-disable-line react-hooks/exhaustive-deps
  const recTimer = useRef<ReturnType<typeof setTimeout> | 0>(0);
  const toRecord = (k: string, val: string) => {
    if (!r || (k !== 'deal.obj' && k !== 'deal.when')) return;
    clearTimeout(recTimer.current as number);
    recTimer.current = setTimeout(() => {
      const fields = k === 'deal.obj' ? { purpose: val.trim() } : { bucket: val || null };
      api(`/api/pipeline/${r.id}`, { method: 'PATCH', json: fields })
        .then(() => { for (const q of [['record', r.id], ['pipeline']]) qc.invalidateQueries({ queryKey: q }); })
        .catch(() => toast('Couldn’t update the opportunity. Check your connection.'));
    }, 700);
  };
  const add = (k: string) => { setAdded((s) => new Set(s).add(k)); setOpen((s) => new Set(s).add(k)); };
  const drop = (k: string, title: string) => {
    setAdded((s) => { const n = new Set(s); n.delete(k); return n; });
    toast(`${title} removed`, () => setAdded((s) => new Set(s).add(k)));
  };
  const [preview, setPreview] = useState(false);
  const set = (k: string, val: string) => {
    toRecord(k, val);
    // Renaming someone already linked: the link comes off (the tick clears too).
    const was = v[k + '#ok'];
    if (was && val.trim() !== was) { unlink(k, was); setV((o) => ({ ...o, [k]: val, [k + '#ok']: '', [k + '#id']: '', [k + '#rel']: '', [k + '#prev']: '', [k + '#co']: '' })); return; }
    setV((o) => ({ ...o, [k]: val }));
  };
  const c = contact.data;
  const name = c ? `${c.first_name} ${c.last_name}`.trim() : '';
  // Everyone applying, each with a fixed place: 0 is this contact, 1 their partner, 2 onwards anyone added,
  // so their income answers stay with them as people are added or named.
  const applicants = [
    { name, slot: 0 },
    ...(v['app.joint'] === 'Yes' && ['Married', 'De facto'].includes(v['app.status'] ?? '') && v['app.p_name']?.trim() ? [{ name: v['app.p_name'].trim(), slot: 1 }] : []),
    ...Array.from({ length: Number(v['app.more#'] ?? '0') }, (_, i) => ({ name: (v[`app.more.${i}.name`] ?? '').trim(), slot: 2 + i })).filter((a) => a.name),
  ];
  const names = applicants.map((a) => a.name);
  // Partner said to be applying but not named yet: counted, and flagged in the closed Applicants line.
  const partnerMissing = v['app.joint'] === 'Yes' && ['Married', 'De facto'].includes(v['app.status'] ?? '') && !v['app.p_name']?.trim();
  const slots = applicants.map((a) => a.slot);
  // Title ownership choices from who's applying; the usual split is picked until changed.
  // Married or de facto but no partner named yet: "Spouse" stands in until a name is typed.
  const coupled = ['Married', 'De facto'].includes(v['app.status'] ?? '') && v['app.joint'] !== 'No';
  const owners = [applicants[0], ...(coupled && !applicants.some((a) => a.slot === 1) ? [{ name: 'Spouse', slot: 1 }] : []), ...applicants.slice(1)]
    .map((a) => ({ first: a.name.split(' ')[0], slot: a.slot }));
  const firsts = owners.map((o) => o.first);
  // The choice is saved by role (split, first applicant, partner, other), not by its wording,
  // so naming the partner later changes the words but keeps what was picked.
  const titleOpts: [string, string][] = [
    ...(owners.length === 2 ? [['split', `50/50 ${firsts[0]} & ${firsts[1]}`] as [string, string]] : owners.length > 2 ? [['split', `Equal (${firsts.join(', ')})`] as [string, string]] : []),
    ...owners.map((o) => [`a${o.slot}`, `100% ${o.first}`] as [string, string]),
    ['other', 'Other split'],
  ];
  const titleOf = (val: string) => (titleOpts.some(([k]) => k === val) ? val : titleOpts[0][0]);
  const titleText = (val: string) => titleOpts.find(([k]) => k === titleOf(val))![1];
  const people = everyone.data ?? [];
  const companies = useMemo(() => new Set(people.map((p) => p.business?.trim().toLowerCase()).filter(Boolean) as string[]), [people]);
  const findPerson = (n: string) => people.find((p) => `${p.first_name} ${p.last_name}`.trim().toLowerCase() === n.trim().toLowerCase());

  // Take out one dependant or property: the ones after it move up. Undo puts it all back.
  const dropRow = (key: string, i: number, n: number, title: string) => {
    const before = v;
    setV((o) => {
      const next: Vals = {};
      for (const [k, val] of Object.entries(o)) {
        if (!k.startsWith(key + '.')) { next[k] = val; continue; }
        const [idx, ...rest] = k.slice(key.length + 1).split('.');
        const j = Number(idx);
        if (j === i) continue;
        next[`${key}.${j > i ? j - 1 : j}.${rest.join('.')}`] = val;
      }
      next[`${key}#`] = String(n - 1);
      return next;
    });
    toast(`${title} removed`, () => setV(before));
  };
  // "+ Add …" links that come one after another sit on one line.
  const links = (nodes: React.ReactNode[]) => {
    const out: React.ReactNode[] = [];
    let run: React.ReactElement[] = [];
    const isLink = (n: React.ReactNode): n is React.ReactElement => isValidElement(n) && /#(link|later)$/.test(String(n.key ?? ''));
    // "#later": a button that waits for the next row of + Add buttons (Add employer joins Add tenure, Add benefits…).
    let later: React.ReactElement[] = [];
    for (const n of nodes) {
      if (n === false || n == null) continue;   // nothing shown here: doesn't break a run of links
      if (isLink(n) && String(n.key).endsWith('#later')) { later.push(n); continue; }
      if (isLink(n)) { if (later.length) { run.push(...later); later = []; } run.push(n); continue; }
      if (run.length) { out.push(run.length > 1 ? <div key={String(run[0].key) + 's'} className="ffm-links">{run}</div> : run[0]); run = []; }
      out.push(n);
    }
    run.push(...later);
    if (run.length) out.push(run.length > 1 ? <div key={String(run[0].key) + 's'} className="ffm-links">{run}</div> : run[0]);
    return out;
  };
  // Eye at the top: close every section, or (when all are closed) open them all again.
  const shown = SECTIONS.filter((x) => !x.optional || added.has(x.k)).map((x) => x.k);
  const allShut = shown.every((k) => !open.has(k));
  const toggleAll = () => setOpen(allShut ? new Set(shown) : new Set());
  const flip = (k: string) => setOpen((s) => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n; });

  // What would happen in S1 for a field that links somewhere.
  // People and companies are only added or linked when you say so (no contact is made just by
  // typing a name). Beside the box: "Link" when they're already in S1, "+ Create" when they're not,
  // then a tick once done. Changing the name afterwards undoes the tick.
  const roleFor = (key: string) => {
    if (key === 'app.p_name') return v['app.status'] === 'De facto' ? 'De facto' : 'Spouse';
    const m = key.match(/^app\.more\.(\d+)\.name$/);
    if (m) return v[`app.more.${m[1]}.rel`] || 'Co-applicant';
    if (/^app\.guar\.\d+\.name$/.test(key)) return 'Guarantor';
    return 'Co-applicant';
  };
  // Link (or create) them: picked from the search list or with the button beside the box.
  // Someone already in S1: their mobile and email fill in too (only boxes still empty).
  const contactKeys = (key: string) => key === 'app.p_name' ? ['app.p_mobile', 'app.p_email'] : /^app\.(more|guar)\.\d+\.name$/.test(key) ? [key.replace(/name$/, 'mobile'), key.replace(/name$/, 'email')] : null;
  // Where an applicant's name is typed (0 is this contact): 1 the spouse, 2 onwards anyone added.
  const nameKeyOf = (slot: number) => (slot === 1 ? 'app.p_name' : `app.more.${slot - 2}.name`);
  const slotOf = (key: string) => Number(key.match(/^emp\.(\d+)\./)?.[1] ?? 0);
  // The link as S1 shows it in Connections (a business partner or "other" is simply a co-applicant).
  const relLabel = (key: string) => { const l = roleFor(key); return ['Business partner', 'Other'].includes(l) ? 'Co-applicant' : l; };
  const refresh = (...ids: string[]) => { for (const q of [['rels', id], ['contacts'], ['search'], ...ids.map((x) => ['contact', x])]) qc.invalidateQueries({ queryKey: q }); };
  // Take a link off again (the name was changed, or the question removed): the person's link in
  // Connections, or the company put on this contact (their previous company goes back).
  // An applicant (spouse, or anyone added under Applicants) also goes on their opportunity as a co-applicant.
  const isApplicant = (key: string) => key === 'app.p_name' || /^app\.more\.\d+\.name$/.test(key);
  const unlink = (key: string, _was: string) => {
    const coRec = v[key + '#co'], pid = v[key + '#id'];
    if (coRec && pid) api(`/api/pipeline/${coRec}/applicants/${pid}`, { method: 'DELETE' }).then(() => { for (const q of [['record', coRec], ['pipeline']]) qc.invalidateQueries({ queryKey: q }); }, () => {});
    const rel = v[key + '#rel'];
    if (rel) { api(`/api/contacts/${id}/relationships/${rel}`, { method: 'DELETE' }).then(() => refresh(), () => toast('Couldn’t take that link off. Remove it in Connections.')); return; }
    if (key.startsWith('emp.') && slotOf(key) === 0 && v[key + '#ok']) {
      const prev = v[key + '#prev'] || null;
      api(`/api/contacts/${id}`, { method: 'PATCH', json: { business: prev } }).then(() => refresh(id), () => {});
    }
  };
  // Someone already under More applicants turns out to be the spouse: they move into the Spouse place with
  // their link, details and income answers (no second copy), and Connections calls them Spouse / De facto.
  const moveToSpouse = (i: number) => {
    const n = Number(v['app.more#'] ?? '0'), before = v, who = (v[`app.more.${i}.name`] ?? '').trim();
    const rel = v[`app.more.${i}.name#rel`], label = v['app.status'] === 'De facto' ? 'De facto' : 'Spouse', oldLabel = relLabel(`app.more.${i}.name`);
    setV((o) => {
      const next: Vals = {}, moved: Vals = {};
      for (const [k, val] of Object.entries(o)) {
        const m = k.match(/^app\.more\.(\d+)\.(.*)$/), e = k.match(/^emp\.(\d+)\.(.*)$/);
        if (m) {
          const j = Number(m[1]), r = m[2];
          if (j !== i) next[`app.more.${j > i ? j - 1 : j}.${r}`] = val;
          else if (r.startsWith('name')) moved['app.p_name' + r.slice(4)] = val;
          else if (r === 'mobile' || r === 'email') moved['app.p_' + r] = val;
        } else if (e) {
          // Income answers follow the person: their place (2 + i) becomes 1, later places shift down.
          const at = Number(e[1]);
          if (at === 2 + i) moved[`emp.1.${e[2]}`] = val;
          else if (at > 2 + i) next[`emp.${at - 1}.${e[2]}`] = val;
          else next[k] = val;
        } else next[k] = val;
      }
      if (Object.keys(moved).some((k) => k.startsWith('emp.1.'))) for (const k of Object.keys(next)) if (k.startsWith('emp.1.')) delete next[k];
      return { ...next, ...moved, 'app.more#': String(n - 1) };
    });
    const relabel = (to: string) => rel && api(`/api/contacts/${id}/relationships/${rel}`, { method: 'PATCH', json: { label: to } }).then(() => refresh(), () => {});
    relabel(label);
    toast(`${who} is now the spouse`, () => { setV(before); relabel(oldLabel); });
  };
  const linkIt = (q: Input, key: string, nm: string, there: boolean, who?: Contact) => {
    // Never the same person twice: a spouse already under More applicants moves across instead.
    if (q.link === 'person') {
      const pid = (there ? who ?? findPerson(nm) : undefined)?.id, same = (k: string) => (pid && v[k + '#id'] === pid) || (v[k] ?? '').trim().toLowerCase() === nm.toLowerCase();
      const moreN = Number(v['app.more#'] ?? '0');
      if (key === 'app.p_name') { for (let i = 0; i < moreN; i++) if (same(`app.more.${i}.name`)) { moveToSpouse(i); return; } }
      else if (isApplicant(key) && [nameKeyOf(1), ...Array.from({ length: moreN }, (_, i) => `app.more.${i}.name`)].some((k) => k !== key && same(k))) { toast(`${nm} is already an applicant`); return; }
    }
    const was = v[key + '#ok'];
    if (was && was !== nm) unlink(key, was);
    const p = q.link === 'person' && there ? who ?? findPerson(nm) : undefined;
    const ks = contactKeys(key);
    if (q.link === 'company') {
      // A company goes on this contact (their own employer or business), or on the other applicant it belongs to.
      const slot = slotOf(key);
      const target = slot === 0 ? id : v[nameKeyOf(slot) + '#id'];
      const first = (applicants.find((a) => a.slot === slot)?.name || 'them').split(' ')[0];
      if (!target) { toast(`Link or create ${first} first (under Applicants), then their company can go on their record.`); return; }
      setV((o) => ({ ...o, [key]: nm, [key + '#ok']: nm, ...(slot === 0 ? { [key + '#prev']: c?.business ?? '' } : {}) }));
      (async () => {
        if (!there) await api('/api/contacts', { method: 'POST', json: { firstName: nm, lastName: '', business: nm } }).catch(() => {});   // already in S1: fine
        await api(`/api/contacts/${target}`, { method: 'PATCH', json: { business: nm } });
        refresh(target);
        if (slot !== 0) toast(`${nm} is now ${first}’s company`);
      })().catch(() => { setV((o) => ({ ...o, [key + '#ok']: '' })); toast('Couldn’t save the company. Try again.'); });
      return;
    }
    // A person: linked in Connections (someone new is added to Contacts first, with any mobile and email typed).
    setV((o) => {
      const n = { ...o, [key]: nm, [key + '#ok']: nm, [key + '#id']: p?.id ?? '' };
      if (ks && p) { if (p.mobile && !o[ks[0]]?.trim()) n[ks[0]] = p.mobile; if (p.email && !o[ks[1]]?.trim()) n[ks[1]] = p.email; }
      return n;
    });
    const [firstName, ...last] = nm.split(' ');
    const typed = ks ? { mobile: v[ks[0]]?.trim() || undefined, email: /@/.test(v[ks[1]] ?? '') ? v[ks[1]].trim() : undefined } : {};
    api<{ id: string; contactId: string }>(`/api/contacts/${id}/relationships`, { method: 'POST', json: p ? { label: relLabel(key), toId: p.id } : { label: relLabel(key), firstName, lastName: last.join(' '), ...typed } })
      .then(async (res) => {
        setV((o) => ({ ...o, [key + '#id']: res.contactId, [key + '#rel']: res.id }));
        // On this opportunity, as a co-applicant.
        if (isApplicant(key)) {
          const ok = await api(`/api/pipeline/${recId}/applicants`, { method: 'POST', json: { contactId: res.contactId } }).then(() => true, () => false);
          if (ok) { setV((o) => ({ ...o, [key + '#co']: recId })); for (const q of [['record', recId], ['pipeline']]) qc.invalidateQueries({ queryKey: q }); }
        }
        refresh(res.contactId); if (!p) toast(`${nm} added to Contacts`);
      })
      .catch(() => { setV((o) => ({ ...o, [key + '#ok']: '', [key + '#id']: '' })); toast('Couldn’t link them. Try again.'); });
  };
  const effect = (q: Input, val: string, key: string) => {
    if (!val.trim()) return null;
    if (q.to === 'contact') return <span className="ffm-fx">Saves to contact</span>;
    if (!q.link) return null;
    const done = v[key + '#ok'] === val.trim();
    const there = q.link === 'company' ? companies.has(val.trim().toLowerCase()) : !!findPerson(val);
    const what = q.link === 'company' ? 'company' : 'contact';
    if (done) return <span className="ffm-linked" title={q.link === 'person' ? 'In their Connections' : 'On the Company card'}>✓ {there ? 'Linked' : 'Created'}</span>;
    return (
      <button type="button" className={'ffm-linkbtn' + (there ? ' found' : '')} title={there ? `Link ${val.trim()} (already in S1)` : `Create “${val.trim()}” as a new ${what}`}
        onClick={(e) => { e.preventDefault(); linkIt(q, key, val.trim(), there); }}>
        {there ? 'Link' : `+ Create ${what}`}</button>
    );
  };

  // Spouse applying but not named, with people already under More applicants (often from an old Fact Find,
  // where everyone was a co-applicant): one tap says which of them is the spouse.
  const field = (q: Q, scope: string, g: Get): React.ReactNode => {
    const inner = fieldInner(q, scope, g);
    if (`${scope}.${q.k}` !== 'app.p_name' || !inner || (v['app.p_name'] ?? '').trim()) return inner;
    const cands = Array.from({ length: Number(v['app.more#'] ?? '0') }, (_, i) => ({ i, name: (v[`app.more.${i}.name`] ?? '').trim() })).filter((x) => x.name && !['Parent', 'Child', 'Sibling'].includes(v[`app.more.${x.i}.rel`] ?? ''));   // family can't be the spouse
    if (!cands.length) return inner;
    return (<Fragment key="app.p_name#pick">
      <div className="ffm-q"><span className="ffm-l">Already Added?</span>
        <span className="ffm-chips">{cands.map((x) => <button key={x.i} type="button" className="ffm-chip" onClick={() => moveToSpouse(x.i)}>{x.name} is the spouse</button>)}</span></div>
      {inner}
    </Fragment>);
  };
  const fieldInner = (q: Q, scope: string, g: Get): React.ReactNode => {
    if (q.when && !q.when(g)) return null;
    const key = `${scope}.${q.k}`;
    const val = v[key] ?? '';
    if ((q.t === 'chips' || q.t === 'multi') && q.inChain) return null;   // shown inside the line above (Employment)
    if ((q.t === 'chips' || q.t === 'multi') && q.chain) {
      // Employment in one line: each choice made becomes a label (click it to change); the next choices sit beside it.
      const scope = key.slice(0, key.lastIndexOf('.'));
      const steps = [q, ...q.chain.map((k) => EMPLOYMENT.find((x) => x.k === k)!)].filter((x) => (x.t === 'chips' || x.t === 'multi') && (!x.when || x.when(g))) as Extract<Q, { t: 'chips' | 'multi' }>[];
      const out: React.ReactNode[] = [];
      for (const st of steps) {
        const sk = `${scope}.${st.k}`, sv = v[sk] ?? '';
        const later = steps.slice(steps.indexOf(st) + 1).map((x) => `${scope}.${x.k}`);
        const clear = (e: React.MouseEvent) => { e.preventDefault(); setV((o) => { const n = { ...o }; for (const k2 of [sk, ...later]) delete n[k2]; return n; }); };
        if (st.t === 'chips') {
          if (sv) { out.push(<button key={st.k} type="button" className="ffm-kindtag ffm-chaintag" title="Change" onClick={clear}>{tco(sv)}</button>); continue; }
          out.push(...st.options.map((o) => <button key={st.k + o} type="button" className="ffm-chip" onClick={(e) => { e.preventDefault(); set(sk, o); }}>{tco(o)}</button>));
          break;
        }
        // Several can go together (company + trust): each picked is a label; what can still be added shows as "+ …".
        const picked = sv ? sv.split('|') : [];
        const solo = st.alone ?? [];
        for (const o of picked) out.push(<button key={st.k + o} type="button" className="ffm-kindtag ffm-chaintag" title="Take off" onClick={(e) => { e.preventDefault(); set(sk, picked.filter((x) => x !== o).join('|')); }}>{tco(o)}</button>);
        const left = picked.length === 0 ? st.options : picked.some((x) => solo.includes(x)) ? [] : st.options.filter((o) => !picked.includes(o) && !solo.includes(o));
        out.push(...left.map((o) => {
          const add = picked.length > 0 || !!st.extra?.includes(o);
          return <button key={st.k + '+' + o} type="button" className={'ffm-chip' + (add ? ' ffm-addchip ffm-chipadd' : '')} onClick={(e) => { e.preventDefault(); set(sk, solo.includes(o) ? o : [...picked, o].join('|')); }}>{add ? plus(o) : tco(o)}</button>;
        }));
        if (!picked.length) break;
      }
      return (
        <div key={key} className="ffm-q">
          <span className="ffm-l">{tc(q.label)}</span>
          <span className="ffm-chips ffm-chain">{out}</span>
        </div>
      );
    }
    if (q.t === 'chips' || q.t === 'multi') return (
      <div key={key} className="ffm-q">
        <span className="ffm-l">{tc(q.label)}</span>
        <span className="ffm-chips">{q.options.map((o) => {
          const on = q.t === 'multi' ? has(val, o) : val === o;
          const add = !on && !!q.extra?.includes(o);   // an add-on not picked yet: "+ Trust", dashed
          return <button key={o} type="button" className={'ffm-chip' + (on ? ' on' : '') + (add ? ' ffm-addchip ffm-chipadd' : '')} aria-pressed={on} onClick={() => {
            if (q.t === 'chips') return set(key, on ? '' : o);
            const cur = val ? val.split('|') : [];
            // "None" and anything marked alone (a sole trader) can't be picked with the others.
            const solo = ['None', ...(q.alone ?? [])];
            const next = on ? cur.filter((x) => x !== o) : solo.includes(o) ? [o] : [...cur.filter((x) => !solo.includes(x)), o];
            set(key, next.join('|'));
          }}>{add ? plus(o) : tco(o)}</button>;
        })}</span>
        {q.fx && val && <span className="ffm-fx">{q.fx}</span>}
      </div>
    );
    if (q.t === 'whose') {
      // One applicant: theirs, nothing to pick. More: tick whose child it is (both, for a couple's).
      if (names.length < (q.always ? 1 : 2)) return null;
      const picked = val ? val.split('|') : [];
      return (
        <div key={key} className="ffm-q">
          <span className="ffm-l">{tc(q.label)}</span>
          <span className="ffm-chips">{names.map((n) => {
            const f = n.split(' ')[0], on = picked.includes(f);
            return <button key={n} type="button" className={'ffm-chip' + (on ? ' on' : '')} aria-pressed={on} onClick={() => set(key, (on ? picked.filter((x) => x !== f) : [...picked, f]).join('|'))}>{f}</button>;
          })}</span>
        </div>
      );
    }
    if (q.t === 'tick') return (
      <div key={key} className="ffm-q">
        <span className="ffm-l">{tc(q.label)}</span>
        <label className="ffm-tick"><input type="checkbox" checked={val === 'Yes'} onChange={(e) => set(key, e.target.checked ? 'Yes' : '')} />{q.text}</label>
      </div>
    );
    if (q.t === 'pinc') {
      const n = Number(v[`${key}#`] ?? '0');
      // Every list ends with "Other": pick it and type what it is in a box beside.
      const PER = ['/week', '/fortnight', '/month', '/year'], KIND = [...(q.kinds ?? ['Rent', 'Boarder', 'Short stay']), FREE];
      // Every label in this list as wide as its longest choice (+ padding and border), so the notes start in a line.
      // (Benefits and Deductions share one width, as they sit one under the other.)
      const pool = q.noAmt ? [FREE, ...EMPLOYMENT.flatMap((x) => (x.t === 'pinc' && x.noAmt ? x.kinds ?? [] : []))] : KIND;
      const tagW = Math.ceil(Math.max(...pool.map((k) => labelWidth(tco(k))))) + 28;
      // Gross yield: everything it earns in a year divided by its value.
      const num = (x: string) => Number(x.replace(/[^\d.]/g, '')) || 0;
      const yearly = Array.from({ length: n }, (_, i) => (q.noAmt ? 0 : num(v[`${key}.${i}.amt`] ?? '')) * PER_YEAR[v[`${key}.${i}.per`] || '/week']).reduce((a, b) => a + b, 0);
      const worth = num(g('value'));
      const yieldPct = q.k === 'inc' && yearly && worth ? (yearly / worth) * 100 : 0;
      // The lines, then the "+ Add income" link on its own (so it can sit beside "+ Add note").
      return [
        n > 0 && <div key={key} className="ffm-pinc">
          {Array.from({ length: n }, (_, i) => {
            const sub = `${key}.${i}`, gv = (k: string) => v[`${sub}.${k}`] ?? '';
            return (
              <div key={i} className="ffm-q ffm-pinc-line">
                <span className="ffm-l">{i === 0 && <>{tc(q.label)}{yieldPct > 0 && <b className="ffm-yield" title={`$${Math.round(yearly).toLocaleString('en-AU')} a year on a $${worth.toLocaleString('en-AU')} value`}>{yieldPct.toFixed(1)}% yield</b>}</>}</span>
                {/* What it is, then the amount and how often (rental income only; Benefits and Deductions are
                    just what it is), and a note beside every one (for Other, the label itself is typed). */}
                <span className="ffm-pinc-ctl">
                  {/* What it is, set when it was added (take it off with × and add another to change it). */}
                  {gv('kind') === FREE
                    // Other: the label itself is typed (same look as the others).
                    ? <span className="ffm-kindtag ffm-kindedit" style={{ minWidth: tagW }}><span className="ffm-grow" data-v={gv('kindx') || 'Other'}><input size={1} autoFocus={!gv('kindx')} aria-label="What it is" placeholder="Other" value={gv('kindx')} onChange={(e) => set(`${sub}.kindx`, e.target.value)} /></span></span>
                    : <span className="ffm-kindtag" style={{ minWidth: tagW }}>{tco(gv('kind') || KIND[0])}</span>}
                  {!q.noAmt && <span className={'ffm-in w-s' + (q.noPer ? ' ffm-amtonly' : '')}>
                    <i>$</i>
                    <input className="ffm-amt" size={1} inputMode="decimal" aria-label="Amount" value={gv('amt')} onChange={(e) => set(`${sub}.amt`, commas(e.target.value))} />
                    {!q.noPer && <select className="ffm-per" aria-label="How often" value={gv('per') || '/week'} onChange={(e) => set(`${sub}.per`, e.target.value)}>{PER.map((x) => <option key={x}>{x}</option>)}</select>}
                  </span>}
                  <span className="ffm-noterm">
                  <span className="ffm-in wrap ffm-kindtext"><span className="ffm-grow wrap" data-v={gv('note') || 'Notes'}><textarea rows={1} aria-label="Notes" placeholder="Notes" value={gv('note')} onChange={(e) => set(`${sub}.note`, e.target.value)} /></span></span>
                  <button type="button" className="pf-copy ffm-notex" aria-label="Remove this income" title="Remove" onClick={() => dropRow(key, i, n, kindName(gv('kind'), gv('kindx'), q.label, KIND[0]))}>
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg></button>
                  </span>
                </span>
              </div>
            );
          })}
        </div>,
        // + Benefits (Deductions, Income) opens the list to pick which; its line is added with that set.
        // (An invisible dropdown over the button, so it's the usual pop-up list.)
        !q.quietAdd && <span key={key + '#link'} className="linkbtn dark ffm-add ffm-addpick">{plus(q.add ?? 'Add income')}
          <select aria-label={plus(q.add ?? 'Add income').slice(2)} value="" onChange={(e) => { const x = e.target.value; if (x) setV((o) => ({ ...o, [`${key}#`]: String(n + 1), [`${key}.${n}.kind`]: x })); }}>
            <option value="" hidden />{/* not shown: lets the first choice count as picking */}
            {KIND.map((x) => <option key={x} value={x}>{tco(x)}</option>)}
          </select></span>,
      ];
    }
    if (q.t === 'title') {
      const cur = titleOf(val);
      return (
        <div key={key} className="ffm-q">
          <span className="ffm-l">{tc(q.label)}</span>
          <span className="ffm-chips">{titleOpts.map(([k, o]) => <button key={k} type="button" className={'ffm-chip' + (cur === k ? ' on' : '')} aria-pressed={cur === k} onClick={() => set(key, k)}>{o}</button>)}</span>
          {cur === 'other' && <span className="ffm-in w-m ffm-split wrap"><span className="ffm-grow wrap" data-v={v[key + 'x'] || 'e.g. 70/30, or 1% Mum as guarantor'}><textarea rows={1} value={v[key + 'x'] ?? ''} placeholder="e.g. 70/30, or 1% Mum as guarantor" onChange={(e) => set(key + 'x', e.target.value)} /></span></span>}
        </div>
      );
    }
    if (q.t === 'show') {
      const shown = q.show(g);
      return shown ? <div key={key} className="ffm-q"><span className="ffm-l">{tc(q.label)}</span><b className="ffm-code">{shown}</b>{q.fx && <span className="ffm-fx">{q.fx}</span>}</div> : null;
    }
    if (q.t === 'note' && q.tucked && !val && !v[key + '#open']) return (
      <button key={key + '#link'} type="button" className="linkbtn dark ffm-add ffm-addnote" onClick={() => set(key + '#open', '1')}>{plus('Note')}</button>
    );
    // A div, not a label: a click in the note box would otherwise be passed to the × inside (and remove the note).
    if (q.t === 'note') return (
      <div key={key} className={'ffm-q ffm-note' + (q.big ? ' big' : '') + (q.tucked ? ' tucked' : '')}><span className="ffm-l">{tc(q.label)}</span>
        {!!q.ask?.(g).length && <span className="ffm-ask">{q.ask(g).map((l) => <i key={l}>{l}</i>)}</span>}
        <RichBox autoFocus={!!q.tucked && !val} big={q.big} value={val} label={tc(q.label)} placeholder={q.big ? 'What they want to achieve and why. This is what the CA / LP reads first.' : 'Anything else…'} onChange={(x) => set(key, x)} />
        {/* An added note can be taken off again (with undo). */}
        {q.tucked && <button type="button" className="pf-copy ffm-notex" aria-label="Remove this note" title="Remove note" onClick={(e) => {
          e.preventDefault();
          const was = val;
          setV((o) => { const n = { ...o }; delete n[key]; delete n[key + '#open']; return n; });
          if (was.trim()) toast('Note removed', () => setV((o) => ({ ...o, [key]: was, [key + '#open']: '1' })));
        }}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg></button>}
      </div>
    );
    if (q.t === 'rows') {
      const n = Number(v[`${key}#`] ?? (q.zero ? '0' : '1'));
      return (
        <div key={key} className="ffm-rows">
          {Array.from({ length: n }, (_, i) => {
            const sub = `${key}.${i}`;
            const sg: Get = (k) => v[`${sub}.${k}`] ?? '';
            return (
              <div key={i} className="ffm-row">
                {q.named
                  ? <input className="ffm-rt ffm-name" value={sg('name')} placeholder={`Dependant ${i + 1}`} aria-label={`Name of dependant ${i + 1}`} onChange={(e) => set(`${sub}.name`, e.target.value)} />
                  : <span className="ffm-rt">{q.title(g, i)}</span>}
                {(n > 1 || q.zero) && <button type="button" className="pf-copy ffm-rowx" aria-label={`Remove ${q.title(g, i)}`} title="Remove" onClick={() => dropRow(key, i, n, q.title(g, i))}>
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg></button>}
                {links(q.qs.flatMap((qq) => { const r = field(qq, sub, sg); return Array.isArray(r) ? r : [r]; }))}
              </div>
            );
          })}
          {q.k === 'src'
            ? <button type="button" className="ffm-chip ffm-addchip ffm-addhouse" onClick={() => set(`${key}#`, String(n + 1))}>{plus('Income source')}</button>
            : q.k === 'list'
            // Another property: the dashed section-style button, with a house.
            ? <button type="button" className="ffm-chip ffm-addchip ffm-addhouse" onClick={() => set(`${key}#`, String(n + 1))}>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 11 12 4l9 7" /><path d="M5 10v10h14V10" /><path d="M10 20v-5h4v5" /></svg>{plus('Property')}</button>
            // + Applicant, + Dependant: the dashed style of + Income Source, at the left.
            : <button type="button" className="ffm-chip ffm-addchip ffm-addhouse" onClick={() => set(`${key}#`, String(n + 1))}>{plus(q.add)}</button>}
        </div>
      );
    }
    const f = q as Input;
    if (f.addable && f.quiet && !val && !v[key + '#open']) return null;   // added from a button elsewhere
    if (f.addable && !val && !v[key + '#open']) return (
      <button key={key + '#later'} type="button" className="linkbtn dark ffm-add" onClick={() => set(key + '#open', '1')}>{plus(f.addable)}</button>
    );
    if (f.addr) return (
      <div key={key} className="ffm-q wide ffm-q-addr">
        <span className="ffm-l">{tc(q.label)}</span>
        <AddressBox value={val} onChange={(x) => set(key, x)} />
      </div>
    );
    return (
      <label key={key} className={'ffm-q' + (f.wide ? ' wide' : '')}>
        <span className="ffm-l">{tc(q.label)}</span>
        <span className="ffm-inrow">
        {/* Net profit: the financial year first, typed in the label style (starts "FY"); the Tax Return toggle comes after the amount. */}
        {f.taxret && <span className="ffm-kindtag ffm-kindedit ffm-fy"><span className="ffm-grow" data-v={v[key + '#fy'] ?? 'FY'}><input size={1} aria-label="Financial year" value={v[key + '#fy'] ?? 'FY'} onChange={(e) => set(key + '#fy', e.target.value)} /></span></span>}
        <span className={'ffm-in ' + fit(f) + (f.t === 'text' && !f.link ? ' wrap' : '')}>
          {(f.t === 'money' || f.dollar) && <i>$</i>}
          {/* The box grows with what's typed (past its usual size, up to the full width). */}
          {f.link ? <LinkSearch autoFocus={!!f.addable && !val} kind={f.link} value={val} hint={f.hint} done={v[key + '#ok'] === val.trim()} people={people} self={id}
            onChange={(x) => set(key, x)} onPick={(nm, there, who) => linkIt(f, key, nm, there, who)} />
          // Words: past the full width they carry on to a new line and the box gets taller; Enter starts a new line.
          : f.t === 'text' ? <span className="ffm-grow wrap" data-v={val || f.hint || ''}><textarea rows={1} autoFocus={!!f.addable && !val} placeholder={f.hint} value={val}
              onChange={(e) => set(key, f.dollar ? commasIn(e.target.value) : e.target.value)} /></span>
          : <span className="ffm-grow" data-v={val || f.hint || ''}><input size={1} autoFocus={!!f.addable && !val} type={f.t === 'date' ? 'date' : 'text'} placeholder={f.hint} inputMode={f.t === 'money' || f.t === 'number' ? 'decimal' : undefined} value={val} onChange={(e) => set(key, f.t === 'money' ? commas(e.target.value) : e.target.value)} /></span>}
          {f.units
            ? <select className="ffm-unit" aria-label={`${tc(f.label)} in`} value={v[key + '#u'] || 'years'} onChange={(e) => set(key + '#u', e.target.value)}>{f.units.map((u) => <option key={u}>{u}</option>)}</select>
            : f.pay ? <i className="sfx">/annum</i>
            : f.suffix && <i className="sfx">{f.suffix}</i>}
        </span>
        {f.taxret && <>
          <button type="button" className={'ffm-chip' + (v[key + '#tr'] ? ' on' : '')} aria-pressed={!!v[key + '#tr']} onClick={(e) => { e.preventDefault(); set(key + '#tr', v[key + '#tr'] ? '' : 'Yes'); }}>Tax Return</button>
        </>}
        {f.opens?.map(([k, l, when]) => {
          const ok = `${key.slice(0, key.lastIndexOf('.'))}.${k}`;
          return !v[ok] && !v[ok + '#open'] && (when?.(g) ?? true) && <button key={k} type="button" className="ffm-calcbtn" onClick={(e) => { e.preventDefault(); set(ok + '#open', '1'); }}>{plus(l)}</button>;
        })}
        {f.tally && (() => { const t = f.tally(g); return t && <span className="ffm-tally">{t}</span>; })()}
        {f.sources && <SourcePick value={v[key + '#src'] ?? ''} onChange={(x) => set(key + '#src', x)} />}
        {f.pay && <i className="ffm-plussuper">+ Super</i>}
        {f.pay && <button type="button" className={'ffm-calcbtn' + (v[key + '#calc'] ? ' on' : '')} aria-expanded={!!v[key + '#calc']} title="Work it out from an hourly rate, a package or take-home pay"
          onClick={(e) => { e.preventDefault(); set(key + '#calc', v[key + '#calc'] ? '' : '1'); }}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="5" y="3" width="14" height="18" rx="2" /><path d="M8 7h8M8 11h.01M12 11h.01M16 11h.01M8 15h.01M12 15h.01M16 15h.01M8 18h.01M12 18h4" /></svg>Calc</button>}
        {f.t === 'text' && effect(f, val, key)}
        {/* An added one (industry tenure) can be taken off again, with undo. */}
        {f.addable && <button type="button" className="pf-copy ffm-notex" aria-label={`Remove ${tc(f.label)}`} title="Remove" onClick={(e) => {
          e.preventDefault();
          const was = val, u = v[key + '#u'];
          if (v[key + '#ok']) unlink(key, v[key + '#ok']);   // a linked employer comes off the contact too
          setV((o) => { const n = { ...o }; for (const s2 of ['', '#open', '#u', '#ok', '#id', '#rel', '#prev']) delete n[key + s2]; return n; });
          if (was.trim()) toast(`${tc(f.label)} removed`, () => setV((o) => ({ ...o, [key]: was, [key + '#open']: '1', ...(u ? { [key + '#u']: u } : {}) })));
        }}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg></button>}
        </span>
        {f.fx && val.trim() && <span className="ffm-fx">{f.fx}</span>}
        {f.sources && v[key + '#src'] && <span className="ffm-fx ffm-srcs">{v[key + '#src'].split('|').map((o) => <span key={o} className="ffm-kindtag ffm-chaintag ffm-srctag">{o}</span>)}</span>}
        {f.pay && v[key + '#calc'] && (() => {
          // Calc: the amount as they said it, how, (hours for an hourly rate), then "Use" puts the year + super figure in Base.
          const per = v[key + '#b'] || 'hour', adj = v[key + '#adj'] || '', hper = v[key + '#hp'] || 'wk';
          const hrs = (Number(v[key + '#h'] || '38') || 0) * (HRS_PER.find(([k]) => k === hper)?.[2] ?? 52);
          const base = yearly(Number((v[key + '#ca'] ?? '').replace(/[^\d.]/g, '')) || 0, per, hrs, adj);
          const use = (e: React.MouseEvent) => { e.preventDefault(); setV((o) => ({ ...o, [key]: commas(String(Math.round(base))), [key + '#calc']: '' })); };
          const flip = (k: string) => (e: React.MouseEvent) => { e.preventDefault(); set(key + '#adj', adj === k ? '' : k); };
          return (
            <span className="ffm-fx ffm-pay">
              {/* Amount and how often in one box, like Benefits and Deductions. */}
              <span className="ffm-in w-s ffm-calcamt"><i>$</i><input className="ffm-amt" size={1} autoFocus inputMode="decimal" aria-label="Amount they gave" value={v[key + '#ca'] ?? ''} onChange={(e) => set(key + '#ca', commas(e.target.value))} />
                <select className="ffm-per" aria-label="Per" value={per} onChange={(e) => set(key + '#b', e.target.value)}>{PAY_PER.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></span>
              {/* Hours, and how often: "38 hrs /week ⌄" in one box, like the amount above. */}
              {per === 'hour' && <span className="ffm-in w-s ffm-calcamt ffm-hrs"><input className="ffm-amt" size={1} inputMode="decimal" aria-label="Hours" value={v[key + '#h'] ?? '38'} onChange={(e) => set(key + '#h', e.target.value.replace(/[^\d.]/g, ''))} /><i>hrs</i>
                <select className="ffm-per" aria-label="Hours per" value={hper} onChange={(e) => set(key + '#hp', e.target.value)}>{HRS_PER.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></span>}
              <span className="ffm-chips">
                <button type="button" className={'ffm-chip' + (adj === 'net' ? ' on' : '')} aria-pressed={adj === 'net'} onClick={flip('net')}>After Tax</button>
                <button type="button" className={'ffm-chip' + (adj === 'pkg' ? ' on' : '')} aria-pressed={adj === 'pkg'} onClick={flip('pkg')}>Including Super</button>
              </span>
              {base > 0 && <span className="ffm-calcres"><b>= {dollars(base)}/annum <i>+ Super</i></b><button type="button" className="btn sm primary" onClick={use}>Use</button></span>}
              {base > 0 && adj === 'net' && <i>Estimate: 2026–27 tax rates and Medicare</i>}
            </span>
          );
        })()}

      </label>
    );
  };

  // Copy for EFFI, made from the answers. Notes keep their own lines, bullets and indents;
  // their formatting (bold, underline…) goes along in a second, formatted copy for anywhere that accepts it.
  const notesHtml: string[] = [];
  const NOTE = '\u0000note:';
  const lines = () => {
    notesHtml.length = 0;
    const code = v['deal.obj']?.trim() ?? '';
    const out: string[] = [`${names.join(' & ')}${code ? ' – ' + code : ''}`, ''];
    const walk = (qs: Q[], scope: string, g: Get, pad = '') => {
      for (const q of qs) {
        if (q.when && !q.when(g)) continue;
        const key = `${scope}.${q.k}`;
        if (q.t === 'rows') {
          const n = Number(v[`${key}#`] ?? (q.zero ? '0' : '1'));
          for (let i = 0; i < n; i++) { out.push(`${pad}- ${q.title(g, i)}`); const sub = `${key}.${i}`; walk(q.qs, sub, (k) => v[`${sub}.${k}`] ?? '', pad + '  '); }
          continue;
        }
        if (q.t === 'show' || (scope === 'deal' && q.k === 'obj')) continue;
        if (q.t === 'tick') { out.push(`${pad}- ${tc(q.label)}: ${v[key] === 'Yes' ? 'Yes' : 'No'}`); continue; }
        if (q.t === 'pinc') {
          const n = Number(v[`${key}#`] ?? '0');
          let yearly = 0;
          for (let i = 0; i < n; i++) {
            const gv = (k: string) => v[`${key}.${i}.${k}`] ?? '';
            const first = (q.kinds ?? ['Rent'])[0], tag = !!q.noAmt, note = gv('note').trim().replace(/\s*\n\s*/g, '; ');
            if (!tag && !gv('amt') && !note) continue;
            out.push(`${pad}- ${kindName(gv('kind'), gv('kindx'), q.label, first)}${!tag && gv('amt') ? `: ${money(gv('amt'))}${q.noPer ? '' : gv('per') || '/week'}` : ''}${note ? ` (${note})` : ''}`);
            if (!tag) yearly += (Number(gv('amt').replace(/[^\d.]/g, '')) || 0) * PER_YEAR[gv('per') || '/week'];
          }
          const worth = Number(g('value').replace(/[^\d.]/g, '')) || 0;
          if (yearly && worth) out.push(`${pad}- Gross yield: ${((yearly / worth) * 100).toFixed(1)}%`);
          continue;
        }
        if (q.t === 'title') { const cur = titleOf(v[key] ?? ''); out.push(`${pad}- ${tc(q.label)}: ${cur === 'other' ? v[key + 'x'] || 'Other split' : titleText(cur)}`); continue; }
        const val = v[key];
        if (!val) continue;
        if (q.t === 'note') {
          const t = plain(val);
          if (!t) continue;
          out.push(`${pad}- ${tc(q.label)}:`);
          notesHtml.push(val);
          out.push(NOTE + (notesHtml.length - 1) + '|' + pad + '  ');
          continue;
        }
        if ((q as Input).pay) { out.push(`${pad}- ${tc(q.label)}: ${money(val)}/annum + Super`); continue; }
        const sfx = q.t === 'money' || q.t === 'number' ? ((q as Input).units ? g(q.k + '#u') || 'years' : (q as Input).suffix) : undefined;
        if ((q as Input).dollar) { const src = (q as Input).sources && g(q.k + '#src'); out.push(`${pad}- ${tc(q.label)}: ${withDollar(val)}${src ? ` (from ${src.split('|').join(', ')})` : ''}`); continue; }
        const fy = (q as Input).taxret ? join(g(q.k + '#fy').trim() !== 'FY' && g(q.k + '#fy').trim(), g(q.k + '#tr') ? 'tax return done' : 'no tax return yet') : '';
        out.push(`${pad}- ${tc(q.label)}: ${q.t === 'money' ? money(val) : val.split('|').map(q.t === 'chips' || q.t === 'multi' ? tco : (x: string) => x).join(', ')}${sfx ? ' ' + sfx : ''}${fy ? ` (${fy})` : ''}`);
      }
    };
    for (const s of SECTIONS) {
      const free = v[`${s.k}.text`]?.trim();
      if (s.free) { const t = plain(free ?? ''); if (t) { out.push(`${s.title}: ${today}`); notesHtml.push(free!); out.push(NOTE + (notesHtml.length - 1) + '|', ''); } continue; }
      const start = out.length;
      out.push(s.title + ':');
      if (s.each) applicants.forEach(({ name: n, slot: i }) => { out.push(`- ${n}`); walk(s.qs, `${s.k}.${i}`, (k) => v[`${s.k}.${i}.${k}`] ?? '', '  '); });
      else walk(s.qs, s.k, (k) => v[`${s.k}.${k}`] ?? '');
      if (out.length === start + 1 || (s.each && out.length === start + 1 + names.length)) out.length = start; else out.push('');
    }
    return out;
  };

  // The plain copy: each note's lines, indented under its title.
  const text = () => lines().flatMap((l) => {
    if (!l.startsWith(NOTE)) return [l];
    const [n, pad] = l.slice(NOTE.length).split('|');
    return plain(notesHtml[Number(n)]).split('\n').map((x) => (x.trim() ? pad + x : ''));
  }).join('\n').replace(/\n{3,}/g, '\n\n');
  // The formatted copy: the same, with each note's own formatting kept.
  const esc = (t: string) => t.replace(/[&<>]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[ch]!);
  const html = () => lines().map((l) => {
    if (!l.startsWith(NOTE)) return l ? `<div>${esc(l).replace(/^( +)/, (m) => '&nbsp;'.repeat(m.length))}</div>` : '<div><br></div>';
    const [n, pad] = l.slice(NOTE.length).split('|');
    return `<div style="margin-left:${pad.length * 0.5}em">${cleanHtml(notesHtml[Number(n)])}</div>`;
  }).join('');
  const copy = async () => {
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'text/plain': new Blob([text()], { type: 'text/plain' }), 'text/html': new Blob([html()], { type: 'text/html' }) })]);
      toast('Copied, ready to paste into EFFI');
    } catch {
      try { await navigator.clipboard.writeText(text()); toast('Copied as plain text, ready to paste into EFFI'); } catch { toast('Copying is blocked in this browser.'); }
    }
  };
  if (!c) return null;
  if (saveState.s === 'loading') return <div className="ffm"><p className="ffm-opening">Opening the Fact Find…</p></div>;
  const today = new Date().toLocaleDateString('en-AU', { day: '2-digit', month: '2-digit', year: '2-digit' }).replace(/\//g, '.');
  // Still to fill: a question showing with no answer. Notes, ticks and the optional extras (+ Employer,
  // + Benefits…) don't count; Goals & Objectives does, and so do Call Notes.
  const gaps = (qs: Q[], scope: string): number => {
    const g: Get = (k) => v[`${scope}.${k}`] ?? '';
    let n = 0;
    for (const q of qs) {
      if (q.when && !q.when(g)) continue;
      const key = `${scope}.${q.k}`;
      if (q.t === 'rows') { const c = Number(v[`${key}#`] ?? (q.zero ? '0' : '1')); for (let i = 0; i < c; i++) n += gaps(q.qs, `${key}.${i}`); continue; }
      if (q.t === 'note' ? !q.big : ['show', 'tick', 'pinc', 'title', 'whose'].includes(q.t) || !!(q as Input).addable) continue;
      if (q.t === 'note' ? !plain(v[key] ?? '') : !(v[key] ?? '').trim()) n++;
    }
    return n;
  };
  const incomplete = (sec: Section) => sec.free ? !plain(v[`${sec.k}.text`] ?? '')
    : sec.each ? applicants.some((a) => gaps(sec.qs, `${sec.k}.${a.slot}`) > 0) : gaps(sec.qs, sec.k) > 0;
  const toFill = SECTIONS.filter((x) => shown.includes(x.k) && incomplete(x)).map((x) => x.k);
  const openToFill = () => setOpen((o) => new Set([...o, ...toFill]));
  return (
    <div className="ffm">
      <div className="ffm-card">
      {saveState.s === 'conflict' && (
        <div className="imp-problem conflict ffm-conflict" role="alert">
          This Fact Find was changed on another device since you opened it.
          <button type="button" className="btn sm" onClick={theirs}>Show that version</button>
          <button type="button" className="btn sm" onClick={() => void save(true)}>Keep what’s here</button>
        </div>
      )}
      {/* Top right of the card: close or open every section, and Copy for EFFI. */}
      <div className="ffm-tools" ref={(el) => { if (!el) return; const card = el.parentElement!; const fit = () => card.style.setProperty('--ffm-tools-w', el.offsetWidth + 'px');
        fit(); if (!(el as any)._ro) { (el as any)._ro = new ResizeObserver(fit); (el as any)._ro.observe(el); } }}>
        {/* How saving is going. */}
        <span className={'ffm-save ' + saveState.s} role="status" aria-live="polite">{saveState.s === 'idle' ? 'Saves as you type'
          : saveState.s === 'saving' ? 'Saving…' : saveState.s === 'error' ? 'Not saved yet. Trying again…' : saveState.s === 'conflict' ? 'Not saved' : `Saved${saveState.at ? ' ' + clock(saveState.at) : ''}`}</span>
        {/* Open every section that still has something to fill in. */}
        <button type="button" className="pf-cog sm ffm-tofill" disabled={!toFill.length} aria-label={toFill.length ? `Open the ${toFill.length} section${toFill.length === 1 ? '' : 's'} still to fill` : 'Nothing left to fill'}
          title={toFill.length ? `Open what's still to fill (${toFill.length})` : 'Nothing left to fill'} onClick={openToFill}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 6h9M4 12h7M4 18h9" /><circle cx="18" cy="12" r="3.5" /><path d="M18 10.5v1.8M18 13.6v.01" /></svg>
          {toFill.length > 0 && <b className="ffm-tofill-n">{toFill.length}</b>}
        </button>
        <button type="button" className="pf-cog sm" aria-label={allShut ? 'Open every section' : 'Close every section'} title={allShut ? 'Open all' : 'Close all'} onClick={toggleAll}>
          {allShut
            ? <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 3l18 18" /><path d="M10.6 5.1A9.8 9.8 0 0 1 12 5c6 0 9.5 7 9.5 7a17 17 0 0 1-3.2 4.1M6.1 6.1C3.8 7.8 2.5 12 2.5 12S6 19 12 19a9.5 9.5 0 0 0 5.1-1.5" /><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" /></svg>
            : <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M2.5 12S6 5 12 5s9.5 7 9.5 7-3.5 7-9.5 7-9.5-7-9.5-7z" /><circle cx="12" cy="12" r="3" /></svg>}
        </button>
        <button type="button" className="pf-cog sm" aria-label="Copy for EFFI" title="Copy for EFFI" onClick={() => setPreview(true)}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15V5a1 1 0 0 1 1-1h10" /></svg>
        </button>
      </div>
      {SECTIONS.filter((s) => !s.optional || added.has(s.k)).map((s) => {
        const isOpen = open.has(s.k);
        const g: Get = (k) => v[`${s.k}.${k}`] ?? '';
        const sum = s.summary(g, names, slots);
        const fhb = (n: string) => (v['app.fhb'] ?? '').split('|').includes(n.split(' ')[0]);
        return (
          <section key={s.k} className={'ffm-sec' + (isOpen ? ' open' : '')}>
            <button type="button" className="ffm-h" aria-expanded={isOpen} onClick={() => flip(s.k)}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
              <b>{s.title}</b>{s.free && <span className="muted ffm-date">{today}</span>}
              {s.k === 'app' && <span className="ffm-count">{names.length + (partnerMissing ? 1 : 0)}</span>}
              {s.k === 'app'
                // Applicants, closed: this contact (and their spouse) with their status (FHB marked in the pill), then anyone else
                // added with how they're related (a friend buying with a couple isn't "Married").
                ? <span className="ffm-sum ffm-sum-app ffm-sum-inc">
                    <span className="ffm-inc-p">
                      {applicants.filter((a) => a.slot < 2).map((a) => <span key={a.slot} className="ffm-name-pill">{a.name}{fhb(a.name) && <i>FHB</i>}</span>)}
                      {partnerMissing && <span className="ffm-name-pill missing" title="Spouse is applying: add their details">Spouse Details?</span>}
                      {g('status') && <span className="ffm-sum-meta">{tco(g('status'))}</span>}
                    </span>
                    {applicants.filter((a) => a.slot >= 2).map((a) => {
                      const rel = g(`more.${a.slot - 2}.rel`);
                      return <span key={a.slot} className="ffm-inc-p"><span className="ffm-name-pill">{a.name}{fhb(a.name) && <i>FHB</i>}</span>{rel && <span className="ffm-sum-meta">{tco(rel)}</span>}</span>;
                    })}
                    {Array.from({ length: Number(g('guar#') || '0') }, (_, i) => g(`guar.${i}.name`).trim()).filter(Boolean).map((n, i) => (
                      <span key={'g' + i} className="ffm-inc-p"><span className="ffm-name-pill">{n}</span><span className="ffm-sum-meta">Guarantor</span></span>))}
                    {(() => { const n = Number(g('kids#') || '0'); return n > 0 && <span className="ffm-sum-meta">{n} dependant{n === 1 ? '' : 's'}</span>; })()}
                  </span>
                : s.k === 'emp' && sum
                // Income, closed: each person's name pill (like Applicants), then how they earn and the base, then other income.
                ? <span className="ffm-sum ffm-sum-app ffm-sum-inc">
                    {slots.map((i, j) => {
                      const t = g(`${i}.type`);
                      if (!t) return null;
                      const how = tco(t === 'PAYG' ? g(`${i}.basis`) || 'PAYG' : t === 'Not working' ? g(`${i}.retire`) || g(`${i}.nw`) || 'Not working' : t);
                      const pay = g(`${i}.base`) || g(`${i}.taxable`);
                      return <span key={i} className="ffm-inc-p"><span className="ffm-name-pill">{names[j].split(' ')[0]}</span>{how}{pay && <i>{money(pay)}</i>}</span>;
                    })}
                    {(() => { const n = slots.reduce((a, i) => a + Number(g(`${i}.src#`) || '0'), 0); return n > 0 && <span className="ffm-sum-meta">+ {n} other income</span>; })()}
                  </span>
                : <span className={'ffm-sum' + (sum ? '' : ' none')}>{sum}</span>}
            </button>
            {s.optional && <button type="button" className="pf-copy ffm-drop" aria-label={`Remove ${s.title}`} title="Remove" onClick={() => drop(s.k, s.title)}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg></button>}
            {isOpen && (
              <div className="ffm-b">
                {s.free ? <RichBox free value={g('text')} label="Call notes" placeholder={`Anything ${c.first_name} says, in any order.`} onChange={(x) => set(`${s.k}.text`, x)} />
                : s.each
                  ? applicants.map(({ name: n, slot: i }) => {
                      // The job sits in the grey card; their other income sources go underneath it, on white.
                      const gi: Get = (k) => v[`${s.k}.${i}.${k}`] ?? '';
                      const draw = (qs: Q[]) => links(qs.flatMap((q) => { const r = field(q, `${s.k}.${i}`, gi); return Array.isArray(r) ? r : [r]; }));
                      return (
                        <Fragment key={i}>
                          <div className="ffm-who"><span className="ffm-whoname"><i aria-hidden="true">{n.split(' ').map((w) => w[0]).slice(0, 2).join('').toUpperCase()}</i>{n}</span>{draw(s.qs.filter((q) => q.k !== 'src'))}</div>
                          <div className="ffm-after">{draw(s.qs.filter((q) => q.k === 'src'))}</div>
                        </Fragment>
                      );
                    })
                  : s.qs.map((q) => field(q, s.k, g))}
              </div>
            )}
          </section>
        );
      })}
      {SECTIONS.some((s) => s.optional && !added.has(s.k)) && (
        <div className="ffm-addrow">
          {SECTIONS.filter((s) => s.optional && !added.has(s.k)).map((s) => <button key={s.k} type="button" className="ffm-chip ffm-addchip" onClick={() => add(s.k)}>+ {s.title}</button>)}
        </div>
      )}
      </div>
      <p className="enc">Income, debts and property stay in the Fact Find, encrypted. Partners, guarantors and employers become linked records.</p>

      {preview && (
        <div className="pf-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) setPreview(false); }}>
          <div className="pf-dialog ffm-preview" role="dialog" aria-modal="true" aria-labelledby="ffm-ph">
            <h2 id="ffm-ph">What Copy for EFFI would paste</h2>
            {/* What pastes into a box that keeps formatting; a plain box gets the same lines without bold or underline. */}
            <div className="ffm-copy" dangerouslySetInnerHTML={{ __html: html() }} />
            <p className="ffm-copy-note">Pastes with formatting where the box allows it; otherwise the same lines as plain text.</p>
            <footer><button type="button" className="btn" onClick={() => setPreview(false)}>Close</button>
              <button type="button" className="btn primary" onClick={() => void copy()}>Copy</button></footer>
          </div>
        </div>
      )}
    </div>
  );
}


// Address confirmation: type, then pick the real address from the list (looked up by
// S1's server through Esri). Not listed, like a new build? Keep what you typed.
type AddressOption = { label: string; main: string; sub: string };
function AddressBox({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [opts, setOpts] = useState<AddressOption[] | null>(null);
  const [down, setDown] = useState(false);
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState(0);
  const [picked, setPicked] = useState(false);
  useEffect(() => {
    const q = value.trim();
    if (!open || picked || q.length < 3) { setOpts(null); return; }
    let gone = false;
    const t = setTimeout(() => {
      api<{ options: AddressOption[] }>('/api/address', { method: 'POST', json: { q } })
        .then((r) => { if (!gone) { setOpts(r.options); setDown(false); setAt(0); } })
        .catch(() => { if (!gone) { setOpts([]); setDown(true); } });
    }, 220);
    return () => { gone = true; clearTimeout(t); };
  }, [value, open, picked]);
  const choose = (label: string) => { onChange(label); setPicked(true); setOpen(false); };
  const list = opts ?? [];
  return (
    <div className="ffm-addr">
      <span className={'ffm-in w-full' + (picked ? ' ok' : '')}>
        <input value={value} placeholder="Type the address" autoComplete="off" aria-label="Address" role="combobox" aria-expanded={open && !!opts}
          onChange={(e) => { onChange(e.target.value); setPicked(false); setOpen(true); }}
          onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 120)}
          onKeyDown={(e) => {
            if (!open || !opts) return;
            if (e.key === 'ArrowDown') { e.preventDefault(); setAt((i) => Math.min(i + 1, list.length)); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); setAt((i) => Math.max(i - 1, 0)); }
            else if (e.key === 'Enter') { e.preventDefault(); if (list[at]) choose(list[at].label); else choose(value.trim()); }
            else if (e.key === 'Escape') setOpen(false);
          }} />
        {picked && <i className="ffm-ok" aria-label="Address confirmed">✓</i>}
      </span>
      {/* Search the address on Google in a new tab: listings, sales history, street view. */}
      <a className={'ffm-web' + (value.trim() ? '' : ' off')} href={value.trim() ? 'https://www.google.com/search?q=' + encodeURIComponent(value.trim()) : undefined}
        target="_blank" rel="noopener noreferrer" aria-label="Search this address on Google (opens a new tab)" title="Search on Google (new tab)" aria-disabled={!value.trim()}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6" /><path d="m15 15 5 5" /></svg>
      </a>
      {open && opts && (
        <ul className="results small ffm-addr-list" role="listbox">
          {list.map((o, i) => (
            <li key={o.label} role="option" aria-selected={i === at} onMouseDown={(e) => { e.preventDefault(); choose(o.label); }}><b>{o.main}</b><span>{o.sub}</span></li>
          ))}
          {down && <li className="none">Address lookup isn’t answering right now.</li>}
          <li className="pp-new" role="option" aria-selected={at === list.length} onMouseDown={(e) => { e.preventDefault(); choose(value.trim()); }}>
            <i aria-hidden="true">+</i><b>{list.length ? 'Not listed? ' : ''}Keep “{value.trim()}” as typed</b></li>
          <li className="ffm-esri">Powered by Esri</li>
        </ul>
      )}
    </div>
  );
}

// Rich text as plain text, parsed inert (nothing in it can run or load).
function plain(html: string) { if (!html) return ''; return toPlainText(new DOMParser().parseFromString(html, 'text/html').body).trim(); }

// Typing a person's or company's name searches Contacts as you go: matches show straight
// under the box. Click one (or arrow down to it and press Enter) to link them. Enter on its
// own does nothing, and creating someone new is only the "+ Create" button beside the box.
function LinkSearch({ kind, value, hint, done, people, self, onChange, onPick, autoFocus }: {
  autoFocus?: boolean; kind: 'person' | 'company'; value: string; hint?: string; done: boolean; people: Contact[]; self: string;
  onChange: (v: string) => void; onPick: (name: string, there: boolean, who?: Contact) => void;
}) {
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState(-1);
  const q = value.trim().toLowerCase();
  const words = q.split(/\s+/).filter(Boolean);
  const fits = (s: string) => { const w = s.toLowerCase().split(/[\s-]+/); return words.every((x) => w.some((y) => y.startsWith(x))); };
  type Opt = { name: string; sub: string; who?: Contact };
  const opts: Opt[] = !q ? [] : kind === 'person'
    ? people.filter((p) => p.id !== self && fits(`${p.first_name} ${p.last_name}`)).slice(0, 5)
        .map((p) => ({ name: `${p.first_name} ${p.last_name}`.trim(), sub: p.business || p.suburb || p.mobile || p.badges.map(badgeName).join(' · '), who: p }))
    : [...new Map(people.filter((p) => p.business && fits(p.business)).map((p) => [p.business!.trim().toLowerCase(), { name: p.business!.trim(), sub: `${p.first_name} ${p.last_name}`.trim() }])).values()].slice(0, 5);
  const show = open && !done && opts.length > 0;
  const choose = (i: number) => { setOpen(false); setAt(-1); onPick(opts[i].name, true, opts[i].who); };
  return (
    <span className="ffm-grow ffm-look" data-v={value || hint || ''}>
      <input size={1} autoFocus={autoFocus} value={value} placeholder={hint} role="combobox" aria-expanded={show} aria-autocomplete="list"
        onChange={(e) => { onChange(e.target.value); setOpen(true); setAt(-1); }}
        onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 120)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') { e.preventDefault(); if (show && at >= 0) choose(at); return; }
          if (!show) return;
          if (e.key === 'ArrowDown') { e.preventDefault(); setAt((i) => Math.min(i + 1, opts.length - 1)); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setAt((i) => Math.max(i - 1, -1)); }
          else if (e.key === 'Escape') setOpen(false);
        }} />
      {show && (
        <ul className="results small ffm-look-list" role="listbox">
          {opts.map((o, i) => (
            <li key={o.name + i} role="option" aria-selected={i === at} onMouseDown={(e) => { e.preventDefault(); choose(i); }}><b>{o.name}</b>{o.sub && <span>{o.sub}</span>}</li>
          ))}
        </ul>
      )}
    </span>
  );
}

// Deposit sources: "+ Source" beside the box opens a small pop-up list to tick every source that applies (they show as
// labels under the box). Escape, Done or a click outside closes it.
function SourcePick({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLSpanElement>(null);
  const picked = value ? value.split('|') : [];
  useEffect(() => {
    if (!open) return;
    const off = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', off); document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', off); document.removeEventListener('keydown', esc); };
  }, [open]);
  const flip = (o: string) => onChange((picked.includes(o) ? picked.filter((x) => x !== o) : SOURCES.filter((x) => x === o || picked.includes(x))).join('|'));
  return (
    <span className="ffm-srcbtn" ref={box}>
      <button type="button" className={'ffm-calcbtn' + (open ? ' on' : '')} aria-expanded={open} onClick={() => setOpen((x) => !x)}>{picked.length ? 'Edit Sources' : '+ Source'}</button>
      {open && (
        <span className="ffm-srcpop" role="dialog" aria-label="Where the deposit's coming from">
          <b>Where's the deposit from?</b>
          {SOURCES.map((o, i) => (
            <label key={o} className="ffm-srcopt"><input type="checkbox" autoFocus={i === 0} checked={picked.includes(o)} onChange={() => flip(o)} />{o}</label>
          ))}
          <button type="button" className="btn sm primary" onClick={() => setOpen(false)}>Done</button>
        </span>
      )}
    </span>
  );
}
