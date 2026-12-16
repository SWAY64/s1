import { ConfirmX } from '../components/ConfirmX';
import { Fragment, isValidElement, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useKeepInside } from '../keepInside';
import { spaceMobile } from '../phone';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, type Contact, type ContactDetail, type RecDetail, type Relationship } from '../api';
import { cleanHtml, toPlainText } from '../notes';
import { toast } from '../toast';
import { forget, isLatest, remember } from '../undo';
import { RichBox } from '../components/RichBox';
import { addOldApplicants, applicantsFrom, mapLegacy, oldApplicants } from '../ffLegacy';
import { badgeName } from '../badges';
import { colSlots, isFhb, propsAsText, taxReturnsText, usableEquity, rentalYield, withoutCol, withoutRow, type Vals, tenureMonths, isStartDate, emailHint, amountOf, hasPeriod } from './factfindVals';
import type { FromFactFind } from '../components/MeetingDialog';
import { TimePick } from '../components/TimePick';
import { USUAL, docsBackBy, shortWhen } from '../meeting';
import { AGE, ageIn, dobOf, dobCalc, bornYear, dobBits, ageOf, yrs, DATE_SHOW, dateOf } from '../dob';

// The Fact Find. Free-text call notes at the top; below, short sections that stay closed until
// needed and open further questions depending on the answers. Saved as you type, encrypted with
// the opportunity: one Fact Find per Lead or Deal, the same one whichever applicant opens it, with
// the primary applicant first. A later loan for the same people starts as a copy of their latest.
// People and companies typed in
// are linked (or created) in S1 when you say so: people in Connections, companies on the Company
// card. Money stays in the Fact Find only. An old Fact Find (one page of notes) is made into these
// answers the first time it's opened; the old page is kept with it.

type Get = (k: string) => string;
type Q =
  | { t: 'chips' | 'multi'; k: string; label: string; options: string[]; when?: (g: Get) => boolean; alone?: string[]; extra?: string[]; fx?: string; chain?: string[]; inChain?: boolean; add?: string }   // extra: shown as a dashed "+ …" add-on until picked; add (multi): only what's picked shows, the rest in a "+ …" list
  // name: its label when that depends on another answer (Net Profit, or NPBT for a company).
  // opens: + buttons beside it that each add another question (when it applies); quiet: added only from such a button.
  | { t: 'money' | 'text' | 'date' | 'number'; k: string; label: string; when?: (g: Get) => boolean; suffix?: string; units?: string[]; pay?: boolean; dollar?: boolean; sum?: boolean; fy?: boolean; tally?: (g: Get) => React.ReactNode; opens?: [string, string, ((g: Get) => boolean)?][]; quiet?: boolean; addable?: string; name?: (g: Get) => string; to?: 'contact'; link?: 'company' | 'person'; wide?: boolean; hint?: string; fx?: string; addr?: boolean; areas?: boolean; lead?: boolean; also?: { k: string; label: string; hint?: string; dollar?: boolean } }   // also: a second answer in the same box, after a line (a property's Loan: lender | balance). lead: its label inside the box, grey, before the white part (Income)
  | { t: 'rows'; k: string; label: string; add: string; qs: Q[]; when?: (g: Get) => boolean; title: (g: Get, i: number) => string; named?: boolean; zero?: boolean; noAdd?: boolean }   // noAdd: the count is set elsewhere (Dependants, in the Applicants grid)
  | { t: 'hh'; k: string; label: string; when?: (g: Get) => boolean }   // which household (shown once there's more than one)
  | { t: 'note'; k: string; label: string; when?: (g: Get) => boolean; big?: boolean; tucked?: boolean; still?: boolean }   // still: doesn't take the cursor when it appears
  | { t: 'pinc'; k: string; label: string; when?: (g: Get) => boolean; kinds?: string[]; noAmt?: boolean; noPer?: boolean; quietAdd?: boolean; add?: string; lead?: boolean }   // lead (Income): what it is sits inside its notes box, grey. noAmt: just what it is and a note (Benefits, Deductions)
  | { t: 'tick'; k: string; label: string; text: string; when?: (g: Get) => boolean }
  | { t: 'whose'; k: string; label: string; when?: (g: Get) => boolean; always?: boolean }   // always: show even for one applicant
  | { t: 'show'; k: string; label: string; show: (g: Get) => string; fx?: string; when?: (g: Get) => boolean };
type Input = Extract<Q, { t: 'money' | 'text' | 'date' | 'number' }>;
// store: where its answers are kept, when that's another section's (Property keeps Assets' keys, from before it had its own line).
type Section = { k: string; title: string; summary: (g: Get, names: string[], slots: number[]) => string; qs: Q[]; each?: boolean; free?: boolean; optional?: boolean; store?: string;
  // inside: shown in that section (Money in the Summary, after the Objective and Property lines), with no
  // section of its own on the page (Copy for EFFI still lists it under its own title, in its usual place).
  inside?: string;
  // next: its own section on the page, straight after that one (Properties after the Summary), wherever it is in the list.
  next?: string };

const yes = ['Yes', 'No'];
const has = (v: string, o: string) => v.split('|').includes(o);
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
// ("De facto" stays as is, the same as in Connections.)
const tco = (t: string) => (t === 'De facto' ? t : tc(t).replace(/-([a-z])/g, (_, c: string) => '-' + c.toUpperCase()));
// + buttons: the + says "add", so the word itself is left off ("Add a dependant" → "+ Dependant").
const plus = (t: string) => '+ ' + tco(t.replace(/^add (an? )?/i, ''));
const join = (...xs: (string | false | undefined)[]) => xs.filter(Boolean).join(' · ');

