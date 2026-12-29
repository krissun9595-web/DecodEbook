# Credit Model — cost-derived pricing

DecodEbook calculates credits from the unit prices in `services/pricing.ts`.
These rates can differ from a provider's invoice, for example during a promotion.

## Formula (`services/pricing.ts`)

```
CENTS_PER_CREDIT = 1     // scaling factor shared across plans
MARGIN           = 3     // multiplier applied to the configured cost

credits = max(1, ceil(unroundedCostCents × MARGIN / CENTS_PER_CREDIT))
```

Cost calculation by modality, before credit rounding

| Modality | Registry unit | Cost |
|---|---|---|
| Text LLM | ¢ / 1M tokens `{in,out}` | `((inTok − cachedTok)·in + cachedTok·in·0.1 + outTok·out)/1e6` |
| TTS | ¢ / 1M chars | `chars/1e6 · rate` |
| Image | ¢ / image | `n · rate` |
| Video | ¢ / second | `seconds · rate` |

Measured text actions use reported token counts. Non-chat actions can fall back
to `ACTION_TOKENS` where permitted. Actions in `ROUND5_ACTIONS` round up to a
multiple of five.

### Book Analysis in release 053

The [Production release](docs/releases/production-2026-12-29.md) combines
structure analysis and private search indexing during account-funded uploads.
For a new searchable edition, the Worker checks an upper bound for the
complete structure request and the index together. It reserves the sum once.
The structure portion uses the existing measured text rule. The index portion
is `ceil(total verified document input tokens × 0.00006)` once per fully
delivered index. Cap each portion separately. Deduplicate batch receipts.
An absent or contradictory receipt requires reconciliation and cannot justify
a character-based debit. Question embeddings remain a platform expense.

Use one Book analysis history item. Release unused credits. A readable edition
without a complete index at the deadline only incurs the structure charge.
A verified prior edition, a recovered index or an internal rebuild incurs no
new index fee. Verify actual operating costs separately against the invoice.

### Checking a chat charge

The [current Assistant](components/useChatTurn.ts) uses passage retrieval.
Historical full-context examples below predate this change.
The protected Worker and client require
[051](sql/051_chat_credit_protection.sql) and the preceding wallet migrations.

For account-funded text questions the Assistant
selects book passages, adds the book reference, recent conversation and current
question, then requests an automatic credit check. The [Worker](worker/chat.ts)
constructs the system instruction and model configuration. It uses the
[Gemini token counter](https://ai.google.dev/api/tokens) on the full generation
request. Only the two approved chat models are eligible. No model generation,
wallet hold or usage debit occurs at this stage.

The ceiling uses the ordinary input rate for every input token plus the configured
maximum output. The default output budgets are 2,048 for Core and 8,192 for Ultra,
which leaves space for reasoning. Each quote lasts two minutes and binds the account,
source version, full prompt, model, settings and rate version. A change invalidates
the quote. A personal API key follows its existing direct-provider route.

A single Send action requests the quote and invokes `billing_chat_start` when
the quote succeeds. The database serializes the account,
checks available funds again and calls `reserve_credits` once. Only the caller
receiving `dispatch=true` may generate. The ten-minute reservation covers the
120-second provider deadline and settlement retries. The database caps the debit
at the quoted ceiling. Every usage writer respects the allowance and permanent
credits still reserved by other jobs. Older jobs with an unavoidable shortfall
record the difference privately in `billing_usage_adjustments`.

For a historical full-context example with 193,963 uncached input tokens and a 2,048-token Core output budget, the
ceiling is 92 credits. The same input with 724 visible output tokens costs
89 credits. In another example, 193,313 input tokens, 643 visible output tokens
and 192,000 cached input tokens cost 11 credits. The cached count is a subset of
input, charged at 10% of its normal rate. The cache examples are synthetic.
The historical calls did not persist a cache count.

Match `usage_logs` to `credit_usage_allocations` by log ID and `usage_id`. A
confirmed charge has exactly one usage row and one allocation. The private
`billing_chat_requests` row distinguishes missing cache counts from a reported zero.
`measured` is the uncapped user-tariff charge. `charged` is the actual debit.
`supplier_microusd` estimates supplier cost, including reported thoughts, the
Core promotional period and Ultra's input threshold. `extra_microusd` estimates
cost above the supplier budget represented by the ceiling at the configured
multiplier. Reconcile these estimates against invoices and
[provider pricing](https://ai.google.dev/gemini-api/docs/pricing).
User rates are unchanged. Multiplying rounded `cost_cents` by three cannot
reconstruct a charge.

Never retry generation to recover a missing response. Read the authenticated
status. A definitive rejection releases the reservation. Unknown outcomes retain
it for reconciliation until expiry. Expiry prevents any later debit, even if a
new monthly period has begun. The private receipt and the operator audit identify
cases for review.

## Adding a model

1. Add its unit prices in `services/pricing.ts` and check the relevant billing path.
2. For chat, update the Worker and database allowlists, budget, cost estimates and price version.
3. Test the full prompt, cached input, provider usage, user ceiling and receipt.

## Where it's wired

- `services/pricing.ts` contains the credit formula and unit rates.
- `services/chatBilling.ts` requests quotes, starts replies and recovers status.
- `worker/chat.ts` owns chat generation and submits the measured settlement.
- `worker/index.ts` handles other actions. `services/credits.ts` provides advisory checks.
- `services/gemini.ts` tracks local non-chat estimates. Credit-bearing writes require the service role.
- `sql/051_chat_credit_protection.sql` extends the 047b wallet and adds private chat receipts.

## Calibration
- **Verify unit costs** against provider invoices before trusting margins since the
  Gemini and Seedance rates in particular are estimates (see ⚠️ in `pricing.ts`).
- Tune `ACTION_TOKENS` from observed use.
  `select action, avg(input_tokens), avg(output_tokens) from usage_logs group by action;`
- Once `usage_logs.model` has data, compare `avg(cost_cents)` vs `avg(credits_cost)`
  per `(action, model)` to check the real margin and retune `MARGIN` or the registry.

## Knobs
- `MARGIN` (default 3) — global margin multiple.
- `CENTS_PER_CREDIT` (default 1) — converts the configured cost to credits.
