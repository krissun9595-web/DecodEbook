// First-touch acquisition attribution. Captured ONCE per browser on first app load
// (utm_* params + referrer survive only on that very first navigation), then stamped
// ONCE per user into user_metadata at sign-in (see services/supabase.ts onAuthStateChange).
// Write-once on both ends so later visits/logins never overwrite the original source.

const KEY = 'db_first_touch';
const UTM_KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term'] as const;

export function captureFirstTouch(): void {
  try {
    if (localStorage.getItem(KEY)) return; // write-once
    const params = new URLSearchParams(window.location.search);
    const ft: Record<string, string> = {};
    for (const k of UTM_KEYS) {
      const v = params.get(k);
      if (v) ft[k] = v.slice(0, 120);
    }
    const ref = document.referrer || '';
    if (ref) ft.referrer = ref.slice(0, 300);
    ft.landing = (window.location.pathname + window.location.search).slice(0, 300);
    ft.ts = new Date().toISOString();
    localStorage.setItem(KEY, JSON.stringify(ft));
  } catch {}
}

export function readFirstTouch(): Record<string, string> | null {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}
