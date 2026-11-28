// Starts the private preview copy of S1 on this Mac: the local database, the
// API and the web app. Whatever is already running is left alone.
//
// The address never changes:  http://127.0.0.1:5173
// Press Ctrl+C (or close this window) to stop what this started.
import { spawn, execFileSync } from 'node:child_process';
import net from 'node:net';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const LINK = 'http://127.0.0.1:5173';
const up = (port) => new Promise((done) => {
  const s = net.connect({ port, host: '127.0.0.1' });
  s.once('connect', () => { s.destroy(); done(true); });
  s.once('error', () => done(false));
});
const until = async (port, seconds) => { for (let i = 0; i < seconds * 2; i++) { if (await up(port)) return true; await new Promise((r) => setTimeout(r, 500)); } return false; };
const kids = [];
const start = (script) => { const k = spawn('npm', ['run', script], { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] }); kids.push(k); return k; };
const stop = () => { for (const k of kids) k.kill('SIGTERM'); };
process.on('SIGINT', () => { stop(); process.exit(0); });
process.on('SIGTERM', () => { stop(); process.exit(0); });
const fail = (what) => { console.error(`\nCouldn't start ${what}. Tell Claude what the lines above say.`); stop(); process.exit(1); };

console.log('Starting the S1 preview…');
if (!(await up(54329))) { console.log('  database'); start('db'); if (!(await until(54329, 90))) fail('the database'); }
// Bring the local database up to date with any new tables.
try { execFileSync('npm', ['run', 'migrate'], { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] }); } catch { fail('the database update'); }
if (!(await up(4000))) { console.log('  app server'); start('api'); if (!(await until(4000, 60))) fail('the app server'); }
if (!(await up(5173))) { console.log('  pages'); start('web'); if (!(await until(5173, 60))) fail('the pages'); }

console.log(`\nThe preview is running. Open this in your browser:\n\n    ${LINK}\n`);
if (!kids.length) { console.log('(It was already running, so there is nothing to keep open here.)'); process.exit(0); }
console.log('Leave this window open while you use it. Press Ctrl+C here, or close the window, to stop it.');
setInterval(() => {}, 1 << 30);
