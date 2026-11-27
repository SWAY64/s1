// Fails if any module imports another module's code. Modules may import the
// core (../../core/...) and themselves only; they talk to each other through
// events and the service registry. This keeps a fault in one module contained.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const modsDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'apps', 'api', 'src', 'modules');
const walk = (d) => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]));
let bad = 0;
for (const mod of readdirSync(modsDir)) {
  for (const file of walk(join(modsDir, mod)).filter((f) => /\.(ts|tsx|js)$/.test(f))) {
    for (const m of readFileSync(file, 'utf8').matchAll(/from\s+['"]([^'"]+)['"]/g)) {
      const spec = m[1];
      if (!spec.startsWith('.')) continue;
      const target = join(dirname(file), spec);
      const rel = relative(modsDir, target);
      if (!rel.startsWith('..') && rel.split(/[\\/]/)[0] !== mod) {
        console.error(`✗ ${relative(modsDir, file)} imports module "${rel.split(/[\\/]/)[0]}" directly (${spec})`);
        bad++;
      }
    }
  }
}
if (bad) { console.error(`${bad} module boundary violation(s).`); process.exit(1); }
console.log('✓ module boundaries clean');