// PAYG (a wage), then which: full-time, part-time or casual.
const isPAYG = (g: Get) => g('type') === 'PAYG';
// Income that isn't a job (Income's + "Other Income"): what it is, picked in its grey dropdown.
const OTHER_INC = ['Centrelink', 'Child support', 'Other'];   // Other: its name typed in its box (Sam, 12–13 Dec); Dividends off the list (13 Dec)
// Other Income's names: 'Other' says "Other Income" (Sam, 13 Dec).
const oiName = (k: string) => (k === 'Other' ? 'Other Income' : tco(k));
const OTHER_NEW = 'Other income';   // added, what it is not picked yet (its pill says Select)
const isOtherInc = (k: string) => OTHER_INC.includes(k) || k === OTHER_NEW || k === 'Government' || k === 'Dividends';   // older ones: Government (shown as Centrelink), Dividends
// How they earn, then what kind: [stored, shown] (Income's grey and white dropdowns; an additional job uses the first two).
const JOB_KINDS: Record<string, [string, string][]> = {
  PAYG: [['Full-time', 'Full-Time'], ['Part-time', 'Part-Time'], ['Casual', 'Casual'], ['Contract', 'Contract']],
  'Self-employed': [['Sole trader', 'Sole Trader'], ['Company', 'Company'], ['Trust', 'Trust'], ['Company|Trust', 'Company + Trust']],
  'Not working': [['Retired|', 'Retired'], ['Retired|Age Pension', 'Age Pension'], ['Retired|Self-funded', 'Self-Funded'], ['Unemployed|', 'Unemployed']],   // Age Pension and Self-Funded are retired too
};
const isSE = (g: Get) => g('type') === 'Self-employed';
const isCo = (g: Get) => isSE(g) && has(g('structure'), 'Company');   // a company, on its own or with a trust
// Base pay Calc: how they gave it. Turned into a year's base salary (before tax, plus super), which goes into Base.
// Calc: an amount per hour, week, fortnight, month or year, and (one or neither) After Tax or Including Super.
const PAY_PER: [string, string, number][] = [['hour', '/hour', 0], ['wk', '/week', 52], ['fn', '/fortnight', 26], ['mo', '/month', 12], ['yr', '/annum', 1]];   // /annum: a year's package incl. super, or after tax (Sam, 12 Dec)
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
const CALC_ICON = <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="5" y="3" width="14" height="18" rx="2" /><path d="M8 7h8M8 11h.01M12 11h.01M16 11h.01M8 15h.01M12 15h.01M16 15h.01M8 18h.01M12 18h4" /></svg>;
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
// What to ask on the call, depending on how they earn (Sam's own prompts): behind the (i) in the job's box, so showing them
// moves nothing (Sam, 16 Dec).
const jobAsks = (g: Get): string[] => {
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
};
const EMPLOYMENT: Q[] = [
  // One line: pick how they earn and it's set as a label, then the next choices appear beside it (and so on).
  { t: 'chips', k: 'type', label: 'Employment', options: ['PAYG', 'Self-employed', 'Not working'], chain: ['basis', 'structure', 'nw', 'retire'] },
  // Under the first choice, before Occupation: PAYG's basis, Self-Employed's structure, or why not working.
  { t: 'chips', k: 'basis', label: 'Basis', options: ['Full-time', 'Part-time', 'Casual', 'Contract'], inChain: true, when: isPAYG },
  // A company and a trust can go together; a sole trader is on their own. Each gets its own name.
  { t: 'multi', k: 'structure', label: 'Structure', options: ['Sole trader', 'Company', 'Trust'], alone: ['Sole trader'], extra: ['Trust'], inChain: true, when: (g) => g('type') === 'Self-employed' },
  { t: 'chips', k: 'nw', label: 'Situation', options: ['Retired', 'Unemployed'], inChain: true, when: (g) => g('type') === 'Not working' },
  { t: 'chips', k: 'retire', label: 'Retirement income', options: ['Age Pension', 'Self-funded'], inChain: true, when: (g) => g('type') === 'Not working' && g('nw') === 'Retired' },
  // A company's name (Sam, 16 Dec), with ABN Lookup beside it searching companies; linked to S1 like an employer. (coname: as before 3 Dec, so older answers show again.)
  { t: 'text', k: 'coname', label: 'Company Name', link: 'company', when: isCo },
  { t: 'text', k: 'job', label: 'Occupation', opens: [['employer', 'Employer', isPAYG]], when: (g) => !!g('type') && g('type') !== 'Not working' },
  // Employer only when asked for (the "+ Employer" button beside Occupation).
  { t: 'text', k: 'employer', label: 'Employer', link: 'company', addable: 'Add employer', quiet: true, when: isPAYG },
  // Base pay is always a year + super. Calc (beside it) works it out from an hourly rate, a package incl. super, or take-home pay.
  { t: 'money', k: 'base', label: 'Base', pay: true, when: isPAYG },
  // On top of base pay, and taken out of it: one line each, added as needed.
  { t: 'pinc', k: 'ben', label: 'Benefits', add: 'Add benefits', kinds: ['Bonus', 'Commission', 'Overtime', 'Allowances', 'Shift penalties'], noAmt: true, when: isPAYG },
  { t: 'pinc', k: 'ded', label: 'Deductions', add: 'Add deductions', kinds: ['Salary sacrifice', 'Novated lease', 'Extra super'], noAmt: true, when: isPAYG },
  // Time in Role last before the extras and Notes (Sam, 12 Dec).
  { t: 'text', k: 'years', label: 'Tenure', hint: '2yrs or start date', opens: [['itenure', 'Industry Tenure']], when: isPAYG },
  // Industry tenure only when asked for (the button beside Time in Role), as lenders sometimes want it.
  { t: 'text', k: 'itenure', label: 'Industry Tenure', hint: 'e.g. 8 years', addable: 'Add tenure', quiet: true, when: isPAYG },
  // (Trust names aren't asked: Sam, 3 Dec 2026.) GST Rego, Y or N, is typed at the end of Trading's box (Sam, 16 Dec).
  { t: 'text', k: 'trading', label: 'Trading', hint: '3yrs', when: (g) => g('type') === 'Self-employed' },
  // Net profit (a company's is NPBT): its box has the year, typed (starts "FY"), then the figure; "+ Previous Year" adds the year before.
  { t: 'money', k: 'taxable', label: 'Net profit', name: (g) => (isCo(g) ? 'NPBT' : 'Net profit'), fy: true, opens: [['taxable2', 'Previous year']], when: isSE },
  { t: 'money', k: 'taxable2', label: 'Previous year', name: () => 'Prev. year', fy: true, addable: 'Add previous year', quiet: true, when: isSE },
  { t: 'note', k: 'note', label: 'Notes', tucked: true, when: (g) => !!g('type') },   // last in each job (Sam, 12 Dec)
  // Anything beyond their job, for this applicant: added one at a time. (Rent goes with the property in Property.)
      { t: 'rows', k: 'src', label: 'Other income', add: 'Add income source', zero: true, title: (g, i) => (g(`src.${i}.kind`) === 'Other' && g(`src.${i}.kindx`)) || g(`src.${i}.kind`) || `Income Source ${i + 1}`, qs: [
        { t: 'chips', k: 'kind', label: 'Type', options: ['Second job', ...OTHER_INC, 'Government', 'Trust distribution'] },   // government, trust distribution: older ones only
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
// What + Asset offers (Sam, 13 Dec: Managed funds in; Vehicles and Boat / caravan out, an older one keeps its name).
const ASSETS = ['Savings', 'Shares', 'Crypto', 'Super', 'FHSS', 'Managed funds', 'Gift', 'Inheritance', 'Other'];   // FHSS: First Home Super Saver
// The old shared list's keys for its values (asset.a<N>, by the list as it was then).
const OLD_ASSETS = ['Shares', 'Crypto', 'Super', 'Vehicles', 'Boat / caravan', 'Other'];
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
// Short form for the tally: $15k, $1.25M, $10M (trailing zeros after the point dropped, never the 0 in 10).
const dollarsShort = (n: number) => (n >= 999_500 ? `$${(n / 1e6).toFixed(2).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '')}M` : n >= 1e3 ? `$${Math.round(n / 1e3).toLocaleString('en-AU')}k` : `$${Math.round(n)}`);
// A $ box's answer with its $ in front (it's shown in the box, not typed).
// A $ goes in front of a figure only: "Not too sure" stays words.
const withDollar = (t: string) => (/^\s*\d/.test(t) ? '$' + t.trim() : t.trim());
const asTyped = (t: string) => withDollar(commasIn(t));   // a $ box anything can go in: "591.17 /f" → "$591.17 /f"
const isFigure = (t: string) => /^\s*\$?\s*\d/.test(t);
// [kind, first amount's label, second's]. Rent isn't offered any more (Sam, 13 Dec); one already there keeps its labels.
const NO_DEBTS = 'No Debts/Liabilities';   // last in + Debt: a label, kept in debt.<slot>.none until a debt is added (Sam, 16 Dec)
const PM = ['Repayment', 'Maintenance'];   // monthly: "p.m." after the amount
const LENT = ['Car loan', 'Credit card', 'Personal loan', 'Buy now pay later'];   // these start with their Lender (Sam, 16 Dec)
const DEBTS: [string, string, string?][] = [
  ['Car loan', 'Owing', 'Repayment'], ['Credit card', 'Limit', 'Balance'], ['Personal loan', 'Owing', 'Repayment'], ['HECS', 'Balance'],
  ['Tax debt', 'Owing'], ['Buy now pay later', 'Limit'], ['Rent', 'Weekly'], ['Child support', 'Maintenance'], ['School fees', 'Yearly'], ['Private health', 'Monthly'],
];

// The objective is one line in Sam's shorthand ("OO Buy (FHB) + GTR", "INV REFI + CO").
// The follow-up questions read the words in it.
const DEAL_HEADS = ['Deal Summary', 'Call Notes'];   // "Deal Summary" was "Goals & Objectives" (Sam, 14 Dec)
// Headings the box used to start with (their answers have their own places now): taken out of a saved box when nothing's under them.
const OLD_HEADS = ['Objective', 'Timeframe', 'Property'];
const LIVING = 'Current Living Situation';
const BUCKETS = ['Early Stages', 'Pre-Approval', 'Fast-Track'];
const escHtml = (x: string) => x.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
// The box as it starts: each heading, then one bullet (with what's already known, else empty). A Fact Find from
// before the box keeps its answers: they're put under the heading they belong to.
function dealStart(v: Record<string, string>) {
  const f = (k: string) => (v[`deal.${k}`] ?? '').trim();
  const bits = (xs: (string | false)[]) => xs.filter(Boolean) as string[];
  const under: Record<string, string[]> = {
    'Deal Summary': bits([f('lender') && `Current lender: ${f('lender')}`, f('why') && `Why: ${f('why').split('|').join(', ')}`,
      f('co') && `Cash out: ${f('co')}${f('copurpose') ? ` for ${f('copurpose')}` : ''}`,
      f('buying'), f('contract') === 'Yes' && 'COS signed', f('sell') && `Selling ${f('sell')}`]),
  };
  const html: Record<string, string> = { 'Deal Summary': f('note'), 'Call Notes': (v['call.text'] ?? '').trim() };
  const list = (xs: string[]) => `<ul>${xs.map((x) => `<li>${escHtml(x)}</li>`).join('')}</ul>`;
  // Between the parts a real empty line (Sam, 14 Dec), not a gap made by spacing.
  return DEAL_HEADS.map((h) => `<p><b>${escHtml(h)}</b></p>` + (html[h] && plain(html[h]) ? (under[h]?.length ? list(under[h]) : '') + html[h]
    : under[h]?.length ? list(under[h]) : '<ul><li><br></li></ul>')).join('<p><br></p>');
}
const dealHtml = (v: Record<string, string>) => (v['deal.text'] ? withoutOld(v['deal.text']) : dealStart(v));
// A saved box without the old headings (Objective, Timeframe, Property) that have nothing under them; "Goals &
// Objectives" renamed "Deal Summary", and an empty line before each later heading, if it hasn't one (Sam, 14 Dec).
const blankP = (el: Element | null) => !!el && el.tagName === 'P' && !(el.textContent ?? '').trim() && !el.querySelector('img');
function withoutOld(html: string) {
  const body = new DOMParser().parseFromString(html, 'text/html').body;
  let changed = false;   // nothing to fix: the box as saved, untouched (so the editor isn't reset)
  for (const b of Array.from(body.querySelectorAll('p > b'))) if ((b.textContent ?? '').trim() === 'Goals & Objectives') { b.textContent = 'Deal Summary'; changed = true; }
  for (const el of Array.from(body.children)) {
    if (!DEAL_HEADS.includes((el.textContent ?? '').trim())) continue;
    const prev = el.previousElementSibling;
    if (prev && !blankP(prev)) { el.before(Object.assign(document.createElement('p'), { innerHTML: '<br>' })); changed = true; }
  }
  const els = Array.from(body.children);
  els.forEach((el, i) => {
    if (!OLD_HEADS.includes((el.textContent ?? '').trim())) return;
    const next = els[i + 1];
    const emptyList = next && /^(UL|OL)$/.test(next.tagName) && !(next.textContent ?? '').trim() && !next.querySelector('img');
    if (emptyList) { el.remove(); next.remove(); changed = true; }
    else if (!next || [...DEAL_HEADS, ...OLD_HEADS].includes((next.textContent ?? '').trim())) { el.remove(); changed = true; }
  });
  return changed ? body.innerHTML : html;
}
// The box as copied out: a heading with nothing under it (and empty bullets) left out.
function dealFilled(html: string) {
  const body = new DOMParser().parseFromString(html, 'text/html').body;
  for (const li of Array.from(body.querySelectorAll('li'))) if (!(li.textContent ?? '').trim() && !li.querySelector('img')) li.remove();
  for (const l of Array.from(body.querySelectorAll('ul, ol'))) if (!l.children.length) l.remove();
  const els = Array.from(body.children);
  els.forEach((el, i) => {
    if (!DEAL_HEADS.includes((el.textContent ?? '').trim())) return;
    const next = els[i + 1];
    if (!next || DEAL_HEADS.includes((next.textContent ?? '').trim()) || (blankP(next) && (!next.nextElementSibling || DEAL_HEADS.includes((next.nextElementSibling.textContent ?? '').trim())))) el.remove();
  });
  // Empty lines left at the start or end, or two in a row, go.
  for (const el of Array.from(body.children)) if (blankP(el) && (!el.previousElementSibling || !el.nextElementSibling || blankP(el.nextElementSibling))) el.remove();
  return body.innerHTML;
}

// "Daniel: " before what's theirs in a folded Income, Assets or Debts; nothing with one applicant (Sam, 16 Dec).
const whose = (names: string[], j: number) => (names.length > 1 ? `${names[j].split(' ')[0] || `Applicant ${j + 1}`}: ` : '');
const SECTIONS: Section[] = [
  // Summary: the Timeframe chips (the opportunity's bucket), then one box in their words, which starts with a
  // bold heading and an empty bullet for each part (DEAL_HEADS). The Objective is the Fact Find's title, above it all.
  { k: 'deal', title: 'Summary', free: true, summary: (g) => tco(g('when')),
    qs: [{ t: 'chips', k: 'when', label: 'Timeframe', options: BUCKETS },
      // Found one: its exact address. Not yet: the suburbs or postcodes they're looking in. (Looked up either way.)
      { t: 'text', k: 'address', label: 'Property', addr: true, areas: true }] },
  {
    // Each applicant is a column (drawn as a grid: Name, Mobile, Email, Household, Relationship, FHB,
    // Dependants), Applicant 1 always the primary. Each dependant's name and date of birth, then guarantors, underneath.
    k: 'app', title: 'Applicants & Dependants',
    summary: (g, names) => { const kids = Number(g('kids#') || '0');
      const gs = Array.from({ length: Number(g('guar#') || '0') }, (_, i) => g(`guar.${i}.name`).trim()).filter(Boolean);
      return join(names.join(' & '), gs.length > 0 && `guarantor: ${gs.join(', ')}`, kids > 0 && `${kids} dependant${kids === 1 ? '' : 's'}`); },
    qs: [
      // How many is set per household in the grid; here, each one's name, date of birth and (with two households) whose.
      { t: 'rows', k: 'kids', label: 'Dependants', add: 'Add dependant', zero: true, named: true, noAdd: true, title: (g, i) => g(`kids.${i}.name`).trim() || `Dependant ${i + 1}`, qs: [
        { t: 'date', k: 'dob', label: 'DOB' },
        { t: 'hh', k: 'hh', label: 'Household' },
      ] },
      // Guarantors: none until added (+ Guarantor), each linked as a contact. Not applicants, so not columns.
      { t: 'rows', k: 'guar', label: 'Guarantors', add: 'Add guarantor', zero: true, title: (g, i) => g(`guar.${i}.name`).trim() || 'Guarantor', qs: [
        // Drawn as one box (name | mobile | email), with Relationship and a note added from the block's buttons.
        { t: 'text', k: 'name', label: 'Name', link: 'person' },
        { t: 'text', k: 'mobile', label: 'Mobile' },
        { t: 'text', k: 'email', label: 'Email' },
        { t: 'text', k: 'rel', label: 'Relation' },
        { t: 'note', k: 'note', label: 'Notes' },
      ] },
    ],
  },
  {
    k: 'emp', title: 'Income', each: true,
    summary: (g, names, slots) => join(
      names.map((_, j) => { const i = slots[j]; return g(`${i}.type`) && `${whose(names, j)}${join(tco(g(`${i}.type`) === 'PAYG' ? g(`${i}.basis`) || 'PAYG' : g(`${i}.type`) === 'Not working' ? g(`${i}.retire`) || g(`${i}.nw`) || 'Not working' : g(`${i}.type`)), (g(`${i}.base`) || g(`${i}.taxable`)) && money(g(`${i}.base`) || g(`${i}.taxable`)))}`; }).filter(Boolean).join('  ·  '),
      (() => { const n = slots.reduce((a, i) => a + Number(g(`${i}.src#`) || '0'), 0); return n > 0 && `+ ${n} other`; })()),
    qs: EMPLOYMENT,
  },
  {
    // Anything else they own (shares, crypto, super…), each applicant's own like Debts (Sam, 13 Dec): their first name
    // with + Asset, then a block per asset (its kind as the heading, its value; Other's name typed in; selected, its note
    // and bin). Kept as asset.<slot>.own.N.kind / what / a / note; the old shared list goes to the primary on open.
    k: 'asset', title: 'Financial Assets',
    // Each applicant's Bank under their name, always there (Sam, 13 Dec; asset.<slot>.bank; the one shared Bank goes to the primary).
    summary: (g, names, slots) => names.map((_, j) => { const n = Number(g(`${slots[j]}.own#`) || '0');
      const ks = [g(`${slots[j]}.bank`).trim(), ...Array.from({ length: n }, (_, i) => (g(`${slots[j]}.own.${i}.kind`) === 'Other' && g(`${slots[j]}.own.${i}.what`).trim()) || tco(g(`${slots[j]}.own.${i}.kind`)))].filter(Boolean);
      return ks.length ? `${whose(names, j)}${ks.join(', ')}` : ''; }).filter(Boolean).join('  ·  '),
    qs: [{ t: 'note', k: 'note', label: 'Notes', tucked: true }],   // the old shared note, shown only if it has words
  },
  {
    // In the Summary (Sam, 13 Dec): Desired Purchase (its price), Net Position, then Deposit with what they keep worked out beside it; names inside the boxes.
    k: 'snap', title: 'Money', inside: 'deal',
    summary: (g) => join(g('price') && (isFigure(g('price')) ? `buying at ${withDollar(g('price'))}` : `price: ${g('price').trim()}`), g('cash') && (dollarsIn(g('cash')) ? `${dollarsShort(dollarsIn(g('cash')))} net` : `net position: ${g('cash').trim()}`), g('dep') && (isFigure(g('dep')) ? `${withDollar(g('dep'))} deposit` : `deposit: ${g('dep').trim()}`)),
    // All free text, in their own words. (Guarantors are added under Applicants.)
    qs: [
      { t: 'text', k: 'price', label: 'Desired Purchase', lead: true, dollar: true, hint: 'Price' },
      { t: 'text', k: 'cash', label: 'Net Position', lead: true, dollar: true, hint: 'Available Funds', sum: true },
      // Beside the deposit, worked out: what they keep of their net position once it's paid (Retained, green), or what's
      // missing (Shortfall, red).
      { t: 'text', k: 'dep', label: 'Deposit', lead: true, dollar: true, hint: 'Contribution', tally: (g) => {
        const cash = dollarsIn(g('cash')), dep = dollarsIn(g('dep'));
        if (!cash || !dep) return null;
        const left = cash - dep;
        return left >= 0 ? <span className="ffm-tallytag ok">Retained <b>{dollarsShort(left)}</b></span> : <span className="ffm-tallytag short">Shortfall <b>{dollarsShort(-left)}</b></span>;
      } },
    ],
  },
  {
    // Property they own now, one each (+ Property). Kept with Assets' answers (asset.list…), from before it had its own line.
    k: 'prop', store: 'asset', title: 'Properties', next: 'deal',
    summary: (g) => { const n = Number(g('list#') || '0'); return n > 0 ? `${n} propert${n === 1 ? 'y' : 'ies'}` : ''; },
    qs: [
      { t: 'rows', k: 'list', label: 'Properties', add: 'Property', zero: true, title: (_, i) => `Property ${i + 1}`, qs: [
        { t: 'text', k: 'use', label: 'Type', hint: 'e.g. OO, INV' },   // shown in the property's first line, not on its own
        { t: 'text', k: 'address', label: 'Address', wide: true, addr: true },
        // The rest: free text, each in a box with its label, under the property's line (Sam, 12 Dec).
        { t: 'text', k: 'value', label: 'Value', hint: 'estimate', dollar: true },
        // Loan: there when a property is added, between Value and Title; can be taken off and added again from the +.
        { t: 'text', k: 'lender', label: 'Loan', hint: 'Lender', addable: 'Loan', also: { k: 'owing', label: 'Balance', hint: 'Balance', dollar: true } },
        { t: 'text', k: 'title', label: 'Title', hint: 'e.g. 50/50' },
        // Income and Notes: added from the + after Title (Sam, 12 Dec); shown once added or answered.
        { t: 'text', k: 'inc', label: 'Income', hint: 'e.g. $650/wk rent', addable: 'Rental Income' },
        { t: 'note', k: 'note', label: 'Notes', tucked: true },   // the applicants' note box (bullets, bold…), on its own line
      ] },
    ],
  },
  {
    // Each applicant's own debts, like Income (Sam, 13 Dec): their first name with + Debt at the right, then a block per
    // debt (its kind as the heading, its amounts in labelled boxes; selected, its note and bin). Kept per person
    // (debt.<slot>.list.N.kind / a / b / note); the old shared list is moved to the primary when a Fact Find opens.
    k: 'debt', title: 'Debts & Liabilities',
    summary: (g, names, slots) => names.map((_, j) => { const n = Number(g(`${slots[j]}.list#`) || '0');
      const ks = Array.from({ length: n }, (_, i) => tco(g(`${slots[j]}.list.${i}.kind`))).filter(Boolean);
      if (!n && g(`${slots[j]}.none`)) ks.push(NO_DEBTS);
      return ks.length ? `${whose(names, j)}${ks.join(', ')}` : ''; }).filter(Boolean).join('  ·  '),
    qs: [{ t: 'note', k: 'note', label: 'Notes', tucked: true }],   // the old shared note, shown only if it has words
  },
];

// The typed boxes in an applicant's column. Place 1 (the spouse place from before columns) keeps its own keys.
const COL_NAME: Input = { t: 'text', k: 'name', label: 'Name', link: 'person' };
const COL_MOBILE: Input = { t: 'text', k: 'mobile', label: 'Mobile' };
const COL_EMAIL: Input = { t: 'text', k: 'email', label: 'Email' };
// Same family words as Connections (never "Child"): what this applicant is to the primary applicant.
const COL_REL: Q = { t: 'chips', k: 'rel', label: 'Relation', options: ['Mother', 'Father', 'Son', 'Daughter', 'Brother', 'Sister', 'Other family', 'Friend', 'Business partner', 'Other'] };
const colQ = (q: Input, slot: number): [Input, string] => (slot === 1 ? [{ ...q, k: 'p_' + q.k }, 'app'] : [q, `app.more.${slot - 2}`]);
// The questions laid out in a grid need at least this much room per column; less, and each person is a card instead.
const COL_MIN = 145, LABEL_W = 112;

// How wide a box should be for what goes in it (a touch more than needed): amounts and
// years are short, names and employers medium, addresses and the objective the full width.
const SHORT_TEXT = new Set(['p_mobile', 'mobile', 'visa']);
const LONG_TEXT = new Set(['p_email']);
const fit = (f: Input) => f.wide ? 'w-full' : f.units ? 'w-s' : f.t === 'number' ? 'w-xs' : f.t === 'money' || f.t === 'date' || SHORT_TEXT.has(f.k) ? 'w-s' : LONG_TEXT.has(f.k) ? 'w-l' : 'w-m';

type Saved = { html: string; doc: { vals: Vals; legacy?: string } | null; rev: number };
type SaveState = { s: 'loading' | 'idle' | 'saving' | 'saved' | 'error' | 'conflict' };
// When it was saved, in words (Sam, 13 Dec): just the time today, yesterday, a weekday this past week, "last" a weekday the week
// before, then the date. short: for a narrow card (beside the tools there's room for ~10 letters): the time today,
// the day's short name this past week, else the day and month.
const savedWords = (d: Date) => {
  const day = (x: Date) => Math.floor(new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime() / 864e5);
  const n = day(new Date()) - day(d), wd = d.toLocaleDateString('en-AU', { weekday: 'long' }), t = clock(d).replace(':00', '');   // 6pm, 6:12pm
  const when = n === 1 ? 'yesterday' : n < 7 ? wd : n < 14 ? 'last ' + wd : '';
  return { long: n <= 0 ? `Saved ${t}` : when ? `Saved ${when}, ${t}` : `Saved ${ddmmyy(d)}`, short: `Saved ${n <= 0 ? t : n < 7 ? wd.slice(0, 3) : ddmmyy(d).slice(0, 5)}` };
};
// A street address: starts with its number (12, 3/12, 12A, Unit 4, Lot 5…) then the street; else suburbs or postcodes.
const isStreet = (x: string) => /^\s*(?:(?:unit|u|lot|shop|apt|level|suite)\s*)?\d+[a-z]?(?:\s*[\/-]\s*\d+[a-z]?)?(?:[\s,]+\d+[a-z]?)?,?\s+[a-z]/i.test(x);
const ddmmyy = (d: Date) => [d.getDate(), d.getMonth() + 1, d.getFullYear() % 100].map((x) => String(x).padStart(2, '0')).join('.');
const clock = (d: Date) => d.toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit' }).replace(' ', '').toLowerCase();

// Is this spot in a block its bare white space? Not a button, a box (anything with a fill or side borders), words, or a pop-up.
const whiteSpace = (at: Element, block: Element) => {
  if ([...at.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim())) return false;
  for (let el: Element | null = at; el && el !== block; el = el.parentElement) {
    const c = getComputedStyle(el);
    if (el.matches('button, input, select, textarea, label, a, svg, [contenteditable], [role]') || c.backgroundColor !== 'rgba(0, 0, 0, 0)' || parseFloat(c.borderLeftWidth) > 0) return false;
  }
  return true;
};

// The opportunity's Fact Find. Written from the primary applicant's side (they're place 0), so it
// reads the same from every applicant's page.
export function FactFind({ rec, onCols, onMeet }: { onMeet: (m: FromFactFind) => void; rec: string; onCols?: (n: number) => void }) {
  const r = useQuery({ queryKey: ['record', rec], queryFn: () => api<RecDetail>(`/api/pipeline/${rec}`), retry: false });
  if (r.error) return <div className="pf-card pf-soon"><p className="pf-empty">Couldn’t load this opportunity’s Fact Find.</p></div>;
  if (!r.data) return null;
  return <FactFindDoc key={r.data.contact_id} id={r.data.contact_id} recId={rec} onCols={onCols} onMeet={onMeet} />;
}

function FactFindDoc({ id, recId, onCols, onMeet }: { onMeet: (m: FromFactFind) => void; id: string; recId: string; onCols?: (n: number) => void }) {
  const qc = useQueryClient();
  const contact = useQuery({ queryKey: ['contact', id], queryFn: () => api<ContactDetail>(`/api/contacts/${id}`) });
  const everyone = useQuery({ queryKey: ['contacts', null], queryFn: () => api<Contact[]>('/api/contacts'), staleTime: 60_000 });
  const rels = useQuery({ queryKey: ['rels', id], queryFn: () => api<Relationship[]>(`/api/contacts/${id}/relationships`) });
  // The opportunity: Objective is its purpose, Timeframe its bucket (both saved there too).
  const rec = useQuery({ queryKey: ['record', recId], queryFn: () => api<RecDetail>(`/api/pipeline/${recId}`), retry: false });
  const [v, setV] = useState<Vals>({});
  const [open, setOpen] = useState<Set<string>>(new Set(['deal']));
  // Sections that only matter for some people (property, other income, debts) show once added.
  const [added, setAdded] = useState<Set<string>>(new Set());
  // How wide the card is: People and Income go side by side when there's room for everyone (see ffm-side).
  const [cardW, setCardW] = useState(0);
  const cardRO = useRef<ResizeObserver | null>(null);
  const cardRef = (el: HTMLDivElement | null) => {
    cardRO.current?.disconnect(); cardRO.current = null;
    if (!el) return;
    cardRO.current = new ResizeObserver(([e]) => setCardW(e.contentRect.width));
    cardRO.current.observe(el);
    setCardW(el.clientWidth);   // straight away, so the grid doesn't start as cards for a moment
  };

  // ---- Saving. The answers (and which extra sections are added) go to S1 as you type, encrypted
  // with the opportunity. Leaving the page or the tab sends anything not yet saved. Each save is numbered,
  // so a second device saving from an older copy is told rather than overwriting.
  const url = `/api/pipeline/${recId}/fact-find`;
  // saved: when someone last changed it ('#saved' in the answers; Sam, 13 Dec). auto: the next save is the page's own
  // filling-in on opening (names and links), which doesn't count.
  const st = useRef({ rev: 0, loaded: false, saving: false, dirty: false, quiet: false, conflict: false, legacy: '', saved: '', auto: false, timer: 0 as ReturnType<typeof setTimeout> | 0 });
  const [saveState, setSaveState] = useState<SaveState>({ s: 'loading' });
  // When it was last changed and saved (shown at the top). Not the page's own filling-in on opening.
  const [lastAt, setLastAt] = useState<Date | undefined>(undefined);
  const now = useRef({ v, added });
  now.current = { v, added };
  const wasFilled = useRef<boolean | null>(null);
  const payload = () => ({
    ff: 2 as const,
    vals: Object.fromEntries(Object.entries({ ...now.current.v, '#added': [...now.current.added].join('|'), '#saved': st.current.saved }).filter(([, x]) => x !== '')),
    ...(st.current.legacy ? { legacy: st.current.legacy } : {}),
  });
  const save = async (force = false) => {
    const x = st.current;
    if (!x.loaded || x.saving) return;
    x.saving = true; x.dirty = false;
    const auto = x.auto, was = x.saved; x.auto = false;
    if (!auto) x.saved = new Date().toISOString();
    setSaveState({ s: 'saving' });
    try {
      const r = await api<{ rev: number; filled: boolean }>(url, { method: 'PUT', json: { doc: payload(), ...(force ? {} : { rev: x.rev }) } });
      x.rev = r.rev; x.conflict = false;
      setSaveState({ s: 'saved' });
      if (x.saved) setLastAt(new Date(x.saved));
      qc.invalidateQueries({ queryKey: ['contact', id] });
      qc.invalidateQueries({ queryKey: ['record', recId] });
      // The Fact Find button shows whether there's anything in it: fetched again only when that changes.
      if (r.filled !== wasFilled.current) { wasFilled.current = r.filled; qc.invalidateQueries({ queryKey: ['pipeline'] }); }
    } catch (e) {
      x.auto = auto && !x.dirty; x.dirty = true; x.saving = false; x.saved = was;   // an edit made meanwhile still counts
      if (e instanceof ApiError && e.status === 409) { x.conflict = true; setSaveState({ s: 'conflict' }); return; }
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
    const { ['#added']: extra = '', ['#saved']: saved = '', ...kept } = vals;
    // None yet (never changed, or not since '#saved' was kept): no line until the next change.
    x.saved = saved;
    setLastAt(x.saved ? new Date(x.saved) : undefined);
    // Dependants used to be a section of their own (added with + Dependants); they're part of Applicants now.
    const had = extra.split('|').filter(Boolean), rest: Vals = {};
    for (const [k, val] of Object.entries(kept)) {
      if (!k.startsWith('deps.')) rest[k] = val;
      else if (had.includes('deps')) { rest['app.' + k.slice(5)] = val; made = true; }
    }
    if (had.includes('deps')) { if (!rest['app.kids#']) rest['app.kids#'] = '1'; made = true; }
    // Where they're looking used to be its own question (Suburbs); it's the Summary's Property box now, with the address.
    if (!rest['deal.address']?.trim() && rest['deal.suburbs']?.trim()) rest['deal.address'] = rest['deal.suburbs'].trim();
    // A property's type starts as OO, written in (Sam, 12 Dec); ones saved before that get it too. Empty answers aren't
    // saved, so one left empty is OO again the next time the Fact Find opens.
    for (let i = 0; i < Number(rest['asset.list#'] ?? '0'); i++) if (rest[`asset.list.${i}.use`] === undefined) { rest[`asset.list.${i}.use`] = 'OO'; made = true; }
    // Debts were one list for everyone (debt.kinds, its amounts in debt.d<N>a/b by DEBTS' order); they're each
    // applicant's now (Sam, 13 Dec): the old ones go to the primary's.
    if (rest['debt.kinds'] !== undefined) {
      const ks = rest['debt.kinds'].split('|').filter((k) => k && k !== 'None');
      ks.forEach((k, j) => { const i = DEBTS.findIndex((d) => d[0] === k);
        rest[`debt.0.list.${j}.kind`] = k;
        for (const ab of ['a', 'b']) { const x = rest[`debt.d${i}${ab}`]; if (x) rest[`debt.0.list.${j}.${ab}`] = x; } });
      if (ks.length) rest['debt.0.list#'] = String(ks.length);
      for (const k of Object.keys(rest)) if (k === 'debt.kinds' || /^debt\.d\d+[ab]$/.test(k)) delete rest[k];
      made = true;
    }
    // Assets were one list for everyone too (asset.kinds, values in asset.a<N>, Other's name in asset.what): the primary's now.
    if (rest['asset.kinds'] !== undefined) {
      const ks = rest['asset.kinds'].split('|').filter((k) => k && k !== 'None');
      ks.forEach((k, j) => { const i = OLD_ASSETS.indexOf(k);
        rest[`asset.0.own.${j}.kind`] = k;
        if (rest[`asset.a${i}`]) rest[`asset.0.own.${j}.a`] = rest[`asset.a${i}`];
        if (k === 'Other' && rest['asset.what']) rest[`asset.0.own.${j}.what`] = rest['asset.what']; });
      if (ks.length) rest['asset.0.own#'] = String(ks.length);
      for (const k of Object.keys(rest)) if (k === 'asset.kinds' || k === 'asset.what' || /^asset\.a\d+$/.test(k)) delete rest[k];
      made = true;
    }
    for (const old of ['snap.bank', 'asset.bank']) if (rest[old] !== undefined) {   // both answered: both kept
      const was = (rest['asset.0.bank'] ?? '').trim(), add = rest[old].trim();
      rest['asset.0.bank'] = !was ? add : !add || was.toLowerCase().includes(add.toLowerCase()) ? was : `${was}, ${add}`;
      delete rest[old]; made = true;
    }
    // Non-citizens used to be asked in Money (Sam, 12 Dec: it's each person's Citizenship now, from their +). An answer
    // other than "No" moves to the primary's Citizenship (for the broker to move on), unless someone has one already.
    const nc = (rest['snap.cit'] ?? '').trim();
    if (nc && !/^(no|nil|none|n\/a)\.?$/i.test(nc) && !Object.keys(rest).some((k) => /^app\.cit\.\d+$/.test(k) && rest[k].trim())) {
      rest['app.cit.0'] = nc; rest['app.citopen.0'] = '1'; delete rest['snap.cit']; made = true;
    }
    // Two answers from the old Profile with no box now (Sam, Dec 2026): DL & passport, and where the deposit's coming from
    // (+ Source). Written into the notes so nothing typed is lost: the Summary box when there is one, else the Call Notes
    // (which the Summary box starts from).
    const lost = [rest['snap.ids']?.trim() && `DL & passport: ${rest['snap.ids'].trim()}`,
      rest['snap.dep#src']?.trim() && `Deposit from: ${rest['snap.dep#src'].split('|').filter(Boolean).join(', ')}`].filter(Boolean) as string[];
    if (lost.length || rest['snap.ids'] !== undefined || rest['snap.dep#src'] !== undefined) {
      const add = lost.map((l) => `<p>${escHtml(l)}</p>`).join('');
      if (add) { const to = rest['deal.text'] ? 'deal.text' : 'call.text'; rest[to] = (rest[to] ?? '') + add; }
      delete rest['snap.ids']; delete rest['snap.dep#src']; made = true;
    }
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
    // Property became part of Assets (Dec 2026): its answers move across (a Property section that had been
    // added with nothing in it was one empty property).
    if (Object.keys(rest).some((k) => k.startsWith('prop.')) || had.includes('prop')) {
      for (const [k, val] of Object.entries(rest)) if (k.startsWith('prop.')) { rest['asset.' + k.slice(5)] = val; delete rest[k]; }
      if (had.includes('prop') && !rest['asset.list#']) rest['asset.list#'] = '1';
      made = true;
    }
    // A property's details are free text now (Sam, 12 Dec): older answers written out once.
    const firstAt = (n: number) => ((n === 0 ? contact.data?.first_name : n === 1 ? rest['app.p_name'] : rest[`app.more.${n - 2}.name`]) ?? '').trim().split(/\s+/)[0] || 'Applicant';
    if (!rest['#proptext'] && rest['asset.list#']) {
      const pt = propsAsText(rest, firstAt);
      for (const k of Object.keys(rest)) if (!(k in pt)) delete rest[k];
      Object.assign(rest, pt);
      made = true;
    }
    // The self-employed's Tax Return pill is gone (Sam, 16 Dec): the ones ticked are written into the notes.
    const trs = Object.keys(rest).filter((k) => k.endsWith('#tr'));
    if (trs.length) {
      const add = taxReturnsText(rest, firstAt).map((l) => `<p>${escHtml(l)}</p>`).join('');
      if (add) { const to = rest['deal.text'] ? 'deal.text' : 'call.text'; rest[to] = (rest[to] ?? '') + add; }
      for (const k of trs) delete rest[k];
      made = true;
    }
    // Applicants became columns (Dec 2026): Status, "Spouse applying?" and the spouse's name became each applicant's
    // Relationship ("Married to Faith"). A spouse said to be applying but not named yet gets an empty column; one
    // named but not applying stays out of the columns (their name is kept).
    if (!Object.keys(rest).some((k) => k.startsWith('app.rs.')) && (rest['app.status'] || rest['app.p_name'])) {
      const st = rest['app.status'] ?? '', pair = st === 'Married' || st === 'De facto';
      if (pair && rest['app.joint'] !== 'No' && (rest['app.joint'] === 'Yes' || rest['app.p_name']?.trim())) {
        Object.assign(rest, { 'app.rs.0': `${st}:1`, 'app.rs.1': `${st}:0` });
        if (!rest['app.p_name']?.trim()) rest['app.p#on'] = '1';
      } else if (pair) rest['app.rs.0'] = `${st}:out`;
      else if (st) rest['app.rs.0'] = st;
      if (rest['app.joint'] === 'No' && rest['app.p_name']?.trim()) rest['app.p#off'] = '1';
      made = true;
    }
    if ('app.status' in rest || 'app.joint' in rest) { delete rest['app.status']; delete rest['app.joint']; made = true; }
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
    // Anyone this Fact Find put on the opportunity who has since come off it (in Connections or on the opportunity
    // card) comes out of it too. Their Connections words (Daughter, Married…) are left as they are.
    if (rec.data) {
      const on = new Set([rec.data.contact_id, ...(rec.data.co ?? []).map((p) => p.id)]), guars = new Set((rec.data.guar ?? []).map((p) => p.id));
      const swap = (n: Vals) => { for (const k of Object.keys(rest)) delete rest[k]; Object.assign(rest, n); made = true; };
      for (const slot of colSlots(rest).filter((n) => n > 0).reverse()) {
        const k = slot === 1 ? 'app.p_name' : `app.more.${slot - 2}.name`;
        if (rest[k + '#co'] === recId && rest[k + '#id'] && !on.has(rest[k + '#id'])) swap(withoutCol(rest, slot));
      }
      for (let i = Number(rest['app.guar#'] ?? '0') - 1; i >= 0; i--) {
        const k = `app.guar.${i}.name`;
        if (rest[k + '#gu'] === recId && rest[k + '#id'] && !guars.has(rest[k + '#id'])) swap(withoutRow(rest, 'app.guar', i));
      }
      // And the other way: a guarantor added on the opportunity card joins the Fact Find's guarantors, already linked.
      for (const p of rec.data.guar ?? []) {
        const n = Number(rest['app.guar#'] ?? '0');
        if (Array.from({ length: n }, (_, i) => `app.guar.${i}.name`).some((k) => rest[k + '#id'] === p.id)) continue;
        Object.assign(rest, { [`app.guar.${n}.name`]: p.name, [`app.guar.${n}.name#ok`]: p.name, [`app.guar.${n}.name#id`]: p.id, [`app.guar.${n}.name#gu`]: recId, 'app.guar#': String(n + 1) });
        made = true;
      }
    }
    x.quiet = true;
    setAdded(new Set(had.filter((k) => k !== 'deps' && k !== 'prop' && k !== 'asset')));
    setV(rest);
    if (first) setTimeout(() => void syncPartners({}, rest), 0);   // older ones: Connections catches up with Relationship
    x.rev = n.rev; x.loaded = true; x.dirty = false; x.conflict = false;
    setSaveState({ s: n.rev ? 'saved' : 'idle' });
    if (made) { x.dirty = true; x.auto = true; clearTimeout(x.timer as number); x.timer = setTimeout(() => void save(), 300); }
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
    x.dirty = true; x.auto = false;   // someone's change: this save is stamped, even straight after the opening one
    clearTimeout(x.timer as number);
    if (saveState.s !== 'conflict') x.timer = setTimeout(() => void save(), 900);
  }, [v, added]); // eslint-disable-line react-hooks/exhaustive-deps
  // Leaving: anything not yet saved is sent. Tab hidden or another page: a normal save, whose reply is read, so this page
  // always knows the newest save number (and never mistakes its own save for another device's). One save at a time: a save
  // already on its way sends the rest straight after. Tab or window closing: one last send that outlives the page.
  // Coming back: another device's save is shown.
  useEffect(() => {
    const x = st.current;
    const now = () => { if (!x.dirty || !x.loaded || x.conflict) return; clearTimeout(x.timer as number); void save(); };
    const closing = () => {
      if (!x.dirty || !x.loaded || x.saving || x.conflict) return;
      const body = JSON.stringify({ doc: payload(), rev: x.rev });
      x.dirty = false; clearTimeout(x.timer as number);
      void fetch(url, { method: 'PUT', keepalive: body.length < 60_000, credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body }).catch(() => {});
    };
    const focus = () => { if (x.loaded && !x.dirty && !x.saving) api<Saved>(url).then((n) => { if (!x.dirty && !x.saving && n.rev !== x.rev) show(n, false); }).catch(() => {}); };
    const hidden = () => { if (document.visibilityState === 'hidden') now(); };
    addEventListener('pagehide', closing); addEventListener('focus', focus); document.addEventListener('visibilitychange', hidden);
    return () => { now(); removeEventListener('pagehide', closing); removeEventListener('focus', focus); document.removeEventListener('visibilitychange', hidden); };
  }, [url]); // eslint-disable-line react-hooks/exhaustive-deps
  const theirs = () => { setSaveState({ s: 'loading' }); api<Saved>(url).then((n) => show(n, false)).catch(() => setSaveState({ s: 'error' })); };

  // ---- Objective and Timeframe are the opportunity's purpose and bucket: filled from it, and saved to it.
  const r = rec.data;
  useEffect(() => {
    if (!r || !st.current.loaded) return;
    setV((o) => (o['deal.obj'] || o['deal.when'] ? o : { ...o, 'deal.obj': r.purpose ?? '', 'deal.when': r.bucket ?? '' }));
  }, [r?.id, saveState.s === 'loading']); // eslint-disable-line react-hooks/exhaustive-deps
  const recTimer = useRef<Record<string, ReturnType<typeof setTimeout>>>({});   // one each (Objective and Timeframe can change together)
  const toRecord = (k: string, val: string) => {
    if (!r || (k !== 'deal.obj' && k !== 'deal.when')) return;
    clearTimeout(recTimer.current[k]);
    recTimer.current[k] = setTimeout(() => {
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
  // Ctrl+Z (⌘Z) outside a box: answers changed here join S1's one undo list (undo.ts), one entry per box per run of
  // changes (backspacing an address is one), newest first, so it never skips past them to something older (Sam,
  // 12 Dec: it brought back an applicant removed earlier). In a box, the browser undoes the typing itself. A linked
  // person's name isn't listed (renaming unlinks them; Undo on that toast puts the link back).
  const setRef = useRef<(k: string, val: string) => void>(() => {});
  const undoRun = useRef<{ k: string; id: number } | null>(null);
  const undoIds = useRef<number[]>([]);
  useEffect(() => () => { undoIds.current.forEach(forget); }, []);
  const set = (k: string, val: string) => {
    const run = undoRun.current;
    if (run?.id === -1) undoRun.current = null;   // this change is an undo itself: not listed
    else if (!(run?.k === k && isLatest(run.id)) && !v[k + '#ok'] && (v[k] ?? '') !== val) {
      const was = v[k] ?? '';
      const uid = remember('your last change', () => { undoRun.current = { k, id: -1 }; setRef.current(k, was); });
      undoRun.current = { k, id: uid }; undoIds.current.push(uid);
    }
    toRecord(k, val);
    // Renaming someone already linked: the link comes off (the tick clears too).
    const was = v[k + '#ok'];
    if (was && val.trim() !== was) { unlink(k, was); setV((o) => ({ ...o, [k]: val, [k + '#ok']: '', [k + '#id']: '', [k + '#rel']: '', [k + '#prev']: '', [k + '#co']: '', [k + '#gu']: '' })); return; }
    setV((o) => ({ ...o, [k]: val }));
    // Relation changed for someone already linked: their Connections link changes with it (and a son or
    // daughter is linked to the primary's partner too, see partnerLinks).
    const rm = k.match(/^app\.(more|guar)\.(\d+)\.rel$/);
    if (rm) {
      const nk = `app.${rm[1]}.${rm[2]}.name`, pid = v[nk + '#id'], old = v[nk + '#rel'], after = { ...v, [k]: val };
      if (!pid || !v[nk + '#ok']) return;
      const word = relLabel(nk, after);
      (async () => {
        if (old) await api(`/api/contacts/${id}/relationships/${old}`, { method: 'DELETE' }).catch(() => {});
        const r = word ? await api<{ id: string }>(`/api/contacts/${id}/relationships`, { method: 'POST', json: { toId: pid, label: word } }).catch(() => null) : null;
        setV((o) => ({ ...o, [nk + '#rel']: r?.id ?? '' }));
        await syncPartners(v, after);
        refresh(pid);
      })();
    }
  };
  setRef.current = set;
  const c = contact.data;
  const name = c ? `${c.first_name} ${c.last_name}`.trim() : '';
  // Everyone applying, each a column with a fixed place: 0 is the primary (this opportunity's contact), 1 the spouse
  // place from before columns, 2 onwards anyone added. Their answers (income, relationship, household) are kept by
  // place, so they stay with them as people are added or named.
  const pOn = (!!v['app.p_name']?.trim() || v['app.p#on'] === '1') && v['app.p#off'] !== '1';
  const cols = [
    { name, slot: 0 },
    ...(pOn ? [{ name: (v['app.p_name'] ?? '').trim(), slot: 1 }] : []),
    ...Array.from({ length: Number(v['app.more#'] ?? '0') }, (_, i) => ({ name: (v[`app.more.${i}.name`] ?? '').trim(), slot: 2 + i })),
  ];
  // The page around it widens the Fact Find when there are 3 or more applicants; it's told how many there are.
  useEffect(() => { onCols?.(cols.length); }, [cols.length]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => onCols?.(0), []); // eslint-disable-line react-hooks/exhaustive-deps
  // Income starts as PAYG, Full-Time for each applicant with nothing in Income yet (Sam, 12 Dec): the usual answer,
  // changed in one click. Only once the saved answers are in, so it never covers what was there.
  const slotKey = cols.map((x) => x.slot).join(',');
  useEffect(() => {
    if (!st.current.loaded) return;
    const bare = cols.filter((x) => !Object.keys(v).some((k) => k.startsWith(`emp.${x.slot}.`)));
    if (bare.length) setV((o) => { const n = { ...o }; for (const x of bare) { n[`emp.${x.slot}.type`] = 'PAYG'; n[`emp.${x.slot}.basis`] = 'Full-time'; } return n; });
  }, [slotKey, saveState.s]); // eslint-disable-line react-hooks/exhaustive-deps
  const colName = (slot: number) => { const k = cols.findIndex((x) => x.slot === slot); return cols[k]?.name || `Applicant ${k + 1}`; };
  // First name only ("Married to Chris", Income's headings; Sam 12 Dec), the full name when two share a first name.
  const firstOf = (x: { slot: number; name: string }) => { const f = x.name.trim().split(/\s+/)[0];
    return !f ? colName(x.slot) : cols.filter((y) => y.name.trim().split(/\s+/)[0] === f).length > 1 ? x.name.trim() : f; };
  // One applicant: their name isn't repeated in Income, Assets and Debts, and those sections' + buttons sit on the
  // section's bar, like Property and Person (Sam, 16 Dec).
  const solo = cols.length === 1;
  const applicants = cols.filter((a) => a.name);
  const names = applicants.map((a) => a.name);
  const slots = applicants.map((a) => a.slot);
  // Household and relationship, by place. A relationship is "Married:1" (to the applicant in place 1),
  // "Married:out" (to someone who isn't applying), "Single" or "Separated"; De facto the same as Married.
  const hhOf = (slot: number) => v[`app.hh.${slot}`] || '1';
  const households = [...new Set(cols.map((x) => hhOf(x.slot)))].sort((a, b) => Number(a) - Number(b));
  const rsOf = (slot: number) => v[`app.rs.${slot}`] ?? '';
  const rsText = (slot: number) => { const r = rsOf(slot), m = r.match(/^(Married|De facto):(\w+)$/); return !m ? r : m[2] === 'out' ? `${m[1]} to non-applicant` : `${m[1]} to ${colName(Number(m[2]))}`; };
  const people = everyone.data ?? [];
  const companies = useMemo(() => new Set(people.map((p) => p.business?.trim().toLowerCase()).filter(Boolean) as string[]), [people]);
  const findPerson = (n: string) => people.find((p) => `${p.first_name} ${p.last_name}`.trim().toLowerCase() === n.trim().toLowerCase());
  // A linked applicant's mobile and email are their contact's, shown from (and saved to) the contact record.
  // Place 0 is the primary (this contact); anyone else is linked once their name has its tick.
  const linkedId = (slot: number) => { if (slot === 0) return id; const k = nameKeyOf(slot); return v[k + '#id'] && v[k + '#ok'] && v[k + '#ok'] === (v[k] ?? '').trim() ? v[k + '#id'] : ''; };
  const personOf = (slot: number): { mobile: string | null; email: string | null; first_name: string; last_name: string } | null => {
    const pid = linkedId(slot);
    if (!pid) return null;
    if (slot === 0) return c ? { mobile: c.mobile, email: c.email, first_name: c.first_name, last_name: c.last_name } : null;
    return people.find((x) => x.id === pid) ?? null;
  };
  // A linked applicant's first and last name, as on their contact (or split from the name here until it loads).
  const namesOf = (slot: number) => {
    const p = personOf(slot);
    if (p) return { first: p.first_name, last: p.last_name };
    const [first, ...last] = (slot === 0 ? name : (v[nameKeyOf(slot)] ?? '')).trim().split(' ');
    return { first: first ?? '', last: last.join(' ') };
  };
  // Correct a linked applicant's name: their contact is renamed everywhere (contact page, opportunities, Pipeline),
  // with Undo. It's the same person; to put someone else in the column, remove it and add them.
  const renameContact = async (slot: number, pid: string, to: { first: string; last: string }) => {
    const was = namesOf(slot), first = to.first.trim(), last = to.last.trim();
    if (!first) { toast('A first name is needed.'); return; }
    if (first === was.first && last === was.last) return;
    const apply = async (n: { first: string; last: string }) => {
      await api(`/api/contacts/${pid}`, { method: 'PATCH', json: { firstName: n.first, lastName: n.last } });
      const full = `${n.first} ${n.last}`.trim();
      if (slot > 0) { const k = nameKeyOf(slot); setV((o) => ({ ...o, [k]: full, [k + '#ok']: full })); }
      for (const q of [['contacts'], ['contact', pid], ['rels', id], ['search'], ['pipeline'], ['record', recId]]) qc.invalidateQueries({ queryKey: q });
    };
    try { await apply({ first, last }); } catch { toast('Couldn’t rename them. Try again.'); return; }
    toast(`Renamed to ${`${first} ${last}`.trim()}`, () => void apply(was).catch(() => {}));
  };
  // Save to a contact record. Replacing something already there can be undone.
  const saveContact = async (pid: string, fields: { mobile?: string; email?: string }, who: string, was?: { mobile?: string | null; email?: string | null }) => {
    const body = Object.fromEntries(Object.entries(fields).map(([k, x]) => [k, x || null]));
    try { await api(`/api/contacts/${pid}`, { method: 'PATCH', json: body }); }
    catch { toast(fields.email !== undefined ? 'That doesn’t look like an email address.' : 'Couldn’t save that to their contact.'); return; }
    for (const q of [['contacts'], ['contact', pid], ['rels', id], ['search']]) qc.invalidateQueries({ queryKey: q });
    const replaced = was && Object.values(was).some((x) => x);
    toast(`Saved to ${who.split(' ')[0]}’s contact`, replaced ? async () => { await api(`/api/contacts/${pid}`, { method: 'PATCH', json: was }).catch(() => {}); for (const q of [['contacts'], ['contact', pid]]) qc.invalidateQueries({ queryKey: q }); } : undefined);
  };

  // Take out one dependant or property: the ones after it move up. Undo puts it all back.
  const dropRow = (key: string, i: number, n: number, title: string) => {
    const before = v;
    // A guarantor taken out comes off the opportunity too (Undo puts them back on).
    const gk = `${key}.${i}.name`, gRec = key === 'app.guar' ? v[gk + '#gu'] : '', gId = v[gk + '#id'];
    if (gRec && gId) void guarOn(gRec, gId, false);
    setV((o) => ({ ...withoutRow(o, key, i), [`${key}#`]: String(n - 1) }));
    toast(`${title} removed`, () => { setV(before); if (gRec && gId) void guarOn(gRec, gId, true); });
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
  const [nudge, setNudge] = useState('');   // the drawer just opened with nothing in it: its + shakes once (Sam, 16 Dec)
  const flip = (k: string) => setOpen((s) => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n; });

  // What would happen in S1 for a field that links somewhere.
  // People and companies are only added or linked when you say so (no contact is made just by
  // typing a name). Beside the box: "Link" when they're already in S1, "+ Create" when they're not,
  // then a tick once done. Changing the name afterwards undoes the tick.
  const roleFor = (key: string, vals: Vals = v) => {
    // Their part in the loan (Co-applicant, or how they're related: Parent…). Spouse / De facto is a link of its
    // own, kept in step with Relationship (see syncPartners).
    const m = key.match(/^app\.more\.(\d+)\.name$/);
    if (m) return vals[`app.more.${m[1]}.rel`] || 'Co-applicant';
    const gm = key.match(/^app\.guar\.(\d+)\.name$/);
    if (gm) return vals[`app.guar.${gm[1]}.rel`] || 'Guarantor';   // how they're related, when picked (Father…)
    return 'Co-applicant';
  };
  // Link (or create) them: picked from the search list or with the button beside the box.
  // Someone already in S1: their mobile and email fill in too (only boxes still empty).
  const contactKeys = (key: string) => key === 'app.p_name' ? ['app.p_mobile', 'app.p_email'] : /^app\.(more|guar)\.\d+\.name$/.test(key) ? [key.replace(/name$/, 'mobile'), key.replace(/name$/, 'email')] : null;
  // Where an applicant's name is typed (0 is this contact): 1 the spouse, 2 onwards anyone added.
  const nameKeyOf = (slot: number) => (slot === 1 ? 'app.p_name' : `app.more.${slot - 2}.name`);
  const slotOf = (key: string) => Number(key.match(/^emp\.(\d+)\./)?.[1] ?? 0);
  // The Connections link the Fact Find makes for them: only a real word (Daughter, Friend, Business partner…).
  // Being on the loan isn't a link: that shows from the opportunity. Blank, "Other" or the spouse place: no link
  // (a spouse's Married / De facto link comes from Relationship, see syncPartners).
  const relLabel = (key: string, vals: Vals = v) => { const l = roleFor(key, vals); return ['Co-applicant', 'Other', 'Guarantor'].includes(l) || key === 'app.p_name' ? '' : l; };
  // A guarantor goes on the opportunity (like a co-applicant); into Connections only with a Relation picked (Father…).
  const isGuar = (key: string) => /^app\.guar\.\d+\.name$/.test(key);
  const guarOn = (rec: string, cid: string, on: boolean) => api(on ? `/api/pipeline/${rec}/guarantors` : `/api/pipeline/${rec}/guarantors/${cid}`, on ? { method: 'POST', json: { contactId: cid } } : { method: 'DELETE' })
    .then(() => { for (const q of [['record', rec], ['pipeline']]) qc.invalidateQueries({ queryKey: q }); return true; }, () => false);
  const refresh = (...ids: string[]) => { for (const q of [['rels', id], ['contacts'], ['search'], ...ids.map((x) => ['contact', x])]) qc.invalidateQueries({ queryKey: q }); };
  // ---- Relationship -> Connections. Two applicants married (or de facto) have a Spouse (De facto) link between
  // their contacts, however they were added. Changing Relationship swaps it; Single, Separated or removing one of
  // them takes it off. Found by person, so it's never doubled.
  const idIn = (vals: Vals, slot: number) => { if (slot === 0) return id; const k = nameKeyOf(slot); return vals[k + '#id'] && vals[k + '#ok'] && vals[k + '#ok'] === (vals[k] ?? '').trim() ? vals[k + '#id'] : ''; };
  const partnerLinks = (vals: Vals) => {
    const out = new Map<string, [string, string, string]>();
    for (const [k, val] of Object.entries(vals)) {
      const m = k.match(/^app\.rs\.(\d+)$/), p = val.match(/^(Married|De facto):(\d+)$/);
      if (!m || !p) continue;
      const a = idIn(vals, Number(m[1])), b = idIn(vals, Number(p[2]));
      if (!a || !b || a === b) continue;
      const [x, y] = [a, b].sort(), label = p[1];
      out.set(`${x}|${y}|${label}`, [x, y, label]);
    }
    // A son or daughter of the primary is their partner's son or daughter too, when the partner is applying
    // (one tick in Relation, both parents linked). Siblings and friends stay with the primary only.
    const pair = pairOf(vals['app.rs.0'] ?? ''), partner = pair && pair !== '0' ? idIn(vals, Number(pair)) : '';
    if (partner) for (let i = 0; i < Number(vals['app.more#'] ?? '0'); i++) {
      const kid = idIn(vals, i + 2), word = vals[`app.more.${i}.rel`];
      if (kid && kid !== partner && (word === 'Son' || word === 'Daughter')) out.set(`${partner}|${kid}|${word}`, [partner, kid, word]);
    }
    return out;
  };
  const syncPartners = async (prev: Vals, next: Vals) => {
    const was = partnerLinks(prev), now = partnerLinks(next);
    let changed = false;
    for (const [k, [a, b, label]] of was) {
      if (now.has(k)) continue;
      const r = (await api<Relationship[]>(`/api/contacts/${a}/relationships`).catch(() => [])).find((x) => x.contact_id === b && x.label === label);
      if (r) { await api(`/api/contacts/${a}/relationships/${r.id}`, { method: 'DELETE' }).catch(() => {}); changed = true; }
    }
    for (const [k, [a, b, label]] of now) {
      if (was.has(k)) continue;
      await api(`/api/contacts/${a}/relationships`, { method: 'POST', json: { toId: b, label } }).catch(() => {}); changed = true;
    }
    if (changed) { refresh(); for (const [a, b] of [...was.values(), ...now.values()]) qc.invalidateQueries({ queryKey: ['rels', a === id ? b : a] }); }
  };
  // Take a link off again (the name was changed, or the question removed): the person's link in
  // Connections, or the company put on this contact (their previous company goes back).
  // An applicant (spouse, or anyone added under Applicants) also goes on their opportunity as a co-applicant.
  const isApplicant = (key: string) => key === 'app.p_name' || /^app\.more\.\d+\.name$/.test(key);
  const unlink = (key: string, _was: string) => {
    const coRec = v[key + '#co'], pid = v[key + '#id'];
    if (v[key + '#gu'] && pid) void guarOn(v[key + '#gu'], pid, false);
    if (coRec && pid) api(`/api/pipeline/${coRec}/applicants/${pid}`, { method: 'DELETE' }).then(() => { for (const q of [['record', coRec], ['pipeline']]) qc.invalidateQueries({ queryKey: q }); }, () => {});
    const rel = v[key + '#rel'];
    if (rel) { api(`/api/contacts/${id}/relationships/${rel}`, { method: 'DELETE' }).then(() => refresh(), () => toast('Couldn’t take that link off. Remove it in Connections.')); return; }
    if (key.startsWith('emp.') && slotOf(key) === 0 && v[key + '#ok']) {
      const prev = v[key + '#prev'] || null;
      api(`/api/contacts/${id}`, { method: 'PATCH', json: { business: prev } }).then(() => refresh(id), () => {});
    }
  };
  const linkIt = (q: Input, key: string, nm: string, there: boolean, who?: Contact) => {
    // Never the same person twice.
    if (q.link === 'person' && isApplicant(key)) {
      const pid = (there ? who ?? findPerson(nm) : undefined)?.id, same = (k: string) => (pid && v[k + '#id'] === pid) || (v[k] ?? '').trim().toLowerCase() === nm.toLowerCase();
      if (pid === id || cols.some((x) => x.slot > 0 && nameKeyOf(x.slot) !== key && same(nameKeyOf(x.slot)))) { toast(`${nm} is already an applicant`); return; }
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
    const word = relLabel(key);
    (word ? api<{ id: string; contactId: string }>(`/api/contacts/${id}/relationships`, { method: 'POST', json: p ? { label: word, toId: p.id } : { label: word, firstName, lastName: last.join(' '), ...typed } })
      : p ? Promise.resolve({ id: '', contactId: p.id })
      : api<{ id: string }>('/api/contacts', { method: 'POST', json: { firstName, lastName: last.join(' '), ...typed, confirmNew: true } }).then((r) => ({ id: '', contactId: r.id })))
      .then(async (res) => {
        setV((o) => ({ ...o, [key + '#id']: res.contactId, [key + '#rel']: res.id }));
        // Someone already in S1: a mobile or email typed here updates their contact record.
        if (p && ks) {
          const tm = v[ks[0]]?.trim(), te = v[ks[1]]?.trim(), push: { mobile?: string; email?: string } = {}, was: { mobile?: string | null; email?: string | null } = {};
          if (tm && tm !== (p.mobile ?? '')) { push.mobile = tm; was.mobile = p.mobile; }
          if (te && /@/.test(te) && te !== (p.email ?? '')) { push.email = te; was.email = p.email; }
          if (Object.keys(push).length) await saveContact(p.id, push, nm, was);
        }
        // A Relationship already chosen for them (Married to…) now has two people to link.
        if (isApplicant(key)) void syncPartners({ ...v, [key + '#ok']: '' }, { ...v, [key]: nm, [key + '#ok']: nm, [key + '#id']: res.contactId });
        // A guarantor: on this opportunity as its guarantor.
        if (isGuar(key) && await guarOn(recId, res.contactId, true)) setV((o) => ({ ...o, [key + '#gu']: recId }));
        // On this opportunity, as a co-applicant.
        if (isApplicant(key)) {
          const ok = await api(`/api/pipeline/${recId}/applicants`, { method: 'POST', json: { contactId: res.contactId } }).then(() => true, () => false);
          if (ok) { setV((o) => ({ ...o, [key + '#co']: recId })); for (const q of [['record', recId], ['pipeline']]) qc.invalidateQueries({ queryKey: q }); }
        }
        refresh(res.contactId); if (!p) toast(`${nm} added to Contacts`);
      })
      .catch(() => { setV((o) => ({ ...o, [key + '#ok']: '', [key + '#id']: '' })); toast('Couldn’t link them. Try again.'); });
  };
  // ---- Applicant columns: add, remove, relationship, household and dependants.
  // Adding or removing a column can reflow the page (the Fact Find widens over the right panel at 3 applicants,
  // and the boxes above get shorter). The Applicants heading is held where it was on screen while that settles,
  // so the page doesn't jump under the pointer.
  const holdHeading = () => {
    const view = document.querySelector<HTMLElement>('.view'), head = () => document.querySelector('.ffm-sec:has(.ffm-hadd) > .ffm-h');
    const at = head()?.getBoundingClientRect().top;
    if (!view || at === undefined) return;
    view.style.overflowAnchor = 'none';   // the browser's own scroll anchoring would fight this
    let n = 0;
    const fix = () => {
      const now = head()?.getBoundingClientRect().top;
      if (now !== undefined && Math.abs(now - at) > 0.5) view.scrollTop += now - at;
      if (++n < 30) requestAnimationFrame(fix); else view.style.overflowAnchor = '';
    };
    requestAnimationFrame(fix);
  };
  const addCol = () => { holdHeading(); setV((o) => ({ ...o, 'app.more#': String(Number(o['app.more#'] ?? '0') + 1) })); };
  // Take a column out: later places move up with their answers, and they come off the opportunity. Undo puts it back.
  const removeCol = (slot: number) => {
    holdHeading();
    const before = v, key = nameKeyOf(slot), coRec = v[key + '#co'], pid = v[key + '#id'], who = colName(slot);
    const after = withoutCol(v, slot);
    setV(after);
    void syncPartners(v, after);   // their Spouse / De facto link comes off
    const sync = (how: 'DELETE' | 'POST') => coRec && pid && api(how === 'DELETE' ? `/api/pipeline/${coRec}/applicants/${pid}` : `/api/pipeline/${coRec}/applicants`, how === 'DELETE' ? { method: 'DELETE' } : { method: 'POST', json: { contactId: pid } })
      .then(() => { for (const q of [['record', coRec], ['pipeline']]) qc.invalidateQueries({ queryKey: q }); }, () => {});
    // The Connections link the Fact Find made for them comes off too (Undo makes it again).
    const rel = v[key + '#rel'], relAs = relLabel(key);
    if (rel) api(`/api/contacts/${id}/relationships/${rel}`, { method: 'DELETE' }).then(() => refresh(), () => {});
    void sync('DELETE');
    toast(`${who} removed`, () => {
      holdHeading(); setV(before); void sync('POST'); void syncPartners(after, before);
      if (rel && pid && relAs) api<{ id: string }>(`/api/contacts/${id}/relationships`, { method: 'POST', json: { toId: pid, label: relAs } })
        .then((r) => { setV((o) => (o[key + '#id'] === pid ? { ...o, [key + '#rel']: r.id } : o)); refresh(); }, () => {});
    });
  };
  // Relationship: pairing two applicants pairs them both ways (and puts them in one household); whoever either
  // was paired with before isn't any more. Connections follows (Spouse or De facto when it's the primary).
  const pairOf = (r: string) => r.match(/^(?:Married|De facto):(\d+)$/)?.[1];
  const setRs = (slot: number, val: string) => {
    const next = { ...v };
    const was = pairOf(next[`app.rs.${slot}`] ?? '');
    if (was && pairOf(next[`app.rs.${was}`] ?? '') === String(slot)) next[`app.rs.${was}`] = '';
    next[`app.rs.${slot}`] = val;
    const to = pairOf(val);
    if (to) {
      const theirs = pairOf(next[`app.rs.${to}`] ?? '');
      if (theirs && theirs !== String(slot) && pairOf(next[`app.rs.${theirs}`] ?? '') === to) next[`app.rs.${theirs}`] = '';
      next[`app.rs.${to}`] = val.replace(/:\d+$/, ':' + slot);
      next[`app.hh.${to}`] = next[`app.hh.${slot}`] || '1';
    }
    setV(next);
    void syncPartners(v, next);
  };
  // Household: a couple moves together. Dependants of a household nobody's left in move with them.
  const setHh = (slot: number, h: string) => {
    const to = pairOf(rsOf(slot));
    setV((o) => {
      const next: Vals = { ...o, [`app.hh.${slot}`]: h, ...(to ? { [`app.hh.${to}`]: h } : {}) };
      const lived = new Set(cols.map((x) => next[`app.hh.${x.slot}`] || '1'));
      for (let i = 0; i < Number(o['app.kids#'] ?? '0'); i++) if (!lived.has(next[`app.kids.${i}.hh`] || '1')) next[`app.kids.${i}.hh`] = h;
      return next;
    });
  };
  const kidsN = Number(v['app.kids#'] ?? '0');
  // Each dependant belongs to one person and sits under their line. Older Fact Finds had them per household: those go
  // to the household's first person.
  const kidOf = (i: number) => {
    const o = v[`app.kids.${i}.of`];
    if (o && cols.some((x) => String(x.slot) === o)) return Number(o);
    const h = v[`app.kids.${i}.hh`] || '1';
    return cols.find((x) => hhOf(x.slot) === h)?.slot ?? 0;
  };
  const kidsOf = (slot: number) => Array.from({ length: kidsN }, (_, i) => i).filter((i) => kidOf(i) === slot);
  // Married or de facto to another applicant: their dependants show under this person too, greyed (edited on the one they
  // were added to; Sam, 13 Dec), unless unlinked here (not their child: `solo`).
  const partnerOf = (slot: number) => { const p = pairOf(rsOf(slot)); return p && pairOf(rsOf(Number(p))) === String(slot) && cols.some((x) => String(x.slot) === p) ? Number(p) : null; };
  const sharedKidsOf = (slot: number) => { const p = partnerOf(slot); return p === null ? [] : kidsOf(p).filter((i) => !v[`app.kids.${i}.solo`]); };
  // A dependant added from + goes on a new line under that person.
  // The person whose Citizenship was just added from + (its box takes the cursor once, not on every later load).
  const citNew = useRef(-1);
  const pnNew = useRef(-1);   // the same for a person's note (else an empty one, shown as People opens, took the cursor and the selection; Sam 13 Dec)
  const livNew = useRef(-1);   // whose Current Living was just added, to type in
  // Sections folded by a click on their bar. Every one starts folded each time the Fact Find opens (Sam, 13 Dec).
  const [shut, setShut] = useState<Set<string>>(() => new Set(SECTIONS.map((x) => x.k)));
  // One at a time (Sam, 13 Dec): switched on by the icon beside Copy for EFFI (remembered on this device), opening a
  // section folds every other one; switching it on keeps only the top open section open.
  const [oneOpen, setOneOpen] = useState(() => { try { return localStorage.getItem('s1.ff.oneopen') === '1'; } catch { return false; } });
  const unfold = (k: string) => setShut((o) => (oneOpen ? new Set(SECTIONS.map((x) => x.k).filter((x) => x !== k)) : (() => { const n = new Set(o); n.delete(k); return n; })()));
  const flipOne = () => {
    const on = !oneOpen; setOneOpen(on);
    try { localStorage.setItem('s1.ff.oneopen', on ? '1' : '0'); } catch { /* not remembered */ }
    if (on) { const top = [...document.querySelectorAll<HTMLElement>('.ffm-sec.open > .ffm-h')][0]?.id.slice(6); setShut(new Set(SECTIONS.map((x) => x.k).filter((x) => x !== top))); }
  };
  // Open every section (Sam, 13 Dec); with all open already, the same button folds them all. Opening all turns
  // "one section open at a time" off.
  const shownKs = SECTIONS.filter((x) => (!x.optional || added.has(x.k)) && !x.inside).map((x) => x.k);
  const allOpen = shownKs.every((k) => !shut.has(k));
  const flipAll = () => {
    if (allOpen) { setShut(new Set(SECTIONS.map((x) => x.k))); return; }
    if (oneOpen) { setOneOpen(false); try { localStorage.setItem('s1.ff.oneopen', '0'); } catch { /* not remembered */ } }
    setShut(new Set());
  };
  const propNew = useRef('');   // a property's Income or Notes just added from its +: the cursor goes in
  const [warnAt, setWarnAt] = useState('');   // which Tenure warning, or job's (i), has its pop-up open
  const [selOpen, setSelOpen] = useState('');   // the How they earn dropdown that's open (its list says Self-Employed in full)
  const [selGen, setSelGen] = useState(0);
  // Income's blocks (a job, a 2nd job, an Other Income group): the one that's selected shows its buttons along its bottom
  // (Sam, 13 Dec). A click outside it or Escape lets go; so does Enter (Sam, 13 Dec), which saves the box it's in by
  // leaving it. Not in a note (Enter is a new line), on a button or dropdown, or when a list took the Enter to pick.
  // A one-line answer that wraps (a textarea marked data-oneline) leaves too, without the new line.
  const [blkOn, setBlkOn] = useState('');
  // The applicant whose name is open to edit, with their Mobile and Email (Sam, 16 Dec); shut once they're not selected.
  const [nameOn, setNameOn] = useState('');
  useEffect(() => { setNameOn((o) => (o === blkOn ? o : '')); }, [blkOn]);
  useEffect(() => {
    if (!blkOn) return;
    // On the click, not the press (Sam, 13 Dec): a block shrinks as it lets go, and letting go on the press moved what
    // was under the pointer (a section bar) before the release, so that click missed. Another block selects itself.
    const down = (e: MouseEvent) => { if (!(e.target as Element).closest?.('[data-blk]')) setBlkOn(''); };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setBlkOn('');
      if (e.key !== 'Enter' || e.shiftKey || e.defaultPrevented || e.isComposing) return;
      const t = e.target as HTMLElement;
      if (t.closest?.('textarea:not([data-oneline]), select, button, a, [contenteditable="true"], [role="listbox"], [role="menu"]')) return;
      if (t instanceof HTMLTextAreaElement) e.preventDefault();
      if (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement) t.blur();
      setBlkOn('');
    };
    document.addEventListener('click', down, true);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('click', down, true); document.removeEventListener('keydown', key); };
  }, [blkOn]);
  // A block once selected (clicked, focused or just added) is brought to 40% down the screen, a little above the middle
  // (Sam, 13 Dec); one taller than most of the screen starts 10% down. Left alone if it's already within 8% of there.
  useEffect(() => {
    if (!blkOn) return;
    const el = document.querySelector(`[data-blk="${CSS.escape(blkOn)}"]`);
    if (!el) return;
    const r = el.getBoundingClientRect(), h = innerHeight;
    const dy = r.height > h * 0.8 ? r.top - h * 0.1 : (r.top + r.bottom) / 2 - h * 0.4;
    if (Math.abs(dy) <= h * 0.08) return;
    // the page scrolls inside its view, not the window: the nearest box that scrolls
    let sc: Element | null = el.parentElement;
    while (sc && !(/(auto|scroll)/.test(getComputedStyle(sc).overflowY) && sc.scrollHeight > sc.clientHeight)) sc = sc.parentElement;
    (sc ?? document.scrollingElement)?.scrollBy({ top: dy, behavior: 'smooth' });
  }, [blkOn]);
  const showAdded = (id: string) => setBlkOn(id);
  // A dropdown low on the screen (+ Debt near the bottom): pressed, the page first scrolls up just enough for its whole
  // list to open below it, so none of it is cut off (Sam, 13 Dec). Instant, before the list opens. At the very end of the
  // page there's nothing left to scroll: room is made with blank space under the Fact Find first.
  useEffect(() => {
    const down = (e: MouseEvent) => {
      const sel = (e.target as Element).closest?.('.ffm select');
      if (!(sel instanceof HTMLSelectElement)) return;
      const r = sel.getBoundingClientRect(), list = sel.options.length * 22 + 16;
      const need = Math.min(r.bottom + list + 12 - innerHeight, r.top - 80);
      if (need <= 0) return;
      let sc: Element | null = sel.parentElement;
      while (sc && !(/(auto|scroll)/.test(getComputedStyle(sc).overflowY) && sc.scrollHeight > sc.clientHeight)) sc = sc.parentElement;
      const box = sc ?? document.scrollingElement;
      if (!box) return;
      const short = need - (box.scrollHeight - box.clientHeight - box.scrollTop), page = sel.closest<HTMLElement>('.ffm');
      if (short > 0 && page) page.style.paddingBottom = `${(parseFloat(getComputedStyle(page).paddingBottom) || 0) + short}px`;
      box.scrollBy({ top: need, behavior: 'instant' as ScrollBehavior });
    };
    document.addEventListener('mousedown', down, true);
    return () => document.removeEventListener('mousedown', down, true);
  }, []);
  // A click on a selected block's white space de-selects it (Sam, 16 Dec); on anything in it, it stays selected. On the
  // release, like a click outside; not after dragging over words to select them.
  const whiteAt = useRef('');   // the selected block whose white space was pressed
  const blk = (id: string) => ({ 'data-blk': id, onFocus: () => setBlkOn(id),
    onMouseDown: (e: React.MouseEvent<HTMLElement>) => { whiteAt.current = blkOn === id && whiteSpace(e.target as Element, e.currentTarget) ? id : ''; setBlkOn(id); },
    onClick: () => { if (whiteAt.current === id && getSelection()?.isCollapsed !== false) setBlkOn(''); whiteAt.current = ''; } });
  // Selected, a red × at the block's top right removes the whole block (Sam, 13 Dec), asking first; Undo brings it back.
  // The ×s inside boxes still take off single lines.
  const blkX = (label: string, onConfirm: () => void) => <span className="ffm-blkx"><ConfirmX className="ffm-blkxb" icon="trash" label={label} confirm="Remove" onConfirm={() => { setBlkOn(''); onConfirm(); }} /></span>;
  const selRefocus = useRef('');   // which of them to put the cursor back on once it's made afresh
  // People widths, measured (again whenever the section changes size):
  //   --ffm-boxw on each person: their widest box (Mobile, Email, Relationship Status, Relation, Citizen, dependants)
  //   or their name, whichever is wider, and never under --ffm-boxmin. Every box takes that width, the name chip too (--ffm-namew).
  //   --ffm-boxmin on the card: the one width boxes start at, for everything kept per person (Sam, 16 Dec): 264px, or what the
  //   narrowest column has beside a box's own button (ABN Lookup, Calc: 44px). Longer answers still grow; the name stops
  //   short of + Add Detail.
  //   --ffm-notew on each property and guarantor: their box's width, for the note under it.
  const sizePeople = () => {
    const sec = document.querySelector<HTMLElement>('.ffm-sec-app');
    if (!sec) return;
    const put = (el: HTMLElement, k: string, w: number) => { const px = w > 0 ? `${Math.round(w * 10) / 10}px` : ''; if (el.style.getPropertyValue(k) !== px) { if (px) el.style.setProperty(k, px); else el.style.removeProperty(k); } };
    const people = [...sec.querySelectorAll<HTMLElement>('.ffm-gperson')];
    // Natural sizes first (without the widths set last time), all read before any is set again.
    people.forEach((p) => { p.style.removeProperty('--ffm-boxw'); p.style.removeProperty('--ffm-namew'); });
    const card = sec.closest<HTMLElement>('.ffm-card');
    const rooms = [...(card?.querySelectorAll('.ffm-gperson') ?? [])].map((p) => p.querySelector('.ffm-gline')?.getBoundingClientRect().width ?? 0).filter((w) => w > 0);
    const least = rooms.length ? Math.max(0, Math.min(264, Math.floor(Math.min(...rooms)) - 44)) : 0;
    if (card && least) put(card, '--ffm-boxmin', least);   // both folded: as it was
    card?.querySelectorAll<HTMLElement>('.ffm-row-blk').forEach((b) => put(b, '--ffm-notew', b.querySelector('.ffm-leadbox')?.getBoundingClientRect().width ?? 0));
    const sizes = people.map((p) => {
      const line = p.querySelector('.ffm-gline'), chip = line?.querySelector<HTMLElement>(':scope > .ffm-gh .ffm-pchip');
      if (!line || !chip) return null;
      const left = line.getBoundingClientRect().left, room = line.getBoundingClientRect().right - left;
      const boxes = [...p.querySelectorAll<HTMLElement>('.ffm-pcontact > .ffm-pchip, .ffm-q-bare .ffm-selbox, .ffm-pchip-lead, .ffm-kidsbox')].map((b) => b.getBoundingClientRect().right - left);
      const w = Math.max(least, chip.getBoundingClientRect().right - left, ...boxes);
      return { w, name: Math.min(w, room) };
    });
    people.forEach((p, n) => { const z = sizes[n]; if (z) { put(p, '--ffm-boxw', z.w); put(p, '--ffm-namew', z.name); } });
    // A couple's shared dependants: both boxes start level (side by side only), the higher one moved down to the other.
    // Cleared on every box first, side by side or not (a partner removed leaves one column: its push must go too).
    sec.querySelectorAll<HTMLElement>('[data-kidset]').forEach((b) => { (b.parentElement as HTMLElement).style.removeProperty('margin-top'); });
    const sets = [...sec.querySelectorAll<HTMLElement>('.ffm-side [data-kidset]')];
    const byPair = new Map<string, HTMLElement[]>();
    sets.forEach((b) => byPair.set(b.dataset.kidset!, [...(byPair.get(b.dataset.kidset!) ?? []), b]));
    byPair.forEach((bs) => {
      if (bs.length < 2) return;
      const tops = bs.map((b) => b.getBoundingClientRect().top), max = Math.max(...tops);
      bs.forEach((b, n) => { if (max - tops[n] > 0.5) (b.parentElement as HTMLElement).style.marginTop = `${Math.round((max - tops[n]) * 10) / 10}px`; });
    });
    // Income and Debts side by side: a long name puts that person's + Job / + Payment on a second line; everyone's name
    // line is then as tall, so their jobs still start level (Sam, 13 Dec).
    // Cleared on every one first: once they stack (a narrower window) the row isn't side by side, and its height must go too.
    document.querySelectorAll<HTMLElement>('.ffm-ppl .ffm-emphead').forEach((h) => h.style.removeProperty('min-height'));
    document.querySelectorAll<HTMLElement>('.ffm-ppl .ffm-side').forEach((row) => {
      const heads = [...row.querySelectorAll<HTMLElement>(':scope > .ffm-gperson > .ffm-emphead')];
      const max = Math.max(...heads.map((h) => h.getBoundingClientRect().height));
      heads.forEach((h) => { if (max - h.getBoundingClientRect().height > 0.5) h.style.minHeight = `${max}px`; });
    });
  };
  // When it measures: after every render (before it's painted), and between renders when People changes size (the
  // window, the menu folding) or its wording changes (a choice made on someone else's box), and once the fonts are in.
  // The watchers are set up once the Fact Find is showing, not again on every render.
  useLayoutEffect(sizePeople);
  // Each block's area (hover tint, selected outline) reaches the lines or bars above and below it (Sam, 13 Dec): the
  // section's bar, its end, the line between stacked people, the line above guarantors. Blocks sharing a column split the
  // space between them halfway. Set as --bt / --bb (px past its own top and bottom); measured after every render.
  const fitBlks = () => {
    // First each button row's height: its block leaves that much room for it, however many lines it wraps to.
    document.querySelectorAll<HTMLElement>('.ffm-card .ffm-blk > .ffm-blkbar').forEach((b) => b.parentElement!.style.setProperty('--barh', `${b.offsetHeight}px`));
    for (const sec of document.querySelectorAll<HTMLElement>('.ffm-card .ffm-sec.open:is(.ffm-ppl, .ffm-sec-app, .ffm-sec-prop)')) {
      const blks = [...sec.querySelectorAll<HTMLElement>('.ffm-blk[data-blk]')];
      if (!blks.length) continue;
      const bar = sec.querySelector(':scope > .ffm-h')!.getBoundingClientRect(), sr = sec.getBoundingClientRect();
      const lines: { y: number; l: number; r: number }[] = [{ y: bar.bottom, l: sr.left, r: sr.right }, { y: sr.bottom - parseFloat(getComputedStyle(sec).borderBottomWidth), l: sr.left, r: sr.right }];   // above the last section's black line
      for (const el of sec.querySelectorAll<HTMLElement>('.ffm-gperson, .ffm-rows, .ffm-row')) {
        if (parseFloat(getComputedStyle(el).borderTopWidth) > 0) { const r = el.getBoundingClientRect(); lines.push({ y: r.top, l: r.left, r: r.right }); }
      }
      for (const el of sec.querySelectorAll<HTMLElement>('.ffm-job2, .ffm-row-blk + .ffm-row-blk')) { const r = el.getBoundingClientRect(); lines.push({ y: r.top, l: r.left, r: r.right }); }   // a 2nd job's (Other Income's, a debt's, a property's, a guarantor's) dotted line: its box starts there
      // Anything in the section outside the blocks' columns (the old shared Debts / Financial Assets note, the applicants'
      // note) is a line too: a block's tint stops at it, never covers it (Sam, 14 Dec: the Debts note vanished on hover).
      for (const el of sec.querySelectorAll<HTMLElement>(':scope > .ffm-b > *')) {
        if (el.querySelector('.ffm-blk[data-blk]')) continue;
        const r = el.getBoundingClientRect();
        if (r.height) lines.push({ y: r.top, l: sr.left, r: sr.right }, { y: r.bottom, l: sr.left, r: sr.right });
      }
      const rs = blks.map((b) => { const r = b.getBoundingClientRect(); return { b, r, top: r.top }; });
      for (const x of rs) {
        const over = (o: { l: number; r: number }) => o.l < x.r.right - 1 && o.r > x.r.left + 1;
        let top = Math.max(...lines.filter((o) => over(o) && o.y <= x.top + 0.5).map((o) => o.y));
        let bot = Math.min(...lines.filter((o) => over(o) && o.y >= x.r.bottom - 0.5).map((o) => o.y));
        for (const o of rs) {   // another block in the same column, between this one and those lines: meet it halfway
          if (o === x || !(o.r.left < x.r.right - 1 && o.r.right > x.r.left + 1)) continue;
          const mb = o.b.classList.contains('on') ? parseFloat(getComputedStyle(o.b).marginBottom) : 0;
          if (o.r.bottom <= x.top && o.r.bottom > top) top = Math.max(top, (o.r.bottom + mb + x.top) / 2);
          if (o.top >= x.r.bottom && o.top < bot) bot = Math.min(bot, (x.r.bottom + (x.b.classList.contains('on') ? parseFloat(getComputedStyle(x.b).marginBottom) : 0) + o.top) / 2);
        }
        if (!isFinite(top) || !isFinite(bot)) continue;
        x.b.style.setProperty('--bt', `${Math.round(x.r.top - top)}px`);
        x.b.style.setProperty('--bb', `${Math.round(bot - x.r.bottom)}px`);
      }
    }
  };
  useLayoutEffect(fitBlks);
  useEffect(() => { addEventListener('resize', fitBlks); return () => removeEventListener('resize', fitBlks); });
  const showing = !!c && saveState.s !== 'loading';
  useEffect(() => {
    const sec = document.querySelector('.ffm-sec-app');
    if (!showing || !sec || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => { sizePeople(); fitBlks(); });
    ro.observe(sec);
    const mo = new MutationObserver(() => sizePeople());
    mo.observe(sec, { childList: true, characterData: true, subtree: true });
    void document.fonts?.ready.then(sizePeople);
    return () => { ro.disconnect(); mo.disconnect(); };
  }, [showing]);
  useEffect(() => { citNew.current = -1; pnNew.current = -1; livNew.current = -1; });
  const addKid = (slot: number) => setV((o) => { const n = Number(o['app.kids#'] ?? '0'); return { ...o, [`app.kids.${n}.of`]: String(slot), [`app.kids.${n}.hh`]: o[`app.hh.${slot}`] || '1', 'app.kids#': String(n + 1) }; });

  const effect = (q: Input, val: string, key: string) => {
    if (!val.trim()) return null;
    if (q.to === 'contact') return <span className="ffm-fx">Saves to contact</span>;
    if (!q.link) return null;
    const done = v[key + '#ok'] === val.trim();
    const there = q.link === 'company' ? companies.has(val.trim().toLowerCase()) : !!findPerson(val);
    const what = q.link === 'company' ? 'company' : 'contact';
    // The dependants' link icon, green, before the word (Sam, 13 Dec).
    if (done) return <span className="ffm-linked" title={q.link === 'person' ? 'In their Connections' : 'On the Company card'}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M14 8h2a4 4 0 0 1 0 8h-2M10 16H8a4 4 0 0 1 0-8h2M9.5 12h5" /></svg>{there ? 'Linked' : 'Created'}</span>;
    return (
      <button type="button" className={'ffm-linkbtn' + (there ? ' found' : '')} title={there ? `Link ${val.trim()} (already in S1)` : `Create “${val.trim()}” as a new ${what}`}
        onClick={(e) => { e.preventDefault(); linkIt(q, key, val.trim(), there); }}>
        {there ? 'Link' : `+ Create ${what}`}</button>
    );
  };

  // Net Position's calculator (Sam, 13 Dec): every Financial Asset with a value, each applicant's, ticked to count
  // (all to start); "Use" puts the total in the box. Which are left out is kept with the answer (key#out).
  const sumPop = (key: string) => {
    const open = !!v[key + '#calc'], close = () => set(key + '#calc', '');
    const items = cols.flatMap((x) => Array.from({ length: Number(v[`asset.${x.slot}.own#`] ?? '0') }, (_, j) => {
      const sb = `asset.${x.slot}.own.${j}`, kind = v[`${sb}.kind`] ?? '', typed = v[`${sb}.a`] ?? '', amt = amountOf(typed) ?? dollarsIn(typed);
      return { id: v[`${sb}.id`] || `${x.slot}.${j}`, who: firstOf(x), what: (kind === 'Other' && (v[`${sb}.what`] ?? '').trim()) || tco(kind), amt };
    })).filter((it) => it.amt > 0);
    const out = (v[key + '#out'] ?? '').split('|').filter(Boolean);
    const total = items.filter((it) => !out.includes(it.id)).reduce((a, it) => a + it.amt, 0);
    const flip = (id: string) => set(key + '#out', (out.includes(id) ? out.filter((x) => x !== id) : [...out, id]).join('|'));
    const use = (e: React.MouseEvent) => { e.preventDefault(); setV((o) => ({ ...o, [key]: commas(String(Math.round(total))), [key + '#calc']: '' })); };
    return (
      <Pop open={open} onClose={close} label="Add up Financial Assets" className="ffm-calcpop ffm-sumpop"
        button={<button type="button" className={'linkbtn ffm-add ffm-plusadd ffm-calcsq' + (open ? ' on' : '')} aria-expanded={open} aria-label="Add up Financial Assets" title="Add up Financial Assets"
          onClick={(e) => { e.preventDefault(); set(key + '#calc', open ? '' : '1'); }}>{CALC_ICON}</button>}>
        <b>Add Up Financial Assets</b>
        {items.length ? items.map((it, i) => (
          <label key={it.id} className="ffm-sumopt"><input type="checkbox" autoFocus={i === 0} checked={!out.includes(it.id)} onChange={() => flip(it.id)} />
            <span>{cols.length > 1 && <i>{it.who} · </i>}{it.what}</span><span className="ffm-sumamt">{dollars(it.amt)}</span></label>))
          : <i>No Financial Assets with a value yet.</i>}
        {total > 0 && <span className="ffm-calcres"><b>= {dollars(total)}</b><button type="button" className="btn sm primary" onClick={use}>Use</button></span>}
      </Pop>
    );
  };
  // Base pay Calc: a square pop-up under its button (Sam, 12 Dec): the amount as they said it, how, (hours for an hourly
  // rate), then "Use" puts the year + super figure in Base and closes it. Escape or a click outside closes it too.
  const calcPop = (f: Input, key: string) => {
    const open = !!v[key + '#calc'], close = () => set(key + '#calc', '');
    const per = v[key + '#b'] || 'hour', adj = v[key + '#adj'] || '', hper = v[key + '#hp'] || 'wk';
    const hrs = (Number(v[key + '#h'] || '38') || 0) * (HRS_PER.find(([k]) => k === hper)?.[2] ?? 52);
    const base = yearly(Number((v[key + '#ca'] ?? '').replace(/[^\d.]/g, '')) || 0, per, hrs, adj);
    const use = (e: React.MouseEvent) => { e.preventDefault(); setV((o) => ({ ...o, [key]: commas(String(Math.round(base))), [key + '#calc']: '' })); };
    const flip = (k: string) => (e: React.MouseEvent) => { e.preventDefault(); set(key + '#adj', adj === k ? '' : k); };
    return (
      <Pop open={open} onClose={close} label={`Work out ${tc(f.label).toLowerCase()} pay`} className="ffm-calcpop"
        button={<button type="button" className={'linkbtn ffm-add ffm-plusadd ffm-calcsq' + (open ? ' on' : '')} aria-expanded={open} aria-label="Work out base pay" title="Work it out from an hourly rate, a package or take-home pay"
          onClick={(e) => { e.preventDefault(); set(key + '#calc', open ? '' : '1'); }}>
          {CALC_ICON}</button>}>
        <b>Work Out Base Pay</b>
        {/* Amount and how often in one box, like Benefits and Deductions. */}
        <span className="ffm-in ffm-calcamt"><i>$</i><input className="ffm-amt" size={1} autoFocus inputMode="decimal" aria-label="Amount they gave" value={v[key + '#ca'] ?? ''} onChange={(e) => set(key + '#ca', commas(e.target.value))} />
          <select className="ffm-per" aria-label="Per" value={per} onChange={(e) => set(key + '#b', e.target.value)}>{PAY_PER.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></span>
        {/* Hours, and how often: "38 hrs /week" in one box, like the amount above. */}
        {per === 'hour' && <span className="ffm-in ffm-calcamt ffm-hrs"><input className="ffm-amt" size={1} inputMode="decimal" aria-label="Hours" value={v[key + '#h'] ?? '38'} onChange={(e) => set(key + '#h', e.target.value.replace(/[^\d.]/g, ''))} /><i>hrs</i>
          <select className="ffm-per" aria-label="Hours per" value={hper} onChange={(e) => set(key + '#hp', e.target.value)}>{HRS_PER.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></span>}
        <span className="ffm-chips">
          <button type="button" className={'ffm-chip' + (adj === 'net' ? ' on' : '')} aria-pressed={adj === 'net'} onClick={flip('net')}>After Tax</button>
          <button type="button" className={'ffm-chip' + (adj === 'pkg' ? ' on' : '')} aria-pressed={adj === 'pkg'} onClick={flip('pkg')}>Including Super</button>
        </span>
        {base > 0 && <span className="ffm-calcres"><b>= {dollars(base)}/annum <i>+ Super</i></b><button type="button" className="btn sm primary" onClick={use}>Use</button></span>}
        {base > 0 && adj === 'net' && <i>Estimate: 2026–27 tax rates and Medicare</i>}
      </Pop>
    );
  };
  const field = (q: Q, scope: string, g: Get): React.ReactNode => fieldInner(q, scope, g);
  // Net profit's financial year, typed between its label and the $ (starts "FY").
  const fyPart = (key: string) => <span className="ffm-grow ffm-kindx ffm-fy" data-v={v[key + '#fy'] ?? 'FY'}><input size={1} aria-label="Financial year" value={v[key + '#fy'] ?? 'FY'} onChange={(e) => set(key + '#fy', e.target.value)} /></span>;
  const fieldInner = (q: Q, scope: string, g: Get): React.ReactNode => {
    if (q.when && !q.when(g)) return null;
    const key = `${scope}.${q.k}`;
    const val = v[key] ?? '';
    if ((q.t === 'chips' || q.t === 'multi') && q.inChain) return null;   // shown inside the line above (Employment)
    if ((q.t === 'chips' || q.t === 'multi') && q.chain) {
      // How they earn in one box, styled like a property's Value (Sam, 12 Dec): the grey part picks PAYG / Self-Employed /
      // Not Working, the white part what kind (Full-Time…, Sole Trader / Company / Trust, Retired / Age Pension / Self-Funded /
      // Unemployed). Age Pension and Company + Trust are one choice each, kept in the same keys as before (nw + retire, structure "Company|Trust").
      const scope = key.slice(0, key.lastIndexOf('.')), k2 = (x: string) => `${scope}.${x}`;
      const kinds = JOB_KINDS, asks = jobAsks((x) => v[k2(x)] ?? '');
      const sub = val === 'PAYG' ? v[k2('basis')] ?? '' : val === 'Self-employed' ? (/Company/.test(v[k2('structure')] ?? '') && /Trust/.test(v[k2('structure')] ?? '') ? 'Company|Trust' : v[k2('structure')] ?? '') : val === 'Not working' ? (v[k2('nw')] ? `${v[k2('nw')]}|${v[k2('retire')] ?? ''}` : '') : '';
      const pickType = (t: string) => setV((o) => { const n = { ...o }; for (const x of ['basis', 'structure', 'nw', 'retire']) delete n[k2(x)]; if (t) n[key] = t; else delete n[key]; return n; });
      const pickSub = (x: string) => setV((o) => {
        const n = { ...o }; for (const y of ['basis', 'structure', 'nw', 'retire']) delete n[k2(y)];
        if (x && val === 'PAYG') n[k2('basis')] = x;
        if (x && val === 'Self-employed') n[k2('structure')] = x;
        if (x && val === 'Not working') { const [a, b] = x.split('|'); n[k2('nw')] = a; if (b) n[k2('retire')] = b; }
        return n;
      });
      return (
        <div key={key} className="ffm-q">
          <span className="ffm-in ffm-leadbox ffm-empbox">
            {/* Shut, Self-Employed reads "S/E" so the box stays on one line; its list still says it in full (Sam, 13 Dec). */}
            {/* Made afresh after a pick (key), as a browser can keep showing the full words after a pick; the cursor stays on it. */}
            <select key={selGen} ref={(el) => { if (el && selRefocus.current === key) { selRefocus.current = ''; el.focus(); } }}
              className="ffm-boxlead ffm-emptype" aria-label="How they earn" value={val} onChange={(e) => { selRefocus.current = key; setSelOpen(''); setSelGen((n) => n + 1); pickType(e.target.value); }}
              // While its list is open it keeps its shut width, so the full words don't push the box onto two lines (Sam, 13 Dec).
              onMouseDown={(e) => { const el = e.currentTarget; el.style.width = `${el.offsetWidth}px`; setSelOpen(key); }}
              onKeyDown={(e) => { if ([' ', 'Enter', 'ArrowDown', 'ArrowUp'].includes(e.key)) { const el = e.currentTarget; el.style.width = `${el.offsetWidth}px`; setSelOpen(key); } }}
              onBlur={(e) => { e.currentTarget.style.width = ''; setSelOpen(''); }}>
              <option value="" hidden />
              {/* A 2nd (3rd…) job can't be Not Working: that's only ever the main one (Sam, 13 Dec). */}
              {q.options.filter((o) => o !== 'Not working' || !key.includes('.src.') || val === o).map((o) => <option key={o} value={o}>{o === 'Self-employed' && selOpen !== key ? 'S/E' : tco(o)}</option>)}
            </select>
            {/* Before the grey part is picked, the white part is there but empty and off, so it reads as the box it'll be. */}
            <select className="ffm-empkind" disabled={!val} aria-label={val === 'PAYG' ? 'Basis' : val === 'Self-employed' ? 'Structure' : 'Situation'} value={sub} onChange={(e) => pickSub(e.target.value)}>
              <option value="" hidden />
              {kinds[val]?.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
            {asks.length > 0 && <span className="ffm-asks">
              <Pop open={warnAt === key} onClose={() => setWarnAt('')} label="What to ask" className="ffm-warnpop ffm-askpop"
                button={<button type="button" className="ffm-askbtn" aria-expanded={warnAt === key} aria-label="What to ask" title="What to ask" onClick={() => setWarnAt(warnAt === key ? '' : key)}>
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 11v5.5M12 7.5h.01" /></svg></button>}>
                <b>Ask:</b>
                <ul>{asks.map((l) => <li key={l}>{l}</li>)}</ul>
              </Pop></span>}
          </span>
        </div>
      );
    }
    if (q.t === 'multi' && q.add) {
      // Only what they have shows (click one to take it off); "+ Asset" lists the rest. "None" stands alone.
      const picked = val ? val.split('|') : [], left = picked.includes('None') ? [] : q.options.filter((o) => !picked.includes(o) && (o !== 'None' || !picked.length));
      return (
        <div key={key} className="ffm-q ffm-pickq">
          <span className="ffm-chips">
            {picked.map((o) => <button key={o} type="button" className="ffm-chip on" aria-pressed="true" title="Take off" onClick={() => set(key, picked.filter((x) => x !== o).join('|'))}>{tco(o)}</button>)}
            {left.length > 0 && <span className="linkbtn ffm-add ffm-addpick">{plus(q.add)}
              <select aria-label={`Add ${q.add.toLowerCase()}`} value="" onChange={(e) => { const x = e.target.value; if (x) set(key, x === 'None' ? 'None' : [...picked.filter((y) => y !== 'None'), x].join('|')); }}>
                <option value="" hidden />
                {left.map((o) => <option key={o} value={o}>{tco(o)}</option>)}
              </select></span>}
          </span>
        </div>
      );
    }
    if (q.t === 'chips' || q.t === 'multi') return (
      <div key={key} className="ffm-q">
        <span className="ffm-l">{tc(q.label)}</span>
        {/* An older answer that's no longer offered (Parent, before Mother / Father) still shows, picked. */}
        <span className="ffm-chips">{(q.t === 'chips' && val && !q.options.includes(val) ? [val, ...q.options] : q.options).map((o) => {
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
    if (q.t === 'hh') return households.length < 2 ? null : (
      <div key={key} className="ffm-q">
        <span className="ffm-l">{tc(q.label)}</span>
        <span className="ffm-chips">{households.map((h) => <button key={h} type="button" className={'ffm-chip' + ((val || '1') === h ? ' on' : '')} aria-pressed={(val || '1') === h} onClick={() => set(key, h)}>Household {h}</button>)}</span>
      </div>
    );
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
            // Income's Benefits and Deductions: one box, what it is in a grey dropdown (Sam, 12 Dec; Other: typed beside it),
            // then its notes.
            if (q.lead && q.noAmt) return (
              <div key={i} className="ffm-q ffm-pinc-line ffm-pinc-lead">
                <span className="ffm-in wrap ffm-kindtext ffm-in-lead">
                  <select className="ffm-lead ffm-leadsel" aria-label={`Which ${q.label.toLowerCase()}`} value={gv('kind') || KIND[0]} onChange={(e) => set(`${sub}.kind`, e.target.value)}>
                    {KIND.map((o) => <option key={o} value={o}>{tco(o)}</option>)}
                  </select>
                  {gv('kind') === FREE && <span className="ffm-grow ffm-kindx" data-v={gv('kindx') || 'What it is'}><input size={1} autoFocus={!gv('kindx')} aria-label="What it is" placeholder="What it is" value={gv('kindx')} onChange={(e) => set(`${sub}.kindx`, e.target.value)} /></span>}
                  <span className="ffm-grow wrap" data-v={gv('note') || 'Notes'}><textarea rows={1} aria-label={`${tco(gv('kind') === FREE ? gv('kindx') || 'Other' : gv('kind'))} notes`} placeholder="Notes" value={gv('note')} onChange={(e) => set(`${sub}.note`, e.target.value)} /></span>
                  {/* × inside the box, as in a property's boxes (Sam, 12 Dec). */}
                  <ConfirmX className="ffm-propx" label="Remove this income" confirm="Remove" onConfirm={() => dropRow(key, i, n, kindName(gv('kind'), gv('kindx'), q.label, KIND[0]))} />
                </span>
              </div>
            );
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
                  <ConfirmX className="ffm-notex" label="Remove this income" confirm="Remove" onConfirm={() => dropRow(key, i, n, kindName(gv('kind'), gv('kindx'), q.label, KIND[0]))} />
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
    if (q.t === 'show') {
      const shown = q.show(g);
      return shown ? <div key={key} className="ffm-q"><span className="ffm-l">{tc(q.label)}</span><b className="ffm-code">{shown}</b>{q.fx && <span className="ffm-fx">{q.fx}</span>}</div> : null;
    }
    if (q.t === 'note' && q.tucked && !q.still && !val && !v[key + '#open']) return (   // still: shown by its card, not a + Note
      <button key={key + '#link'} type="button" className="linkbtn dark ffm-add ffm-addnote" onClick={() => set(key + '#open', '1')}>{plus('Note')}</button>
    );
    // A div, not a label: a click in the note box would otherwise be passed to the × inside (and remove the note).
    // An added note (tucked) has no heading and says "Note", like a person's (Sam, 12 Dec).
    if (q.t === 'note') return (
      <div key={key} className={'ffm-q ffm-note' + (q.big ? ' big' : '') + (q.tucked ? ' tucked' : '')}>{!q.tucked && <span className="ffm-l">{tc(q.label)}</span>}
        <RichBox autoFocus={!!q.tucked && !q.still && !val} big={q.big} value={val} label={tc(q.label)} placeholder={q.big ? 'What they want to achieve and why. This is what the CA / LP reads first.' : q.tucked ? 'Note' : 'Anything else…'} onChange={(x) => set(key, x)} />
        {/* An added note can be taken off again (with undo). */}
        {q.tucked && <ConfirmX className="ffm-notex" label="Remove this note" confirm="Remove" onConfirm={() => {
          const was = val;
          setV((o) => { const n = { ...o }; delete n[key]; delete n[key + '#open']; return n; });
          if (was.trim()) toast('Note removed', () => setV((o) => ({ ...o, [key]: was, [key + '#open']: '1' })));
        }} />}
      </div>
    );
    if (q.t === 'rows') {
      const n = Number(v[`${key}#`] ?? (q.zero ? '0' : '1'));
      return (
        <div key={key} className="ffm-rows">
          {/* Income: 2nd (3rd…) jobs first, then Other Income, "Other" last (Sam, 13 Dec); each kind in the order added. */}
          {Array.from({ length: n }, (_, j) => j).sort((x, y) => { if (q.k !== 'src') return 0; const rank = (j: number) => { const k = v[`${key}.${j}.kind`]; return k === 'Second job' ? 0 : k === 'Other' ? 2 : 1; }; return rank(x) - rank(y); }).map((i) => {
            const sub = `${key}.${i}`;
            const sg: Get = (k) => v[`${sub}.${k}`] ?? '';
            // A dependant: one thin line with their name, date of birth (no label) and, once it's in, their age.
            if (q.named) {
              const hh = sg('hh') || '1';
              return (
                <div key={i} className="ffm-row ffm-row-line">
                  <span className="ffm-dep"><b>Dependant {i + 1}</b>
                    <NameBadge value={sg('name')} label={`Name of dependant ${i + 1}`} onChange={(x) => set(`${sub}.name`, x)} /></span>
                  <DateBox label={`Date of birth of ${sg('name').trim() || `dependant ${i + 1}`}`} value={sg('dob')} onChange={(v) => set(`${sub}.dob`, v)} />
                  {households.length > 1 && <span className="ffm-chips">{households.map((h) => <button key={h} type="button" className={'ffm-chip' + (hh === h ? ' on' : '')} aria-pressed={hh === h} onClick={() => set(`${sub}.hh`, h)}>Household {h}</button>)}</span>}
                  <ConfirmX className="ffm-rowx" label={`Remove ${q.title(g, i)}`} confirm="Remove" onConfirm={() => dropRow(key, i, n, q.title(g, i))} />
                </div>
              );
            }
            // Income's 2nd (3rd…) job: set apart from the main job (left edge, a dotted line with "2nd Job" on it).
            if (q.k === 'src' && sg('kind') === 'Second job') {
              const slot = Number(key.split('.')[1]);
              return (
                <div key={i} className={'ffm-gline ffm-job2 ffm-blk' + (blkOn === sub ? ' on' : '')} {...blk(sub)}>
                  <b className="ffm-job2h">{['2nd', '3rd', '4th', '5th'][Array.from({ length: i }, (_, j) => v[`${key}.${j}.kind`]).filter((x) => x === 'Second job').length] ?? 'Another'} Job</b>
                  {/* Works just like the main job (Sam, 12 Dec); selected, its buttons (and Remove job) along the bottom. */}
                  <div className="ffm-job2top">
                    {field(empQ(EMPLOYMENT[0]), sub, sg)}
                    {abnLink({ slot }, sub)}
                  </div>
                  {EMPLOYMENT.slice(1).filter((x) => x.k !== 'src').map((x) => (x.t === 'note' && x.tucked && !sg(x.k) && !sg(x.k + '#open')) ? null : field(empQ(x), sub, sg))}
                  {blkOn === sub && blkBar({ slot }, sub, blkX('Remove this job', () => dropRow(key, i, n, 'Second job')))}
                </div>
              );
            }
            // Other income: its own block like a 2nd job (Sam, 13 Dec), not part of a job. On the dotted line, a pill picks
            // what it is (Centrelink, Child Support, Other Income). Under it a box per payment: its type typed in, a line,
            // $, × (a note joined under it while you're in it, gone once left empty). More of the same kind (two Centrelink
            // payments) sit together under one heading, where the first one is. One added before with its period or
            // details filled in keeps its own layout, so nothing in it is hidden.
            const oiKind = (j: number) => { const k = v[`${key}.${j}.kind`] ?? ''; return k === 'Government' ? 'Centrelink' : k; };
            const oiNew = (j: number) => q.k === 'src' && isOtherInc(v[`${key}.${j}.kind`] ?? '') && !['per', 'what', 'from'].some((k) => v[`${key}.${j}.${k}`]);
            if (oiNew(i)) {
              const kind = oiKind(i);
              const group = kind === OTHER_NEW ? [i] : Array.from({ length: n }, (_, j) => j).filter((j) => oiNew(j) && oiKind(j) === kind);
              if (group[0] !== i) return null;   // shown with the first of its kind
              const card = (j: number) => {
                const sb = `${key}.${j}`, gj: Get = (k) => v[`${sb}.${k}`] ?? '';
                const what = gj('kindx') || (kind === OTHER_NEW ? 'Other income' : oiName(kind));
                // Its note shows when written in, or while its block is selected (a click or focus in the box selects it; Sam, 13 Dec).
                const noteOn = !!(gj('note').replace(/<[^>]*>|&nbsp;/g, '').trim() || blkOn === `${key}.${i}#oi`);
                return (
                  // Box and note are one block: the note joined under the box, the same width.
                  <div key={j} className={'ffm-othcard' + (noteOn ? ' noted' : '')}>
                    <div className="ffm-q">
                      <span className="ffm-in w-s ffm-in-lead ffm-othbox">
                        {/* Its type typed in (e.g. Family Tax Benefit A): white while empty to show it's to type in, then grey like the
                            Occupation label (Sam, 13 Dec); a line, then $. Anything can go in the $ ("200 /fn"), numbers get commas. */}
                        <span className={'ffm-grow ffm-othtype' + (gj('kindx').trim() ? ' set' : '')} data-v={gj('kindx') || 'Type'}><input size={1} aria-label={`${kind === OTHER_NEW ? 'Other income' : oiName(kind)}: type`} placeholder="Type" value={gj('kindx')} onChange={(e) => set(`${sb}.kindx`, e.target.value)} /></span>
                        {!gj('kindx').trim() && <span className="ffm-boxsep" aria-hidden="true" />}
                        <i>$</i>
                        <span className="ffm-grow" data-v={gj('amt')}><input size={1} aria-label={`${what}: amount`} value={gj('amt')} onChange={(e) => set(`${sb}.amt`, commasIn(e.target.value))} /></span>
                        {/* A lone payment goes with the block's bin; with two or more, each has its × (Sam, 13 Dec). */}
                        {group.length > 1 && <ConfirmX className="ffm-propx" label="Remove this income" confirm="Remove" onConfirm={() => dropRow(key, j, n, what)} />}
                      </span>
                    </div>
                    {noteOn && field({ t: 'note', k: 'note', label: 'Notes', tucked: true, still: true }, sb, gj)}
                  </div>
                );
              };
              const gid = `${key}.${i}#oi`;
              // + another of the same kind (a second Centrelink payment), straight into this group.
              const another = () => { const m = Number(v[`${key}#`] ?? '0'); setV((o) => ({ ...o, [`${key}#`]: String(m + 1), [`${key}.${m}.kind`]: kind })); };
              return (
              <div key={i} className={'ffm-gline ffm-job2 ffm-othinc ffm-blk' + (blkOn === gid ? ' on' : '')} {...blk(gid)}>
              {/* "Select" as a white pill until picked; then plain bold words like a heading, the pill back on hover (Sam, 13 Dec).
                  Changing it moves the whole group. Other Income: just its heading, no dropdown (Sam, 13 Dec). */}
              {kind === 'Other' ? <b className="ffm-job2h">{oiName(kind)}</b>
              : <span className={'ffm-job2h ffm-incpillw' + (kind === OTHER_NEW ? '' : ' set')}><select className="ffm-incpill" aria-label="Other income: what it is" value={kind}
                onChange={(e) => { const k = e.target.value; setV((o) => { const m = { ...o }; for (const j of group) m[`${key}.${j}.kind`] = k; return m; }); }}>
                <option value={OTHER_NEW} hidden>Select</option>
                {[...OTHER_INC, ...(kind === 'Dividends' ? [kind] : [])].map((o) => <option key={o} value={o}>{oiName(o)}</option>)}   {/* an older Dividends keeps its name */}
              </select></span>}
              <div className="ffm-othgroup">{group.map(card)}</div>   {/* one column: boxes of a group the same width */}
              {blkOn === gid && <div className="ffm-blkbar">{kind !== OTHER_NEW && <button type="button" onClick={another}>+ Another {kind === 'Other' ? 'Income' : oiName(kind)}</button>}
                {blkX(`Remove ${kind === OTHER_NEW ? 'this income' : oiName(kind)}`, () => {
                  const before = v;
                  setV((o) => { let m = o; for (const j of [...group].reverse()) m = withoutRow(m, key, j); return { ...m, [`${key}#`]: String(n - group.length) }; });
                  toast(`${kind === OTHER_NEW ? 'Income' : oiName(kind)} removed`, () => setV(before));
                })}</div>}
              </div>
            ); }
            // A property: one line in the dependant's look (Sam, 12 Dec): grey "Property 1", its type typed in (OO, INV…;
            // OO when added), a line, the address (with its lookup, copy and search), × at the right. The rest under it.
            if (q.k === 'list') {
              const title = q.title(g, i), bits = q.qs.filter((qq): qq is Input => qq.k !== 'use' && qq.k !== 'address' && qq.t === 'text');
              const keys = (qq: Input) => [qq.k, ...(qq.also ? [qq.also.k] : [])];
              const eq = sg('lender#open') || sg('lender') || sg('owing') ? usableEquity(sg('value'), sg('owing')) : null;
              const yld = sg('inc') ? rentalYield(sg('value'), sg('inc')) : null;
              const shown = (qq: Input) => !qq.addable || !!sg(qq.k + '#open') || keys(qq).some((k) => sg(k));
              const noteOn = !!(sg('note') || sg('note#open'));
              const more: [string, string][] = [...bits.filter((qq) => !shown(qq)).map((qq): [string, string] => [qq.k, qq.addable!]), ...(noteOn ? [] : [['note', 'Note'] as [string, string]])];
              // A block, as applicants' and income's are (Sam, 13 Dec): hover shows it, a click selects it; selected, its
              // add buttons sit on its lower edge and a bin on its corner (no + square, no × in the address).
              const on = blkOn === sub;
              return (
                <div key={i} className={'ffm-row ffm-row-blk ffm-row-prop ffm-blk' + (on ? ' on' : '')} {...blk(sub)}>
                  <div className="ffm-q wide ffm-q-addr ffm-q-propline">
                    <AddressBox value={sg('address')} onChange={(x) => set(`${sub}.address`, x)}
                      lead={<><span className="ffm-boxlead">{title}</span>
                        <input className="ffm-proptype" size={3} value={sg('use')} placeholder="Type" aria-label={`${title}: type (OO, INV…)`} onChange={(e) => set(`${sub}.use`, e.target.value)} />
                        <span className="ffm-boxsep" aria-hidden="true" /></>} />
                  </div>
                  <div className="ffm-propbits">
                    {bits.filter(shown).flatMap((qq) => [
                    <label key={qq.k} className={`ffm-in ffm-propbit ffm-propbit-${qq.k}`}><span className="ffm-boxlead">{tc(qq.label)}</span>
                      {/* A $ box (Value, Balance): the $ is there already, numbers get their commas as typed. */}
                      {qq.dollar && <i>$</i>}
                      <input value={sg(qq.k)} placeholder={qq.hint} autoFocus={propNew.current === `${sub}.${qq.k}`} autoComplete="off" aria-label={`${title}: ${tc(qq.label)}`} onChange={(e) => set(`${sub}.${qq.k}`, qq.dollar ? commasIn(e.target.value) : e.target.value)} />
                      {qq.also && <><span className="ffm-boxsep" aria-hidden="true" />
                        {qq.also.dollar && <i>$</i>}
                        <input value={sg(qq.also.k)} placeholder={qq.also.hint} autoComplete="off" aria-label={`${title}: ${qq.also.label}`} onChange={(e) => set(`${sub}.${qq.also!.k}`, qq.also!.dollar ? commasIn(e.target.value) : e.target.value)} /></>}
                      {/* One added from the + can be taken off again (asks first; Undo brings its words back). */}
                      {qq.addable && <ConfirmX className="ffm-propx" label={`Remove ${tc(qq.label)} from ${title}`} confirm="Remove" onConfirm={() => {
                        const was = Object.fromEntries(keys(qq).map((k) => [`${sub}.${k}`, sg(k)]).filter(([, x]) => x.trim()));
                        setV((o) => { const nx = { ...o }; for (const k of keys(qq)) delete nx[`${sub}.${k}`]; delete nx[`${sub}.${qq.k}#open`]; return nx; });
                        if (Object.keys(was).length) toast(`${tc(qq.label)} removed`, () => setV((o) => ({ ...o, ...was })));
                      }} />}</label>,
                    // After the loan, once value and balance are both amounts: usable equity, worked out (Sam, 12 Dec).
                    qq.k === 'lender' && eq !== null && <span key="eq" className="ffm-in ffm-propbit ffm-propbit-eq" title="Usable equity: 80% of the value, less the loan balance">
                      <span className="ffm-boxlead">Equity</span><output aria-label={`${title}: usable equity`}>{eq < 0 ? '−' : ''}${Math.abs(eq).toLocaleString('en-AU')}</output></span>,
                    // After the rental income, once it and the value are amounts: gross rental yield (Sam, 15 Dec).
                    qq.k === 'inc' && yld !== null && <span key="yld" className="ffm-in ffm-propbit ffm-propbit-eq" title="Gross rental yield: a year's rent over the value">
                      <span className="ffm-boxlead">Yield</span><output aria-label={`${title}: rental yield`}>{yld.toFixed(2)}%</output></span>])}
                    {/* Notes: the applicants' note box on a line of its own (Sam, 12 Dec); × takes it off, with Undo. */}
                    {noteOn && <div className="ffm-pnote">
                      <RichBox autoFocus={propNew.current === `${sub}.note`} value={sg('note')} label={`${title}: notes`} placeholder="Note" onChange={(h) => set(`${sub}.note`, h)} />
                      <ConfirmX className="ffm-notex" label={`Remove the note on ${title}`} confirm="Remove" onConfirm={() => {
                        const was = sg('note');
                        setV((o) => { const nx = { ...o }; delete nx[`${sub}.note`]; delete nx[`${sub}.note#open`]; return nx; });
                        if (was.trim()) toast('Note removed', () => setV((o) => ({ ...o, [`${sub}.note`]: was, [`${sub}.note#open`]: '1' })));
                      }} /></div>}
                  </div>
                  {on && <div className="ffm-blkbar" aria-label={`Add to ${title}`}>
                    {more.map(([k, l]) => <button key={k} type="button" onClick={() => { propNew.current = `${sub}.${k}`; set(`${sub}.${k}#open`, '1'); }}>+ {l}</button>)}
                    {blkX(`Remove ${title}`, () => dropRow(key, i, n, title))}</div>}
                </div>
              );
            }
            // A guarantor: a block like a property (Sam, 13 Dec): "Guarantor 1" as its heading, black; one box with their name (looked up in
            // S1, Linked with its link icon after the box), a line, mobile, a line, email. Its Relation last in the box. Selected: + Note and the bin.
            if (q.k === 'guar') {
              const title = `Guarantor ${i + 1}`, on = blkOn === sub, nameQ = q.qs[0] as Input, nk = `${sub}.name`;
              const noteOn = !!(sg('note') || sg('note#open'));
              const more: [string, string][] = noteOn ? [] : [['note', 'Note']];
              const drop = (k: string, what: string) => { const was = sg(k);
                setV((o) => { const nx = { ...o }; delete nx[`${sub}.${k}`]; delete nx[`${sub}.${k}#open`]; return nx; });
                if (was.trim()) toast(`${what} removed`, () => setV((o) => ({ ...o, [`${sub}.${k}`]: was, [`${sub}.${k}#open`]: '1' }))); };
              return (
                <div key={i} className={'ffm-row ffm-row-blk ffm-row-guar ffm-blk' + (on ? ' on' : '')} {...blk(sub)}>
                  <b className="ffm-guarh">{title}</b>
                  <div className="ffm-guarline">
                    <span className="ffm-in ffm-leadbox ffm-guarbox">
                      <LinkSearch kind="person" value={sg('name')} hint="Name" done={v[nk + '#ok'] === sg('name').trim()} people={people} self={id}
                        onChange={(x) => set(nk, x)} onPick={(nm, there, who) => linkIt(nameQ, nk, nm, there, who)} />
                      <span className="ffm-boxsep" aria-hidden="true" />
                      <span className="ffm-gmob"><input size={1} type="tel" autoComplete="off" placeholder="Mobile" aria-label={`${title}: mobile`} value={sg('mobile')}
                        onChange={(e) => set(`${sub}.mobile`, e.target.value)} onBlur={() => { const m = sg('mobile').trim(); if (spaceMobile(m) !== sg('mobile')) set(`${sub}.mobile`, spaceMobile(m)); }} /></span>
                      <span className="ffm-boxsep" aria-hidden="true" />
                      <span className="ffm-grow ffm-gmail" data-v={sg('email') || 'Email'}><input size={1} type="email" autoComplete="off" placeholder="Email" aria-label={`${title}: email`} value={sg('email')}
                        onChange={(e) => set(`${sub}.email`, e.target.value)} /></span>
                      {/* How they're related, the applicants' Relation list (Sam, 13 Dec): "Relation" until picked; once linked
                          it's their Connections label too. */}
                      <span className="ffm-boxsep" aria-hidden="true" />
                      <span className={'ffm-guarrel' + (sg('rel') ? '' : ' empty')}>
                        {/* As wide as the longest choice (Business Partner), so it doesn't change size when picked (Sam, 13 Dec). */}
                        <span className="ffm-seltext"><span>{sg('rel') ? tco(sg('rel')) : 'Relation'}</span>
                          <span className="ffm-relsize" aria-hidden="true">{COL_REL.t === 'chips' ? COL_REL.options.map(tco).reduce((a, b) => (b.length > a.length ? b : a), '') : ''}</span></span>
                        <select aria-label={`How ${sg('name').trim() || title} is related`} value={sg('rel')} onChange={(e) => set(`${sub}.rel`, e.target.value)}>
                          <option value="" className="ffm-optblank" disabled={!sg('rel')}>None</option><hr />
                          {(COL_REL.t === 'chips' ? (!sg('rel') || COL_REL.options.includes(sg('rel')) ? COL_REL.options : [sg('rel'), ...COL_REL.options]) : []).map((o) => <option key={o} value={o}>{tco(o)}</option>)}
                        </select>
                      </span>
                    </span>
                    {effect(nameQ, sg('name'), nk)}
                  </div>
                  {noteOn && <div className="ffm-propbits">
                    {noteOn && <div className="ffm-pnote">
                      <RichBox autoFocus={propNew.current === `${sub}.note`} value={sg('note')} label={`${title}: notes`} placeholder="Note" onChange={(h) => set(`${sub}.note`, h)} />
                      <ConfirmX className="ffm-notex" label={`Remove the note on ${title}`} confirm="Remove" onConfirm={() => drop('note', 'Note')} /></div>}
                  </div>}
                  {on && <div className="ffm-blkbar" aria-label={`Add to ${title}`}>
                    {more.map(([k, l]) => <button key={k} type="button" onClick={() => { propNew.current = `${sub}.${k}`; set(`${sub}.${k}#open`, '1'); }}>+ {l}</button>)}
                    {blkX(`Remove ${title}`, () => dropRow(key, i, n, sg('name').trim() || title))}</div>}
                </div>
              );
            }
            return (
              <div key={i} className="ffm-row">
                {q.named
                  ? <input className="ffm-rt ffm-name" value={sg('name')} placeholder={`Dependant ${i + 1}`} aria-label={`Name of dependant ${i + 1}`} onChange={(e) => set(`${sub}.name`, e.target.value)} />
                  : <span className="ffm-rt">{q.title(g, i)}</span>}
                {(n > 1 || q.zero) && <ConfirmX className="ffm-rowx" label={`Remove ${q.title(g, i)}`} confirm="Remove" onConfirm={() => dropRow(key, i, n, q.title(g, i))} />}
                {links(q.qs.flatMap((qq) => { const r = field(qq, sub, sg); return Array.isArray(r) ? r : [r]; }))}
              </div>
            );
          })}
          {q.noAdd ? null : q.k === 'src'
            ? <button type="button" className="ffm-chip ffm-addchip ffm-addhouse" onClick={() => set(`${key}#`, String(n + 1))}>{plus('Income source')}</button>
            : q.k === 'list' ? null   // + Property is in the Properties bar
            // Guarantors (and applicants) are added from the dotted circle under PEOPLE.
            : q.k === 'guar' && scope === 'app' ? null
            // + Dependant and the like: the dashed style of + Income Source, at the left.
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
      // Its name inside the box, grey, like Occupation's (Sam, 13 Dec). One that takes areas says what it holds: "Area"
      // for suburbs or postcodes; for a street address (a number then a street) "Interested in", or "Purchasing" once
      // there's a contract of sale: a click on the name switches it (kept as deal.contract, the old Fact Find's COS answer).
      <div key={key} className="ffm-q wide ffm-q-addr">
        <AddressBox value={val} areas={f.areas} onChange={(x) => set(key, x)} lead={f.areas && val.trim() && isStreet(val)
          ? <button type="button" className="ffm-boxlead ffm-leadflip" aria-pressed={v['deal.contract'] === 'Yes'} title={v['deal.contract'] === 'Yes' ? 'Contract of sale signed (click: not yet)' : 'Click once there’s a contract of sale'}
              onClick={() => set('deal.contract', v['deal.contract'] === 'Yes' ? '' : 'Yes')}>{v['deal.contract'] === 'Yes' ? 'Purchasing' : 'Interested in'}</button>
          : <span className="ffm-boxlead">{f.areas && val.trim() ? 'Area' : tc(q.label)}</span>} />
      </div>
    );
    const label = tc(f.name?.(g) ?? f.label), boxId = f.fy || q.k === 'trading' ? `ff-${key}` : undefined;   // boxId: a click on the label goes to the main answer, not the year or GST
    return (
      <label key={key} htmlFor={boxId} className={'ffm-q' + (f.wide ? ' wide' : '') + (q.k === 'years' && !val.trim() ? ' ffm-q-noten' : '')}>
        {!f.lead && <span className="ffm-l">{label}</span>}
        <span className="ffm-inrow">
        <span className={'ffm-in ' + fit(f) + (f.t === 'text' && !f.link ? ' wrap' : '') + (f.lead ? ' ffm-in-lead' : '') + (f.lead && f.link ? ' ffm-in-link' : '')
          + (q.k === 'years' && !isStartDate(val) && tenureMonths(val) !== null ? (tenureMonths(val)! >= 6 ? ' ffm-ten-ok' : ' ffm-ten-short') : '')}>
          {f.lead && <span className="ffm-lead" aria-hidden="true">{label}</span>}
          {f.fy && fyPart(key)}
          {(f.t === 'money' || f.dollar) && <i>$</i>}
          {/* The box grows with what's typed (past its usual size, up to the full width). */}
          {f.link ? <LinkSearch autoFocus={!!f.addable && !val} kind={f.link} value={val} hint={f.hint} done={v[key + '#ok'] === val.trim()} people={people} self={id}
            onChange={(x) => set(key, x)} onPick={(nm, there, who) => linkIt(f, key, nm, there, who)} />
          // Words: past the full width they carry on to a new line and the box gets taller; Enter starts a new line.
          : f.t === 'text' ? <span className="ffm-grow wrap" data-v={val || f.hint || ''}><textarea id={boxId} rows={1} data-oneline autoFocus={!!f.addable && !val} placeholder={f.hint} value={val}
              onChange={(e) => set(key, f.dollar ? commasIn(e.target.value) : e.target.value)} /></span>
          : <span className="ffm-grow" data-v={val || f.hint || ''}><input id={boxId} size={1} autoFocus={!!f.addable && !val} className={f.t === 'date' && !val ? 'ffm-noday' : undefined} type={f.t === 'date' ? 'date' : 'text'} placeholder={f.hint} inputMode={f.t === 'money' || f.t === 'number' ? 'decimal' : undefined} value={val} onChange={(e) => set(key, f.t === 'money' ? commas(e.target.value) : e.target.value)} /></span>}
          {/* Tenure typed as a start date: how long that is, worked out beside it. */}
          {/* Separated by a line, as a dependant's age is (Sam, 12 Dec); green at 6 months or more, red under. */}
          {q.k === 'years' && isStartDate(val) && tenureMonths(val) !== null && <><span className="ffm-boxsep" aria-hidden="true" />
            <span className={'ffm-tenure ' + (tenureMonths(val)! >= 6 ? 'ok' : 'short')} title="Time in the role, from the start date">{tenureText(tenureMonths(val)!)}</span></>}
          {/* Trading: registered for GST, Y or N, typed (Sam, 16 Dec); a lone y or n goes in as a capital. */}
          {q.k === 'trading' && <span className="ffm-gst"><span className="ffm-lead" aria-hidden="true">GST Rego</span>
            <span className="ffm-grow" data-v={v[key + '#gst'] || 'Y/N'}><input size={1} autoComplete="off" aria-label="GST Rego, Y or N" placeholder="Y/N" value={v[key + '#gst'] ?? ''}
              onChange={(e) => set(key + '#gst', /^[yn]$/.test(e.target.value) ? e.target.value.toUpperCase() : e.target.value)} /></span></span>}
          {f.units
            ? <select className="ffm-unit" aria-label={`${tc(f.label)} in`} value={v[key + '#u'] || 'years'} onChange={(e) => set(key + '#u', e.target.value)}>{f.units.map((u) => <option key={u}>{u}</option>)}</select>
            : f.suffix && <i className="sfx">{f.suffix}</i>}
        </span>
        {/* Base pay: always a year + super, so no "/annum + Super" (Sam, 12 Dec); its calculator sits after it, so every box starts
            on the left (Sam, 13 Dec). */}
        {f.pay && calcPop(f, key)}
        {f.sum && sumPop(key)}
        {/* Tenure: casual or contract and under 6 months in the role, a yellow warning after it (Sam, 12 Dec; after since 13 Dec). */}
        {q.k === 'years' && /^(Casual|Contract)$/.test(g('basis')) && (tenureMonths(val) ?? 99) < 6 && (
          // A click on it: what to check (Sam, 12 Dec).
          <span className="ffm-warn">
            <Pop open={warnAt === key} onClose={() => setWarnAt('')} label="Casual or contract under 6 months" className="ffm-warnpop"
              button={<button type="button" className="ffm-warnbtn" aria-expanded={warnAt === key} aria-label="Casual or contract under 6 months: what to check" title="Casual or contract under 6 months"
                onClick={(e) => { e.preventDefault(); setWarnAt(warnAt === key ? '' : key); }}>
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" fill="#F5B400" /><path d="M12 9v4M12 17h.01" stroke="#3B2A00" strokeWidth="2.2" strokeLinecap="round" /></svg>
              </button>}>
              <b>Check:</b>
              <ul><li>Industry Tenure and;</li><li>Probation</li></ul>
            </Pop>
          </span>)}
        {/* A company's: ABN Lookup by its name, companies only. */}
        {q.k === 'coname' && abnBtn(val, true)}
        {f.opens?.map(([k, l, when]) => {
          const ok = `${key.slice(0, key.lastIndexOf('.'))}.${k}`;
          return !v[ok] && !v[ok + '#open'] && (when?.(g) ?? true) && <button key={k} type="button" className="ffm-calcbtn" onClick={(e) => { e.preventDefault(); set(ok + '#open', '1'); }}>{plus(l)}</button>;
        })}
        {f.tally && (() => { const t = f.tally(g); return t && <span className="ffm-tally">{t}</span>; })()}
        {f.t === 'text' && effect(f, val, key)}
        {/* An added one (industry tenure) can be taken off again, with undo. */}
        {f.addable && <ConfirmX className="ffm-notex" label={`Remove ${tc(f.label)}`} confirm="Remove" onConfirm={() => {
          const was = val, u = v[key + '#u'];
          if (v[key + '#ok']) unlink(key, v[key + '#ok']);   // a linked employer comes off the contact too
          setV((o) => { const n = { ...o }; for (const s2 of ['', '#open', '#u', '#ok', '#id', '#rel', '#prev']) delete n[key + s2]; return n; });
          if (was.trim()) toast(`${tc(f.label)} removed`, () => setV((o) => ({ ...o, [key]: was, [key + '#open']: '1', ...(u ? { [key + '#u']: u } : {}) })));
        }} />}
        </span>
        {f.fx && val.trim() && <span className="ffm-fx">{f.fx}</span>}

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
          if (key === 'app.kids') continue;   // under each person instead
          const n = Number(v[`${key}#`] ?? (q.zero ? '0' : '1'));
          for (let i = 0; i < n; i++) {
            out.push(`${pad}- ${q.title(g, i)}`); const sub = `${key}.${i}`, sg: Get = (k) => v[`${sub}.${k}`] ?? '';
            walk(q.k === 'src' && sg('kind') === 'Second job' ? EMPLOYMENT.filter((x) => x.k !== 'src') : q.qs, sub, sg, pad + '  ');   // a second job: as the main one
          }
          continue;
        }
        if (q.t === 'show' || (scope === 'deal' && q.k === 'obj')) continue;
        if (q.t === 'hh') { if (households.length > 1) out.push(`${pad}- Household ${v[key] || '1'}`); continue; }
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
        // Trading with its GST Rego, which can be there on its own.
        const gst = key.endsWith('.trading') ? (v[key + '#gst'] ?? '').trim() : '';
        const val = v[key] || (gst && '-');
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
        if ((q as Input).dollar) { out.push(`${pad}- ${tc(q.label)}: ${withDollar(val)}`); continue; }
        const yr = (q as Input).fy ? g(q.k + '#fy').trim() : '', extra = gst ? `GST Rego: ${gst}` : yr !== 'FY' ? yr : '';
        out.push(`${pad}- ${tc((q as Input).name?.(g) ?? q.label)}: ${q.t === 'money' ? money(val) : val.split('|').map(q.t === 'chips' || q.t === 'multi' ? tco : (x: string) => x).join(', ')}${sfx ? ' ' + sfx : ''}${extra ? ` (${extra})` : ''}`);
      }
    };
    const own = solo ? '' : '  ';   // each person's lines sit under their name, when there's a name
    for (const s of SECTIONS) {
      if (s.optional && !added.has(s.k)) continue;   // an extra section (Property, Assets…) only once it's been added
      const free = s.k === 'deal' ? dealFilled(dealHtml(v)) : v[`${s.k}.text`]?.trim();
      if (s.free) {
        const t = plain(free ?? ''), head = s.k === 'deal' ? [v['deal.obj']?.trim() && `- Objective: ${v['deal.obj'].trim()}`, v['deal.when'] && `- Timeframe: ${tco(v['deal.when'])}`, v['deal.address']?.trim() && `- Property: ${v['deal.address'].trim()}`].filter(Boolean) as string[] : [];
        if (t || head.length) out.push(`${s.title}: ${made}`, ...head);
        if (t) { notesHtml.push(free!); out.push(NOTE + (notesHtml.length - 1) + '|'); }
        if (t || head.length) out.push('');
        continue;
      }
      const start = out.length;
      out.push(s.title + ':');
      if (s.each) applicants.forEach(({ name: n, slot: i }) => { if (!solo) out.push(`- ${n}`); walk(s.qs, `${s.k}.${i}`, (k) => v[`${s.k}.${i}.${k}`] ?? '', own); });
      else {
        // Applicants: each one, then what's known about them.
        if (s.k === 'app') cols.forEach((x) => {
          if (!x.name) return;
          const rel = x.slot >= 2 && pairOf(rsOf(x.slot)) !== '0' ? v[`app.more.${x.slot - 2}.rel`] : '';
          const lp = personOf(x.slot);
          const [mob, em] = lp ? [lp.mobile, lp.email] : x.slot === 1 ? [v['app.p_mobile'], v['app.p_email']] : [v[`app.more.${x.slot - 2}.mobile`], v[`app.more.${x.slot - 2}.email`]];
          out.push(`- ${x.name}`, ...[rsText(x.slot), rel && `Related: ${tco(rel)}`, households.length > 1 && `Household ${hhOf(x.slot)}`,
            isFhb(v, x.name) && 'FHB', mob?.trim() && `Mobile: ${mob.trim()}`, em?.trim() && `Email: ${em.trim()}`, v[`app.cit.${x.slot}`]?.trim() && `Citizenship: ${v[`app.cit.${x.slot}`]!.trim()}`,             ...kidsOf(x.slot).map((i, n) => { const nm = (v[`app.kids.${i}.name`] ?? '').trim(), dob = v[`app.kids.${i}.dob`] ?? '', age = ageOf(dob);
              return `Dependant: ${[nm || `Dependant ${n + 1}`, ...dobBits(dob)].join(', ')}`; })].filter(Boolean).map((l) => `  - ${l}`));
          // Their note, with its formatting (bold, bullets) kept, like the section notes.
          const lv = v[`app.living.${x.slot}`] ?? '', pn = v[`app.pn.${x.slot}`] ?? '';
          if (plain(lv)) { out.push(`  - ${LIVING}:`); notesHtml.push(lv); out.push(NOTE + (notesHtml.length - 1) + '|    '); }
          if (plain(pn)) { out.push('  - Note:'); notesHtml.push(pn); out.push(NOTE + (notesHtml.length - 1) + '|    '); }
        });
        if (s.k === 'debt') applicants.forEach(({ name: n, slot: i }) => {
          const key = `debt.${i}.list`, m = Number(v[`${key}#`] ?? '0'), none = !m && !!v[`debt.${i}.none`];
          if (!m && !none) return;
          if (!solo) out.push(`- ${n}`);
          if (none) out.push(`${own}- ${NO_DEBTS}`);
          for (let j = 0; j < m; j++) {
            const g: Get = (k) => v[`${key}.${j}.${k}`] ?? '', [, a, b] = DEBTS.find((d) => d[0] === g('kind')) ?? ['', 'Owing'];
            out.push(`${own}- ${[tco(g('kind')), g('lender').trim(), ...[[a, g('a')], [b, g('b')]].map(([l, x]) => l && x?.trim() && (!hasPeriod(x) ? `${l} ${asTyped(x)}${PM.includes(l) ? ' p.m.' : ''}` : /ly$/.test(l) ? asTyped(x) : `${l} ${asTyped(x)}`))].filter(Boolean).join(', ')}`);
            if (plain(g('note'))) { notesHtml.push(g('note')); out.push(NOTE + (notesHtml.length - 1) + `|${own}  `); }
          }
        });
        if (s.k === 'asset') applicants.forEach(({ name: n, slot: i }) => {
          const key = `asset.${i}.own`, m = Number(v[`${key}#`] ?? '0'), bank = (v[`asset.${i}.bank`] ?? '').trim();
          if (!m && !bank) return;
          if (!solo) out.push(`- ${n}`);
          if (bank) out.push(`${own}- Current Banking: ${bank}`);
          for (let j = 0; j < m; j++) {
            const g: Get = (k) => v[`${key}.${j}.${k}`] ?? '';
            out.push(`${own}- ${[(g('kind') === 'Other' && g('what').trim()) || tco(g('kind')), g('a').trim() && asTyped(g('a'))].filter(Boolean).join(': ')}`);
            if (plain(g('note'))) { notesHtml.push(g('note')); out.push(NOTE + (notesHtml.length - 1) + `|${own}  `); }
          }
        });
        walk(s.qs, s.store ?? s.k, (k) => v[`${s.store ?? s.k}.${k}`] ?? '');
      }
      if (out.length === start + 1 || (s.each && !solo && out.length === start + 1 + names.length)) out.length = start; else out.push('');
    }
    const md = v['meet.date'] ?? '', mt = v['meet.time'] ?? '';
    if (md) out.push(`Meeting Booked: ${shortWhen(md, mt)}`, `Docs Back By: ${shortWhen(docsBackBy(md), mt)}`, '');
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
  // People and Income: one line per applicant (their name first, then each answer beside the last, wrapping
  // when there's no more room). Answers nobody needs are left out.
  type GridRow = { k: string; label: string; cells: React.ReactNode[] };
  // split (Income): rows from `after` on go below the person's block, and wrap puts the block around the rest.
  const grid = (key: string, heads: React.ReactNode[], rows: GridRow[], tail?: React.ReactNode,
    split?: { after: string; wrap: (j: number, main: React.ReactNode, after: React.ReactNode) => React.ReactNode }) => {
    const norm = (n: React.ReactNode) => { const arr = (Array.isArray(n) ? n : [n]).filter((x) => x !== null && x !== false && x !== undefined); return arr.length ? links(arr) : null; };
    const live = (rs: GridRow[]) => rs.map((r) => ({ ...r, cells: r.cells.map(norm) })).filter((r) => r.cells.some(Boolean));
    // Each person is a block of two lines: their name line, then the rest (split where the "brk" row was). Side by side
    // (wide cards, styles.css), the two lines line up across the columns.
    const cut = rows.findIndex((r) => r.k === 'brk');
    const top = live(cut < 0 ? rows : rows.slice(0, cut)), rest = live(cut < 0 ? [] : rows.slice(cut + 1));
    // Side by side when the card has room for everyone in one row (Sam: never a person on a row of their own): two from
    // 600px, three from 800px (narrower, "Married to non-applicant" would wrap), four from 1000px, five or more from 1250px.
    const side = heads.length >= 2 && cardW >= [0, 0, 600, 800, 1000, 1250][Math.min(heads.length, 5)];
    return (
      <div key={key} className={'ffm-glines' + (side ? ' ffm-side' : '')}>
        {heads.map((h, j) => {
          const inMain = rest.filter((r) => r.k !== split?.after), below = rest.filter((r) => r.k === split?.after);
          const main = <>
            <div className="ffm-gline">{h != null && <div className="ffm-gh">{h}</div>}{top.map((r) => r.cells[j] && <Fragment key={r.k}>{r.cells[j]}</Fragment>)}</div>
            {inMain.some((r) => r.cells[j]) && <div className="ffm-gline">{inMain.map((r) => r.cells[j] && <Fragment key={r.k}>{r.cells[j]}</Fragment>)}</div>}
          </>;
          const after = below.some((r) => r.cells[j]) ? <div className="ffm-gline ffm-gafter">{below.map((r) => r.cells[j] && <Fragment key={r.k}>{r.cells[j]}</Fragment>)}</div> : null;
          return <div key={j} className="ffm-gperson">{split ? split.wrap(j, main, after) : main}</div>;
        })}
        {tail}
      </div>
    );
  };
  // One answer in a column, with its label (shown only when the column is a card).
  const cellQ = (label: string, node: React.ReactNode) => <div key={label} className="ffm-q"><span className="ffm-l">{label}</span>{node}</div>;
  const colField = (q: Input | Q, slot: number) => { const [qq, sc] = q.t === 'chips' ? [q, `app.more.${slot - 2}`] as const : colQ(q as Input, slot); return field(qq, sc, (k) => v[`${sc}.${k}`] ?? ''); };
  const appGrid = () => {
    const most = Math.max(...households.map(Number)) + 1;
    // Someone already married or de facto (to another applicant or to a non-applicant) isn't offered to anyone else
    // (Sam, 13 Dec); their own partner still sees them.
    const taken = (x: { slot: number }, slot: number) => /^(Married|De facto):/.test(rsOf(x.slot)) && pairOf(rsOf(x.slot)) !== String(slot);
    const rsOpts = (slot: number): [string, string][] => [
      ['Single', 'Single'],
      ...(['Married', 'De facto'] as const).flatMap((r) => [...cols.filter((x) => x.slot !== slot && !taken(x, slot)).map((x): [string, string] => [`${r}:${x.slot}`, `${r} to ${firstOf(x)}`]), [`${r}:out`, `${r} to non-applicant`] as [string, string]]),
      ['Separated', 'Separated'],
    ];
    const fhbOn = (n: string) => isFhb(v, n);
    // Each person is a block (Sam, 13 Dec): only the selected one (clicked, or the cursor in it) opens its details, with
    // its buttons and the bin.
    const pid0 = (slot: number) => `app.${slot}`;
    const isOpen = (slot: number) => blkOn === pid0(slot);
    // A person's note: folded, only once something's written in it (Sam, 13 Dec).
    const pnOn = (slot: number) => !!(v[`app.pn.${slot}`] ?? '').replace(/<[^>]*>|&nbsp;/g, '').trim() || (isOpen(slot) && !!(v[`app.pnopen.${slot}`] || v[`app.pn.${slot}`]));
    const livOn = (slot: number) => !!(v[`app.living.${slot}`] ?? '').replace(/<[^>]*>|&nbsp;/g, '').trim() || (isOpen(slot) && !!(v[`app.livingopen.${slot}`] || v[`app.living.${slot}`]));
    // Mobile and Email stay tucked away until the name is clicked, anywhere on its box or its arrow (Sam, 16 Dec): then
    // all three can be edited (that first click only opens; the next goes in to type). The arrow shuts them again.
    const isNamed = (slot: number) => isOpen(slot) && nameOn === pid0(slot);
    const openName = (slot: number) => { setBlkOn(pid0(slot)); setNameOn(pid0(slot)); };
    const peek = (slot: number) => (e: React.MouseEvent) => { if (isNamed(slot) || (e.target as Element).closest('button')) return; e.preventDefault(); openName(slot); };
    const peekKey = (slot: number) => (e: React.FocusEvent) => { if (e.target instanceof HTMLInputElement && !isNamed(slot)) openName(slot); };   // reached with Tab
    const arrow = (slot: number) => <button type="button" className={'ffm-pchip-arrow' + (isNamed(slot) ? ' up' : '')} aria-expanded={isNamed(slot)} aria-label={`${colName(slot)}: name, mobile and email`}
      onMouseDown={(e) => e.preventDefault()} onClick={() => { if (!isNamed(slot)) { openName(slot); return; } (document.activeElement as HTMLElement | null)?.blur(); setNameOn(''); }}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg></button>;
    // Saved by full name (two people can share a first name); taking it off clears an older first-name entry too.
    const flipFhb = (n: string) => { const f = n.split(' ')[0], cur = (v['app.fhb'] ?? '').split('|').filter(Boolean); set('app.fhb', (isFhb(v, n) ? cur.filter((x) => x !== n && x !== f) : [...cur, n]).join('|')); };
    // Each person's line starts with their name as a chip (typed in place). Applicant 1 is this contact, filled in already.
    // A linked person's name, mobile and email are their contact's: a change is saved to the contact (with Undo).
    const heads = cols.map((x, k) => {
      const pid = linkedId(x.slot), nm = x.slot === 0 ? name : x.name;
      // FHB: a tag inside their name chip once added from + (click it to take it off).
      const fhb = fhbOn(x.name) && <button type="button" className="ffm-pchip-tag" title="Take off FHB" aria-label={`FHB: take off for ${colName(x.slot)}`} onClick={() => flipFhb(x.name)}>FHB</button>;
      const tags = <span className="ffm-pchip-tags">{fhb}{arrow(x.slot)}</span>;
      if (pid) return <ChipBox name tag={tags} shut={!isNamed(x.slot)} onPress={peek(x.slot)} onFocusChip={peekKey(x.slot)} label={`Name of applicant ${k + 1}`} hint={`Applicant ${k + 1}`} editHint="Name" value={nm} onSave={(t) => {
        if (t === nm.trim()) return;
        // Keep their first / last split where it still fits ("Zz Dad" + "Family" → "Zz Dad" + "Smith"); else first word / the rest.
        const was = namesOf(x.slot), w = t.split(/\s+/);
        const to = was.first && (t === was.first || t.startsWith(was.first + ' ')) ? { first: was.first, last: t.slice(was.first.length).trim() }
          : was.last && t.endsWith(' ' + was.last) ? { first: t.slice(0, -was.last.length).trim(), last: was.last }
          : { first: w[0] ?? '', last: w.slice(1).join(' ') };
        void renameContact(x.slot, pid, to);
      }} />;
      // Not linked yet: the name looks up S1's contacts as it's typed, then Link / + Create contact beside it.
      const [q, sc] = colQ(COL_NAME, x.slot), key = `${sc}.${q.k}`, val = v[key] ?? '';
      return <><span className={'ffm-pchip ffm-pchip-look ffm-pchip-name' + (isNamed(x.slot) ? '' : ' shut')} onMouseDown={peek(x.slot)} onFocus={peekKey(x.slot)}><LinkSearch kind="person" value={val} hint={`Applicant ${k + 1}`} editHint="Name" done={v[key + '#ok'] === val.trim()} people={people} self={id}
        onChange={(t) => set(key, t)} onPick={(n2, there, who) => linkIt(q, key, n2, there, who)} />{tags}</span>{effect(q, val, key)}</>;
    });
    const rows: GridRow[] = [
      // Mobile, then Email under it, on their own lines under the name (Sam, 12 Dec); none while folded under the name chip.
      { k: 'contact', label: 'Mobile and email', cells: cols.map((x) => {
        if (!isNamed(x.slot)) return null;
        const chip = (f: 'mobile' | 'email') => {
          const pid = linkedId(x.slot), who = x.slot === 0 ? name : x.name, label = f === 'mobile' ? 'Mobile' : 'Email';
          const [q, sc] = colQ(f === 'mobile' ? COL_MOBILE : COL_EMAIL, x.slot), key = `${sc}.${q.k}`;
          if (!pid) return <ChipBox key={f} label={`${colName(x.slot)}’s ${f}`} hint={label} kind={f === 'mobile' ? 'tel' : 'email'} value={v[key] ?? ''} onSave={(t) => set(key, t)} />;
          const val = personOf(x.slot)?.[f] ?? '';
          return <ChipBox key={f} label={`${who}’s ${f}`} hint={label} kind={f === 'mobile' ? 'tel' : 'email'} value={val}
            onSave={(t) => { void saveContact(pid, { [f]: t }, who, val ? { [f]: val } : undefined); if (x.slot > 0) setV((o) => ({ ...o, [key]: t })); }} />;
        };
        // Under the email, once it's saved: the address as probably meant, or a domain that can't take mail (MailCheck).
        const [eq, esc] = colQ(COL_EMAIL, x.slot), ekey = `${esc}.${eq.k}`, pid = linkedId(x.slot);
        const saved = pid ? personOf(x.slot)?.email ?? '' : v[ekey] ?? '';
        const fix = emailHint(saved, x.slot === 0 ? name : x.name);
        const useFix = (t: string) => { const who = x.slot === 0 ? name : x.name; if (!pid) { set(ekey, t); return; } void saveContact(pid, { email: t }, who, { email: saved }); if (x.slot > 0) setV((o) => ({ ...o, [ekey]: t })); };
        return <span key="contact" className="ffm-pcontact">{chip('mobile')}{chip('email')}
          <MailCheck email={saved} fix={fix} onFix={useFix} dismissed={v[`app.mailok.${x.slot}`] ?? ''} onDismiss={(e) => set(`app.mailok.${x.slot}`, e)} /></span>;
      }) },
      // Relationship Status (and Relation) go on the line below.
      { k: 'brk', label: '', cells: cols.map(() => <span key="brk" className="ffm-gbreak" aria-hidden="true" />) },
      // No Household box (Sam, 12 Dec): one household unless an older Fact Find already split them (kept as saved).
      // No label: empty, the box reads "Relationship Status", and picking that again clears it.
      // Shown folded too (Sam, 13 Dec).
      { k: 'rs', label: 'Relationship', cells: cols.map((x) => <div key="rs" className="ffm-q ffm-q-bare">
        <SelBox label={`Relationship of ${colName(x.slot)}`} blank="Relationship Status" value={rsOf(x.slot)} options={rsOpts(x.slot)} onChange={(r) => setRs(x.slot, r)} /></div>) },
      // Anyone else on the loan (a parent, a sibling, a business partner…): how they're related, for their Connections link.
      // "Relation" in a grey label at the start, as Citizen's (Sam, 13 Dec); "None" in its list clears it.
      { k: 'rel', label: 'Relation', cells: cols.map((x) => isOpen(x.slot) && x.slot >= 2 && pairOf(rsOf(x.slot)) !== '0' ? <div key="rel" className="ffm-q ffm-q-bare">
        <SelBox label={`How ${colName(x.slot)} is related`} lead="Relation" blank="None" value={v[`app.more.${x.slot - 2}.rel`] ?? ''} options={COL_REL.t === 'chips' ? (COL_REL.options.includes(v[`app.more.${x.slot - 2}.rel`] ?? '') || !v[`app.more.${x.slot - 2}.rel`] ? COL_REL.options : [v[`app.more.${x.slot - 2}.rel`]!, ...COL_REL.options]).map((o): [string, string] => [o, tco(o)]) : []}
          onChange={(o) => set(`app.more.${x.slot - 2}.rel`, o)} /></div> : null) },
      // Their dependants: all in one box, one on top of the other (it grows down as more are added), in the Citizen chip's
      // look (Sam, 12 Dec): the label in a grey part ("Dependant 1", plain text) | date of birth or age |
      // the age | × (two clicks, with Undo).
      { k: 'kids', label: 'Dependants', cells: cols.map((x) => {
        // A couple's children together sit in one box, level with the same box on the partner, row for row (Sam, 13 Dec):
        // greyed on the one they weren't added to. A child unlinked from the partner sits apart, in a box of its own under.
        // Numbered down: the shared ones first (the same numbers on both), then their own; never two "Dependant 1"s.
        const p = partnerOf(x.slot), sh = sharedKidsOf(x.slot), own = kidsOf(x.slot);
        const together = p === null ? [] : [...own.filter((i) => !v[`app.kids.${i}.solo`]), ...sh].sort((a, b) => a - b);
        const apart = own.filter((i) => !together.includes(i));
        if (!together.length && !apart.length) return null;
        const title = (i: number, n: number) => (v[`app.kids.${i}.name`] ?? '').trim() || `Dependant ${n + 1}`;
        const sets = [together, apart].filter((l) => l.length).map((l, si) => l.map((i, n) => ({ i, own: !sh.includes(i), title: title(i, n + (si && together.length ? together.length : 0)) })));
        const all = sets.flat();
        const fit = <span className="ffm-kidfit" aria-hidden="true">{all.map((k) => <span key={k.i}>{k.title}</span>)}</span>;
        const box = (list: typeof all, shared: boolean) => {
          // A partner's dependants: their unlinks sit just outside the box, each level with its line, only while People is
          // open (Sam, 13 Dec).
          const links = list.some((k) => !k.own) && isOpen(x.slot) && <span className="ffm-kidlinks">{list.map((k) => (
            <span key={k.i} className="ffm-kidlink">
              {!k.own && <ConfirmX className="ffm-kidunlink" icon="unlink" label={`Unlink ${k.title} from ${colName(x.slot)}`} confirm="Unlink" onConfirm={() => {
                set(`app.kids.${k.i}.solo`, '1');
                toast(`${k.title} unlinked from ${colName(x.slot)}`, () => setV((o) => { const m = { ...o }; delete m[`app.kids.${k.i}.solo`]; return m; }));
              }} />}
            </span>))}</span>;
          return <span key={shared ? 'together' : 'apart'} className="ffm-kidswrap" data-kidset={shared ? [x.slot, p].sort().join('-') : undefined}><span className="ffm-in ffm-kidsbox">{list.map(({ i, own: mine, title: t }) => {
            const sub = `app.kids.${i}`, dob = v[`${sub}.dob`] ?? '';
            // Its label: plain text, not typed in (Sam, 12 Dec); as wide as the widest, so the grey parts line up.
            const lead = <span className="ffm-boxlead">{fit}<span>{t}</span></span>;
            // Their partner's: read only, greyed; its unlink (outside the box) takes it off this person only, with Undo.
            if (!mine) return (
              <span key={i} className="ffm-kid ffm-kid-shared" title={`Added on ${colName(p!)}: change it there`}>
                {lead}<DateBox bare readOnly label={`Date of birth of ${t} (from ${colName(p!)})`} value={dob} onChange={() => {}} />
              </span>);
            return (
              <span key={i} className="ffm-kid">
                {lead}<DateBox bare label={`Date of birth of ${t}`} value={dob} onChange={(d) => set(`${sub}.dob`, d)} />
                <ConfirmX className="ffm-kidx" label={`Remove ${t}`} confirm="Remove" onConfirm={() => dropRow('app.kids', i, kidsN, t)} />
              </span>);
          })}</span>{links}</span>;
        };
        return <span key="kids" className="ffm-kidsets">{sets.map((l, si) => box(l, si === 0 && together.length > 0))}</span>; }) },
      // Citizenship (under any dependants, Sam 13 Dec), added from + : one box, a grey "Citizen" label then free text ("Australian", "NZ", "482 visa"…).
      // It stays once added (empty too) until its × (two clicks, with Undo).
      { k: 'cit', label: 'Citizenship', cells: cols.map((x) => isOpen(x.slot) && (v[`app.citopen.${x.slot}`] || v[`app.cit.${x.slot}`])
        ? <ChipBox key="cit" lead="Citizen" label={`${colName(x.slot)}’s citizenship`} hint="" autoFocus={citNew.current === x.slot} value={v[`app.cit.${x.slot}`] ?? ''}
            onSave={(t) => set(`app.cit.${x.slot}`, t)}
            end={<ConfirmX className="ffm-citx" label={`Remove ${colName(x.slot)}’s citizenship`} confirm="Remove" onConfirm={() => {
              const was = v[`app.cit.${x.slot}`] ?? '';
              setV((o) => { const n = { ...o }; delete n[`app.cit.${x.slot}`]; delete n[`app.citopen.${x.slot}`]; return n; });
              if (was.trim()) toast('Citizenship removed', () => setV((o) => ({ ...o, [`app.cit.${x.slot}`]: was, [`app.citopen.${x.slot}`]: '1' })));
            }} />} /> : null) },
      // How they live now, and a note, each added from + (Sam, 16 Dec) and on a line of its own; × takes it off, with Undo.
      { k: 'brk2', label: '', cells: cols.map((x) => livOn(x.slot) || pnOn(x.slot)
        ? <span key="brk2" className="ffm-gbreak" aria-hidden="true" /> : null) },
      { k: 'living', label: LIVING, cells: cols.map((x) => livOn(x.slot) ? <div key="living" className="ffm-in ffm-leadbox ffm-living"><span className="ffm-boxlead">{LIVING}</span>
        <RichBox autoFocus={livNew.current === x.slot} value={v[`app.living.${x.slot}`] ?? ''} label={`${colName(x.slot)}: ${LIVING}`} placeholder="Renting, own home, with family…" onChange={(h) => set(`app.living.${x.slot}`, h)} />
        <ConfirmX className="ffm-propx" label={`Remove ${colName(x.slot)}’s current living situation`} confirm="Remove" onConfirm={() => {
          const was = v[`app.living.${x.slot}`] ?? '';
          setV((o) => { const n = { ...o }; delete n[`app.living.${x.slot}`]; delete n[`app.livingopen.${x.slot}`]; return n; });
          if (plain(was)) toast('Current living removed', () => setV((o) => ({ ...o, [`app.living.${x.slot}`]: was, [`app.livingopen.${x.slot}`]: '1' })));
        }} /></div> : null) },
      // A note about this person, added from + (× takes it off, with Undo).
      { k: 'note', label: 'Note', cells: cols.map((x) => pnOn(x.slot) ? <div key="note" className="ffm-q wide ffm-pnote">
        <RichBox autoFocus={pnNew.current === x.slot} value={v[`app.pn.${x.slot}`] ?? ''} label={`Note about ${colName(x.slot)}`} placeholder="Note" onChange={(h) => set(`app.pn.${x.slot}`, h)} />
        <ConfirmX className="ffm-notex" label={`Remove the note about ${colName(x.slot)}`} confirm="Remove" onConfirm={() => {
          const was = v[`app.pn.${x.slot}`] ?? '';
          setV((o) => { const n = { ...o }; delete n[`app.pn.${x.slot}`]; delete n[`app.pnopen.${x.slot}`]; return n; });
          if (was.trim()) toast('Note removed', () => setV((o) => ({ ...o, [`app.pn.${x.slot}`]: was, [`app.pnopen.${x.slot}`]: '1' })));
        }} /></div> : null) },
    ];
    // What can still go on a person: the list under + Add Detail, right of their name, as + Debt's (Sam, 16 Dec).
    const adds = (x: { slot: number; name: string }): [string, string][] => [
      ...(x.name && !fhbOn(x.name) ? [['fhb', 'FHB'] as [string, string]] : []),
      ...(!v[`app.citopen.${x.slot}`] && !v[`app.cit.${x.slot}`] ? [['cit', 'Citizen'] as [string, string]] : []),
      ['kid', 'Dependant'] as [string, string],
      ...(!v[`app.livingopen.${x.slot}`] && !v[`app.living.${x.slot}`] ? [['living', 'Current Living'] as [string, string]] : []),
      ...(!v[`app.pnopen.${x.slot}`] && !v[`app.pn.${x.slot}`] ? [['note', 'Note'] as [string, string]] : []),
    ];
    const add = (x: { slot: number; name: string }, k: string) => {
      if (k === 'fhb') flipFhb(x.name);
      else if (k === 'cit') { citNew.current = x.slot; set(`app.citopen.${x.slot}`, '1'); }   // shown, to type in
      else if (k === 'kid') addKid(x.slot);
      else if (k === 'living') { livNew.current = x.slot; set(`app.livingopen.${x.slot}`, '1'); }
      else if (k === 'note') { pnNew.current = x.slot; set(`app.pnopen.${x.slot}`, '1'); }
    };
    // Pressing it doesn't select the person (nothing moves as the list opens); picking from it does, to type in.
    const still = (e: React.SyntheticEvent) => e.stopPropagation();
    const addTo = (x: { slot: number; name: string }) => <div className="ffm-blkbar" onMouseDown={still} onFocus={still}>
      <select className="ffm-bb-oi" value="" aria-label={`Add a detail for ${colName(x.slot)}`} onChange={(e) => { const k = e.target.value; e.target.blur(); if (k) { setBlkOn(pid0(x.slot)); add(x, k); } }}>
        <option value="" hidden>+ Add Detail</option>
        {adds(x).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
      </select></div>;
    // applicants are added from the circle under APPLICANTS
    return grid('app', heads.map((h, j) => <Fragment key={j}>{h}{addTo(cols[j])}</Fragment>), rows, undefined, {
      after: '',
      // Each person a block: hover, click to select (their details open), a bin on its bottom edge to take them off (not
      // Applicant 1).
      wrap: (j, main) => { const x = cols[j], id = pid0(x.slot), on = blkOn === id; return (
        <div className={'ffm-blk ffm-blkmain' + (on ? ' on' : '')} {...blk(id)}>{main}
          {on && x.slot > 0 && <div className="ffm-blkbar">{blkX(`Remove ${colName(x.slot)}`, () => removeCol(x.slot))}</div>}
        </div>); },
    });
  };
  // Income: what can be added to a job (Benefits and Deductions, Additional Job, Other Income, Previous Year for the
  // self-employed, a Note), from the buttons of the selected block. The answers' labels sit inside their boxes, grey.
  const empAdds = (sc: string): [string, string][] => {
    const g: Get = (k) => v[`${sc}.${k}`] ?? '';
    return [
      ...(isPAYG(g) ? [['ben', 'Benefits'], ['ded', 'Deductions']] as [string, string][] : []),
      // a 2nd job adds only to itself; Not Working has no Additional Job (Sam, 13 Dec)
      ...(isSE(g) && !(g('taxable2') || g('taxable2#open')) ? [['taxable2', 'Previous Year'] as [string, string]] : []),
      ...(g('note') || g('note#open') || g('type') === 'Not working' ? [] : [['note', 'Note'] as [string, string]]),   // Not working's note is in its card   // a note for this job only (Sam, 12 Dec)
    ];
  };
  // kind: which Other Income (Centrelink…), picked before it's added.
  const empAdd = (sc: string, k: string, kind = OTHER_NEW) => {
    const g: Get = (x) => v[`${sc}.${x}`] ?? '';
    const n = Number(g(`${k}#`) || '0');
    if (k === 'other') {
      const m = Number(g('src#') || '0');
      // a kind they already have goes into that group, so that's the block to show
      const first = Array.from({ length: m }, (_, j) => j).find((j) => g(`src.${j}.kind`) === kind);
      setV((o) => ({ ...o, [`${sc}.src#`]: String(m + 1), [`${sc}.src.${m}.kind`]: kind }));   // its note shows while it's selected
      showAdded(`${sc}.src.${first ?? m}#oi`); return;
    }
    if (k === 'src') { setV((o) => ({ ...o, [`${sc}.src#`]: String(n + 1), [`${sc}.src.${n}.kind`]: 'Second job', [`${sc}.src.${n}.type`]: 'PAYG', [`${sc}.src.${n}.basis`]: 'Full-time' })); showAdded(`${sc}.src.${n}`); return; }
    if (k === 'ben' || k === 'ded') set(`${sc}.${k}#`, String(n + 1));
    else set(`${sc}.${k}#open`, '1');
  };
  // A selected job's buttons, along its bottom (Sam, 13 Dec): one click each to add Benefits, Deductions, Previous Year
  // (self-employed) or a Note. Another job and Other Income are added from the name's block (empHead).
  const blkBar = (x: { slot: number }, sc: string, end?: React.ReactNode) => (
    <div className="ffm-blkbar" aria-label={`Add to ${colName(x.slot)}’s income`}>
      {/* All blue, each with a plus (Sam, 13 Dec). */}
      {empAdds(sc).map(([k, l]) => <button key={k} type="button" className={'ffm-bb-' + k} onClick={() => empAdd(sc, k)}>
        + {l}</button>)}
      {end}
    </div>
  );
  // ABN Lookup in a new tab (Sam, 12 Dec): a search link only, like the address's; nothing is fetched or kept.
  // company: only the names companies are registered under, not business or trading names (Sam, 16 Dec).
  const abnBtn = (name: string, company = false) => {
    const nm = name.trim(), what = company ? 'the company' : 'their name';
    return (
      <a key="abn" className={'ffm-web' + (nm ? '' : ' off')} href={nm ? 'https://abr.business.gov.au/Search/ResultsActive?SearchText=' + encodeURIComponent(nm) + (company ? '&EntityName=True' : '') : undefined}
        target="_blank" rel="noopener noreferrer" aria-label={`Search ${nm || what} on ABN Lookup (new tab)`} title="ABN Lookup (new tab)" aria-disabled={!nm}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6" /><path d="m15 15 5 5" /></svg>
      </a>);
  };
  // Self-employed: by their own name, beside how they earn, as a sole trader's ABN is in it. A company's is beside its name instead.
  const abnLink = (x: { slot: number }, sc: string) => {
    const g: Get = (k) => v[`${sc}.${k}`] ?? '';
    return isSE(g) && !isCo(g) ? abnBtn(cols.find((c) => c.slot === x.slot)?.name ?? '') : null;
  };
  // In Income, the block's buttons do the adding: no buttons of their own beside the answers.
  const empQ = (q: Q): Q => q.t === 'pinc' ? { ...q, quietAdd: true, lead: true } : q.t === 'rows' ? { ...q, noAdd: true }
    : q.t === 'money' || q.t === 'text' ? { ...q, opens: undefined, lead: true } : q;
  // Each person's first name heads their Income (Sam, 13 Dec), with "+ Job" and "+ Payment" (Other Income,
  // its kind picked before it's added) at the right (Sam, 13 Dec: shortened). They always show (Sam, 13 Dec).
  const JOB_ICON = <svg viewBox="0 -0.5 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="7" width="18" height="13" rx="2" /><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M3 13h18" /></svg>;
  const empHead = (x: { slot: number; name: string }, sc: string) => solo ? null : (
    <div className="ffm-emphead">
      <b>{firstOf(x)}</b>
      <div className="ffm-blkbar" aria-label={`Add to ${colName(x.slot)}’s income`}>
        {/* Not working: no 2nd job */}
        {(v[`${sc}.type`] ?? '') !== 'Not working' && <button type="button" className="ffm-bb-job" onClick={(e) => { e.currentTarget.blur(); empAdd(sc, 'src'); }}>
          {JOB_ICON}+ Job</button>}
        <select className="ffm-bb-oi" value="" aria-label={`Add other payments for ${colName(x.slot)}`} onChange={(e) => { e.target.blur(); empAdd(sc, 'other', e.target.value); }}>   {/* blur: nothing held once it's added (Sam, 13 Dec) */}
          <option value="" hidden>+ Payment</option>
          {OTHER_INC.map((k) => <option key={k} value={k}>{oiName(k)}</option>)}
        </select>
      </div>
    </div>);
  const empGrid = (s: Section) => grid('emp',
    cols.map(() => null),   // the names are in empHead, above each person's blocks
    s.qs.flatMap((q): GridRow[] => {
      const row: GridRow = { k: q.k, label: tc(q.label), cells: cols.map((x) => {
        const sc = `${s.k}.${x.slot}`, key = `${sc}.${q.k}`, g: Get = (k) => v[`${sc}.${k}`] ?? '';
        // Not working: the note joins its box as one card (as Other Income's, Sam 13 Dec), there while the block is
        // selected or the note has words.
        if (g('type') === 'Not working') {
          const nq = s.qs.find((y) => y.k === 'note')!, noteOn = blkOn === sc || !!g('note');
          const nn = nq as Extract<Q, { t: 'note' }>;
          if (q.k === 'note') return null;   // in the card
          if (q.k === 'type') return <div key="type" className={'ffm-othcard ffm-nwcard' + (noteOn ? ' noted' : '')}>{field(empQ(q), sc, g)}{noteOn && field({ ...nn, still: true }, sc, g)}</div>;
        }
        if (q.t === 'note' && q.tucked && !v[key] && !v[key + '#open']) return null;   // added from +
        return field(empQ(q), sc, g);
      }) };
      // Self-employed's ABN lookup right after how they earn; their answers start on the line below.
      return q.k !== 'type' ? [row] : [row,
        { k: 'plus', label: '', cells: cols.map((x) => abnLink(x, `${s.k}.${x.slot}`)) },
        { k: 'brk', label: '', cells: cols.map((x) => v[`${s.k}.${x.slot}.type`] ? <span key="brk" className="ffm-gbreak" aria-hidden="true" /> : null) }];
    }), undefined, {
      // Each person's job is a block (selected: its buttons along the bottom); their 2nd jobs and Other Income go below it.
      after: 'src',
      wrap: (j, main, after) => { const x = cols[j], sc = `${s.k}.${x.slot}`; return <>
        {empHead(x, sc)}
        <div className={'ffm-blk ffm-blkmain' + (blkOn === sc ? ' on' : '')} {...blk(sc)}>{main}
          {/* Bin: their job's answers cleared (2nd jobs and Other Income stay). */}
          {blkOn === sc && blkBar(x, sc, blkX(`Remove ${colName(x.slot)}’s job`, () => {
            const before = v;
            setV((o) => Object.fromEntries(Object.entries(o).filter(([k]) => !k.startsWith(sc + '.') || k.startsWith(sc + '.src'))));
            toast(`${colName(x.slot)}’s job removed`, () => setV(before));
          }))}</div>
        {after}
      </>; },
    });

  // Debts, each applicant's own (Sam, 13 Dec): laid out like Income, their first name and + Debt (its kind picked from the
  // list) over their debts, one block each.
  // Assets the same way (Sam, 13 Dec): + Asset, a block per asset with its value (Other's name typed in beside it).
  // One builder for both: where they're kept, the word on +, what + offers, and each block's boxes.
  const DEBT_PICK = DEBTS.map((d) => d[0]).filter((d) => d !== 'Rent');
  const addOwn = (key: string, kind: string) => {
    const n = Number(v[`${key}#`] ?? '0');
    // its own id, kept as it moves up the list (the Net Position calculator remembers what's left out by it)
    setV((o) => ({ ...o, [`${key}#`]: String(n + 1), [`${key}.${n}.kind`]: kind, [`${key}.${n}.id`]: Math.random().toString(36).slice(2, 10) }));
    showAdded(`${key}.${n}`);
  };
  // + Debt: its kinds, then under a line "No Debts/Liabilities" (off while they have a debt; adding one clears it).
  const addDebt = (slot: number, kind: string) => { if (kind === NO_DEBTS) set(`debt.${slot}.none`, 'Yes'); else { addOwn(`debt.${slot}.list`, kind); set(`debt.${slot}.none`, ''); } };
  const noDebtsOpt = (slot: number) => <><hr /><option value={NO_DEBTS} disabled={Number(v[`debt.${slot}.list#`] ?? '0') > 0}>{NO_DEBTS}</option></>;
  // A debt or asset is one box (Sam, 16 Dec): each part its grey label, then its words or $ amount; its note joins on below.
  // Anything can go in a $ ("591.17 /f"), numbers get their commas; with how often typed in, the p.m. after it goes.
  type Part = { k: string; label: string; words?: boolean; suffix?: string };
  const oneBox = (parts: Part[], sb: string, gj: Get, of: string) => (
    <div className="ffm-in ffm-propbit ffm-onebox">{parts.map((x) => (
      <label key={x.k} className={x.words ? 'words' : undefined}><span className="ffm-boxlead">{x.label}</span>
        {!x.words && <i>$</i>}
        <input value={gj(x.k)} autoComplete="off" aria-label={`${of}: ${x.label}`} onChange={(e) => set(`${sb}.${x.k}`, x.words ? e.target.value : commasIn(e.target.value.replace(/^\s*\$\s*/, '')))} />
        {x.suffix && !hasPeriod(gj(x.k)) && <i className="sfx">{x.suffix}</i>}</label>))}</div>);
  const perPerson = (sec: 'debt' | 'asset', list: string, word: string, picks: string[], boxes: (kind: string) => Part[], name: (kind: string, gj: Get) => string, first?: (slot: number) => React.ReactNode) => {
    const keyOf = (slot: number) => `${sec}.${slot}.${list}`;
    const head = (x: { slot: number; name: string }) => solo ? null : (
      <div className="ffm-emphead">
        <b>{firstOf(x)}</b>
        <div className="ffm-blkbar" aria-label={`Add to ${colName(x.slot)}’s ${word.toLowerCase()}s`}>
          <select className="ffm-bb-oi" value="" aria-label={`Add ${/^[AEIOU]/.test(word) ? 'an' : 'a'} ${word.toLowerCase()} for ${colName(x.slot)}`} onChange={(e) => { e.target.blur(); if (e.target.value) (sec === 'debt' ? addDebt(x.slot, e.target.value) : addOwn(keyOf(x.slot), e.target.value)); }}>
            <option value="" hidden>+ {word}</option>
            {picks.map((k) => <option key={k} value={k}>{tco(k)}</option>)}{sec === 'debt' && noDebtsOpt(x.slot)}
          </select>
        </div>
      </div>);
    return grid(sec, cols.map(() => null), [
      { k: 'brk', label: '', cells: cols.map(() => null) },
      { k: 'list', label: '', cells: cols.map((x) => {
        const key = keyOf(x.slot), n = Number(v[`${key}#`] ?? '0');
        if (!n && sec === 'debt' && v[`debt.${x.slot}.none`]) return (
          <span key="list" className="ffm-kindtag ffm-nodebt">{NO_DEBTS}
            <button type="button" className="pf-copy" aria-label={`Remove ${NO_DEBTS}`} title="Remove" onClick={() => set(`debt.${x.slot}.none`, '')}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg></button></span>);
        if (!n && !first) return null;
        return <div key="list" className="ffm-rows">{first?.(x.slot)}{Array.from({ length: n }, (_, j) => {
          const sb = `${key}.${j}`, gj: Get = (k) => v[`${sb}.${k}`] ?? '', kind = gj('kind'), on = blkOn === sb;
          // its note shows when written in, or while the block is selected (as Other Income's)
          const noteOn = on || !!plain(gj('note'));
          return (
            <div key={j} className={'ffm-gline ffm-job2 ffm-debt ffm-blk' + (on ? ' on' : '')} {...blk(sb)}>
              <b className="ffm-job2h">{tco(kind)}</b>
              <div className={'ffm-othcard ffm-onecard' + (noteOn ? ' noted' : '')}>
                {oneBox(boxes(kind), sb, gj, tco(kind))}
                {noteOn && field({ t: 'note', k: 'note', label: 'Notes', tucked: true, still: true }, sb, gj)}
              </div>
              {on && <div className="ffm-blkbar">{blkX(`Remove ${name(kind, gj)}`, () => { setBlkOn(''); dropRow(key, j, n, name(kind, gj)); })}</div>}
            </div>);
        })}</div>;
      }) },
    ], undefined, { after: 'list', wrap: (j, _main, after) => <>{head(cols[j])}{after}</> });
  };
  const debtGrid = () => perPerson('debt', 'list', 'Debt', DEBT_PICK, (kind) => { const [, a, b] = DEBTS.find((d) => d[0] === kind) ?? ['', 'Owing'];
    return [...(LENT.includes(kind) ? [{ k: 'lender', label: 'Lender', words: true }] : []), ...[['a', a], ['b', b]].flatMap(([k, l]) => (k && l ? [{ k, label: l, suffix: PM.includes(l) ? 'p.m.' : undefined }] : []))]; }, (kind) => tco(kind));
  const assetGrid = () => perPerson('asset', 'own', 'Asset', ASSETS, (kind) => [...(kind === 'Other' ? [{ k: 'what', label: 'What', words: true }] : []), { k: 'a', label: 'Value' }],
    (kind, gj) => (kind === 'Other' && gj('what').trim()) || tco(kind),
    (slot) => <div className="ffm-bankrow">{field({ t: 'text', k: 'bank', label: 'Current Banking', lead: true }, `asset.${slot}`, (k) => v[`asset.${slot}.${k}`] ?? '')}</div>);

  // One applicant: what + adds to Income, Assets or Debts, on the section's bar. Income's are Job (solid) and Payment
  // (second: outlined, with a dropdown arrow), as beside a name (Sam, 16 Dec).
  const PLUS_ICON = <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>;
  const barPick = (k: string, word: string, options: [string, string][], pick: (kind: string) => void, second = false, last?: React.ReactNode) => (
    <span className={'ffm-hbtn ffm-addpick' + (second ? ' second' : '')}>{second ? <>+ {word}<svg className="ffm-hcaret" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg></> : <>{PLUS_ICON}{word}</>}
      <select aria-label={`Add ${word.toLowerCase()}`} value="" onChange={(e) => { e.target.blur(); if (e.target.value) { unfold(k); pick(e.target.value); } }}>
        <option value="" hidden />{options.map(([o, l]) => <option key={o} value={o}>{l}</option>)}{last}</select></span>);
  const soloAdd = (k: string) => !solo ? null : k === 'emp' ? <span className="ffm-hadd">
      {v['emp.0.type'] !== 'Not working' && <button type="button" className="ffm-hbtn" aria-label="Add job" onClick={(e) => { e.currentTarget.blur(); unfold(k); empAdd('emp.0', 'src'); }}>{JOB_ICON}+ Job</button>}
      {barPick(k, 'Payment', OTHER_INC.map((o) => [o, oiName(o)]), (o) => empAdd('emp.0', 'other', o), true)}</span>
    : k === 'asset' ? <span className="ffm-hadd">{barPick(k, 'Asset', ASSETS.map((o) => [o, tco(o)]), (o) => addOwn('asset.0.own', o))}</span>
    : k === 'debt' ? <span className="ffm-hadd">{barPick(k, 'Debt', DEBT_PICK.map((o) => [o, tco(o)]), (o) => addDebt(0, o), false, noDebtsOpt(0))}</span> : null;

  // A section shown inside another (Money in the Summary, before its notes box).
  // A refinance (Sam, 16 Dec): with "Refi" in the Objective, a quiet link after the address's search button hides the
  // purchase fields (Property, Desired Purchase, Deposit), leaving Net Position, and shows them again from beside it. What's in
  // them is kept, and they come back if the Objective no longer says Refi.
  const refi = /\brefi/i.test(v['deal.obj'] ?? ''), noBuy = refi && v['deal.nobuy'] === '1';
  const buyLink = refi && <button key="buy" type="button" className="ffm-buylink" onClick={() => set('deal.nobuy', noBuy ? '' : '1')}>{noBuy ? 'Show' : 'Hide'} purchase fields</button>;
  const inside = (k: string) => SECTIONS.filter((x) => x.inside === k).map((x) => { const xp = x.store ?? x.k, xg: Get = (kk) => v[`${xp}.${kk}`] ?? '';
    return <div key={x.k} className={`ffm-sumpart ffm-sumpart-${x.k}`} role="group" aria-label={x.title}>{x.qs.filter((q) => !(noBuy && x.k === 'snap') || q.k === 'cash').map((q) => field(q, xp, xg))}{noBuy && x.k === 'snap' && buyLink}</div>; });
  if (!c) return null;
  if (saveState.s === 'loading') return <div className="ffm"><p className="ffm-opening">Opening the Fact Find…</p></div>;
  const today = new Date().toLocaleDateString('en-AU', { day: '2-digit', month: '2-digit', year: '2-digit' }).replace(/\//g, '.');
  // When the Fact Find was made: the day the opportunity came in (the Fact Find starts with it).
  const made = r?.received_on ? r.received_on.slice(0, 10).split('-').reverse().map((x, i) => (i === 2 ? x.slice(2) : x)).join('.') : today;
  return (
    <div className="ffm">
      <div className="ffm-card" ref={cardRef}>
      {saveState.s === 'conflict' && (
        <div className="imp-problem conflict ffm-conflict" role="alert">
          This Fact Find was changed on another device since you opened it.
          <button type="button" className="btn sm" onClick={theirs}>Show that version</button>
          <button type="button" className="btn sm" onClick={() => void save(true)}>Keep what’s here</button>
        </div>
      )}
      {/* Top right of the card: how saving is going, One at a time, and Copy for EFFI. */}
      <div className="ffm-tools" ref={(el) => { if (!el) return; const card = el.parentElement!; const fit = () => card.style.setProperty('--ffm-tools-w', el.offsetWidth + 'px');
        fit(); if (!(el as any)._ro) { (el as any)._ro = new ResizeObserver(fit); (el as any)._ro.observe(el); } }}>
        {/* How saving is going. */}
        <span className={'ffm-save ' + saveState.s} role="status" aria-live="polite">{saveState.s === 'idle' ? 'Saves as you type'
          : saveState.s === 'saving' ? 'Saving…' : saveState.s === 'error' ? 'Not saved yet. Trying again…' : saveState.s === 'conflict' ? 'Not saved' : lastAt ? <><span className="ffm-save-l">{savedWords(lastAt).long}</span><span className="ffm-save-s">{savedWords(lastAt).short}</span></> : 'Saved'}</span>
        <button type="button" className="pf-cog sm" aria-label={allOpen ? 'Fold all sections' : 'Open all sections'} title={allOpen ? 'Fold all' : 'Open all'} onClick={flipAll}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d={allOpen ? 'M7 4l5 5 5-5M7 20l5-5 5 5' : 'M7 9l5-5 5 5M7 15l5 5 5-5'} /></svg>
        </button>
        <button type="button" className={'pf-cog sm' + (oneOpen ? ' on' : '')} aria-pressed={oneOpen} aria-label="One section open at a time" title={oneOpen ? 'One section open at a time: on' : 'One section open at a time'} onClick={flipOne}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 5h16M4 19h16" /><rect x="4" y="9" width="16" height="6" rx="1.5" /></svg>
        </button>
        <button type="button" className="pf-cog sm" aria-label="Copy for EFFI" title="Copy for EFFI" onClick={() => setPreview(true)}>
          <svg viewBox="0.45 -0.05 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15V5a1 1 0 0 1 1-1h10" /></svg>
        </button>
      </div>
      {SECTIONS.filter((s) => (!s.optional || added.has(s.k)) && !s.inside && !s.next).flatMap((s) => [s, ...SECTIONS.filter((x) => x.next === s.k)]).map((s) => {
        // Each section under its heading bar (Sam, 13 Dec: the tabs back); a click on the bar folds it, its summary then
        // beside the name. Applicants' + Person and Properties' + Property sit at the bar's right.
        const pre = s.store ?? s.k;
        const g: Get = (k) => v[`${pre}.${k}`] ?? '';
        const open = !shut.has(s.k);
        const sum = open ? '' : s.summary(g, cols.map((x) => x.name), cols.map((x) => x.slot));
        // Nothing added yet. Properties, and one applicant's Debts, then have nothing else to show, so they say so.
        const n = (k: string) => Number(v[`${k}#`] ?? '0');
        const bare = s.k === 'prop' ? !n('asset.list') : s.k === 'debt' ? !cols.some((x) => n(`debt.${x.slot}.list`) || v[`debt.${x.slot}.none`]) && !plain(v['debt.note'] ?? '')
          : s.k === 'asset' && !cols.some((x) => n(`asset.${x.slot}.own`));
        const none = !bare ? '' : s.k === 'prop' ? 'No properties yet' : s.k === 'debt' && solo ? 'No debts yet' : '';
        const flip = () => { setNudge(!open && bare ? s.k : ''); if (open) setShut((o) => new Set(o).add(s.k)); else unfold(s.k); };
        return (
          <section key={s.k} className={`ffm-sec ffm-sec-${s.k}${s.each || s.k === 'debt' || s.k === 'asset' ? ' ffm-ppl' : ''}${open ? ' open' : ''}${open && bare && nudge === s.k ? ' nudge' : ''}`} aria-labelledby={`ffm-h-${s.k}`}>
            <button type="button" className="ffm-h" id={`ffm-h-${s.k}`} aria-expanded={open} onClick={flip}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
              <b>{s.title}</b>{sum && <span className="ffm-sum">{sum}</span>}
            </button>
            {/* At the bar's right, a solid button with its icon (the + in the drawing) and word (Sam, 13 Dec). */}
            {s.k === 'prop' && <span className="ffm-hadd"><button type="button" className="ffm-hbtn" onClick={() => { const key = 'asset.list', n = Number(v[`${key}#`] ?? '0'); unfold('prop');
                setV((o) => ({ ...o, [`${key}#`]: String(n + 1), [`${key}.${n}.use`]: 'OO', [`${key}.${n}.lender#open`]: '1' })); showAdded(`${key}.${n}`); }}>
                <svg viewBox="0 -0.5 25.5 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M2 13 10 6l8 7" /><path d="M4 12v9h12v-9" /><path d="M8.5 21v-4.5h3V21" /><path d="M20.5 2v6M17.5 5h6" /></svg>Property</button></span>}
            {soloAdd(s.k)}
            {s.k === 'app' && <span className="ffm-hadd"><span className="ffm-hbtn ffm-addpick">
              <svg viewBox="0 0.5 25.5 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="9" cy="8" r="4" /><path d="M2 21c0-4 3-6.5 7-6.5s7 2.5 7 6.5" /><path d="M20.5 8v6M17.5 11h6" /></svg><span>Person</span>
              <select aria-label="Add an applicant or a guarantor" value="" onChange={(e) => {
                e.target.blur(); unfold('app');
                if (e.target.value === 'app') addCol();
                else if (e.target.value === 'guar') set('app.guar#', String(Number(v['app.guar#'] ?? '0') + 1));
              }}><option value="" hidden /><option value="app">Applicant</option><option value="guar">Guarantor</option></select></span></span>}
            {open && none && <p className="ffm-none">{none}</p>}
            {open && !none && <div className="ffm-b">
              {/* The Objective: the Fact Find's title (and the opportunity's purpose), first in Summary, its Timeframe to
                  its right (Sam, 13 Dec). */}
              {s.k === 'deal' && <div className="ffm-objrow">
                <input className="ffm-title" value={v['deal.obj'] ?? ''} placeholder="Objective" aria-label="Objective" onChange={(e) => set('deal.obj', e.target.value)} />
                {s.qs.filter((q) => q.k === 'when').map((q) => field(q, pre, g))}
              </div>}
              {s.free ? <>{s.qs.filter((q) => s.k !== 'deal' || (q.k !== 'when' && !(noBuy && q.k === 'address'))).map((q) => field(q, pre, g))}{s.k === 'deal' && !noBuy && buyLink}{inside(s.k)}<RichBox free tools keepEmpty value={dealHtml(v)} label="Summary" placeholder={`Anything ${c.first_name} says, in any order.`} onChange={(x) => set('deal.text', x)} /></>
              : s.each ? empGrid(s)
              : s.k === 'debt' ? <>{debtGrid()}{plain(v['debt.note'] ?? '') && s.qs.map((q) => field(q, pre, g))}</>
              : s.k === 'asset' ? <>{assetGrid()}{plain(v['asset.note'] ?? '') && s.qs.map((q) => field(q, pre, g))}</>
              : s.k === 'app' ? <>{appGrid()}{s.qs.filter((q) => q.k !== 'kids').map((q) => field(q, pre, g))}</>
              : s.qs.map((q) => field(q, pre, g))}
              {!s.free && inside(s.k)}
            </div>}
          </section>
        );
      })}
      <MeetRow date={v['meet.date'] ?? ''} time={v['meet.time'] ?? ''} onDate={(d) => setV((o) => ({ ...o, 'meet.date': d, 'meet.time': o['meet.time'] || USUAL }))} onTime={(t) => set('meet.time', t)} onClear={() => {
        const was = { 'meet.date': v['meet.date'] ?? '', 'meet.time': v['meet.time'] ?? '' };
        setV((o) => ({ ...o, 'meet.date': '', 'meet.time': '' }));
        toast('Meeting removed', () => setV((o) => ({ ...o, ...was })));
      }} onSchedule={() => onMeet({ rec: recId, date: v['meet.date'] ?? '', time: v['meet.time'] ?? '', people: applicants.map((x) => {
        const typed = x.slot === 1 ? v['app.p_email'] : v[`app.more.${x.slot - 2}.email`];
        return { id: linkedId(x.slot) || `ff:${x.slot}`, name: x.name, email: (linkedId(x.slot) ? personOf(x.slot)?.email : typed)?.trim() || null };
      }) })} />
      {SECTIONS.some((s) => s.optional && !added.has(s.k)) && (
        <div className="ffm-addrow">
          {SECTIONS.filter((s) => s.optional && !added.has(s.k)).map((s) => <button key={s.k} type="button" className="ffm-chip ffm-addchip" onClick={() => add(s.k)}>+ {s.title}</button>)}
        </div>
      )}
      </div>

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


// The last row, under the sections and never folded (Sam, 16 Dec): when the meeting is, and beside it when the docs are
// due back, worked out (48 hours before).
function MeetRow({ date, time, onDate, onTime, onClear, onSchedule }: { onSchedule: () => void; date: string; time: string; onDate: (d: string) => void; onTime: (t: string) => void; onClear: () => void }) {
  const pick = useRef<HTMLInputElement>(null);
  return (
    <div className="ffm-meet" role="group" aria-label="Meeting Booked">
      <span className="ffm-in ffm-propbit"><span className="ffm-boxlead">Meeting Booked</span>
        <button type="button" className="ffm-meetday" title={date ? 'Change the date' : undefined} aria-label={date ? `Meeting date: ${shortWhen(date)}` : 'Pick the meeting date'} onClick={() => { const p = pick.current; if (!p) return; p.value = date; try { p.showPicker(); } catch { p.focus(); } }}>
          {date ? shortWhen(date) : <span className="ffm-meethint">Date</span>}
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="4" y="5" width="16" height="15" rx="2" /><path d="M4 10h16M9 3v4M15 3v4" /></svg>
        </button>
        <input ref={pick} type="date" className="ffm-calpick" tabIndex={-1} aria-hidden="true" onChange={(e) => { if (e.target.value) onDate(e.target.value); }} />
        {date && <><span className="ffm-boxsep" aria-hidden="true" />
          {/* 10:00 am once a date is picked (Sam, 16 Dec). */}
          <TimePick value={time} label="Meeting time" onChange={onTime} />
          <ConfirmX className="ffm-propx" label="Remove the meeting" confirm="Remove" onConfirm={onClear} /></>}
      </span>
      {date && <span className="ffm-in ffm-propbit ffm-meetdocs" title="48 hours before the meeting"><span className="ffm-boxlead">Docs Back By</span>
        <output aria-label="Docs back by">{shortWhen(docsBackBy(date), time)}</output></span>}
      {/* The Meeting pop-up, with this date, time and the applicants in it already. Less room: just its icon (styles.css). */}
      {date && <button type="button" className="ffm-hbtn ffm-sched" aria-label="Schedule Meeting" title="Schedule Meeting" onClick={onSchedule}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M3 10h18M8 3v4M16 3v4M12 12.8v5.4M9.3 15.5h5.4" /></svg><span>Schedule Meeting</span></button>}
    </div>
  );
}

// A name as a small badge beside a fixed title (Dependant 1): "+ Name" until one's added; click the badge to change
// it; emptied, it goes back to "+ Name".
function NameBadge({ value, label, onChange }: { value: string; label: string; onChange: (v: string) => void }) {
  const [edit, setEdit] = useState(false);
  if (!value.trim() && !edit) return <button type="button" className="linkbtn dark ffm-add ffm-addname" onClick={() => setEdit(true)}>+ Name</button>;
  // Once there's a name the box stays in the page, shown as a badge when not being edited: Chrome reads a typed-in
  // box disappearing as a form being sent and offers to save it ("Save ID card"), so it's never taken away.
  return (
    <span className={'ffm-namebadge' + (edit ? ' editing' : '')} data-v={value || 'Name'}>
      <input autoFocus={edit && !value} size={1} autoComplete="s1-no-autofill" aria-label={label} placeholder="Name" value={value} readOnly={!edit}
        title={edit ? undefined : 'Change name'} onFocus={() => setEdit(true)} onChange={(e) => onChange(e.target.value)}
        onBlur={() => { if (value !== value.trim()) onChange(value.trim()); setEdit(false); }} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === 'Escape') (e.target as HTMLInputElement).blur(); }} />
    </span>
  );
}

// Tenure from a start date: months under a year ("4mths"), then years to one decimal ("1.3yrs").
const tenureText = (m: number) => (m < 12 ? `${m}mth${m === 1 ? '' : 's'}` : yrs(m));
// bare: no box of its own (it sits inside a bigger one, as a dependant's does), as two parts: the age on the left, the
// date of birth on the right (Sam, 13 Dec). Either can be typed in and the other works itself out: an age gives "~2023",
// a date gives the age. Still one value saved (the date, or the age as given).
function DateBox({ value, onChange, label, bare, readOnly }: { value: string; onChange: (v: string) => void; label: string; bare?: boolean; readOnly?: boolean }) {
  const show = (v: string) => (bare && AGE.test(v) ? '' : DATE_SHOW(v));
  const [t, setT] = useState(() => show(value));
  useEffect(() => { if (dobOf(t) !== value) setT(show(value)); }, [value]); // eslint-disable-line react-hooks/exhaustive-deps
  const [ta, setTa] = useState<string | null>(null);   // the age being typed (null: not in the age part)
  const pick = useRef<HTMLInputElement>(null);
  // An age typed in: once the cursor leaves, the box says roughly when they were born ("~2023") and the age goes on the
  // right, where a date's age goes (Sam, 13 Dec). Back in the box, it's the age again, to change.
  const [focus, setFocus] = useState(false);
  // Taken away while being typed in (its person folding): an age or date typed is saved, as on click-away.
  const live = useRef({ t, value, onChange });
  live.current = { t, value, onChange };
  useEffect(() => () => { const l = live.current, d = dobOf(l.t); if (d && d !== l.value) l.onChange(d); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const aged = !focus && AGE.test(value);
  const bad = !!t.trim() && !dobOf(t), calc = aged ? ageOf(value) : dobCalc(dobOf(t));
  const tag = calc && <span className="ffm-kindtag ffm-age" title={aged ? 'Age, as given' : AGE.test(dobOf(t)) ? 'Roughly when they were born' : /^\d{4}$/.test(dobOf(t)) ? 'Age today, from the year only' : 'Age today'}>{calc}</span>;
  if (bare) {
    const dobBad = !!t.trim() && !dobOf(t);
    return (
      <span className={'ffm-datebox bare' + (dobBad ? ' bad' : '')}>
        {/* The age saves as it's typed ("3", "3yrs", "18 months"); away, it reads as worked out ("3yrs"). */}
        <input className="ffm-agein" value={ta ?? (value ? ageOf(value) : '')} readOnly={readOnly} placeholder={readOnly ? '' : 'Age'} aria-label={`${label}: age`} autoComplete="s1-no-autofill"
          onFocus={() => setTa(value ? ageOf(value) : '')} onBlur={() => setTa(null)}
          onChange={(e) => { const v = e.target.value.slice(0, 12); setTa(v); const a = ageIn(v); if (a) { onChange(a); setT(''); } else if (!v.trim() && AGE.test(value)) onChange(''); }}
          onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />
        <span className="ffm-boxsep" aria-hidden="true" />
        <input value={!focus && AGE.test(value) ? `~${bornYear(value)}` : t} readOnly={readOnly} onFocus={() => setFocus(true)} placeholder={readOnly ? '' : 'DOB'} aria-label={`${label}: date`} aria-invalid={dobBad || undefined} autoComplete="s1-no-autofill"
          title={AGE.test(value) ? 'Roughly when they were born, from the age' : undefined}
          onChange={(e) => { const v = e.target.value.slice(0, 16); setT(v); const d = dateOf(v); if (d || (!v.trim() && !AGE.test(value))) onChange(d); }}
          onBlur={() => { setFocus(false); const d = dobOf(t); if (d) { if (d !== value) onChange(d); setT(show(d)); } }}
          onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />
      </span>
    );
  }
  return (<>
    <span className={'ffm-in w-s ffm-datebox' + (bad ? ' bad' : '')}>
      {/* A date saves as it's typed; an age ("12yrs", "12") when you leave the box (so "12/04/…" isn't taken for 12 on the way). */}
      <input value={aged ? `~${bornYear(value)}` : t} readOnly={readOnly} onFocus={() => setFocus(true)} placeholder={readOnly ? '' : 'DOB or age'} aria-label={label} aria-invalid={bad || undefined} autoComplete="s1-no-autofill"
        onChange={(e) => { const v = e.target.value.slice(0, 16); setT(v); const d = dateOf(v); if (d || !v.trim()) onChange(d); }}
        onBlur={() => { setFocus(false); const d = dobOf(t); if (d) { if (d !== value) onChange(d); setT(DATE_SHOW(d)); } }}
        onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />
      <><button type="button" className="ffm-cal" aria-label={`${label}: pick from a calendar`} title="Pick from a calendar"
        onClick={() => { const p = pick.current; if (!p) return; p.value = /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : ''; try { p.showPicker(); } catch { p.focus(); } }}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="4" y="5" width="16" height="15" rx="2" /><path d="M4 10h16M9 3v4M15 3v4" /></svg>
      </button>
      <input ref={pick} type="date" className="ffm-calpick" tabIndex={-1} aria-hidden="true" onChange={(e) => { if (e.target.value) { onChange(e.target.value); setT(DATE_SHOW(e.target.value)); } }} /></>
    </span>
    {tag}
  </>);
}

// A box for a detail kept on the contact record (a linked applicant's mobile or email): saved when you leave it.
// A chip you type in (a person's name, mobile or email): as wide as what's in it, saved when you leave it.
// editHint: what an empty chip says while it's being typed in ("Name", faint), in place of its resting hint ("Applicant 2").
// onEmpty: left empty (a chip added from + that's taken off again by clearing it). autoFocus: just added.
// lead: a grey label at the start of the same box ("Citizen"), the white part after it for typing; end: a × inside, at the right.
// onFocusIn / onFocusOut: the cursor came into / left its box.
// Under a saved email (Sam, 12–13 Dec): "Did you mean …?" for a misspelt provider or their name a letter off (one
// click uses it; worked out here, nothing sent). Otherwise S1's server asks whether the domain (only the part after
// the @) can receive mail; when it can't, a warning. Says nothing while it can't tell. Its × dismisses it for this
// address: it comes back only once the email is changed (Sam, 13 Dec).
function MailCheck({ email, fix, onFix, dismissed, onDismiss }: { email: string; fix: string | null; onFix: (t: string) => void; dismissed: string; onDismiss: (email: string) => void }) {
  const d = /^[^@\s]+@([^@\s]+\.[^@\s]+)$/.exec(email.trim().toLowerCase())?.[1] ?? '';
  const known = /^(gmail|outlook|hotmail|live|yahoo|icloud|me|bigpond|optusnet|protonmail)\.(com|net)(\.au)?$/.test(d);
  const q = useQuery({
    queryKey: ['mail-domain', d], enabled: !!d && !fix && !known, staleTime: Infinity, retry: false,
    queryFn: () => api<{ ok: 'yes' | 'no' | null }>('/api/mail-domain', { method: 'POST', json: { d } }),
  });
  const off = !!email.trim() && dismissed === email.trim().toLowerCase();
  const msg = off ? null
    : fix ? <button type="button" className="ffm-mailfix" onClick={() => onFix(fix)}>Did you mean <b>{fix}</b>?</button>
    : q.data?.ok === 'no' ? <span className="ffm-mailfix ffm-mailbad" role="status">Can’t find <b>@{d}</b>: check the spelling</span>
    : null;
  return msg && <span className="ffm-mailmsg">{msg}<button type="button" className="pf-copy ffm-mailx" aria-label="Dismiss" title="Dismiss" onClick={() => onDismiss(email.trim().toLowerCase())}>
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg></button></span>;
}

function ChipBox({ label, hint, editHint, kind, value, onSave, onEmpty, autoFocus, name, tag, lead, end, onFocusIn, onFocusOut, onPress, onFocusChip, shut }: { onPress?: (e: React.MouseEvent) => void; onFocusChip?: (e: React.FocusEvent) => void; shut?: boolean; label: string; hint: string; editHint?: string; onEmpty?: () => void; autoFocus?: boolean; lead?: string; end?: React.ReactNode; onFocusIn?: (el: HTMLElement) => void; onFocusOut?: (el: HTMLElement) => void; kind?: 'tel' | 'email'; value: string; onSave: (v: string) => void; name?: boolean; tag?: React.ReactNode }) {
  const [t, setT] = useState(value);
  const [typing, setTyping] = useState(false);
  useEffect(() => { setT(value); }, [value]);
  // Saved when the cursor leaves, and also if the box goes before that: a click outside a person folds them, which
  // takes their Mobile and Email away before they'd lose the cursor (Sam, 13 Dec: typed in, clicked away, not saved).
  const tidy = (x: string) => (kind === 'tel' ? spaceMobile(x.trim()) : x.trim());
  const last = useRef({ t, value, onSave, saved: value });
  last.current = { ...last.current, t, value, onSave };
  useEffect(() => () => { const l = last.current, n = tidy(l.t); if (n !== l.value && n !== l.saved) l.onSave(n); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const input = <input size={1} autoFocus={autoFocus} type={kind ?? 'text'} autoComplete="s1-no-autofill" aria-label={label} placeholder={typing && editHint ? editHint : hint} value={t} onChange={(e) => setT(e.target.value)}
    onFocus={(e) => { setTyping(true); onFocusIn?.(e.currentTarget); }} onBlur={(e) => { setTyping(false); onFocusOut?.(e.currentTarget); const n = tidy(t); if (n !== t) setT(n); if (n !== value) { last.current.saved = n; onSave(n); } if (!n) onEmpty?.(); }} onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') setT(value); }} />;
  // The white part starts as wide as "Australian" and grows with what's typed.
  if (lead) return <span className="ffm-pchip ffm-pchip-lead"><span className="ffm-lead" aria-hidden="true">{lead}</span><span className="ffm-leadfit" data-v={t || hint || 'Australian'}>{input}</span>{end}</span>;
  return (
    // A mobile chip is as wide as a whole number from the start (it doesn't grow as it's typed). An email chip is as
    // wide as a typical address (data-w, 20 characters) where the card has room for it (styles.css), growing for a longer one.
    <span onMouseDown={onPress} onFocus={onFocusChip} className={'ffm-pchip' + (name ? ' ffm-pchip-name' : '') + (shut ? ' shut' : '') + (tag ? ' tagged' : '')} data-w={kind === 'email' ? 'jane.smith@gmail.com' : undefined} data-v={kind === 'tel' && t.length <= 12 ? '0400 000 000' : t || hint}>
      {input}
      {tag}
    </span>
  );
}

// A dropdown whose chosen answer can wrap onto a second line (a narrow column never cuts it off): the
// answer is shown as text, with the usual pop-up list from an invisible dropdown over it. Nothing picked
// yet: the box is empty (no "Choose…" line in the list; a hidden blank lets the first choice count as picking).
// blank: what the box reads when empty (muted), listed first so picking it clears the answer.
// lead: a grey label at the start of the box, like Citizen's (then the box reads nothing while empty).
function SelBox({ label, value, options, onChange, blank, lead }: { label: string; value: string; options: [string, string][]; onChange: (v: string) => void; blank?: string; lead?: string }) {
  const shown = options.find(([k]) => k === value)?.[1] ?? '';
  return (
    <span className={'ffm-in ffm-selbox' + (value ? '' : ' empty') + (lead ? ' ffm-in-lead' : '')}>
      {lead && <span className="ffm-lead" aria-hidden="true">{lead}</span>}
      <span className={'ffm-seltext' + (!shown && blank ? ' ffm-selblank' : '')}>{shown || (lead ? '' : blank)}</span>
      <select aria-label={label} value={shown ? value : ''} onChange={(e) => onChange(e.target.value)}>
        {/* The empty wording sits apart from the answers: grey, a line under it, and not pickable while already empty. */}
        {blank ? <><option value="" className="ffm-optblank" disabled={!shown}>{blank}</option><hr /></> : !shown && <option value="" hidden />}
        {options.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
      </select>
    </span>
  );
}

// Address confirmation: type, then pick the real address from the list (looked up by
// S1's server through Esri). Not listed, like a new build? Keep what you typed.
type AddressOption = { label: string; main: string; sub: string; place?: string; key?: string };
// areas: also suburbs and postcodes. What's typed is an address when it starts with a house number ("12 Smith…");
// otherwise each part between commas is a suburb or postcode, looked up as it's typed ("Marrickville NSW, Dulwich…").
// lead: a grey label (and anything else) at the start of the same box; end: a × inside, at the right (a property's line).
function AddressBox({ value, onChange, areas, lead, end }: { value: string; onChange: (v: string) => void; areas?: boolean; lead?: React.ReactNode; end?: React.ReactNode }) {
  const areaMode = !!areas && !/^\s*(?:(?:unit|u|apt|apartment|flat|shop|suite|lot)\s*)?\d+[a-z]?(?:\s*\/\s*\d+[a-z]?)?[\s,]+[a-z]/i.test(value);
  const cut = areaMode ? value.lastIndexOf(',') + 1 : 0;
  const before = value.slice(0, cut), part = value.slice(cut).trim();
  const [opts, setOpts] = useState<AddressOption[] | null>(null);
  const [down, setDown] = useState(false);
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState(0);
  const [picked, setPicked] = useState(false);
  useEffect(() => {
    const q = part;
    if (!open || picked || q.length < 3) { setOpts(null); return; }
    let gone = false;
    const t = setTimeout(() => {
      api<{ options: AddressOption[] }>('/api/address', { method: 'POST', json: areaMode ? { q, areas: true } : { q } })
        .then((r) => { if (!gone) { setOpts(r.options); setDown(false); setAt(0); } })
        .catch(() => { if (!gone) { setOpts([]); setDown(true); } });
    }, 220);
    return () => { gone = true; clearTimeout(t); };
  }, [value, open, picked]);
  // An area picked replaces just the part being typed (earlier ones stay). A suburb comes without its postcode: it's
  // looked up and added a moment later ("Newtown VIC" → "Newtown VIC 3220"), if the box still ends with that suburb.
  const cur = useRef(value);
  cur.current = value;
  const choose = (label: string, o?: AddressOption) => {
    onChange(areaMode && before ? `${before.trimEnd()} ${label}` : label); setPicked(true); setOpen(false);
    if (!o?.place) return;
    api<{ postcode: string }>('/api/address/postcode', { method: 'POST', json: o.key ? { place: o.place, key: o.key } : { place: o.place } })
      .then(({ postcode }) => { const now = cur.current; if (postcode && now.endsWith(label)) onChange(`${now} ${postcode}`); })
      .catch(() => {});   // no postcode: the suburb and state stay as picked
  };
  const list = opts ?? [];
  // The suggestions sit on top of the page, lined up under the address box: the Fact Find's panels scroll on their
  // own and would cut a list drawn inside them (Sam, 14 Dec). They follow the box as anything scrolls or resizes,
  // and open upwards when there's more room above.
  const box = useRef<HTMLSpanElement>(null);
  const [rect, setRect] = useState<DOMRect | null>(null);
  const shown = open && !!opts;
  useLayoutEffect(() => {
    if (!shown) return;
    const place = () => { if (box.current) setRect(box.current.getBoundingClientRect()); };
    place();
    addEventListener('scroll', place, true); addEventListener('resize', place);
    return () => { removeEventListener('scroll', place, true); removeEventListener('resize', place); };
  }, [shown]);
  const listRef = useRef<HTMLUListElement>(null);
  useKeepInside(listRef, [shown, rect], { within: () => box.current });
  const up = !!rect && innerHeight - rect.bottom < 220 && rect.top > innerHeight - rect.bottom;
  const room = rect ? Math.max(120, (up ? rect.top : innerHeight - rect.bottom) - 16) : 0;
  return (
    <div className="ffm-addr">
      <span ref={box} className={'ffm-in w-full' + (picked ? ' ok' : '') + (lead ? ' ffm-leadbox' : '')}>
        {lead}
        <input value={value} placeholder={areas ? 'Address, suburb, postcode' : 'Type the address'} autoComplete="off" aria-label={areas ? 'Property: address, or suburbs or postcodes' : 'Address'} role="combobox" aria-expanded={open && !!opts}
          onChange={(e) => { onChange(e.target.value); setPicked(false); setOpen(true); }}
          onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 120)}
          onKeyDown={(e) => {
            if (!open || !opts) return;
            if (e.key === 'ArrowDown') { e.preventDefault(); setAt((i) => Math.min(i + 1, list.length)); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); setAt((i) => Math.max(i - 1, 0)); }
            else if (e.key === 'Enter') { e.preventDefault(); if (list[at]) choose(list[at].label, list[at]); else choose(part); }
            else if (e.key === 'Escape') setOpen(false);
          }} />
        {/* Copy whatever's in the box. */}
        <button type="button" className={'ffm-websm' + (value.trim() ? '' : ' off')} disabled={!value.trim()} aria-label="Copy the address" title="Copy"
          onClick={async () => { try { await navigator.clipboard.writeText(value.trim()); toast('Address copied'); } catch { toast('Couldn’t copy. Try again.'); } }}>
          <svg viewBox="0.5 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15V6a2 2 0 0 1 2-2h9" /></svg>
        </button>
        {end}
      </span>
      {/* Straight to the address's page on property.com.au, in a new tab (Sam, 12 Dec): its pages need an id only their
          search knows, so DuckDuckGo's "\" (go to the first result) finds it. With no exact page, the nearest one (street, suburb). */}
      <a className={'ffm-web' + (value.trim() ? '' : ' off')} href={value.trim() ? 'https://duckduckgo.com/?q=' + encodeURIComponent('\\' + value.trim() + ' site:property.com.au') : undefined}
        target="_blank" rel="noopener noreferrer" aria-label="Open this address on property.com.au (new tab)" title="Open on property.com.au (new tab)" aria-disabled={!value.trim()}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6" /><path d="m15 15 5 5" /></svg>
      </a>
      {shown && rect && createPortal(
        <ul ref={listRef} className="results small ffm-addr-list" role="listbox" style={{ left: rect.left, width: rect.width, maxHeight: room,
          ...(up ? { bottom: innerHeight - rect.top + 4 } : { top: rect.bottom + 4 }) }}>
          {list.map((o, i) => (
            <li key={o.label} role="option" aria-selected={i === at} onMouseDown={(e) => { e.preventDefault(); choose(o.label, o); }}><b>{o.main}</b><span>{o.sub}</span></li>
          ))}
          {down && <li className="none">Address lookup isn’t answering right now.</li>}
          <li className="pp-new" role="option" aria-selected={at === list.length} onMouseDown={(e) => { e.preventDefault(); choose(part); }}>
            <i aria-hidden="true">+</i><b>{list.length ? 'Not listed? ' : ''}Keep “{part}” as typed</b></li>
          <li className="ffm-esri">Powered by Esri</li>
        </ul>, document.body)}
    </div>
  );
}

// Rich text as plain text, parsed inert (nothing in it can run or load).
function plain(html: string) { if (!html) return ''; return toPlainText(new DOMParser().parseFromString(html, 'text/html').body).trim(); }

// Typing a person's or company's name searches Contacts as you go: matches show straight
// under the box. Click one (or arrow down to it and press Enter) to link them. Enter on its
// own does nothing, and creating someone new is only the "+ Create" button beside the box.
function LinkSearch({ kind, value, hint, editHint, done, people, self, onChange, onPick, autoFocus }: {
  autoFocus?: boolean; kind: 'person' | 'company'; value: string; hint?: string; editHint?: string; done: boolean; people: Contact[]; self: string;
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
  const listRef = useRef<HTMLUListElement>(null);
  useKeepInside(listRef, [show, opts.length], { flip: true });
  return (
    <span className="ffm-grow ffm-look" data-v={value || hint || ''}>
      <input size={1} autoFocus={autoFocus} value={value} placeholder={open && editHint ? editHint : hint} role="combobox" aria-expanded={show} aria-autocomplete="list"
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
        <ul ref={listRef} className="results small ffm-look-list" role="listbox">
          {opts.map((o, i) => (
            <li key={o.name + i} role="option" aria-selected={i === at} onMouseDown={(e) => { e.preventDefault(); choose(i); }}><b>{o.name}</b>{o.sub && <span>{o.sub}</span>}</li>
          ))}
        </ul>
      )}
    </span>
  );
}

// A small pop-up under a button (+ Source, Calc): Escape or a click outside closes it. A click on its background does
// nothing (it sits inside a field's label, which would otherwise put the cursor in that field).
function Pop({ open, onClose, button, label, className = '', children }: { open: boolean; onClose: () => void; button: React.ReactNode; label: string; className?: string; children: React.ReactNode }) {
  const box = useRef<HTMLSpanElement>(null), pop = useRef<HTMLSpanElement>(null);
  const shut = useRef(onClose); shut.current = onClose;
  useKeepInside(pop, [open], { flip: true });
  useEffect(() => {
    if (!open) return;
    const off = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) shut.current(); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') shut.current(); };
    document.addEventListener('mousedown', off); document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', off); document.removeEventListener('keydown', esc); };
  }, [open]);
  return (
    <span className="ffm-srcbtn" ref={box}>
      {button}
      {open && <span ref={pop} className={'ffm-srcpop ' + className} role="dialog" aria-label={label} onClick={(e) => { if (e.target === e.currentTarget) e.preventDefault(); }}>{children}</span>}
    </span>
  );
}

