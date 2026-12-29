// Consistency check: the static Docs page public/docs/credit-packs.html must show exactly the
// packs defined in services/planCatalog.ts (the source the app UI and the Worker use).
// Run: node scripts/check-credit-pack-docs.mjs      (exit 1 on any mismatch)
// Not wired into `npm run build` yet — add it there once it has been run green locally.
import { readFileSync } from 'fs';

const root = new URL('..', import.meta.url);
const catalogSrc = readFileSync(new URL('services/planCatalog.ts', root), 'utf8');
const html = readFileSync(new URL('public/docs/credit-packs.html', root), 'utf8');

const usd = cents => `$${(cents / 100).toFixed(2)}`;
const errors = [];

// Catalog: read the CREDIT_PACKS literal ({ type: 'S', credits: 1000, priceCents: 999 } per tier).
const block = /export const CREDIT_PACKS[^=]*=\s*\{([\s\S]*?)\n\};/.exec(catalogSrc)?.[1];
if (!block) { console.error('[check-credit-pack-docs] CREDIT_PACKS not found in services/planCatalog.ts'); process.exit(1); }
const catalog = [];
for (const tierMatch of block.matchAll(/(plus|pro):\s*\[([\s\S]*?)\]/g)) {
  for (const p of tierMatch[2].matchAll(/type:\s*'([SML])',\s*credits:\s*(\d+),\s*priceCents:\s*(\d+)/g)) {
    catalog.push({ tier: tierMatch[1], type: p[1], credits: Number(p[2]), priceCents: Number(p[3]) });
  }
}
if (catalog.length !== 6) errors.push(`expected 6 packs in the catalog, parsed ${catalog.length}`);

// Docs: one <li class="pack" data-…> per pack, with the visible numbers inside it.
const docs = [...html.matchAll(/<li class="pack" data-tier="(plus|pro)" data-type="([SML])" data-credits="(\d+)" data-price-cents="(\d+)">([\s\S]*?)<\/li>/g)]
  .map(m => ({ tier: m[1], type: m[2], credits: Number(m[3]), priceCents: Number(m[4]), body: m[5] }));
if (docs.length !== catalog.length) errors.push(`docs page lists ${docs.length} packs, catalog has ${catalog.length}`);

for (const c of catalog) {
  const id = `${c.tier} ${c.type}`;
  const d = docs.find(x => x.tier === c.tier && x.type === c.type);
  if (!d) { errors.push(`${id}: missing from the docs page`); continue; }
  if (d.credits !== c.credits) errors.push(`${id}: data-credits ${d.credits} ≠ catalog ${c.credits}`);
  if (d.priceCents !== c.priceCents) errors.push(`${id}: data-price-cents ${d.priceCents} ≠ catalog ${c.priceCents}`);
  const want = {
    qty: c.credits.toLocaleString('en-US'),
    price: usd(c.priceCents),
    rate: `${usd(Math.round((c.priceCents / c.credits) * 1000))} / 1,000 credits`,
  };
  for (const [cls, text] of Object.entries(want)) {
    const shown = new RegExp(`<span class="${cls}">([^<]*)</span>`).exec(d.body)?.[1];
    if (shown !== text) errors.push(`${id}: .${cls} shows "${shown}" but should be "${text}"`);
  }
}

if (errors.length) {
  console.error('[check-credit-pack-docs] MISMATCH between services/planCatalog.ts and public/docs/credit-packs.html:\n - ' + errors.join('\n - '));
  process.exit(1);
}
console.log(`[check-credit-pack-docs] ok — ${catalog.length} packs match`);
