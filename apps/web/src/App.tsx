import { useEffect, useRef, useState } from 'react';
import { useViewScroll } from './place';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, type Me } from './api';
import { Pipeline } from './pages/Pipeline';
import { BinPage } from './pages/Bin';
import { Contacts } from './pages/Contacts';
import { RecordPage } from './pages/Record';
import { ImportPage } from './pages/Import';
import { Reports } from './pages/Reports';
import { LoanBook } from './pages/LoanBook';
import { ContactPage, TOOLS, type Tool } from './pages/ContactPage';
import { Search } from './components/Search';
import { NewLead } from './components/NewLead';
import { ContactSheet } from './components/ContactSheet';
import { TopActions, type AddKind } from './components/TopActions';
import { startCreate, useCreate } from './create';
import { NewContact } from './components/NewContact';
import { NewNote } from './components/NewNote';
import { Assistant } from './components/Assistant';
import { PullRefresh } from './components/PullRefresh';
import { useRoute, go, useTitle } from './router';
const TITLES: Record<string, string> = { loanbook: 'Loan Book', contacts: 'Contacts', reports: 'Reports', import: 'Import', bin: 'Recently deleted', backup: 'Backup' };

const NAV = [
  ['pipeline', 'Pipeline'],
  ['loanbook', 'Loan Book'],
  ['contacts', 'Contacts'],
  ['reports', 'Reports'],
  ['import', 'Import'],
  ['bin', 'Recently deleted'],
] as const;

// A phone (Sam, 18 Dec): a slim bar along the bottom, Instagram-style, in place of the left panel. Import and
// Recently deleted are in its ☰ menu (top left), with the assistant and account.
const TABS = ['pipeline', 'contacts', 'loanbook', 'reports'] as const;

// Menu icons, one per module.
const ICON: Record<string, React.ReactNode> = {
  pipeline: <><rect x="3" y="4" width="5" height="16" rx="1.5" /><rect x="10" y="4" width="5" height="11" rx="1.5" /><rect x="17" y="4" width="4" height="7" rx="1.5" /></>,
  contacts: <><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20a6.5 6.5 0 0 1 13 0" /><path d="M16 4.5a3.5 3.5 0 0 1 0 7M18 14a6 6 0 0 1 3.5 6" /></>,
  loanbook: <><path d="M5 4.5A1.5 1.5 0 0 1 6.5 3H19v16H6.5A1.5 1.5 0 0 0 5 20.5z" /><path d="M5 20.5A1.5 1.5 0 0 0 6.5 22H19v-3M9 7.5h6M9 11h4" /></>,
  reports: <path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />,
  import: <><path d="M12 16V4m0 0-4 4m4-4 4 4" /><path d="M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3" /></>,
  bin: <path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" />,
};

// The left panel folds to icons only. The choice is remembered on this device;
// a narrow window starts folded. ⌘\ toggles it.
function useRail(): [boolean, () => void] {
  const [open, setOpen] = useState(() => {
    try { const s = localStorage.getItem('s1.rail'); if (s) return s === 'open'; } catch { /* private window: fine */ }
    return innerWidth >= 900;
  });
  const toggle = () => setOpen((o) => { try { localStorage.setItem('s1.rail', o ? 'shut' : 'open'); } catch { /* fine */ } return !o; });
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.key === '\\') { e.preventDefault(); toggle(); } };
    addEventListener('keydown', key);
    return () => removeEventListener('keydown', key);
  }, []);
  return [open, toggle];
}

// A phone's bottom bar shrinks while you scroll down the page (or a list in it) and comes back on the way up, or at the
// top (Sam, 18 Dec).
function useBarMin(): boolean {
  const [min, setMin] = useState(false);
  useEffect(() => {
    const phone = matchMedia('(max-width: 767px)');
    const last = new WeakMap<Element, number>();
    const on = (e: Event) => {
      const el = e.target instanceof Element ? e.target : document.scrollingElement;
      if (!phone.matches || !el || el.closest('.tabbar, .menu, .results, .chat')) return;
      const y = el.scrollTop, was = last.get(el) ?? y;
      last.set(el, y);
      if (y < 12) setMin(false);
      else if (y - was > 6) setMin(true);
      else if (was - y > 6) setMin(false);
    };
    addEventListener('scroll', on, { capture: true, passive: true });
    return () => removeEventListener('scroll', on, { capture: true });
  }, []);
  return min;
}

