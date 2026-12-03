// Free-tier export watermarking — ONE choke point for every "save/share a file" action.
// Design (user-approved 2026-12-03):
//  - Watermark is applied AT EXPORT TIME ONLY; the cache always keeps clean originals, so
//    upgrading retroactively un-watermarks every past artifact.
//  - Uniform marks: images = wordmark bottom-right (18% width, min 120px, 2.5% margin, 50%
//    alpha); text = one shared footer line; wav = brand sting appended at the END (skipped
//    gracefully until /wm-sting.wav ships). Video = phase 2 (no client transcoder yet).
//  - First export per device shows a themed notice with an Upgrade path (OPEN_ACCOUNT_EVENT);
//    afterwards exports proceed silently with the mark.
import { getCachedTier, OPEN_ACCOUNT_EVENT } from '../services/credits';

const TEXT_FOOTER = '\n\n— Generated with DecodEbook · decodebook.app\n';
const NOTICE_KEY = 'db_wm_notice_seen';

export function isFreeTier(): boolean {
  const t = getCachedTier();
  return !t || t.tier === 'free';
}

let wordmarkPromise: Promise<HTMLImageElement | null> | null = null;
function loadWordmark(): Promise<HTMLImageElement | null> {
  if (!wordmarkPromise) {
    wordmarkPromise = new Promise(resolve => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = '/wordmark.png';
    });
  }
  return wordmarkPromise;
}

async function watermarkImage(blob: Blob): Promise<Blob> {
  try {
    const bmp = await createImageBitmap(blob);
    const canvas = document.createElement('canvas');
    canvas.width = bmp.width;
    canvas.height = bmp.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return blob;
    ctx.drawImage(bmp, 0, 0);
    const wm = await loadWordmark();
    if (!wm) return blob;
    const w = Math.max(120, bmp.width * 0.18);
    const h = w * (wm.height / wm.width);
    const m = Math.max(10, bmp.width * 0.025);
    ctx.globalAlpha = 0.5;
    ctx.shadowColor = 'rgba(0,0,0,0.6)';
    ctx.shadowBlur = 4;
    ctx.drawImage(wm, bmp.width - w - m, bmp.height - h - m, w, h);
    return await new Promise<Blob>(res => canvas.toBlob(b => res(b || blob), blob.type || 'image/png'));
  } catch {
    return blob;
  }
}

async function watermarkText(blob: Blob): Promise<Blob> {
  try {
    const t = await blob.text();
    if (t.includes('Generated with DecodEbook')) return blob;
    return new Blob([t + TEXT_FOOTER], { type: blob.type || 'text/plain' });
  } catch {
    return blob;
  }
}

// Naive same-format WAV concat: both files must share fmt params; otherwise passthrough.
function concatWav(main: ArrayBuffer, sting: ArrayBuffer): ArrayBuffer | null {
  try {
    const a = new DataView(main), b = new DataView(sting);
    const fmtEqual = [22, 24, 28, 34].every(off => a.getUint32(off, true) === b.getUint32(off, true));
    if (!fmtEqual) return null;
    const dataA = main.byteLength - 44, dataB = sting.byteLength - 44;
    const out = new Uint8Array(44 + dataA + dataB);
    out.set(new Uint8Array(main, 0, 44), 0);
    out.set(new Uint8Array(main, 44), 44);
    out.set(new Uint8Array(sting, 44), 44 + dataA);
    const dv = new DataView(out.buffer);
    dv.setUint32(4, 36 + dataA + dataB, true);
    dv.setUint32(40, dataA + dataB, true);
    return out.buffer;
  } catch {
    return null;
  }
}

async function watermarkWav(blob: Blob): Promise<Blob> {
  try {
    const r = await fetch('/wm-sting.wav');
    if (!r.ok) return blob; // sting asset not shipped yet — export clean rather than fail
    const sting = await r.arrayBuffer();
    const main = await blob.arrayBuffer();
    const merged = concatWav(main, sting);
    return merged ? new Blob([merged], { type: 'audio/wav' }) : blob;
  } catch {
    return blob;
  }
}

export async function applyExportWatermark(blob: Blob, filename: string): Promise<Blob> {
  if (!isFreeTier()) return blob;
  const type = blob.type || '';
  if (type.startsWith('image/')) return watermarkImage(blob);
  if (type.startsWith('text/') || /\.(txt|md|srt|html)$/i.test(filename)) return watermarkText(blob);
  if (type.includes('wav') || /\.wav$/i.test(filename)) return watermarkWav(blob);
  return blob; // video & other containers: phase 2
}

// First-time notice (per device). Imperative DOM so <a>-style call sites can await it too.
export function confirmFreeExport(): Promise<boolean> {
  if (!isFreeTier()) return Promise.resolve(true);
  try { if (localStorage.getItem(NOTICE_KEY)) return Promise.resolve(true); } catch {}
  return new Promise(resolve => {
    const root = document.createElement('div');
    root.style.cssText = 'position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,0.7);backdrop-filter:blur(12px);';
    root.innerHTML = `
      <div style="max-width:300px;margin:16px;background:var(--void-1,#050505);border:1px solid rgb(var(--neon-cyan-rgb,0 243 255)/0.4);border-radius:8px;padding:20px;text-align:center;font-family:ui-monospace,Menlo,monospace;">
        <p style="margin:0 0 6px;font-size:12px;font-weight:700;letter-spacing:0.1em;color:var(--neon-cyan,#00f3ff);">FREE EXPORT</p>
        <p style="margin:0 0 16px;font-size:11px;line-height:1.6;color:var(--fg-mid,#a1a1aa);">Free exports carry a small DecodEbook watermark.<br/>Plus & Pro export clean files.</p>
        <button data-act="go" style="width:100%;margin-bottom:8px;padding:10px;border:1px solid rgb(var(--neon-cyan-rgb,0 243 255)/0.5);border-radius:4px;background:rgb(var(--neon-cyan-rgb,0 243 255)/0.12);color:var(--neon-cyan,#00f3ff);font:inherit;font-size:11px;letter-spacing:0.08em;cursor:pointer;">EXPORT WITH WATERMARK</button>
        <button data-act="up" style="width:100%;padding:10px;border:1px solid rgb(var(--z-700-rgb,63 63 70));border-radius:4px;background:transparent;color:var(--fg-mid,#a1a1aa);font:inherit;font-size:11px;letter-spacing:0.08em;cursor:pointer;">UPGRADE TO REMOVE →</button>
      </div>`;
    const done = (ok: boolean) => {
      try { localStorage.setItem(NOTICE_KEY, '1'); } catch {}
      root.remove();
      resolve(ok);
    };
    root.addEventListener('click', e => {
      const act = (e.target as HTMLElement).closest('[data-act]')?.getAttribute('data-act');
      if (act === 'go') done(true);
      else if (act === 'up') { done(false); window.dispatchEvent(new Event(OPEN_ACCOUNT_EVENT)); }
      else if (e.target === root) done(true); // tap-out = proceed silently next time
    });
    document.body.appendChild(root);
  });
}

// Convenience: gate + watermark + trigger a browser download.
export async function exportBlob(blob: Blob, filename: string): Promise<void> {
  const go = await confirmFreeExport();
  if (!go) return;
  const marked = await applyExportWatermark(blob, filename);
  const url = URL.createObjectURL(marked);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
