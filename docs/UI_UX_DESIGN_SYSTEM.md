# DecodEbook — Front-End UI/UX Design System & Philosophy

> A consolidated, reusable guide to the visual language, interaction rules, and
> design philosophy of DecodEbook. Written to be **reused as a starting ruleset for
> new projects** and **understood by coding agents (e.g. Claude Code)** — it is
> prescriptive, token-based, and framework-agnostic in principle while concrete in
> its DecodEbook defaults.

**Stack it assumes:** React + TypeScript + Tailwind CSS (utility-first) + lucide-react icons. CSS custom properties expose the tokens to raw CSS (effects, scrollbars); Tailwind `theme.extend` exposes the same tokens as utilities. Nothing here is specific to a backend.

**How to use this doc**
- **Agents:** treat sections 2 (Principles), 5 (Components), 10 (Content/voice) and 13 (Agent rules) as hard constraints. Reuse the recipe names; don't invent new one-off styles when a recipe exists.
- **New projects:** keep the *structure* (token layers, component recipes, state model, platform rules). Swap the accent hue and font pairing; everything else generalizes.

---

## 1. Identity in one line
A **dark, high-contrast, cyberpunk "HUD" aesthetic**: near-black "void" backgrounds, a single **neon-cyan** accent, a monospaced "tech" voice for chrome, and restrained neon glow. Content is calm and readable; *chrome* is the cyberpunk.

---

## 2. Design Philosophy (principles)

1. **Fidelity to content over decoration.** The product reproduces a source faithfully (books). The reading surface is calm, legible, and uses the user's chosen content font; the cyberpunk styling lives in the *chrome* (toolbars, buttons, loaders), never in the content.
2. **One accent, used with restraint.** Neon-cyan `#00f3ff` is the single interactive/brand accent. Neon-red is reserved for danger/stop. Beyond those, users may pick one of **7 named highlight themes** (Neon Blue · Matrix Green · Laser Red · Solar Amber · Ultra Violet · Neural Pink · Cyber Yellow). Always refer to a color by its **user-facing theme name**, not the Tailwind token (`neon.pink`…) — the token is an implementation detail, the name is the design vocabulary. Glow is a seasoning, not a sauce.
3. **Single source of truth for chrome.** Every repeating surface (toolbar, action button, selector cluster, loader, empty state, status message) is defined **once** as a named recipe. Components compose the recipe; they do not re-implement it. This is why all module toolbars line up to the pixel.
4. **Consistency is a feature.** Every module uses the same bar heights, control sizes, loader, idle state, and microcopy voice. Divergence is a bug.
5. **State is always explicit.** Every async surface has the same five states — `idle → loading → result → error → out-of-credits` — each with a defined visual. Never leave a surface ambiguous.
6. **Mobile and desktop are both first-class.** Layouts differ by breakpoint; touch targets, gestures, and keyboard behavior are designed, not inherited.
7. **Honesty in microcopy and cost.** Labels say what will happen; any paid action shows its cost before it runs; errors state what failed.
8. **Principle before heuristics.** Fix layout/visual issues at the mechanism (the shared recipe / the real measured value), not with per-component patches.

---

## 3. Visual Language

### 3.1 Color system (semantic tokens)
Define tokens in **two mirrored places** — CSS variables (`:root`) for raw CSS, and Tailwind `theme.extend.colors` for utilities — so `--neon-cyan` and `text-neon-cyan` are the same value.

| Role | Token | Value | Usage |
|---|---|---|---|
| Primary accent / brand / interactive | `neon.cyan` | `#00f3ff` | buttons, links, focus, active, highlights, loaders |
| Danger / stop | `neon.red` | `#ff003c` | STOP state, destructive actions, errors |
| User highlight themes (7) | Neon Blue · Matrix Green · Laser Red · Solar Amber · Ultra Violet · Neural Pink · Cyber Yellow | `#00f3ff · #10b981 · #ff003c · #f59e0b · #a78bfa · #ff4fd8 · #FCEE0A` | user-selectable text-highlight / ink hues; default **Neon Blue** (= the neon-cyan brand). Reference by theme name, not token |
| Background (deepest → raised) | `void.0 / void.1 / void.2` | `#020202 / #050505 / #0a0a0c` | app bg → panels → cards |
| Surface | `surface` | `#0a0a0c` | card/panel fill |
| Text high / mid / dim | `fg.hi / fg.mid / fg.dim` | `#f4f4f5 / #a1a1aa / #8b8b95` | primary / secondary / tertiary text |
| HUD edge | `edge` | `rgba(0,243,255,0.15)` | faint cyan borders |

**Rules**
- Backgrounds are near-black in a **three-step depth ladder** (`void-0` app → `void-1` panel → `void-2` card). Never introduce mid-grey page backgrounds.
- **`fg-dim` is the minimum text color** — it is chosen to pass WCAG 4.5:1 on `void-0`. Do not go dimmer for body text.
- Zinc borders (`border-zinc-800`) denote *content* hierarchy; cyan borders (`border-cyan-900/40`, `edge`) denote *interactive HUD* surfaces. Keep the distinction.
- **Naming rule:** `neon.cyan` / `neon.red` / `void.*` etc. are *semantic design tokens* and are referenced as such. The user-selectable **highlight themes** are different — they always go by their on-brand **name** (Neon Blue, Solar Amber, Neural Pink…), never the raw Tailwind class underneath (`bg-neon-pink`, `bg-amber-500`). Names are the shared design vocabulary; tokens/classes are implementation.

### 3.2 Glow scale (box-shadow tokens)
Glow is tokenized so it's consistent, not ad-hoc. Never hand-write a neon box-shadow; use the scale.

| Token | Value | When |
|---|---|---|
| `glow-ambient` | `0 0 15px rgba(0,243,255,0.05)` | resting panel halo |
| `glow-sm` / `glow-cyan` | `0 0 10–15px rgba(0,243,255,0.30)` | resting interactive element |
| `glow-press` | `0 0 20px rgba(0,243,255,0.60)` | active/pressed |
| `glow-lg` | `0 0 30px rgba(0,243,255,0.30)` | hover lift |
| `glow-red` | `0 0 12px rgba(255,0,60,0.80)` | danger |

### 3.3 Typography
- **Body / UI default:** `Inter`, sans-serif.
- **HUD / "tech" voice:** `Share Tech Mono` (`.font-tech`). Use for module labels, toolbar text, loader text, HUD chrome — anything that should feel like a terminal readout. Monospace + uppercase + wide tracking is the house HUD style.
- **Content font:** user-selectable (`.content-font` reads `var(--content-font)`); applied to all source-derived reading content so the reader is calm and user-controlled.
- **Chrome type scale (compact):** control text is small and dense — `text-[10px]`/`text-[11px]`, `font-bold`, `uppercase`, `tracking-wide/widest`. HUD labels are **SCREAMING_SNAKE** (see §10).
- **Mobile input minimum 16px** on any `<input>/<textarea>` to prevent iOS zoom-on-focus (or lock the viewport while focused — see §9).

### 3.4 Iconography
- `lucide-react`, stroke-style, sizes 13–16px in chrome, 24–48px in empty states.
- **Each module owns one icon**, reused everywhere it appears (tab, header, idle state): VOICE_SYNTH→Headphones, NET_CAST→Mic2, VISUAL_CORE→ImageIcon, CINE_RENDER→Film, MEM_LOG→Notebook, AI_ASSISTANT→Cpu/MessageSquare. Idle states show the module's own icon.
- Brand mark: **`>_`** — a chevron + blinking underscore in Share Tech Mono (one shared `BrandMark` component; em-scaled; optional glow/blink).

