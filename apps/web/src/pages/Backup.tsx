import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../api';

// Backup: download everything as one file. On the private preview copy the
// same file can be loaded back in, which makes the preview match live.
type Copy = { format: string; version: number; exportedAt: string; contacts: Record<string, unknown[]>; pipeline: Record<string, unknown[]>; workshop: Record<string, unknown[]> };
const when = (iso: string) => new Date(iso).toLocaleString('en-AU', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
const plural = (n: number, one: string, many = one + 's') => `${n.toLocaleString('en-AU')} ${n === 1 ? one : many}`;

export function Backup() {
  const qc = useQueryClient();
  const opts = useQuery({ queryKey: ['auth-options'], queryFn: () => api<{ google: boolean; dev: boolean; preview?: boolean }>('/api/auth/options') });
  const [confirm, setConfirm] = useState(false);       // Google needs to check it's you first
  const [note, setNote] = useState('');
  const picker = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [copy, setCopy] = useState<{ name: string; data: Copy } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState<{ contacts: number; records: number; boards: number } | null>(null);

  useEffect(() => {
    const stop = (e: DragEvent) => e.preventDefault();
    addEventListener('dragover', stop); addEventListener('drop', stop);
    return () => { removeEventListener('dragover', stop); removeEventListener('drop', stop); };
  }, []);

  const download = async () => {
    setNote(''); setConfirm(false);
    try {
      await api('/api/backup/ready');
      location.href = '/api/backup';                    // the browser saves it to Downloads
      setNote('Your copy is downloading. Look in your Downloads folder for a file starting “s1-copy”.');
    } catch (e) {
      if (e instanceof ApiError && e.status === 403) setConfirm(true);
      else setNote('Couldn’t start the download. Check your connection and try again.');
    }
  };

  const take = async (f: File | undefined) => {
    if (!f) return;
    setError(''); setDone(null); setCopy(null);
    try {
      const data = JSON.parse(await f.text()) as Copy;
      if (data?.format !== 's1-backup' || !data.contacts || !data.pipeline) throw new Error('not a copy');
      setCopy({ name: f.name, data });
    } catch { setError('That isn’t a copy downloaded from S1. Use the “s1-copy” file from your Downloads folder.'); }
  };
  const load = async () => {
    if (!copy || busy) return;
    setBusy(true); setError('');
    try {
      const r = await api<{ contacts: number; records: number; boards: number }>('/api/backup/restore', { method: 'POST', json: copy.data });
      qc.clear();                                       // everything on screen is now out of date
      setDone(r); setCopy(null);
    } catch (e) {
      setError(e instanceof ApiError && e.status === 413 ? 'That file is too big to load.' : 'Couldn’t load that copy. Nothing was changed if it failed at the first step; try again.');
    } finally { setBusy(false); }
  };

  const n = (part: Record<string, unknown[]> | undefined, key: string) => part?.[key]?.length ?? 0;
  return (
    <div className="imp">
      <section className="panel">
        <div className="panel-h"><span className="label">Download a copy</span></div>
        <div className="bk">
          <p>Everything in S1 as one file: contacts, the pipeline, Initial Call notes and Workshop boards. Keep it as your own backup{opts.data?.preview ? '' : ', or load it into the preview copy on your Mac to make it match'}.</p>
          <div className="imp-row" style={{ padding: 0 }}>
            <button type="button" className="btn primary" onClick={() => void download()}>Download a copy</button>
            {note && <span className="imp-hint">{note}</span>}
          </div>
          {confirm && (
            <div className="imp-problem conflict" role="alert" style={{ margin: 0 }}>
              Because this is everything at once, Google checks it’s you first.
              <a className="btn sm" href="/api/auth/google?stepup=1&next=backup">Confirm with Google</a>
            </div>
          )}
          <p className="imp-hint">The file isn’t encrypted. It holds your clients’ details and notes, so keep it somewhere only you can get to. Each download is logged.</p>
        </div>
      </section>

      {opts.data?.preview && (
        <section className="panel">
          <div className="panel-h"><span className="label">Load a copy</span><span className="imp-hint">Preview only. The live site has no way to do this.</span></div>
          <div className="bk">
            {done ? (
              <p className="bk-done" role="status">Loaded: {plural(done.contacts, 'contact')}, {plural(done.records, 'record')}, {plural(done.boards, 'board')}. This preview now matches the copy.</p>
            ) : copy ? (
              <>
                <p><b>{copy.name}</b> · made {when(copy.data.exportedAt)}<br />
                  {plural(n(copy.data.contacts, 'contact'), 'contact')}, {plural(n(copy.data.pipeline, 'record'), 'record')}, {plural(n(copy.data.pipeline, 'call_notes'), 'set')} of call notes, {plural(n(copy.data.workshop, 'board'), 'board')}.</p>
                <p className="imp-problem" style={{ margin: 0 }}>Loading it <b>replaces everything</b> you have in this preview with what’s in the file. The live site is not touched.</p>
                <div className="imp-row" style={{ padding: 0 }}>
                  <button type="button" className="btn primary" disabled={busy} onClick={() => void load()}>{busy ? 'Loading…' : 'Replace this preview’s data'}</button>
                  <button type="button" className="btn" disabled={busy} onClick={() => setCopy(null)}>Cancel</button>
                </div>
              </>
            ) : (
              <div className={'drop small' + (over ? ' over' : '')}
                onDragEnter={(e) => { e.preventDefault(); setOver(true); }} onDragOver={(e) => { e.preventDefault(); setOver(true); }}
                onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(false); }}
                onDrop={(e) => { e.preventDefault(); setOver(false); void take(e.dataTransfer.files?.[0]); }}>
                <input ref={picker} type="file" accept=".json,application/json" hidden onChange={(e) => { void take(e.target.files?.[0]); e.target.value = ''; }} />
                <b>Drop the “s1-copy” file here</b>
                <button type="button" className="btn" onClick={() => picker.current?.click()}>or choose it</button>
              </div>
            )}
            {error && <p className="imp-problem" role="alert" style={{ margin: 0 }}>{error}</p>}
          </div>
        </section>
      )}
    </div>
  );
}
