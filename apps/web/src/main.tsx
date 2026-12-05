import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { App } from './App';
import './styles.css';
import './noAutofill';   // keeps Chrome's saved names and addresses from popping up
import './undo';   // Ctrl+Z / ⌘Z undoes the last change
import './links';   // a link in a note opens without opening the note
import { warmReader } from './autofill';

const qc = new QueryClient({ defaultOptions: { queries: { staleTime: 15_000, retry: 1 } } });

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={qc}><App /></QueryClientProvider>
  </StrictMode>,
);

// Auto-Fill's screenshot reader is fetched a few seconds after S1 opens (quietly, when the browser is idle), so
// it still works in a tab that was open before a release.
setTimeout(() => (window.requestIdleCallback ?? ((f: () => void) => f()))(() => warmReader()), 4000);
