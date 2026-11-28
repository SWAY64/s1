import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, type Me } from './api';
import { Pipeline } from './pages/Pipeline';
import { Contacts } from './pages/Contacts';
import { RecordPage } from './pages/Record';
import { ImportPage } from './pages/Import';
import { CallPage } from './pages/Call';
import { WorkshopPage } from './pages/Workshop';
import { Reports } from './pages/Reports';
import { Search } from './components/Search';
import { NewLead } from './components/NewLead';
import { ContactSheet } from './components/ContactSheet';
import { useRoute, go } from './router';

const NAV = [
  ['pipeline', 'Pipeline'],
  ['contacts', 'Contacts'],
  ['reports', 'Reports'],
  ['import', 'Import'],
] as const;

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
  const opts = useQuery({ queryKey: ['auth-options'], queryFn: () => api<{ google: boolean; dev: boolean }>('/api/auth/options') });
  const signinError = new URLSearchParams(location.search).get('signin');
  const [newLead, setNewLead] = useState(false);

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
    <div className="app">
      <aside className="rail" aria-label="Main">
        <div className="brand">
          <div className="logo"><img src="/logo.png" alt="" /></div>
          <div><b>S1</b><small>Way Group</small></div>
        </div>
        <nav className="nav">
          {NAV.map(([r, label]) => (
            <button key={r} aria-current={route.page === r || (r === 'pipeline' && (route.page === 'record' || route.page === 'call' || route.page === 'workshop')) ? 'page' : undefined} onClick={() => go(r)}>{label}</button>
          ))}
        </nav>
        <div className="rail-foot">
          <div>{me.data?.name}</div>
          <button className="linkbtn" onClick={async () => { await api('/api/auth/logout', { method: 'POST' }); qc.clear(); location.href = '/'; }}>Sign out</button>
        </div>
      </aside>
      <div className="main">
        <header className="topbar">
          <Search />
          <button type="button" className="btn primary" onClick={() => setNewLead(true)}>+ New lead</button>
        </header>
        <main className={'view' + (route.page === 'record' ? ' flush' : '')}>
          {route.page === 'record' && route.id ? <RecordPage key={route.id} id={route.id} /> : route.page === 'call' && route.id ? <CallPage key={route.id} id={route.id} /> : route.page === 'workshop' && route.id ? <WorkshopPage key={route.id} id={route.id} /> : route.page === 'contacts' ? <Contacts /> : route.page === 'import' ? <ImportPage /> : route.page === 'reports' ? <Reports /> : <Pipeline key={route.id ?? ''} group={route.id} />}
        </main>
      </div>
      <ContactSheet />
      {newLead && <NewLead onClose={() => setNewLead(false)} />}
    </div>
  );
}