### 3.5 Surfaces, borders & signature effects
- **`.hud-panel`** — the interactive toolbar surface: `bg-zinc-950/80`, cyan-tinted border, ambient glow, fixed bar height (see §4). Use only for cyan-edged interactive bars.
- **`.content-panel`** — content/card surface: `bg-void-2 border border-zinc-800`. Use for players, viewers, file rows.
- **`.hud-border`** — decorative HUD corner brackets (cyan L-corners) for hero/section frames.
- **Signature effects (use sparingly, low opacity):** CRT `.scanlines` overlay (opacity ~0.3), subtle `.bg-grid` (40px), thin 4px custom scrollbar (cyan on hover). These set atmosphere; never let them reduce legibility.

---

## 4. Spacing, Sizing & the Bar System
A strict control-sizing system is what makes every module line up. Treat these as fixed.

- **Bar height:** `h-[42px] md:h-[50px]` for every toolbar / minimized player bar (`.hud-panel`). Mobile 42, desktop 50 — app-wide.
- **Controls inside bars:** `h-7 md:h-8` (28/32px) for buttons and selector clusters, so the bar frame height is identical across modules (border + padding + 28px control).
- **Round icon buttons must be 1:1 (square).** Use equal `w/h` (e.g. `w-7 h-7 md:w-8 md:h-8`) or `aspect-square` with matching padding, **plus `!min-h-0`**. (See the touch-min trap below.)
- **Primary action pill keeps ONE width** across INITIATE/REGENERATE/STOP (`min-w-[104px] md:min-w-[122px]`) so state changes don't shift the toolbar.
- **Radii:** `rounded-sm` for chips/controls, `rounded-lg` for cards/panels, `rounded-full` for round buttons, `rounded-2xl` for floating bars.
- **Touch-min trap:** a global `@media (pointer: coarse)` rule forces `min-height: 44px` on interactive elements (accessibility). Compact chrome controls must **opt out** with `!min-h-0` (which beats the unlayered rule) — otherwise they stretch taller than their width on mobile. This is the #1 cause of "non-square button" bugs.
- Respect **safe-area insets** (`env(safe-area-inset-*)`); the app root is `position: fixed` and inset by the safe area.

### 4.1 My Account

The signed-in panel uses the following dimensions in CSS pixels. Panel heights include borders and padding. Measure gaps between box edges.

| Element | Below 640 px | 640 px and up |
|---|---:|---:|
| Account_Info | 210 | 210 |
| MANAGE_PLAN for all accounts | 315 | 315 |
| Credit_Balance and Earn_Free_Credits, each (`.account-billing-panel`) | 315 | 315 |
| Plan cards, pack cards and the Free availability message | 68 | 68 |
| Sign Out, plan action, Buy and pack status | 33 | 33 |
| Linked account buttons | 32 | 32 |
| Account_Info avatar diameter | 44 | 44 |
| Profile row to the linked accounts heading | 16.5 | 16.5 |
| Linked account buttons to Sign Out | 9.5 | 9.5 |
| Sign Out to Reset Password | 8 | 8 |
| Reset Password control height | 16 | 16 |
| Reset Password hit area to the inside of the bottom border | 16 | 16 |
| Buy or pack status to the inside of the bottom border | 16 | 16 |
| Plan or pack card to its action button | 9.5 | 9.5 |

- Leave 12 px between each title and its panel, 16 px inside framed panels and 8 px between columns.
- Measure the 16 px bottom gap from the lower edge of each control to the inside of the card border on all screens. Center the Reset Password label in its 16 px button.
- Account_Info shows the active tier at the top right of the avatar. Use a theme-blue avatar border and an 11 px tall badge with 7 px type. Place the email below the display name and Billing & invoices at the right of that line for users with a billing profile.
- After all profile changes are saved, close Edit Profile and keep My Account open. If any change fails, show the error in the editor and retry only the unsaved changes.
- In the sidebar, center the SYS_CONFIG mode badge, the MY_INBOX unread dot and the MY_ACCOUNT plan badge in the same 28 px column inside the 16 px right padding. Use the avatar's `StatusBadge` for both badges. Core and Free use neutral gray. Ultra, Plus and Pro use the theme accent. Leave the tier blank until the current account's plan loads.
- Update Subscription and Credit Packs stay visible for all accounts. They share a 315 px panel equally, with a 12 px gap and three aligned columns. Each heading is 16 px tall with an 8 px gap before the cards.
- Place Compare Plans to the right of Update Subscription and open `/docs/compare-plans` in a new tab. At inner widths up to 244 px, use an 8 px link. Hide the link icon at 224 px or less.
- Stack a 16 px circle, the 12 px plan name and the price in three centered rows. The amount uses 11–14 px bold type and the /mo suffix uses 8–10 px regular type. Give the selected plan a theme-colored circle with a centered check and leave the other circles empty. The plan cards share one action button.
- Give each pack a quantity and price. Only the active paid plan has separate Buy buttons. At inner widths up to 352 px, keep the repeated credits unit available to screen readers. The Credit Packs heading identifies the units visually.
- Only the rows under Credit History and the list under Program terms expand into the remaining panel height. Keep the controls above them in place.
- Previews have one full-width read-only status 9.5 px below the cards. Upgrades show UPGRADE TO UNLOCK. Pro readers previewing Plus see UNLOCKS WHEN PLUS STARTS. Selecting Free on any account, including the default Free view, shows “Credit packs are available on Plus and Pro.” above LOCKED. Only the subscription button can submit a plan change. The checkmark follows the selection while the avatar badge shows the active tier.
- After a confirmed Pro to Plus change, show the effective date, monthly credit expiry and retained balances under the monthly meter until the schedule ends or is withdrawn. On return to Free, show any remaining starter credits in the original 500-credit meter. Count other rewards separately.
- Place the optional undo link 8 px below MANAGE_PLAN in a 16 px row.

---

## 5. Component Patterns (the recipes)
Define each once (CSS `@layer components` or a shared React component). Compose, don't re-implement.

### 5.1 Toolbar / control bar — `.hud-panel`
Fixed-height cyan-edged bar holding the action button + selector cluster. Every module's toolbar uses it → they align.

### 5.2 Primary action button — `.btn-action` + state modifier
- Base `.btn-action`: compact pill, `font-mono uppercase font-bold`, `h-7 md:h-8`, fixed min-width, `active:scale-[0.97]`, `!min-h-0`.
- States: `.btn-go` (cyan on black, resting glow) for INITIATE/REGENERATE; `.btn-stop` (red) while generating.
- **Label/state model:** `INITIATE` (first run) → `REGENERATE` (has result) and `STOP` (generating). The button flips to STOP the instant generation starts (both for multi-phase flows), and STOP must actually abort.

### 5.3 Selector cluster — `.select-group`
Inline native `<select>`s (voice/tone/style/language) capped to the control height. Natives are `appearance-none` + fixed Tailwind width + a custom cyan chevron, so **every dropdown is identical width** regardless of its longest option. Lock selects (disabled + dimmed) while the module is busy.

### 5.4 Loaders / initiating state — ONE engine loader
- **Exactly one loader** for all initiating/loading states: a compact CPU/engine spinner (cyan ring + chip + dashed HUD ring) with a single **SCREAMING_SNAKE** label (e.g. `GENERATING_PODCAST…`). No sub-line. Uniform size; never wrap it in `scale-*`.
- Idle text sits in `EmptyState`, not the loader.
- *Design note:* DecodEbook explored many fancy loaders (marquee, matrix, particle field, typing) and deliberately **standardized on the single engine spinner** for consistency. If you keep alternates, keep them on disk but don't apply them.

### 5.5 Empty / idle state — `EmptyState`
- Shared component: centered **module icon** (48px) + a `*_Core_Idle`-style label in Share Tech Mono, centered, **no sub-text** by default. One treatment across all modules so empty screens read as one system.

### 5.6 Status / error / success — `StatusMessage`
- One tip component with exactly three variants: **`error`** (neon-red ⚠), **`success`** (cyan ✓), **`hazard`** (cyan ⚠ + CTA, used for the credits notice). 14px mono, centered, optional sub-line + action button. Don't add bespoke error UIs.

