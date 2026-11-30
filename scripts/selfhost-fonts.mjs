#!/usr/bin/env node
// Mirrors the Google Fonts stylesheet + every woff2 segment into public/fonts/ so the
// app serves fonts from its own origin (fonts.googleapis.com is blocked in mainland
// China — readers there lost ALL reader fonts incl. Noto SC/TC + LXGW WenKai, and the
// blocked render-blocking request stalled first paint).
//
// Idempotent: re-run to refresh the mirror. Verifies every CSS url() downloaded and
// that the rewritten CSS contains zero external references.
//
// IMPORTANT: fetch with a modern Chrome UA — Google serves the unicode-range-segmented
// woff2 stylesheet only to browsers that advertise woff2 support.

import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';

const CSS_URL = 'https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;900&family=Share+Tech+Mono&family=Roboto+Mono:wght@400;500;700&family=Merriweather:wght@300;400;700&family=Playfair+Display:wght@400;700&family=Open+Sans:wght@400;600&family=Orbitron:wght@400;700&family=Cinzel:wght@400;700&family=Source+Code+Pro:wght@400;600&family=Crimson+Text:wght@400;600&family=Lora:wght@400;500;700&family=Libre+Baskerville:wght@400;700&family=EB+Garamond:wght@400;500;700&family=Literata:wght@400;500;700&family=Spectral:wght@400;500;700&family=Noto+Sans:wght@400;500;700&family=Noto+Serif:wght@400;500;700&family=Noto+Sans+SC:wght@400;500;700&family=Noto+Serif+SC:wght@400;500;700&family=LXGW+WenKai:wght@300;400;700&family=Ma+Shan+Zheng&family=Zhi+Mang+Xing&family=Noto+Sans+TC:wght@400;500;700&family=Noto+Serif+TC:wght@400;500;700&display=swap';
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const OUT_DIR = path.resolve(import.meta.dirname, '../public/fonts');

const cssRes = await fetch(CSS_URL, { headers: { 'User-Agent': UA } });
if (!cssRes.ok) throw new Error(`CSS fetch failed: ${cssRes.status}`);
let css = await cssRes.text();

const urls = [...new Set([...css.matchAll(/url\((https:\/\/fonts\.gstatic\.com[^)]+)\)/g)].map(m => m[1]))];
if (urls.length < 100) throw new Error(`Suspiciously few font URLs (${urls.length}) — UA not getting the segmented woff2 sheet?`);
console.log(`stylesheet OK — ${urls.length} unique font files to mirror`);

await mkdir(OUT_DIR, { recursive: true });

// Short content-addressed filenames (the gstatic paths collide on basename across fonts).
const nameFor = (u) => `${createHash('sha1').update(u).digest('hex').slice(0, 16)}.woff2`;

let done = 0, bytes = 0;
const queue = [...urls];
const workers = Array.from({ length: 12 }, async () => {
  for (;;) {
    const u = queue.shift();
    if (!u) return;
    const r = await fetch(u, { headers: { 'User-Agent': UA } });
    if (!r.ok) throw new Error(`font fetch failed ${r.status}: ${u}`);
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length < 100 || buf.subarray(0, 4).toString('latin1') !== 'wOF2') throw new Error(`not a woff2 (${buf.length}B): ${u}`);
    await writeFile(path.join(OUT_DIR, nameFor(u)), buf);
    bytes += buf.length;
    if (++done % 200 === 0) console.log(`  ${done}/${urls.length}`);
  }
});
await Promise.all(workers);

for (const u of urls) css = css.replaceAll(u, `/fonts/${nameFor(u)}`);
if (/fonts\.(gstatic|googleapis)\.com/.test(css)) throw new Error('rewritten CSS still has external refs');

// LXGW WenKai is NOT on Google Fonts (the css2 link 400s it and always silently fell
// back) — mirror it from the official pre-segmented webfont npm package instead.
const LXGW_PKG = path.resolve(import.meta.dirname, '../node_modules/lxgw-wenkai-webfont');
const lxgwDir = path.join(OUT_DIR, 'lxgw');
await mkdir(lxgwDir, { recursive: true });
let lxgwCount = 0;
for (const sheet of ['lxgwwenkai-light.css', 'lxgwwenkai-regular.css', 'lxgwwenkai-bold.css']) {
  let lxgwCss = await readFile(path.join(LXGW_PKG, sheet), 'utf8');
  for (const [, file] of lxgwCss.matchAll(/url\('\.\/files\/([^']+)'\)/g)) {
    await writeFile(path.join(lxgwDir, file), await readFile(path.join(LXGW_PKG, 'files', file)));
    lxgwCount++;
  }
  css += '\n' + lxgwCss.replaceAll("./files/", '/fonts/lxgw/');
}
if (lxgwCount < 100) throw new Error(`LXGW mirror suspiciously small (${lxgwCount} files)`);

await writeFile(path.join(OUT_DIR, 'fonts.css'), css);
console.log(`DONE — ${done} google files + ${lxgwCount} LXGW files, ${(bytes / 1048576).toFixed(1)} MB google → public/fonts/ (+fonts.css)`);
