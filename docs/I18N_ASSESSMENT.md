# DecodEbook Internationalization (i18n) — Assessment & Plan

**Status:** assessment & planning only — **no code written yet.**
**Context:** DecodEbook is React + Vite, Supabase, Cloudflare Workers (decodebook.app), **English-only today**, no i18n library, no stored/resolved user language preference.
**Grounded in codebase inspection (2026-10-21):** no i18n lib in `package.json`; `target_language` stores English language *names* used verbatim as AI prompt text; settings live in `user_settings`; SPA with no router; 53 `jsonError(...)` strings in the worker; zero RTL handling today.

---

## Up-front design question: can `target_language` double as the UI language?

**Recommendation: No — keep them separate.** Add a distinct `ui_language` preference. Optionally *seed* the UI default from `target_language` when it maps to a supported locale, but let them diverge thereafter.

**Why they can't be one setting (grounded in the code):**

| Factor | `target_language` (today) | What `ui_language` needs |
|---|---|---|
| **Values** | English *names*: `'Original'`, `'Spanish'`, `'Chinese (Simplified)'`, `'Arabic'` — passed verbatim into AI prompts (`Translate … to ${targetLanguage}`, gemini.ts:680) | Strict **BCP-47 codes** (`en`, `es-MX`, `zh-Hans`, `ar`) from a **finite supported set** (only locales we ship UI JSON for) |
| **`'Original'` case** | Legal, common value = "don't translate, keep source language" | Not a locale — can't drive a UI |
| **Orthogonality** | Reading an English book but translating **to** Spanish ≠ wanting a Spanish UI; translating a foreign book **to** English may still want a Chinese UI | UI chrome is independent of content-translation target |
| **Coupling risk** | Load-bearing prompt text (40 usages). Overloading with locale codes breaks translation (`Translate to 'es-MX'` ≠ `Translate to 'Spanish'`) | Must never leak into prompts |
| **RTL** | If target = Arabic, only the **content** column is RTL | UI direction is a *separate* axis (Arabic UI + English content, or vice-versa) |

**UX precedent:** Netflix/Kindle/YouTube separate *display language* from *content/audio language* for exactly these reasons.
**Trade-off of separation:** one extra setting + one extra column; mitigated by smart-defaulting `ui_language` from `target_language` (or Accept-Language) on first run so most users never touch it.

---

## Phase 1 — Impact Assessment

**1a. Where strings are hardcoded (the migration surface):**
- **Client UI** — ~16 components + a very large `App.tsx`; ~80 `title`/`placeholder`/`aria-label` attrs plus extensive inline JSX text (module names, buttons, tooltips, the Active_Mode table, toasts, Settings/Pricing/Account modals, brand/landing copy). Realistically **several hundred strings**.
- **Worker API** — **53 `jsonError(...)`** user-facing messages (billing, auth, rate-limit, video-blocked, etc.).
- **Transactional email** — Stripe-sent receipts/invoices (external; localizable only via Stripe `Customer.preferred_locales`), plus any future worker-sent emails.
- **Dynamic, MUST-NOT-translate** — book titles/authors, AI output (translations, definitions, podcast scripts, mind maps), notebook entries, filenames, PUA sentinels. These are **content**, never i18n keys.

**1b. Locale resolution (precedence + fallback):**
`resolveLocale()` = **stored user pref → `navigator.language` / `Accept-Language` → `'en'` default**, each run through a fallback chain **`es-MX` → `es` → `en`** (region → language → default). Client reads Supabase `ui_language`; pre-login reads `navigator.languages`. The worker (for emails/error-locale) reads `Accept-Language`.

**1c. Where the preference lives + sync:** add `ui_language text` to **`user_settings`** (it already holds `target_language`, `font`, `text_size`, synced via `services/supabase.ts` load/upsert — the natural home; **not** `profiles`, which is analytics). Follows the existing `AppSettings` load→state→upsert path. **Seed on first login** from `Accept-Language` (mapped through the fallback chain) if unset.
⚠️ Adding the column = a **migration + prod rollout** (mind the prior schema-drift trap: fingerprint prod vs staging first).

**1d. Backend/API + email impact:** the worker should return **stable error codes** (e.g. `insufficient_credits`) + a safe English fallback, and the **client localizes** them — so the worker stays locale-agnostic (cleaner than passing locale to every endpoint). For Stripe emails, set `Customer.preferred_locales` from `ui_language` so Stripe localizes receipts in its supported locales.