### 5.7 Credits / blocked action — `CreditNotice`
- A `hazard` StatusMessage: balance-aware ("Not enough credits" vs "Out of credits"), what you have vs need, and a single CTA (Upgrade / Buy pack). **Block the action from starting** rather than charging then failing. Bind the last two words with a non-breaking space so no word orphans.

### 5.8 Modals / sidebar panels — one container pattern
All overlay panels (settings, account, files, inbox) share **one** container:
```
backdrop:  fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/90 backdrop-blur-md
panel:     bg-void-1 border border-zinc-800 rounded-lg w-full max-w-2xl h-[90dvh] … + top gradient edge
```
→ On mobile this is `calc(100vw-32px)` wide × `90dvh`, centered. Every panel matches.

### 5.9 Floating / selection popups
- **Selection menu** (reader): desktop = small anchored menu; mobile = **full-width bottom bar with equal-width (`flex-1`) buttons**, icon-over-label, matching the definition-popup width with side margins.
- **Popups that pair** (e.g. Definition and Comment) must share **width and header icon/text size**. Remove redundant close buttons when the surface dismisses on outside-tap.

### 5.10 Toasts / notifications
- Transient toast on a fresh event; one accent color per type (update→cyan, bonus→amber, danger→red). Persistent inbox uses the same color coding.
- Below 640 px, inbox rows keep 12 px titles, 9 px timestamps and 10 px previews. Keep the full timestamp at the right of the first line. A long title can use the full second line and expands on tap. Reserve the same space for the unread dot in every row.

### 5.11 Message catalog — by type, with scenario
Every user-facing message: **when & where** it appears, its icon, and its layout. (The components are §5.5–5.10; this is the consolidated map.)

| Message | When & where it appears (scenario) | Icon · color | Layout — align / wrap / adaptive |
|---|---|---|---|
| **Status tip — error** (`StatusMessage`) | A generation / auth / billing action **fails** — in the module that ran it: VOICE_SYNTH / NET_CAST / VISUAL_CORE / CINE_RENDER (with *Retry*), AuthModal & MY_ACCOUNT (inline), plus **"Source required"** when a chapter can't be indexed | ⚠ `AlertTriangle` · neon-red | centered; wraps (sub `max-w-xs`); CTA `w-[200px] h-9` mobile → `sm:auto` desktop |
| **Status tip — success** (`StatusMessage`) | An auth / billing action **succeeds** — inline under the AuthModal / MY_ACCOUNT form | ✓ `CheckCircle2` · cyan | centered; inline = single line |
| **Credit notice** (`CreditNotice` → hazard) | A **paid action is blocked** by insufficient balance (checked *before* generating) — every module (VOICE/CAST/VISUAL/CINE/AI_ASSISTANT), the Define popup, the upload area, the figure overlay | ⚠ `AlertTriangle` · cyan + CTA | centered; sub wraps, last 2 words nbsp-bound; CTA adaptive |
| **Idle / empty** (`EmptyState`) | A module is **open but nothing generated yet** — module content area (Voice/Cast/Visual/Cine_Core_Idle, Mem_log_idle) | module icon 48px `opacity-20` | centered; wraps; identical on both platforms |
| **Transient toast** (notifToast) | A **fresh notification arrives** — product update / bonus-credit grant / 90%-usage — pinned bottom-center above everything | 16px: `Megaphone`·cyan / `Gift`·amber / `⚠`·red | left-aligned, **single line** (truncate + clamp); `max-w` fits mobile, `md:left-64` clears the open sidebar |
| **Translation out-of-credits** (reader) | Translation is **blocked by credits** — a **floating `CreditNotice`** over the translated (right) half, vertically centered; the per-paragraph translation slots render empty | (uses `CreditNotice`, frameless) | floating overlay (`absolute`, `pointer-events-none` wrapper so the text scrolls/selects behind it) — **never inline**: a block in a translation cell would strut the row-aligned grid |
| **Figure overlay** — rendering / fail / nocredits | While **translating a figure** (Redraw/Overlay): generating / errored (incl. region block) / blocked by credits — centered over the translated figure in split view | — / ⚠ red / CreditNotice | centered overlay, overflow-clipped (never spills); fail message **auto-shortens on mobile** |
| **Initiating text** (`Loader`) | While a module is **actively generating** after INITIATE — center of the module content | CPU / engine spinner | SCREAMING_SNAKE mono, centered, one size everywhere |

---

