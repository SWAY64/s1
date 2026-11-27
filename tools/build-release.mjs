// Builds one release package: release/s1-<date>-<commit>.tar.gz
//
// Inside: the web app (static files), the API bundled into single files (no
// npm install happens on the server), the migrations, and the install script.
// Prints the package's SHA-256: the server refuses to install a package whose
// checksum doesn't match, so nothing altered in transit can run.
//
// Refuses to build from uncommitted changes, so every release maps to a commit.
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const sh = (cmd, args, opts = {}) => (execFileSync(cmd, args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], ...opts }) ?? '').trim();

const dirty = sh('git', ['status', '--porcelain']);
if (dirty && !process.argv.includes('--allow-dirty')) {
  console.error('There are uncommitted changes. Commit first, so the release matches a commit.\n' + dirty);
  process.exit(1);
}
const commit = sh('git', ['rev-parse', '--short', 'HEAD']);
const stamp = new Date().toISOString().slice(0, 10).replaceAll('-', '');
const name = `s1-${stamp}-${commit}${dirty ? '-dirty' : ''}`;
const stage = join(root, 'release', name);
rmSync(stage, { recursive: true, force: true });
mkdirSync(join(stage, 'dist'), { recursive: true });

console.log('1/4  checks');
sh('node', ['tools/check-boundaries.mjs'], { stdio: 'inherit' });
sh('npm', ['-w', 'apps/api', 'run', 'typecheck'], { stdio: 'inherit' });
sh('npm', ['-w', 'apps/web', 'run', 'typecheck'], { stdio: 'inherit' });

console.log('2/4  web app');
sh('npm', ['-w', 'apps/web', 'run', 'build'], { stdio: 'inherit' });
cpSync(join(root, 'apps/web/dist'), join(stage, 'web'), { recursive: true });

console.log('3/4  API');
await build({
  entryPoints: {
    server: join(root, 'apps/api/src/server.ts'),
    migrate: join(root, 'apps/api/src/migrate.ts'),
    provision: join(root, 'apps/api/src/deploy/provision.ts'),
  },
  outdir: join(stage, 'dist'),
  outExtension: { '.js': '.mjs' },
  bundle: true, platform: 'node', target: 'node22', format: 'esm',
  external: ['pg-native', 'pg-cloudflare'],
  // Some dependencies still use require(); give the bundle one.
  banner: { js: "import { createRequire as __s1cr } from 'node:module'; const require = __s1cr(import.meta.url);" },
  legalComments: 'none', logLevel: 'warning',
});
cpSync(join(root, 'apps/api/migrations'), join(stage, 'migrations'), { recursive: true });
cpSync(join(root, 'deploy'), join(stage, 'deploy'), { recursive: true });
writeFileSync(join(stage, 'VERSION'), `${name}\n`);

// Safety net: no secrets or development-only files may ship.
const banned = ['.env', '.data', 'seed', 'node_modules'];
const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));
const leaked = walk(stage).filter((f) => banned.some((b) => f.slice(stage.length).split('/').includes(b)));
if (leaked.length) { console.error('Refusing to package these files:\n' + leaked.join('\n')); process.exit(1); }

console.log('4/4  package');
const tar = join(root, 'release', `${name}.tar.gz`);
sh('tar', ['-czf', tar, '-C', stage, '.'], { env: { ...process.env, COPYFILE_DISABLE: '1' } });
rmSync(stage, { recursive: true, force: true });
const sha = createHash('sha256').update(readFileSync(tar)).digest('hex');
writeFileSync(tar + '.sha256', `${sha}  ${name}.tar.gz\n`);
console.log(`\nRelease:  release/${name}.tar.gz`);
console.log(`SHA-256:  ${sha}`);
if (!existsSync(tar)) process.exit(1);