**1e. Layout / RTL / CLDR:** today there is **zero RTL handling**. Impacts:
- **text expansion** (DE/FR ~+30%) threatens the dense fixed-width UI (tight buttons, `w-[380px]` toasts, the Active_Mode table);
- **RTL** (`ar`/`he`) needs `dir` at the app root + logical CSS (`margin-inline`), and the **core reader content direction** is a separate, higher-risk axis;
- **CLDR** date/number/currency via `Intl.*` (credit-history timestamps, prices);
- **UI font** (Inter/tech-mono) lacks CJK/Arabic glyphs → needs a font-fallback stack.

**1f. Routing/SEO:** it's a **SPA with no router** — language is a *setting*, not a URL. Full `/en/...` path routing + `hreflang` would require a router + SSR/prerender (big). For v1, drive locale from the setting and keep URLs flat.

**1g. Explicitly OUT OF SCOPE for v1:** translating user/AI content; URL-locale routing + hreflang SEO; full reader-RTL polish; localizing worker strings beyond error-code mapping; localizing email *bodies* beyond Stripe `preferred_locales`; non-Latin typography polish beyond a working fallback.

---

## Phase 2 — Ecosystem Research

| Criterion | **i18next + react-i18next** | react-intl (FormatJS) | next-intl |
|---|---|---|---|
| Vite / SPA fit | ✅ excellent, framework-agnostic | ✅ good | ❌ **Next.js-only — rule out** (we're Vite) |
| Runtime vs compile | Runtime (switch without reload — matches Supabase-synced pref) | Runtime + compile-time extraction | Runtime, Next-coupled |
| Pluralization/gender | Built-in plurals; **ICU via `i18next-icu`** if needed | ✅ **ICU-first** (best plural/select/gender) | ICU-based |
| Accept-Language detection | ✅ `i18next-browser-languagedetector` (maps to our precedence) | manual | middleware (Next) |
| Lazy-load / bundle | ✅ namespaces + async backends → load only active locale | Per-locale bundles (manual) | Built-in splitting |
| RTL | You set `dir` (both do) | Same | Same |
| Type-safety | ✅ typed resources (v23) | ✅ via extraction | ✅ |
| Key extraction/validation | ✅ `i18next-parser` (find/validate/prune keys) | ✅ `@formatjs/cli` | FormatJS-based |
| Avoiding dynamic-content translation | Interpolation keeps titles/AI output as **variables**, never keys | Same | Same |
| Ecosystem/community | ✅ largest | Large | Smaller, Next-bound |

**Recommendation: i18next + react-i18next**, plus `i18next-browser-languagedetector` (matches the resolveLocale precedence), lazy-loaded namespaced JSON (bundle control), `i18next-parser` (key hygiene), typed resources, and `i18next-icu` **only if** gender/complex plurals appear.

**Why over react-intl** (a strong #2 with better native ICU): i18next is the best fit for a **router-less Vite SPA with a runtime, user-switchable, server-synced** language preference; lazy-loading keeps the already-large bundle in check; the detector plugin directly implements our fallback chain; and ICU is available as a plugin if needed — so we get react-intl's main advantage without its heavier component API and compile-step friction. **next-intl is disqualified** (Next.js-only).

---

## Phase 3 — Implementation Plan (small, shippable phases)

**Folder structure:**
```
src/i18n/
  index.ts              # init i18next (detector + fallback chain + lazy backend)
  resolveLocale.ts      # precedence + es-MX→es→en fallback; maps target_language→locale for seeding
  locales/
    en/common.json  en/reader.json  en/billing.json  en/errors.json   # namespaces
    es/…  zh-Hans/…  ar/…
  errorCodes.ts         # worker error_code → i18n key map
```

**Phasing (each independently shippable):**
1. **Foundation (no visible change):** add i18next init, `resolveLocale`, `en` baseline namespaces, a typed `t()` wrapper, and the `dir`-aware app root. Ship English-only → zero UX risk, establishes the harness.
2. **Preference plumbing:** `user_settings.ui_language` migration (+ prod fingerprint check), extend `AppSettings` + supabase load/save, seed from `Accept-Language` on first login, add a language selector in Settings (distinct from Target Language). Still English-only strings.
3. **String migration by surface (incremental):** move strings into `en/*` namespaces surface-by-surface (billing → settings → modals → **reader last**), using `i18next-parser` to track coverage.
4. **First non-English locale (e.g. `es`):** translate namespaces, enable the switcher, fix text-expansion overflows found.
5. **Worker error codes:** worker returns `error_code`; client maps to localized strings; set Stripe `preferred_locales`.
6. **RTL pass (`ar`):** app-root `dir`, logical CSS sweep, font fallback — **gated behind explicit reader verification**.

**resolveLocale precedence:** stored `ui_language` → `navigator.languages[]` → `'en'`; normalize each candidate through `region → base → 'en'` against the **supported-locale allowlist**; never return an unshipped locale.

**Preference storage/sync:** `user_settings.ui_language` (BCP-47). Client: load on auth → i18next `changeLanguage` → persist on change (existing upsert). Pre-login: `localStorage` cache so the switch survives before a session exists. Seed once from `Accept-Language` if null.

**Hardcoded-string migration path:** namespace-at-a-time; `i18next-parser` CI check to prevent new hardcoded strings and flag missing keys; keep interpolation variables for all dynamic/content values.

**Worker/API handling:** emit `error_code` + English fallback; client localizes. Worker stays stateless re: locale except reading `Accept-Language` for email `preferred_locales`.

**Testing/verification:** unit-test `resolveLocale` fallback (incl. `es-MX→es→en`, unsupported → en); a **pseudo-locale** (accented/expanded) build to surface overflow/clipping; missing-key CI gate; snapshot the reader in LTR **and** RTL.
⚠️ **Core-UX flag:** any change to the reader shell (`AudioBook.tsx`) — `dir`, wrappers, font stack — risks the split-view invariant, DOM-measured pagination, and sentence highlighting; **require explicit on-device/real-book verification** (and keep `target_language` prompt text untouched).

---

## Phase 4 — Risks

| Risk | Severity | Likelihood | Mitigation |
|---|---|---|---|
| **Text expansion breaks dense fixed-width UI** (DE/FR +30% vs `w-[380px]` toasts, tight buttons, Active_Mode table) | High | High | Pseudo-locale build in CI to catch overflow early; fixed widths → min/max + wrap; audit per surface |
| **RTL breaks the core reader** (split-view invariant, pagination, highlighting) — no RTL today | High | Med | Gate RTL behind explicit reader verification; content-dir ≠ UI-dir; logical CSS; snapshot LTR+RTL |
| **`target_language` ↔ `ui_language` confusion** (locale code leaks into AI prompts → broken translation) | High | Med | Hard separation; distinct names/types; never pass `ui_language` into gemini prompts; lint/test guard |
| **Missing-key fallback shows blank/raw keys** | Med | High | i18next `fallbackLng:'en'` + `returnEmptyString:false`; `i18next-parser` CI gate on missing keys |
| **Locale mismatch across client/worker/DB** (client `es`, worker English error, DB `'Original'`) | Med | Med | Single source = `user_settings.ui_language` (BCP-47); worker uses **error codes**, client localizes; fingerprint the migration |
| **Migration/prod rollout drift** (new `ui_language` column missing on prod) | Med | Med | Apply migration + prod↔staging fingerprint before shipping client that reads it (known prior trap) |
| **Bundle-size growth** (all-locale strings shipped) | Med | Med | Namespaces + lazy-load active locale only; async backend; measure per build |
| **Scope creep into translating user/AI content** (titles, AI output, notebook) | High | Med | Explicit out-of-scope; interpolation variables only; code-review rule |
| **SEO: no hreflang/localized URLs** (SPA, no router) | Low | High (low impact v1) | Accept for v1; later add `<html lang>` + landing hreflang via the worker; URL-routing out of scope |
| **UI font lacks CJK/Arabic glyphs** (Inter/tech-mono) → tofu | Med | High (for zh/ar) | Per-locale font-fallback stack; verify glyph coverage before enabling those locales |
| **Stripe/email bodies not localized** beyond Stripe's own locales | Low | Med | Set `Customer.preferred_locales`; custom worker emails localized server-side if/when built |
| **CLDR formatting left in en-US** (dates/prices in credit history) | Low | Med | Route all date/number/currency through `Intl.*` keyed to active locale |

---

## Two decisions that shape everything
1. **Keep `ui_language` separate** from `target_language` (smart-default from it).
2. **Adopt i18next + react-i18next.**

**Biggest execution risk:** the **core reader** (RTL + layout + the prompt-text/locale separation) — flagged to require explicit verification in Phase 3 and the risk table.

**Suggested next step:** a concrete Phase-1 **string inventory** (exact files/line-counts per surface) before any code.