## 6. Layout & Responsive
- **Breakpoints:** mobile `<640`, tablet `640–1024`, desktop `>1024` (Tailwind `md`/`lg`).
- **Desktop:** multi-column (sidebar + content + docked player/module). **Mobile:** single column; sidebar becomes a slide-out; modules minimize to a bottom bar; tabs merge into the header (icon-only).
- **Mobile bars go full reader-width** with equal `flex-1` buttons and small side margins — never content-width with horizontal scroll.
- **Split / side-by-side content invariant:** when two streams must align row-by-row AND keep left/right ownership (e.g. original vs translation), use a **CSS grid with shared row tracks** (one grid row per entry), **not** CSS multi-column (independent flows drift and can't align).
- **Never put a tall notice inside a row-aligned cell.** In such a layout a block taller than its row (a CreditNotice, a banner) stretches the shared row track → the *other* side struts too. Any status/credit overlay must **float** (`absolute` on the relative container, `pointer-events-none` wrapper so content scrolls/selects behind it), anchored to the relevant half — not sit in a cell.
- Measure real layout zones for anything size-sensitive (e.g. compute a page/content budget from the actual rendered width × height × font), not from a hard-coded constant.
- **Flex truncation rule:** for text to ellipsize, it needs `truncate` **and** `min-w-0` on every flex ancestor **and** a *shrinkable* parent — a `shrink-0` ancestor refuses to give up width, so the child's `truncate` never fires and the overlong text pushes its siblings out of view. In a row where one item is variable-length (a title) and the others are fixed chrome (tabs/badges), make the variable item **`shrink`** (so it ellipsizes) and pin the fixed items with **`shrink-0`** (so they keep their size). Classic bug: a long title squeezing a fixed toolbar off-screen.

---

## 7. Interaction & Motion
- **Transitions:** `transition-all`/`transition-colors`; press feedback `active:scale-[0.95–0.97]`; entrance `animate-fade-in` / `animate-fade-in-up`; terminal cursor `animate-blink`.
- **One element, two gestures:** give **tap/click** the primary action (e.g. expand to a lightbox — tap again to return) and reserve the context menu for **long-press (touch) / right-click (mouse)**. Don't overload double-tap/double-click as a second trigger — it conflicts with single-tap and needs fragile timers.
- **Ghost-click guard:** the gesture that *opens* a tap-dismissible popup (long-press release / the second tap) fires a synthetic `click`/`touchstart` ~300ms later. Without a guard it lands on the popup's backdrop and closes it before the user can act. Stamp the open time and **ignore backdrop dismissals for ~500ms** after opening.
- **Glow responds to interaction:** resting `glow-sm` → hover `glow-lg` → active `glow-press`.
- **Restraint:** motion is quick and functional (fades, tiny scales, blinks). Avoid long, flashy, or looping animations in core flows. The product chose the plainest loader on purpose.
- **Hover is desktop-only.** On touch, `:hover` sticks after a tap — convert hover-reveal overlays to **tap-toggles** (see §9).

---

## 8. Accessibility
- **Contrast:** body text ≥ `fg-dim` (4.5:1 on `void-0`); don't dim below it.
- **Focus:** visible 2px neon-cyan outline on `:focus-visible` (keyboard users), suppressed for pointer users.
- **Touch targets:** ≥44px by default (global `pointer: coarse` rule); compact chrome opts out deliberately with `!min-h-0` but stays comfortably tappable (≥28px + padding).
- **Dialogs:** `role="dialog" aria-modal`, Esc to close, labelled; keyboard navigable.
- **Icon-only buttons** carry `aria-label`/`title`.
- Dark theme is the default (no light mode); provide user controls for font, size, line-height.

---

## 9. Platform Rules (iOS / WebKit) — required, not optional
These are hard-won and must be carried into any touch web app:
- **Keyboard & fixed panels:** size against `window.visualViewport`. Anchor a full-screen panel's **top to a constant** and **shrink its height from the bottom** when the keyboard opens — never add `visualViewport.top` to the top (it shoves the panel down). iOS fires *transient* resize events mid-animation; **re-measure after it settles** (e.g. `setTimeout` at ~150ms & ~400ms + on `focusin`) or the panel keeps a wrong size until a re-render.
- **Sticky hover:** `:hover` persists after a tap on touch → make hover-reveal overlays **tap-toggle** (detect coarse pointer / `maxTouchPoints`).
- **Audio gesture unlock:** on iOS, `speechSynthesis.speak()` / `audio.play()` are blocked once the tap gesture is lost to an `await`. Do any cache/decision check **synchronously** before speaking, and unlock the shared `<audio>` element inside the tap. Add a watchdog so a blocked call can't hang "playing" state.
- **Input zoom:** inputs < 16px zoom the viewport on focus; use ≥16px or toggle `maximum-scale=1` on focus/blur.
- **Video:** iOS can't play a `<video>` from a blob URL with a `#t=` media-fragment seek; drop the seek on iOS (or use a data URL where size allows).

---

## 10. Content, Voice & Microcopy
- **HUD labels are SCREAMING_SNAKE** with a trailing `…` for loaders (`GENERATING_MAP…`, `LOADING_MODULE…`, `PREPARING_BOOK…`). Keep one casing style across all HUD/system text.
- **Module names are a fixed vocabulary** (VOICE_SYNTH, NET_CAST, VISUAL_CORE, CINE_RENDER, MEM_LOG, AI_ASSISTANT). Idle states read `Voice_Core_Idle` / `Cast_Core_Idle` etc. On narrow screens, show short module names (VOICE/CAST/VISUAL/CINE/ASST), full on desktop.
- **Be concrete, not vague.** Prefer precise words over mood words — the project deliberately removed vague "neural" wording (`DECODING_NEURAL_STREAM→GENERATING_PODCAST`, `EXTRACTING_NEURAL_CONCEPTS→EXTRACTING_KEY_CONCEPTS`).
- **Theme/option names:** two-word, on-brand — the 7 highlight themes are Neon Blue, Matrix Green, Laser Red, Solar Amber, Ultra Violet, Neural Pink, Cyber Yellow. Use these names in UI *and* docs; never surface the Tailwind class.
- **Errors** state what failed + a retry/next step; **credit tips** state balance + cost + one CTA.
- Taglines/system lines stay terse and terminal-flavored (`V.1.0 // Book Decoding Interface`).

---

## 11. The Five-State Model (apply to every async surface)
| State | What the user sees |
|---|---|
| **Idle** | `EmptyState`: module icon + `*_Core_Idle` label; controls ready |
| **Loading** | the single engine `Loader` + SCREAMING_SNAKE label; action pill shows **STOP** (abortable); controls locked |
| **Result** | the content (player/image/text); action pill shows **REGENERATE** |
| **Error** | `StatusMessage variant="error"` with retry |
| **Out-of-credits** | `CreditNotice` (hazard) with Upgrade/Buy CTA; action never started |

---

## 12. Engineering Conventions (that keep the design intact)
- **Recipes are the single source of truth** (`@layer components` in CSS or shared components). Don't duplicate a toolbar/button/loader inline.
- **Tailwind-first;** reach for CSS vars only for effects/scrollbars/animations. Never hand-write neon shadows — use the `glow-*` scale.
- **No per-component ad-hoc chrome.** If you need a variant, add it to the recipe, not a one-off.
- **Internal sentinels stay internal.** (DecodEbook uses Private-Use-Area Unicode markers in extracted text; they are stripped before display/TTS/search and never shown.)
- **Verify the render, not just the data.** A visual bug can live in the render path even when the data is correct — inspect the actual rendered effect before editing.
- **Ship path:** build → staging deploy → verify on real devices → prod. A postbuild scan blocks secrets from the bundle.

---

## 13. Rules for AI Agents (do / don't checklist)
**Do**
- Use existing tokens (`void-*`, `fg-*`, `neon-cyan`, `glow-*`) and recipes (`.hud-panel`, `.btn-action`+`.btn-go/.btn-stop`, `.select-group`, `EmptyState`, `StatusMessage`, `CreditNotice`, the modal container).
- Keep bar heights `h-[42px] md:h-[50px]` and controls `h-7 md:h-8`; make icon buttons square with `!min-h-0`.
- Give every async surface the full five-state model; flip the action pill to STOP on start and make STOP abort.
- Write HUD/system text in SCREAMING_SNAKE; use the module's own icon in its idle state.
- Handle iOS: sync-before-speak, constant-top keyboard panels, tap-toggle hovers, ≥16px inputs.
- Match paired popups (width + header sizes); surface cost before paid actions.

**Don't**
- Don't invent a new loader/spinner, a new error box, or a one-off toolbar — compose the recipe.
- Don't hand-write neon glows, mid-grey backgrounds, or text dimmer than `fg-dim`.
- Don't use CSS multi-column where rows must align — use a shared-row CSS grid.
- Don't add `visualViewport.top` to a mobile panel's top; don't let an `await` precede an iOS `speak()`.
- Don't let compact buttons miss `!min-h-0` (they'll become non-square on touch).
- Don't use vague mood words in labels when a concrete word exists.

---

## 14. Portability — reusing this for a new project
1. **Keep the token layers** (CSS vars + Tailwind mirror) and the **three-step depth ladder** (`void-0/1/2`) + `fg-hi/mid/dim`.
2. **Pick one accent hue** (swap `#00f3ff`), keep red for danger; regenerate the `glow-*` scale from the new hue.
3. **Pick a 2-font pairing:** a calm UI/body font + one "voice" font for chrome (monospace here). Keep SCREAMING_SNAKE HUD labels if you want the terminal feel, or soften the voice for a non-cyberpunk brand.
4. **Reuse verbatim:** the bar/control sizing system (§4), the component recipes (§5), the five-state model (§11), the platform rules (§9), and the agent checklist (§13). These are brand-neutral.
5. **Re-skin, don't re-architect:** change colors/fonts/effects; keep the single-source-of-truth structure, the state model, and the consistency discipline — that discipline, not the neon, is what makes the system cohere.

---

# DecodEbook — 前端 UI/UX 设计系统与理念（简体中文）

> 对 DecodEbook 视觉语言、交互规则与设计理念的统一整理，旨在既可**作为新项目的起步规范复用**，也能被**编码智能体（如 Claude Code）理解**——它是规范性的、基于 token 的；原则上与框架无关，但对 DecodEbook 的默认值则给出具体取值。

**假定技术栈：** React + TypeScript + Tailwind CSS（utility-first）+ lucide-react 图标。CSS 自定义属性把 token 暴露给原生 CSS（效果、滚动条）；Tailwind `theme.extend` 把同一套 token 暴露为工具类。此处无任何内容与后端绑定。

**如何使用本文档**
- **智能体：** 将第 2 节（理念）、第 5 节（组件）、第 10 节（内容/语气）与第 13 节（智能体规则）视为硬性约束。复用配方名称；已有配方时不要自造一次性样式。
- **新项目：** 保留其*结构*（token 分层、组件配方、状态模型、平台规则）。替换强调色相与字体搭配；其余均可泛化。

---

## 1. 一句话身份
一种**深色、高对比的赛博朋克「HUD」美学**：接近纯黑的「void」背景、单一的 **neon-cyan** 强调色、用于 chrome 的等宽「tech」语气，以及克制的霓虹辉光。内容冷静可读；*chrome* 才是赛博朋克。

