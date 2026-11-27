// Thin client for the S1 API. Cookies carry the session; nothing sensitive
// is kept in browser storage.
export class ApiError extends Error { constructor(public status: number, msg: string) { super(msg); } }

export async function api<T>(path: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const res = await fetch(path, {
    credentials: 'same-origin',
    ...init,
    headers: { ...(init?.json !== undefined ? { 'content-type': 'application/json' } : {}), ...(init?.headers ?? {}) },
    body: init?.json !== undefined ? JSON.stringify(init.json) : init?.body,
  });
  if (!res.ok) throw new ApiError(res.status, (await res.json().catch(() => ({}))).error ?? res.statusText);
  return res.json() as Promise<T>;
}

export type Me = { id: string; name: string; email: string };
export type Status = { grp: string; name: string; colour: string; n: number };
export type Group = { key: string; label: string; statuses: Status[] };
export type Rec = {
  id: string; name: string; grp: string; status: string; bucket: string | null; value: string | null;
  purpose: string | null; source: string | null; referrer: string | null; credit_analyst: string | null;
  loan_processor: string | null; received_on: string; call_attempts: number; next_step: string | null;
};
export type Contact = {
  id: string; first_name: string; last_name: string; mobile: string | null; email: string | null;
  business: string | null; category: string | null; badges: string[]; email_consent: boolean;
};