const SIGNIN_ERRORS: Record<string, string> = {
  cancelled: 'Sign-in was cancelled.',
  expired: 'That sign-in link expired. Please try again.',
  not_allowed: 'That Google account isn’t allowed to use S1.',
  invalid: 'Google’s reply couldn’t be verified. Please try again.',
  google_error: 'Couldn’t reach Google. Please try again.',
  stepup_failed: 'Please confirm with your passkey to continue.',
};

export function App() {
  const qc = useQueryClient();
  const me = useQuery({ queryKey: ['me'], queryFn: () => api<Me>('/api/auth/me'), retry: false });
  const route = useRoute();
  useTitle(TITLES[route.page]);
  const opts = useQuery({ queryKey: ['auth-options'], queryFn: () => api<{ google: boolean; dev: boolean }>('/api/auth/options') });
  const signinError = new URLSearchParams(location.search).get('signin');
  const create = useCreate();
  const adding = create.kind;
  const setAdding = (k: AddKind | null) => startCreate(k);
  const [chat, setChat] = useState(false);
  const view = useRef<HTMLElement>(null);
  // Each page's scroll is kept and put back when you return (Pipeline keeps its own two panes).
  useViewScroll(view, route.page === 'record' || TOOLS.has(route.page) ? `${route.page}/${route.id}` : route.page);
  const onClient = route.page === 'record';
  const onPerson = route.page === 'contact' || TOOLS.has(route.page);   // Fact Find, Doc Request, Workshop and Scenario are a person's
  const [railOpen, toggleRail] = useRail();
  const barMin = useBarMin();

  if (me.isLoading) return null;
  if (me.error instanceof ApiError && me.error.status === 401) {
    return (
      <div className="signin">
        <div className="card">
          <div className="logo"><img src="/logo.png" alt="" /></div>
          <h1 style={{ color: '#fff' }}>S1</h1>
          {signinError && <p className="signin-error" role="alert">{SIGNIN_ERRORS[signinError] ?? 'Sign-in didn’t work. Please try again.'}</p>}
          {opts.data?.google && (
            <a className="btn google" href="/api/auth/google">
              <svg viewBox="0 0 48 48" width="18" height="18" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.6 5.4 2.7 13.3l7.9 6.1C12.5 13.6 17.8 9.5 24 9.5z"/><path fill="#4285F4" d="M46.1 24.6c0-1.6-.1-3.1-.4-4.6H24v9h12.4c-.5 2.9-2.2 5.3-4.6 6.9l7.2 5.6c4.2-3.9 7.1-9.6 7.1-16.9z"/><path fill="#FBBC05" d="M10.6 28.6c-.5-1.4-.8-3-.8-4.6s.3-3.2.8-4.6l-7.9-6.1C1 16.6 0 20.2 0 24s1 7.4 2.7 10.7l7.9-6.1z"/><path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.2-5.6c-2 1.4-4.7 2.3-8.7 2.3-6.2 0-11.5-4.1-13.4-9.9l-7.9 6.1C6.6 42.6 14.6 48 24 48z"/></svg>
              Sign in with Google
            </a>
          )}
          {opts.data?.dev && (
            <button className="btn primary" onClick={async () => { await api('/api/dev/login', { method: 'POST' }); qc.invalidateQueries({ queryKey: ['me'] }); }}>
              Sign in (development)
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className={'app' + (railOpen ? '' : ' collapsed') + (adding ? ' paneled' : '')}>
      {/* The top row is its own bar across the whole window: brand, search, actions. It never changes. */}
      <header className="topbar">
        <div className="brand">
          <div className="logo"><img src="/logo.png" alt="" /></div>
          <div className="bt"><b>S1</b><small>Way Group</small></div>
        </div>
        <Search />
        <TopActions name={me.data?.name ?? ''} email={me.data?.email ?? ''} onAdd={setAdding} onChat={() => setChat((c) => !c)} chatOpen={chat}
          onSignOut={async () => { await api('/api/auth/logout', { method: 'POST' }); qc.clear(); location.href = '/'; }} />
      </header>
      {/* Sits on the panel's edge at a fixed height, so it never moves up or down when the panel folds. */}
      <button type="button" className="railtog" aria-expanded={railOpen} aria-label={railOpen ? 'Fold the menu' : 'Open the menu'} title={railOpen ? 'Fold the menu (⌘\\)' : 'Open the menu (⌘\\)'} onClick={toggleRail}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m15 6-6 6 6 6" /></svg>
      </button>
      <aside className="rail" aria-label="Main">
        <nav className="nav">
          {NAV.map(([r, label]) => (
            <button key={r} aria-current={route.page === r || (r === 'pipeline' && onClient) || (r === 'contacts' && onPerson) ? 'page' : undefined} title={railOpen ? undefined : label} aria-label={label} onClick={() => go(r)}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{ICON[r]}</svg>
              <span className="lbl">{label}</span>
            </button>
          ))}
        </nav>
      </aside>
      {/* A phone (Sam, 18 Dec): the page's name in the top bar, between ☰ and + (a person's page puts their name there). */}
      {(route.page === 'pipeline' || TITLES[route.page]) && <h1 className="toptitle phone-only">{route.page === 'pipeline' ? 'Pipeline' : TITLES[route.page]}</h1>}
      <PullRefresh />
      <nav className={'tabbar' + (barMin ? ' min' : '')} aria-label="Main">
        {TABS.map((r) => (
          <button key={r} type="button" aria-current={route.page === r || (r === 'pipeline' && onClient) || (r === 'contacts' && onPerson) ? 'page' : undefined} aria-label={NAV.find(([k]) => k === r)![1]} onClick={() => go(r)}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{ICON[r]}</svg>
          </button>
        ))}
        {/* Opens the search at the top of the screen (focused straight away, so the keyboard comes up). */}
        <button type="button" aria-label="Search" onClick={() => document.querySelector<HTMLInputElement>('.searchbox .search')?.focus()}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m20 20-4-4" /></svg>
        </button>
      </nav>
      <div className="main">
        <main ref={view} className={'view' + (route.page === 'pipeline' ? ' soft' : route.page === 'contact' || route.page === 'record' || route.page === 'bin' ? ' tint' : '')}>
          {route.page === 'record' && route.id ? <RecordPage key={route.id} id={route.id} /> : (route.page === 'contact' || TOOLS.has(route.page)) && route.id ? <ContactPage key={route.id} id={route.id} open={TOOLS.has(route.page) ? route.page as Tool : undefined} /> : route.page === 'contacts' ? <Contacts /> : route.page === 'import' ? <ImportPage /> : route.page === 'reports' ? <Reports /> : route.page === 'loanbook' ? <LoanBook /> : route.page === 'bin' ? <BinPage /> : <Pipeline key={route.id ?? ''} group={route.id} />}
        </main>
      </div>
      <ContactSheet />
      {chat && <Assistant onClose={() => setChat(false)} />}
      {adding === 'lead' && <NewLead key={create.n} preset={create.preset} onClose={() => setAdding(null)} />}
      {/* Preview only: the new contact and company forms (a mock, nothing saves). The live site keeps the current form. */}
      {(adding === 'contact' || adding === 'company') && <NewContact company={adding === 'company'} onClose={() => setAdding(null)} />}
      {adding === 'note' && <NewNote key={create.n} draftId={create.preset?.draft} onClose={() => setAdding(null)} />}
    </div>
  );
}