---

## 2. 设计理念（原则）

1. **内容的忠实高于装饰。** 产品忠实复现来源（书籍）。阅读界面冷静、易读，使用用户选择的内容字体；赛博朋克样式存在于 *chrome*（工具栏、按钮、loader）中，绝不进入内容。
2. **单一强调色、克制使用。** neon-cyan `#00f3ff` 是唯一的交互/品牌色；neon-red 专用于危险/停止。除此之外，用户可从 **7 个具名高亮主题**（Neon Blue · Matrix Green · Laser Red · Solar Amber · Ultra Violet · Neural Pink · Cyber Yellow）中选择。始终用**面向用户的主题名**称呼颜色，而非 Tailwind token（`neon.pink`…）——token 是实现细节，名字才是设计词汇。辉光是调味，不是主菜。
3. **chrome 的单一事实来源。** 每个重复出现的界面（工具栏、操作按钮、选择器组、loader、空态、状态提示）**只定义一次**为具名配方。组件组合配方，不重新实现。正因如此所有模块工具栏能像素级对齐。
4. **一致性即功能。** 每个模块使用相同的 bar 高度、控件尺寸、loader、空态与文案语气。偏离即缺陷。
5. **状态永远显式。** 每个异步界面有相同的五态——`idle → loading → result → error → out-of-credits`——各有既定视觉。绝不让界面含糊。
6. **移动端与桌面端都是一等公民。** 布局随断点不同；触控目标、手势、键盘行为是设计出来的，而非继承的。
7. **文案与成本的诚实。** 标签说明将发生什么；任何付费操作在执行前展示成本；错误说明何处失败。
8. **原则先于启发式。** 在机制处（共享配方 / 真实测量值）修复布局/视觉问题，而非逐组件打补丁。

---

## 3. 视觉语言

### 3.1 颜色系统（语义 token）
在**两个镜像的地方**定义 token——`:root` 的 CSS 变量（供原生 CSS）与 Tailwind `theme.extend.colors`（供工具类）——使 `--neon-cyan` 与 `text-neon-cyan` 为同一取值。

| 角色 | Token | 取值 | 用途 |
|---|---|---|---|
| 主强调 / 品牌 / 交互 | `neon.cyan` | `#00f3ff` | 按钮、链接、焦点、激活、高亮、loader |
| 危险 / 停止 | `neon.red` | `#ff003c` | STOP 态、破坏性操作、错误 |
| 用户高亮主题（7 个） | Neon Blue · Matrix Green · Laser Red · Solar Amber · Ultra Violet · Neural Pink · Cyber Yellow | `#00f3ff · #10b981 · #ff003c · #f59e0b · #a78bfa · #ff4fd8 · #FCEE0A` | 用户可选的文本高亮 / ink 色；默认 **Neon Blue**（= neon-cyan 品牌色）。用主题名引用，而非 token |
| 背景（最深 → 抬升） | `void.0 / void.1 / void.2` | `#020202 / #050505 / #0a0a0c` | 应用背景 → 面板 → 卡片 |
| 表面 | `surface` | `#0a0a0c` | 卡片/面板填充 |
| 文本 高/中/暗 | `fg.hi / fg.mid / fg.dim` | `#f4f4f5 / #a1a1aa / #8b8b95` | 主/次/三级文字 |
| HUD 边缘 | `edge` | `rgba(0,243,255,0.15)` | 淡 cyan 边框 |

**规则**
- 背景是接近纯黑的**三级深度阶梯**（`void-0` 应用 → `void-1` 面板 → `void-2` 卡片）。切勿引入中灰色页面背景。
- **`fg-dim` 是文本的最低颜色**——它被选定以在 `void-0` 上满足 WCAG 4.5:1。正文不要更暗。
- zinc 边框（`border-zinc-800`）表示*内容*层级；cyan 边框（`border-cyan-900/40`、`edge`）表示*交互式 HUD* 表面。保持区分。
- **命名规则：** `neon.cyan` / `neon.red` / `void.*` 等是*语义化设计 token*，按 token 引用即可。用户可选的**高亮主题**不同——始终用其 on-brand **名字**（Neon Blue、Solar Amber、Neural Pink…），绝不用底层 Tailwind 类（`bg-neon-pink`、`bg-amber-500`）。名字是共享的设计词汇，token/类是实现。

### 3.2 辉光等级（box-shadow token）
辉光被 token 化以保持一致、避免随意。切勿手写霓虹 box-shadow；使用该等级。

| Token | 取值 | 何时 |
|---|---|---|
| `glow-ambient` | `0 0 15px rgba(0,243,255,0.05)` | 面板静息光晕 |
| `glow-sm` / `glow-cyan` | `0 0 10–15px rgba(0,243,255,0.30)` | 交互元素静息 |
| `glow-press` | `0 0 20px rgba(0,243,255,0.60)` | 激活 / 按下 |
| `glow-lg` | `0 0 30px rgba(0,243,255,0.30)` | 悬停抬升 |
| `glow-red` | `0 0 12px rgba(255,0,60,0.80)` | 危险 |

### 3.3 字体
- **正文 / UI 默认：** `Inter`, sans-serif。
- **HUD / 「tech」语气：** `Share Tech Mono`（`.font-tech`）。用于模块标签、工具栏文字、loader 文字、HUD chrome——任何应像终端读数的内容。等宽 + 大写 + 宽字距是家族 HUD 风格。
- **内容字体：** 用户可选（`.content-font` 读取 `var(--content-font)`）；应用于所有来源阅读内容，使阅读区冷静、由用户掌控。
- **chrome 字号（紧凑）：** 控件文字小而密——`text-[10px]`/`text-[11px]`、`font-bold`、`uppercase`、`tracking-wide/widest`。HUD 标签为 **SCREAMING_SNAKE**（见 §10）。
- **移动端输入框最小 16px**，以防 iOS 聚焦缩放（或在聚焦时锁定视口——见 §9）。

### 3.4 图标
- `lucide-react`，描边风格，chrome 中 13–16px，空态中 24–48px。
- **每个模块拥有一个图标**，在其出现处（tab、头部、空态）复用：VOICE_SYNTH→Headphones、NET_CAST→Mic2、VISUAL_CORE→ImageIcon、CINE_RENDER→Film、MEM_LOG→Notebook、AI_ASSISTANT→Cpu/MessageSquare。空态显示模块自身图标。
- 品牌标记：**`>_`**——Share Tech Mono 中的箭头 + 闪烁下划线（一个共享 `BrandMark` 组件；按 em 缩放；可选辉光/闪烁）。

### 3.5 表面、边框与标志性效果
- **`.hud-panel`**——交互式工具栏表面：`bg-zinc-950/80`、cyan 调边框、环境辉光、固定 bar 高度（见 §4）。仅用于 cyan 边的交互条。
- **`.content-panel`**——内容/卡片表面：`bg-void-2 border border-zinc-800`。用于播放器、查看器、文件行。
- **`.hud-border`**——装饰性 HUD 角标（cyan L 形角）用于 hero/分区框。
- **标志性效果（谨慎、低不透明度）：** CRT `.scanlines` 叠层（不透明度约 0.3）、淡 `.bg-grid`（40px）、4px 细自定义滚动条（悬停 cyan）。它们营造氛围；绝不以降低可读性为代价。

---

## 4. 间距、尺寸与 Bar 系统
严格的控件尺寸系统是让每个模块对齐的关键。视为固定。

