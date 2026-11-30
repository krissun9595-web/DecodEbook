# Stripe LIVE rollout — complete the deferred task

Prod worker: `decodebook0219` (decodebook.app). Webhook path: `/api/stripe/webhook`.
Prod Supabase: `DecodEbook` (rtrpqgywnuemipuylmnz) — separate from staging.

The worker already has these secret NAMES set (from the test sandbox); you only need to
OVERWRITE them with LIVE values:
  STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET,
  STRIPE_PRO_PRICE_ID, STRIPE_PRO_ANNUAL_PRICE_ID,
  STRIPE_PACK_S_PRICE_ID, STRIPE_PACK_M_PRICE_ID, STRIPE_PACK_L_PRICE_ID

------------------------------------------------------------------------
## 1. Stripe Dashboard — switch to LIVE mode (toggle, top-right)

A) Products → create LIVE prices (test prices do NOT carry to live). Note each `price_…`:
   - Pro (monthly)         → STRIPE_PRO_PRICE_ID
   - Pro (annual)          → STRIPE_PRO_ANNUAL_PRICE_ID
   - Credit Pack S (1000)  → STRIPE_PACK_S_PRICE_ID
   - Credit Pack M (2500)  → STRIPE_PACK_M_PRICE_ID
   - Credit Pack L (4000)  → STRIPE_PACK_L_PRICE_ID
   (PACK_CREDITS in worker: S=1000, M=2500, L=4000 — keep amounts consistent.)

B) Developers → Webhooks → Add endpoint:
   - Endpoint URL:  https://decodebook.app/api/stripe/webhook
   - Events to send:
       checkout.session.completed
       customer.subscription.updated
       customer.subscription.deleted
       invoice.payment_succeeded
       invoice.payment_failed
   - ⚠️ API version for this endpoint: 2026-04-22.dahlia
       (MUST match the worker's pinned Stripe-Version, or invoice→subscription
        extraction breaks — this is the exact renewal-freeze bug we fixed.)
   - Copy the Signing secret → whsec_…  → STRIPE_WEBHOOK_SECRET

C) Developers → API keys (LIVE) → copy Secret key → sk_live_…  → STRIPE_SECRET_KEY

------------------------------------------------------------------------
## 2. Overwrite the prod worker secrets with the LIVE values

Run in a terminal with a TTY (interactive, hidden input — values never hit a file/history):

  source /root/.bashrc 2>/dev/null   # exports CLOUDFLARE_API_TOKEN
  npx wrangler secret put STRIPE_SECRET_KEY          # paste sk_live_…
  npx wrangler secret put STRIPE_WEBHOOK_SECRET       # paste whsec_… (LIVE endpoint)
  npx wrangler secret put STRIPE_PRO_PRICE_ID         # paste price_… (Pro monthly)
  npx wrangler secret put STRIPE_PRO_ANNUAL_PRICE_ID  # paste price_… (Pro annual)
  npx wrangler secret put STRIPE_PACK_S_PRICE_ID      # paste price_… (Pack S)
  npx wrangler secret put STRIPE_PACK_M_PRICE_ID      # paste price_… (Pack M)
  npx wrangler secret put STRIPE_PACK_L_PRICE_ID      # paste price_… (Pack L)

(No redeploy needed — secrets bind immediately. Set via `wrangler secret put`,
 NOT the Cloudflare dashboard: dashboard secrets don't bind to this worker.)

If you have no TTY (only the `!`-prefix shell), use the pipe form per secret, e.g.:
  source /root/.bashrc && printf %s 'sk_live_…' | npx wrangler secret put STRIPE_SECRET_KEY
(note: this form leaves the value in shell history — prefer the interactive form.)

------------------------------------------------------------------------
## 3. Verify

- Price IDs surfaced to the app (should now be the LIVE price_… ids):
    curl -s https://decodebook.app/api/config | python3 -m json.tool | grep -i price

- Webhook: Stripe Dashboard → Webhooks → your endpoint → "Send test event"
  (checkout.session.completed) → expect HTTP 200.

- Real end-to-end: do ONE live Pro checkout (a real card / your own), then confirm:
    * prod Supabase `user_subscriptions` row: tier=pro, status=active, current_period_* set
    * app shows Pro + the monthly credits
  Watch it live:  source /root/.bashrc && npx wrangler tail   (during the checkout)

------------------------------------------------------------------------
## Notes / prerequisites
- Prod Supabase subscription + credit_pack flow already exists (the renewal fix ran live).
- SEPARATE, not required for checkout: the server-authoritative USAGE metering migrations
  (sql/022–027) + prod RATE_LIMIT KV were flagged pending for prod — they affect usage
  charging accuracy, not Stripe checkout/subscription. Decide separately.
- STRIPE_BYOK_PRICE_ID is a dead/removed tier — leave it; it's unused.
