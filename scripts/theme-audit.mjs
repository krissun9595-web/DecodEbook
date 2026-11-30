#!/usr/bin/env node
// Token-contract audit (docs/UI_UX_DESIGN_SYSTEM.md §3.1): every chrome color must go
// through theme tokens (void/fg/neon/zinc vars). This flags raw literals that would break
// non-cyber themes. Whitelisted: LandingPage (standalone marketing design), text-white on
// colored accent bg (white-on-red STOP etc.), bg-black/NN image scrims.
import { readFileSync } from 'fs';
import { execSync } from 'child_process';
const files = execSync("git ls-files 'components/**/*.tsx' 'App.tsx'").toString().trim().split('\n')
  .filter(f => !f.includes('LandingPage'));
const ACCENT_BG = /(bg-neon-|hover:bg-neon-|bg-rose-[456]|hover:bg-rose-[456]|bg-emerald-[456]|bg-amber-[456]|btn-stop|bg-gradient)/;
let bad = 0;
for (const f of files) {
  readFileSync(f, 'utf8').split('\n').forEach((raw, i) => {
    const ln = raw.replace(/\/\/.*$/, ''); // ignore comments
    const hits = [];
    if (/text-white/.test(ln) && !ACCENT_BG.test(ln)) hits.push('text-white');
    if (/(?<![-/\w])bg-black(?![-/\w])/.test(ln)) hits.push('bg-black');
    if (/ring-white|(?<!\/)border-white(?!\/)/.test(ln)) hits.push('ring/border-white');
    if (/#00f3ff|#00F3FF|rgba\(0, ?243, ?255/.test(ln)) hits.push('literal-cyan');
    if (/#ff003c|#FF003C|rgba\(255, ?0, ?60/.test(ln)) hits.push('literal-red');
    if (/(text|bg|border)-cyan-[0-9]/.test(ln)) hits.push('raw-cyan-scale');
    if (hits.length) { bad++; console.log(`${f}:${i + 1} [${hits.join(',')}] ${ln.trim().slice(0, 100)}`); }
  });
}
console.log(bad === 0 ? 'THEME AUDIT CLEAN' : `THEME AUDIT: ${bad} violation(s)`);
process.exit(bad === 0 ? 0 : 1);