- **Bar 高度：** 每个工具栏 / 最小化播放条（`.hud-panel`）为 `h-[42px] md:h-[50px]`。移动 42、桌面 50——全应用统一。
- **Bar 内控件：** 按钮与选择器组为 `h-7 md:h-8`（28/32px），使跨模块的框高一致（边框 + 内边距 + 28px 控件）。
- **圆形图标按钮必须 1:1（正方形）。** 用相等 `w/h`（如 `w-7 h-7 md:w-8 md:h-8`）或 `aspect-square` + 匹配内边距，**外加 `!min-h-0`**。（见下方触控陷阱。）
- **主操作按钮保持单一宽度**，跨 INITIATE/REGENERATE/STOP（`min-w-[104px] md:min-w-[122px]`），使状态变化不致移动工具栏。
- **圆角：** chip/控件 `rounded-sm`，卡片/面板 `rounded-lg`，圆形按钮 `rounded-full`，浮动条 `rounded-2xl`。
- **触控最小尺寸陷阱：** 全局 `@media (pointer: coarse)` 规则对交互元素强制 `min-height: 44px`（无障碍）。紧凑 chrome 控件必须用 `!min-h-0` **退出**（它压过未分层的规则）——否则在移动端会被拉得比宽度更高。这是「非正方形按钮」问题的头号来源。
- 尊重 **safe-area insets**（`env(safe-area-inset-*)`）；应用根为 `position: fixed` 并按安全区内缩。

### 4.1 My Account

登录后的账户面板使用以下尺寸，单位为 CSS 像素。面板高度包含边框和内边距，间距按相邻元素的布局边缘测量。

| 元素 | 宽度小于 640 px | 宽度达到 640 px |
|---|---:|---:|
| Account_Info | 210 | 210 |
| 所有档位的 MANAGE_PLAN | 315 | 315 |
| Credit_Balance 与 Earn_Free_Credits 各自的面板（`.account-billing-panel`） | 315 | 315 |
| 档位卡、积分包卡和 Free 的购买条件说明框 | 68 | 68 |
| Sign Out、套餐操作、Buy 和积分包状态栏 | 33 | 33 |
| 第三方账号绑定按钮 | 32 | 32 |
| Account_Info 头像直径 | 44 | 44 |
| 头像区域到绑定账号标题 | 16.5 | 16.5 |
| 绑定按钮到 Sign Out | 9.5 | 9.5 |
| Sign Out 到 Reset Password | 8 | 8 |
| Reset Password 按钮高度 | 16 | 16 |
| Reset Password 点击区下沿到卡片底边内侧 | 16 | 16 |
| Buy 或积分包状态栏下沿到卡片底边内侧 | 16 | 16 |
| 档位卡或积分包卡到下方操作按钮 | 9.5 | 9.5 |

- 区块标题与面板间隔 12 px。有外框的面板默认保留 16 px 内边距。三列之间相距 8 px。
- 手机端和桌面端都从控件下沿量到卡片底边内侧，间距为 16 px。Reset Password 文字在 16 px 高的按钮内居中。
- Account_Info 头像使用主题蓝边框。右上角显示当前生效的档位，角标高 11 px，字号 7 px。用户名下方直接显示主邮箱，有账单资料时在同一行右侧显示 Billing & invoices。
- 资料全部保存成功后，自动关闭 Edit Profile，保留 My Account。任一项保存失败时，在编辑弹窗内显示错误，重试时只提交未保存的改动。
- 侧栏右侧保留 16 px 内边距。SYS_CONFIG 的模式徽标、MY_INBOX 的未读圆点和 MY_ACCOUNT 的套餐徽标在同一列居中对齐，列宽 28 px。两处徽标与头像共用 `StatusBadge`。Core 和 Free 用灰色，Ultra、Plus 和 Pro 用主题强调色。当前账号的套餐信息加载完成前留空。
- 所有档位始终显示 Update Subscription 和 Credit Packs。两个区域等分 315 px 面板内的可用空间，上下间距 12 px，三列对齐。两个小标题行各高 16 px，与下方卡片相距 8 px。
- Compare Plans 位于 Update Subscription 行右侧，在新标签页打开 `/docs/compare-plans` 权益表。面板内部宽度不超过 244 px 时，链接字号为 8 px。不超过 224 px 时隐藏链接图标。
- 档位卡中依次居中显示 16 px 圆形、12 px 档位名和价格，共三行。金额为 11–14 px 粗体，/mo 为 8–10 px 常规字重。选中项显示主题色圆形和居中对勾，其余项显示空心圆。三张档位卡共用下方的操作按钮。
- 每个积分包显示数量和价格，当前付费档位下方各有一个 Buy 按钮。内部宽度不超过 352 px 时，由 Credit Packs 小标题说明单位，卡内的 credits 单位仍可由屏幕阅读器读取。
- 仅 Credit History 下方的记录和 Program terms 下方的条款列表向下延展。上方控件在各自面板内的位置保持不变。
- 积分包不可购买时，卡片下方间隔 9.5 px 放置一条通栏只读状态。升档显示 UPGRADE TO UNLOCK，Pro 预览 Plus 显示 UNLOCKS WHEN PLUS STARTS。任何账户选中 Free 时均显示 “Credit packs are available on Plus and Pro.” 和下方的 LOCKED，包含 Free 账户的默认状态。只有上方的订阅操作按钮可以提交档位变更。对勾跟随选中的档位，头像角标始终显示当前生效的档位。
- 预约 Pro 转 Plus 后，月度用量条下方显示生效日、月度积分到期及其他积分保留规则，撤销或生效后消失。回到 Free 后，原注册赠分的未用部分归入 500 分用量条，其他奖励单独显示。
- 撤销入口按需显示在 MANAGE_PLAN 下方，间隔 8 px，行高 16 px。

---

## 5. 组件配方（the recipes）
每个只定义一次（CSS `@layer components` 或共享 React 组件）。组合，不重新实现。

### 5.1 工具栏 / 控制条 — `.hud-panel`
固定高度、cyan 边的条，承载操作按钮 + 选择器组。每个模块的工具栏都用它 → 它们对齐。

### 5.2 主操作按钮 — `.btn-action` + 状态修饰
- 基础 `.btn-action`：紧凑按钮、`font-mono uppercase font-bold`、`h-7 md:h-8`、固定 min-width、`active:scale-[0.97]`、`!min-h-0`。
- 状态：`.btn-go`（黑底 cyan，静息辉光）用于 INITIATE/REGENERATE；`.btn-stop`（红）用于生成中。
- **标签/状态模型：** `INITIATE`（首次）→ `REGENERATE`（已有结果）与 `STOP`（生成中）。生成一开始按钮就切为 STOP（含多阶段流程），且 STOP 必须真正中止。

### 5.3 选择器组 — `.select-group`
内联原生 `<select>`（voice/tone/style/language），限高到控件高度。原生控件为 `appearance-none` + 固定 Tailwind 宽度 + 自定义 cyan 箭头，使**每个下拉宽度一致**，与其最长选项无关。模块忙碌时锁定（禁用 + 变暗）。

### 5.4 Loader / 启动中状态 — 单一引擎 loader
- 所有「启动中/加载中」状态使用**唯一一个 loader**：紧凑的 CPU/引擎转圈（cyan 环 + 芯片 + 虚线 HUD 环）配单一 **SCREAMING_SNAKE** 文案（如 `GENERATING_PODCAST…`）。无副行。尺寸统一；切勿用 `scale-*` 包裹。
- 空态文字放在 `EmptyState`，不在 loader。
- *设计说明：* DecodEbook 曾尝试多种花哨 loader（跑马灯、矩阵、粒子场、打字），并刻意**统一为单一引擎转圈**以保持一致。若保留备选，放在磁盘上但不启用。

### 5.5 空态 / Idle — `EmptyState`
- 共享组件：居中**模块图标**（48px）+ `*_Core_Idle` 风格标签（Share Tech Mono），居中，默认**无副文本**。所有模块一个处理，使空屏读起来像一个系统。

