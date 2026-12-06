// Type gate with a FROZEN BASELINE: pre-existing errors (85 at adoption, 2026-12-06) are known
// fingerprints; any NEW type error fails the build. Fingerprints drop line/col numbers so code
// motion doesn't churn the baseline. Refresh after intentional cleanups: node scripts/check-types.mjs --update
import { execSync } from 'child_process';
import { readFileSync, writeFileSync, existsSync } from 'fs';

let out = '';
try { out = execSync('npx tsc --noEmit', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); }
catch (e) { out = (e.stdout || '') + (e.stderr || ''); }
const fps = [...new Set(out.split('\n')
  .filter(l => / error TS/.test(l))
  .map(l => l.replace(/\(\d+,\d+\)/, '').trim()))].sort();

const BASE = new URL('./.tsc-baseline.json', import.meta.url).pathname;
if (process.argv.includes('--update') || !existsSync(BASE)) {
  writeFileSync(BASE, JSON.stringify(fps, null, 1));
  console.log(`[check-types] baseline written: ${fps.length} known fingerprints`);
  process.exit(0);
}
const base = new Set(JSON.parse(readFileSync(BASE, 'utf8')));
const fresh = fps.filter(f => !base.has(f));
if (fresh.length) {
  console.error(`[check-types] ${fresh.length} NEW type error(s):\n` + fresh.join('\n'));
  process.exit(1);
}
console.log(`[check-types] clean — ${fps.length} known, 0 new`);
