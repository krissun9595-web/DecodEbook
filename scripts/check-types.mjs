// Type gate with a FROZEN BASELINE: pre-existing errors (85 at adoption, 2026-12-06) are known
// fingerprints; any NEW type error fails the build. Fingerprints drop line/col numbers so code
// motion doesn't churn the baseline. Refresh after intentional cleanups: node scripts/check-types.mjs --update
import ts from 'typescript';
import { fileURLToPath } from 'node:url';
import { readFileSync, writeFileSync, existsSync } from 'fs';

// Read diagnostics in-process. A missing compiler, bad config or subprocess with
// empty output must never be mistaken for a successful check.
const configPath = fileURLToPath(new URL('../tsconfig.json',import.meta.url));
const host = { ...ts.sys, getCanonicalFileName: f => f, getNewLine: () => '\n' };
const config = ts.getParsedCommandLineOfConfigFile(configPath, { noEmit:true }, {
  ...host,
  onUnRecoverableConfigFileDiagnostic(d) { throw Error(ts.formatDiagnostic(d,host)); },
});
if (config.errors.length) throw Error(ts.formatDiagnostics(config.errors,host));
const program = ts.createProgram({rootNames:config.fileNames, options:config.options, projectReferences:config.projectReferences});
const diagnostics = ts.getPreEmitDiagnostics(program).filter(d=>d.category===ts.DiagnosticCategory.Error);
const fps = [...new Set(diagnostics.map(d=>ts.formatDiagnostic(d,host)
  .split('\n')[0].replace(/\(\d+,\d+\)/, '').trim()))].sort();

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
