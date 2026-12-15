import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { App } from './App';
import './styles.css';
import './noAutofill';   // keeps Chrome's saved names and addresses from popping up
import './undo';   // Ctrl+Z / ⌘Z undoes the last change
import './links';   // a link in a note opens without opening the note
import { warmReader } from './autofill';

// The local preview (npm run dev) looks unmistakably different from live S1, so work never goes into the wrong
// copy by mistake (Sam, 15 Dec 2026). Built releases never run this.
if (import.meta.env.DEV) {
  document.documentElement.classList.add('is-local');
  document.title = 'LOCAL · ' + document.title;
  new MutationObserver(() => { if (!document.title.startsWith('LOCAL')) document.title = 'LOCAL · ' + document.title; })
    .observe(document.querySelector('title')!, { childList: true });
  const tag = document.createElement('div');
  tag.className = 'local-tag';
  tag.textContent = 'LOCAL COPY · NOT LIVE';
  document.body.append(tag);
}

const qc = new QueryClient({ defaultOptions: { queries: { staleTime: 15_000, retry: 1 } } });

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={qc}><App /></QueryClientProvider>
  </StrictMode>,
);

// Auto-Fill's screenshot reader is fetched a few seconds after S1 opens (quietly, when the browser is idle), so
// it still works in a tab that was open before a release.
setTimeout(() => (window.requestIdleCallback ?? ((f: () => void) => f()))(() => warmReader()), 4000);
