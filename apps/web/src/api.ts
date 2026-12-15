// Thin client for the S1 API. Cookies carry the session; nothing sensitive
// is kept in browser storage.
export class ApiError extends Error { constructor(public status: number, msg: string, public body: any = {}) { super(msg); } }

export async function api<T>(path: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const res = await fetch(path, {
    credentials: 'same-origin',
    ...init,
    headers: { ...(init?.json !== undefined ? { 'content-type': 'application/json' } : {}), ...(init?.headers ?? {}) },
    body: init?.json !== undefined ? JSON.stringify(init.json) : init?.body,
  });
  if (!res.ok) { const b = await res.json().catch(() => ({})); throw new ApiError(res.status, b.error ?? res.statusText, b); }
  return res.json() as Promise<T>;
}

export type Me = { id: string; name: string; email: string };
export type Status = { grp: string; name: string; colour: string; n: number; copies?: number };   // copies: Leads · Qualified also counts qualified ones that moved on
export type Group = { key: string; label: string; statuses: Status[] };
export type Rec = {
  id: string; name: string; grp: string; status: string; bucket: string | null; value: string | null;
  purpose: string | null; source: string | null; referrer: string | null; credit_analyst: string | null;
  loan_processor: string | null; received_on: string; call_attempts: number; next_step: string | null;
  contact_id?: string; referrer_contact_id?: string | null; applicant?: string; co?: { id: string; name: string }[]; guar?: { id: string; name: string }[];   // primary applicant, and anyone applying with them
  quickli?: { name: string; url: string }[];   // links to its scenarios in Quickli
  ff_filled?: boolean;   // its Fact Find has something in it
  now?: { grp: string; status: string };   // on the Leads board: a qualified one that has moved on, and where it is now
};
export type Contact = {
  id: string; first_name: string; last_name: string; mobile: string | null; email: string | null;
  business: string | null; category: string | null; badges: string[]; email_consent: boolean;
  location?: string | null; suburb?: string | null; state?: string | null;
};

export type Score = { age: number; value: number; bucket: number; docs: number; attempts: number; total: number };
export type RecDetail = Rec & {
  contact_id: string; referrer_contact_id: string | null; referrer_text?: string | null; source_company_id?: string | null; referral_fee: string | null; referral_fee_paid_on: string | null;
  lender: string | null; in_effi: boolean; docs_returned_days: number | null; days: number; has_call_notes: boolean; score: Score;
  lodged_on: string | null; settled_on: string | null; loan_id: string | null; broker: string | null; referral_fee_payable: boolean;
};
export type Activity =
  | { kind: 'note'; id: string; at: string; body: string; type?: 'note' | 'call' | 'meeting' | 'booked' | 'sms' | 'email'; written?: string; draft?: string | null; pinned_at?: string | null; contact_id?: string; record_id?: string }   // pinned_at: pinned to the top of the activity; draft: an edit not saved yet; contact_id / record_id: whose note it is (when it's here because it tags this person)
  | { kind: 'status'; id: string; at: string; from_grp: string | null; from_status: string | null; to_grp: string; to_status: string }
  | { kind: 'call'; id: string; at: string };
export type Method = { id: string; kind: 'email' | 'phone'; label: string; value: string };
export type ContactDetail = Contact & {
  location: string | null; phone: string | null; suburb: string | null; state: string | null; industry: string | null;
  status: string | null; birthday: string | null; notes: string | null;
  position: string | null; business_type: string | null; website: string | null; city: string | null;
  mobile_label: string | null; phone_label: string | null; email_label: string | null; methods: Method[]; in_effi: boolean; effi_url: string | null; effi_email: string | null; consent_at: string | null; consent_source: string | null;
  referral_terms: { fee_type: 'pct' | 'flat' | 'none' | 'tbc'; rate_pct: string | null; amount: string | null; paid_when: string | null; agreement?: boolean; notes?: string | null } | null;
};
export type Relationship = { id: string; label: string; direction: 'out' | 'in'; contact_id: string; name: string; business: string | null; mobile?: string | null; email?: string | null;
  gender?: 'F' | 'M' | null };   // only as S1 has been told by the words used for them (Daughter, Brother…)
export type ImportResult = {
  dryRun: boolean; batch: string | null; headings: string[]; samples: string[]; headerLine: number;
  fields: { key: string; label: string }[]; mapping: (string | null)[];
  statusValues?: { value: string; n: number; to: string; matched: boolean }[]; defaultStatus?: string; problem?: string;
  totals: { label: string; n: number; tone: 'good' | 'plain' | 'warn'; tag?: string }[];
  warnings: { line: number; text: string; tag?: string }[]; warningsTotal: number;
  rows: { line: number; name: string; action: string; detail: string }[];
};
export type ImportKind = { key: string; label: string; to: string; order: number };
export type ImportPart = { id: string; kind: string | null; title: string | null; firstLine: number; lastLine: number; rows: number; csv: string };
export type Inspection = { layout: 'blocks' | 'column' | 'single'; typeColumn: string | null; parts: ImportPart[]; kinds: ImportKind[] };
export type SearchHit = {
  id: string; name: string; business: string | null; category: string | null; mobile: string | null; email: string | null; badges: string[];
  records: { id: string; grp: string; grpLabel: string; status: string; hasNotes?: boolean }[];
  hasNotes?: boolean;   // already has a Fact Find (from the batch name match)
};
