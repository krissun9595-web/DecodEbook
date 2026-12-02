// Anonymous acquisition-funnel beacons → worker /api/t (service-role insert, IP rate-limited).
// Fire-and-forget: never throws, never blocks UI. Five boundary events only — no in-journey noise.
import { readFirstTouch } from './firstTouch';

const AID_KEY = 'db_anon_id';

export function anonId(): string {
  try {
    let v = localStorage.getItem(AID_KEY);
    if (!v) { v = crypto.randomUUID(); localStorage.setItem(AID_KEY, v); }
    return v;
  } catch { return 'na'; }
}

export function trackFunnel(event: string, props: Record<string, unknown> = {}): void {
  try {
    const body = JSON.stringify({ e: event, aid: anonId(), p: props });
    if (navigator.sendBeacon) { navigator.sendBeacon('/api/t', new Blob([body], { type: 'application/json' })); return; }
    fetch('/api/t', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, keepalive: true }).catch(() => {});
  } catch {}
}

export function trackLandingView(variant: string): void {
  const ft = readFirstTouch() || {};
  trackFunnel('landing_view', {
    variant,
    utm_source: ft.utm_source, utm_medium: ft.utm_medium, utm_campaign: ft.utm_campaign,
    referrer: ft.referrer,
  });
}
