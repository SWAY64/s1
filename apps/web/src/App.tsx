import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, type Me } from './api';
import { Pipeline } from './pages/Pipeline';
import { Contacts } from './pages/Contacts';

const NAV = [
  ['pipeline', 'Pipeline'],
  ['contacts', 'Contacts'],
] as const;
type Route = (typeof NAV)[number][0];

export function App() {
  const qc = useQueryClient();
  const me = useQuery({ queryKey: ['me'], queryFn: () => api<Me>('/api/auth/me'), retry: false });
  const [route, setRoute] = useState<Route>('pipeline');

  if (me.isLoading) return null;
  if (me.error instanceof ApiError && me.error.status === 401) {
    return (
      <div className="signin">
        <div className="card">
          <div className="logo"><img src="/logo.png" alt="" /></div>
          <h1 style={{ color: '#fff' }}>S1</h1>
          {/* Google sign-in replaces this button before go-live. */}
          <button className="btn primary" onClick={async () => { await api('/api/dev/login', { method: 'POST' }); qc.invalidateQueries({ queryKey: ['me'] }); }}>
            Sign in (development)
          </button>
          <span style={{ color: 'var(--on-rail-muted)', fontSize: 12 }}>Local test data only</span>
        </div>
      </div>
    );
  }

  return (
    <div className="app">
      <aside className="rail" aria-label="Main">
        <div className="brand">
          <div className="logo"><img src="/logo.png" alt="" /></div>
          <div><b>S1</b><small>The Way Team</small></div>
        </div>
        <nav className="nav">
          {NAV.map(([r, label]) => (
            <button key={r} aria-current={route === r ? 'page' : undefined} onClick={() => setRoute(r)}>{label}</button>
          ))}
        </nav>
        <div className="rail-foot">{me.data?.name} · local build</div>
      </aside>
      <div className="main">
        <header className="topbar">
          <input className="search" placeholder="Search clients, referrers, actions" aria-label="Search" />
          <button className="btn primary">+ New lead</button>
        </header>
        <main className="view">{route === 'pipeline' ? <Pipeline /> : <Contacts />}</main>
      </div>
    </div>
  );
}