### 5.6 状态 / 错误 / 成功 — `StatusMessage`
- 单一提示组件，正好三种变体：**`error`**（neon-red ⚠）、**`success`**（cyan ✓）、**`hazard`**（cyan ⚠ + CTA，用于额度提示）。14px 等宽，居中，可选副行 + 操作按钮。不要自造错误 UI。

### 5.7 额度 / 受阻操作 — `CreditNotice`
- 一个 `hazard` StatusMessage：基于余额（「Not enough credits」vs「Out of credits」）、你有多少 vs 需要多少，以及单一 CTA（Upgrade / Buy pack）。**在扣费前拦截操作**，而非先扣费再失败。用不换行空格绑定最后两词，避免孤字。

### 5.8 模态 / 侧栏面板 — 单一容器模式
所有覆盖面板（设置、账户、文件、收件箱）共享**一个**容器：
```
背板:  fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/90 backdrop-blur-md
面板:  bg-void-1 border border-zinc-800 rounded-lg w-full max-w-2xl h-[90dvh] … + 顶部渐变边
```
→ 移动端为 `calc(100vw-32px)` 宽 × `90dvh`，居中。每个面板一致。

### 5.9 浮动 / 选择弹层
- **选择菜单**（阅读器）：桌面 = 锚定的小菜单；移动 = **全宽底部条，等宽（`flex-1`）按钮**，图标上文字下，宽度匹配定义弹层并带侧边距。
- **成对弹层**（如 Definition 与 Comment）必须共享**宽度与头部图标/文字尺寸**。当界面点击外部即可关闭时，去掉多余的关闭按钮。

### 5.10 Toast / 通知
- 新事件出现瞬时 toast；每种类型一个强调色（update→cyan、bonus→amber、danger→red）。持久收件箱使用同一配色。
- 屏宽小于 640 px 时，收件箱保留 12 px 标题、9 px 时间和 10 px 正文。完整时间固定在首行右侧，长标题可利用第二行的全部宽度，点击后展开全文。已读和未读消息为圆点预留相同空间。

### 5.11 消息目录——按类型，含场景
每条面向用户的消息：**何时 & 何处**出现、图标、布局。（组件见 §5.5–5.10；本节是统一汇总。）

| 消息 | 何时 & 何处出现（场景） | 图标 · 颜色 | 布局——对齐 / 换行 / 自适应 |
|---|---|---|---|
| **状态提示 — error**（`StatusMessage`） | 生成 / 认证 / 计费操作**失败**——出现在触发它的模块：VOICE_SYNTH / NET_CAST / VISUAL_CORE / CINE_RENDER（带 *Retry*）、AuthModal 与 MY_ACCOUNT（inline），以及章节无法建立索引时的 **"Source required"** | ⚠ `AlertTriangle` · neon-red | 居中；换行（sub `max-w-xs`）；CTA `w-[200px] h-9` 移动 → `sm:auto` 桌面 |
| **状态提示 — success**（`StatusMessage`） | 认证 / 计费操作**成功**——AuthModal / MY_ACCOUNT 表单下方 inline | ✓ `CheckCircle2` · cyan | 居中；inline = 单行 |
| **额度提示**（`CreditNotice` → hazard） | **付费操作因余额不足被拦截**（生成*前*检查）——每个模块（VOICE/CAST/VISUAL/CINE/AI_ASSISTANT）、Define 弹窗、上传区、图注覆盖层 | ⚠ `AlertTriangle` · cyan + CTA | 居中；sub 换行，末两词用不换行空格绑定；CTA 自适应 |
| **空态 / idle**（`EmptyState`） | 模块**已打开但尚未生成任何内容**——模块内容区（Voice/Cast/Visual/Cine_Core_Idle、Mem_log_idle） | 模块图标 48px `opacity-20` | 居中；换行；移动/桌面一致 |
| **瞬时 toast**（notifToast） | **有新通知到达**——产品更新 / 奖励 credit / 90% 用量——固定于底部居中、置于最上层 | 16px：`Megaphone`·cyan / `Gift`·amber / `⚠`·red | 左对齐、**单行**（truncate + clamp）；`max-w` 适配移动，`md:left-64` 让开已打开的侧栏 |
| **翻译额度不足**（阅读器） | 翻译**因额度被拦截**——在译文（右）半侧**浮动的 `CreditNotice`**，垂直居中；逐段译文槽渲染为空 | （用 `CreditNotice`，无边框） | 浮动覆盖（`absolute`、`pointer-events-none` 包裹层使文本可在其后滚动/选择）——**绝不 inline**：译文单元格内的块会撑开按行对齐的网格 |
| **图注覆盖层** — rendering / fail / nocredits | **翻译图注时**（Redraw/Overlay）：生成中 / 出错（含区域封锁）/ 额度被拦截——居中覆盖在译文图注上（分栏视图） | — / ⚠ red / CreditNotice | 居中覆盖、溢出裁剪（绝不外溢）；fail 文案在移动端**自动缩短** |
| **启动中文字**（`Loader`） | 模块在 INITIATE 后**正在生成**——模块内容区居中 | CPU / engine spinner | SCREAMING_SNAKE 等宽、居中、全局一个尺寸 |

---

## 6. 布局与响应式
- **断点：** 移动 `<640`、平板 `640–1024`、桌面 `>1024`（Tailwind `md`/`lg`）。
- **桌面：** 多栏（侧栏 + 内容 + 停靠的播放器/模块）。**移动：** 单栏；侧栏变抽屉；模块最小化为底部条；tab 并入头部（纯图标）。
- **移动端条铺满阅读区宽度**，按钮等宽 `flex-1` + 小边距——绝不做 content-width 横向滚动。
- **并排 / 对齐内容不变量：** 当两条流需逐行对齐且保持左右归属（如原文 vs 译文），使用**共享行轨的 CSS grid**（每条目一行），**而非** CSS multi-column（独立流会错位且无法对齐）。
- **绝不把高的提示放进按行对齐的单元格。** 在这种布局里，比所在行更高的块（CreditNotice、横幅）会撑开共享行轨 → *另一*侧也被撑开。任何状态/额度覆盖层都必须**浮动**（在 relative 容器上 `absolute`，用 `pointer-events-none` 包裹层让内容可在其后滚动/选择），锚定到相关的半侧——而不是放进单元格。
- 对尺寸敏感的任何东西（如页/内容容量）测量真实布局区域（实际渲染宽 × 高 × 字体），而非硬编码常量。
- **Flex 截断规则：** 文本要省略号截断，需要 `truncate`、每一层 flex 祖先都有 `min-w-0`、**且**父级可收缩——若某祖先是 `shrink-0`，它不肯让出宽度，子级的 `truncate` 就永不生效，超长文本会把兄弟元素挤出视口。一行中若某项长度可变（标题）、其余是固定 chrome（tab/徽标），把可变项设为 **`shrink`**（使其截断），把固定项用 **`shrink-0`** 钉住（保持原尺寸）。典型 bug：长标题把固定工具条挤出屏幕。

---

## 7. 交互与动效
- **过渡：** `transition-all`/`transition-colors`；按压反馈 `active:scale-[0.95–0.97]`；入场 `animate-fade-in` / `animate-fade-in-up`；终端光标 `animate-blink`。
- **一个元素，两种手势：** 把**点按/单击**给主操作（如展开为灯箱——再点返回），右键菜单保留给**长按（触控）/ 右键（鼠标）**。不要把双击/双触再当作第二触发——它与单击冲突、还需脆弱的计时器。
- **幽灵点击防护：** 打开「可点按关闭」弹层的那次手势（长按松手 / 第二次点触）会在约 300ms 后补发一个合成 `click`/`touchstart`，若无防护它会落在弹层背板上、在用户操作前就把它关掉。记录打开时间，**打开后约 500ms 内忽略背板关闭**。
- **辉光随交互响应：** 静息 `glow-sm` → 悬停 `glow-lg` → 激活 `glow-press`。
- **克制：** 动效快速、功能性（淡入、细微缩放、闪烁）。核心流程避免冗长、炫目或循环动画。产品刻意选用最朴素的 loader。
- **悬停仅限桌面。** 触控上 `:hover` 会在点按后粘滞——将悬停显隐覆盖层改为**点按切换**（见 §9）。

---

## 8. 无障碍
- **对比：** 正文 ≥ `fg-dim`（在 `void-0` 上 4.5:1）；不要更暗。
- **焦点：** `:focus-visible`（键盘用户）时可见 2px neon-cyan 轮廓，指针用户抑制。
- **触控目标：** 默认 ≥44px（全局 `pointer: coarse` 规则）；紧凑 chrome 用 `!min-h-0` 有意退出但仍便于点按（≥28px + 内边距）。
- **对话框：** `role="dialog" aria-modal`，Esc 关闭，带标签；可键盘导航。
- **纯图标按钮**带 `aria-label`/`title`。
- 深色主题为默认（无浅色模式）；提供字体、字号、行高的用户控件。

---

## 9. 平台规则（iOS / WebKit）——必须，非可选
这些是硬成本得来的经验，须带入任何触控 Web 应用：
- **键盘与固定面板：** 以 `window.visualViewport` 为基准测量。将全屏面板的**顶部锚定为常量**，键盘弹出时**从底部收缩高度**——切勿把 `visualViewport.top` 加到顶部（会把面板推下去）。iOS 在动画过程中发出*瞬时* resize 事件；**在其稳定后重新测量**（如在约 150ms 与 400ms 的 `setTimeout` + `focusin`），否则面板会保持错误尺寸直到下一次重渲染。
- **粘滞 hover：** 触控上 `:hover` 点按后持续 → 将悬停显隐覆盖层改为**点按切换**（检测 coarse pointer / `maxTouchPoints`）。
- **音频手势解锁：** 在 iOS 上，一旦点按手势因 `await` 丢失，`speechSynthesis.speak()` / `audio.play()` 会被拦截。在发声前**同步**完成任何缓存/决策检查，并在点按内解锁共享 `<audio>` 元素。加看门狗，使被拦截的调用无法把「playing」状态卡住。
- **输入缩放：** <16px 的输入框聚焦会缩放视口；用 ≥16px 或聚焦/失焦时切换 `maximum-scale=1`。
- **视频：** iOS 无法用带 `#t=` 媒体片段定位的 blob URL 播放 `<video>`；在 iOS 上去掉该定位（或在体积允许时用 data URL）。

---

## 10. 内容、语气与微文案
- **HUD 标签为 SCREAMING_SNAKE**，loader 带末尾 `…`（`GENERATING_MAP…`、`LOADING_MODULE…`、`PREPARING_BOOK…`）。所有 HUD/系统文字保持单一大小写风格。
- **模块名是固定词汇**（VOICE_SYNTH、NET_CAST、VISUAL_CORE、CINE_RENDER、MEM_LOG、AI_ASSISTANT）。空态读作 `Voice_Core_Idle` / `Cast_Core_Idle` 等。窄屏显示短模块名（VOICE/CAST/VISUAL/CINE/ASST），桌面显示全名。
- **具体，不含糊。** 偏好精确词而非情绪词——项目刻意移除了含糊的「neural」（`DECODING_NEURAL_STREAM→GENERATING_PODCAST`、`EXTRACTING_NEURAL_CONCEPTS→EXTRACTING_KEY_CONCEPTS`）。
- **主题/选项名：** 两词、on-brand——7 个高亮主题为 Neon Blue、Matrix Green、Laser Red、Solar Amber、Ultra Violet、Neural Pink、Cyber Yellow。在 UI *和*文档中都用这些名字；绝不暴露 Tailwind 类。
- **错误**说明何处失败 + 重试/下一步；**额度提示**说明余额 + 成本 + 单一 CTA。
- 标语/系统行保持简短、终端味（`V.1.0 // Book Decoding Interface`）。

---

## 11. 五态模型（应用于每个异步界面）
| 状态 | 用户所见 |
|---|---|
| **Idle** | `EmptyState`：模块图标 + `*_Core_Idle` 标签；控件就绪 |
| **Loading** | 单一引擎 `Loader` + SCREAMING_SNAKE 文案；操作按钮显示 **STOP**（可中止）；控件锁定 |
| **Result** | 内容（播放器/图片/文本）；操作按钮显示 **REGENERATE** |
| **Error** | `StatusMessage variant="error"` + 重试 |
| **Out-of-credits** | `CreditNotice`（hazard）+ Upgrade/Buy CTA；操作从未启动 |

---

## 12. 工程约定（保护设计不被破坏）
- **配方是单一事实来源**（CSS `@layer components` 或共享组件）。不要内联复制工具栏/按钮/loader。
- **Tailwind 优先；** 仅在效果/滚动条/动画时使用 CSS 变量。切勿手写霓虹阴影——使用 `glow-*` 等级。
- **不做逐组件的一次性 chrome。** 需要变体时，加到配方里，而非一次性。
- **内部 sentinel 保持内部。**（DecodEbook 在抽取文本中使用 Private-Use-Area Unicode 标记；在展示/TTS/搜索前被剥离，绝不展示给用户。）
- **验证渲染，而非只验证数据。** 即使数据正确，视觉缺陷也可能存在于渲染路径——编辑前先检查实际渲染效果。
- **发布路径：** build → staging 部署 → 真机验证 → prod。构建后扫描阻止密钥进入 bundle。

---

## 13. 面向 AI 智能体的规则（该做 / 不该做）
**该做**
- 使用既有 token（`void-*`、`fg-*`、`neon-cyan`、`glow-*`）与配方（`.hud-panel`、`.btn-action`+`.btn-go/.btn-stop`、`.select-group`、`EmptyState`、`StatusMessage`、`CreditNotice`、模态容器）。
- bar 高度保持 `h-[42px] md:h-[50px]`、控件 `h-7 md:h-8`；圆形图标按钮用 `!min-h-0` 做成正方形。
- 为每个异步界面提供完整五态；生成一开始就把操作按钮切为 STOP，且 STOP 真正中止。
- HUD/系统文字用 SCREAMING_SNAKE；空态用模块自身图标。
- 处理好 iOS：发声前同步、键盘面板顶部恒定、悬停改点按切换、输入框 ≥16px。
- 成对弹层对齐（宽度 + 头部尺寸）；付费操作前展示成本。

**不该做**
- 不要自造新的 loader/错误框/一次性工具栏——组合配方。
- 不要手写霓虹辉光、中灰背景或比 `fg-dim` 更暗的文字。
- 需按行对齐处不要用 CSS multi-column——用共享行轨的 CSS grid。
- 不要给移动端面板顶部叠加 `visualViewport.top`；不要让 `await` 先于 iOS 的 `speak()`。
- 不要让紧凑按钮漏掉 `!min-h-0`（触控上会变非正方形）。
- 有精确词时不要用含糊的情绪词。

---

## 14. 可移植性——用于新项目
1. **保留 token 分层**（CSS 变量 + Tailwind 镜像）与**三级深度阶梯**（`void-0/1/2`）+ `fg-hi/mid/dim`。
2. **选定一个强调色相**（替换 `#00f3ff`），红色仍用于危险；由新色相重算 `glow-*` 等级。
3. **选定双字体：** 冷静的 UI/正文字体 + 一个用于 chrome 的「语气」字体（此处为等宽）。想要终端感则保留 SCREAMING_SNAKE HUD 标签，或为非赛博朋克品牌弱化语气。
4. **原样复用：** bar/控件尺寸系统（§4）、组件配方（§5）、五态模型（§11）、平台规则（§9）与智能体清单（§13）。这些与品牌无关。
5. **重皮肤而非重架构：** 替换颜色/字体/效果；保留单一事实来源结构、状态模型与一致性纪律——让系统协调一致的是这份纪律，而非霓虹。
