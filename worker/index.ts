import { createCostObserver, readMediaProof, stagingCostReceiptsEnabled } from './aiCostObserver';
import { productionCostObserver, auditRelease, costWindow, resolveCostWindow, type CostScope } from './productionCostAudit';
import { outputState, measuredTextUnits, type CostObserver } from './aiCost';
import { textPlan } from './textBudget';
import { fitVideoPrompt } from './videoBudget';
import { renderUltra, ultraPreview } from './ultraVideo';
import { deliveryFailure, guardDelivery, mediaOutcome, textContract, textOutcome, type TextContract } from './aiDelivery';
import { gateCost, creditsForAction, costCentsForAction, LEGACY_VIDEO_COST_SECONDS, videoTier, videoStartIssue,
  CORE_VIDEO_MODEL, CORE_VIDEO_SECONDS, CORE_VIDEO_SIZE, ULTRA_VIDEO_MODEL, ULTRA_VIDEO_FORMAT } from '../services/pricing';
import { coreRenderPrompt, maybeExpandRequestPrompts, type SceneOptions } from './prompts';
import { handleChat } from './chat';
import { handleChatEmbeddings } from './chatEmbeddings';
import { bookProviderConfigured, createBookProvider } from './bookAnalysisProvider';
import { BOOK_TRIAL_POLICY } from './bookAnalysisBudget';
import { createBookTasks } from './bookPreparation';
import { handleBookTask } from './bookPreparationRoute';
import { uploadPauseCode, uploadPauseMessage } from '../utils/bookUploadPause';
import { positiveLimits, reportRetrieval, requireBudget, reserveRetrieval, type RetrievalEnv } from './retrievalBudget';
import { retrievalCosts } from './retrievalCosts';
export { RetrievalBudget } from './retrievalBudget';
import { packCredits, CREDIT_PACKS, UPGRADE_PLUS_TO_PRO_CENTS } from '../services/planCatalog';

import { stripeRequest, stripeTransient, subPeriod, isoFromUnix, unixFromIso, subScheduleId, stripeId, invoiceSubscriptionId, subscriptionEvidence, mapPriceToTier } from './stripeEvidence';

import type { EventScope } from './stripeEvidence';
import { chargeProof, refundProof, resolveReversalSource, type ReversalProof } from './reversalEvidence';

export interface Env extends RetrievalEnv {
  ENVIRONMENT?: string;
  ULTRA_VIDEO_TRIAL_ACCOUNT?: string;
  ULTRA_VIDEO_RELEASE?: string;
  // Audit is inactive until an operator selects a verified account in the private database.
  AI_COST_AUDIT_RELEASE?: string;
  [costWindow]?: CostScope;
  // Private observation only. Disabled by default and never active in production.
  AI_COST_RECEIPTS?: string;
  // Staging association only. Never used to authorize or price a request.
  AI_RETRIEVAL_LINKS?: string;
  // Separate, opt-in checks for missing deliveries. Never enabled by measurement alone.
  AI_DELIVERY_GUARD?: string;
  // One server-side switch pairs the reader's generation and settlement rules.
  AI_TRANSLATION_TRIAL?: string;
  // Independently opt in to reader translation pricing without Staging receipts.
  AI_TRANSLATION_RELEASE?: string;
  // Optional delivery checks only. Does not enable cost collection or require 054.
  AI_DELIVERY_RELEASE?: string;
  // Separate gates. Neither the trial nor a pause alone can enable Production.
  BOOK_PREPARATION_TRIAL?: string;
  BOOK_PREPARATION_RELEASE?: string;
  BOOK_PREPARATION_PAUSED?: string;
  GEMINI_API_KEY: string;
  GEMINI_EMBEDDING_API_KEY?: string;
  /** Requires the private 052 cache schema. Omitted in both deployed environments. */
  BOOK_INDEX_SYNC?: string;
  OPENAI_API_KEY: string;
  ANTHROPIC_API_KEY: string;
  DEEPSEEK_API_KEY: string;
  BYTEPLUS_API_KEY: string;
  FAL_API_KEY: string;
  STRIPE_SECRET_KEY: string;
  STRIPE_WEBHOOK_SECRET: string;
  STRIPE_ACCOUNT_ID?: string;
  STRIPE_PLUS_PRICE_ID: string;
  STRIPE_PRO_PRICE_ID: string;
  STRIPE_PRO_ANNUAL_PRICE_ID?: string;
  STRIPE_PACK_PLUS_S_PRICE_ID: string;
  STRIPE_PACK_PLUS_M_PRICE_ID: string;
  STRIPE_PACK_PLUS_L_PRICE_ID: string;
  STRIPE_PACK_PRO_S_PRICE_ID: string;
  STRIPE_PACK_PRO_M_PRICE_ID: string;
  STRIPE_PACK_PRO_L_PRICE_ID: string;
  // Explicit legacy mapping: comma-separated OLD recurring price IDs that are verified to carry
  // Plus benefits. An unmapped price no longer defaults to Plus (see mapPriceToTier).
  STRIPE_LEGACY_PLUS_PRICE_IDS?: string;
  // --- Manage_Plan billing (all OPTIONAL; unset = the new actions are refused, fail closed) ---
  // 'true' enables app-driven plan changes (period-end downgrade / cancel / undo).
  BILLING_PLAN_CHANGES_ENABLED?: string;
  // One-time USD 20.00 Stripe Price for the Plus → Pro fixed top-up.
  STRIPE_UPGRADE_PLUS_TO_PRO_PRICE_ID?: string;
  // 'inclusive' ($20.00 is the total) or 'exclusive' ($20.00 + applicable tax). Business decision —
  // the fixed upgrade stays disabled until this is set explicitly.
  BILLING_UPGRADE_TAX_MODE?: string;
  // Optional Stripe Customer Portal configuration id (bpc_…) used by "Billing & invoices".
  STRIPE_BILLING_PORTAL_CONFIGURATION_ID?: string;
  SUPABASE_URL: string;
  SUPABASE_ANON_KEY: string;
  SUPABASE_SERVICE_ROLE_KEY: string;
  ASSETS: { fetch: typeof fetch };
  // Per-user generation rate limiter (KV). Optional: absent until the namespace is provisioned,
  // in which case checkRateLimit() no-ops (safe). Bind in wrangler as `RATE_LIMIT`.
  RATE_LIMIT?: {
    get(key: string): Promise<string | null>;
    put(key: string, value: string, opts?: { expirationTtl?: number }): Promise<void>;
  };
}

const GEMINI_BASE = 'https://generativelanguage.googleapis.com';
const BYTEPLUS_BASE = 'https://ark.ap-southeast.bytepluses.com/api/v3';

const TIER_CREDITS: Record<string, number> = {
  free: 500, plus: 1000, pro: 5000,
};

// Credit gate costs come from the shared GATE_COSTS in services/pricing.ts (via
// gateCost) — one calibrated source for the worker gate AND the client pre-check,
// so they can't drift. (The old hardcoded table here under-gated media/measured
// actions by 3–12x, letting low-balance users start unaffordable generations.)

// Resolve a Stripe price ID to its credit pack: which tier may buy it + how many credits it grants.
// Packs are TIER-GATED — only an active subscriber of that tier can purchase. null = unknown price.
function resolvePack(priceId: string, env: Env): { tier: 'plus' | 'pro'; packType: string; credits: number } | null {
  if (!priceId) return null;
  // Credit amounts come from the shared catalog (services/planCatalog.ts) — same data the UI and
  // the Docs page show.
  const pack = (tier: 'plus' | 'pro', packType: string) => {
    const credits = packCredits(tier, packType);
    return credits > 0 ? { tier, packType, credits } : null;
  };
  switch (priceId) {
    case env.STRIPE_PACK_PLUS_S_PRICE_ID: return pack('plus', 'S');
    case env.STRIPE_PACK_PLUS_M_PRICE_ID: return pack('plus', 'M');
    case env.STRIPE_PACK_PLUS_L_PRICE_ID: return pack('plus', 'L');
    case env.STRIPE_PACK_PRO_S_PRICE_ID:  return pack('pro', 'S');
    case env.STRIPE_PACK_PRO_M_PRICE_ID:  return pack('pro', 'M');
    case env.STRIPE_PACK_PRO_L_PRICE_ID:  return pack('pro', 'L');
    default: return null;
  }
}

// --- SSRF guards for the two user-supplied-URL download proxies ---
// A logged-in user controls the download URL, so we must restrict where the worker will fetch —
// critically for handleVideoDownload, which attaches GEMINI_API_KEY (an unrestricted fetch there
// leaks the key to any host the attacker names).
function isPrivateHost(host: string): boolean {
  const h = host.toLowerCase();
  if (h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal')) return true;
  if (/^(127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(h)) return true;            // loopback / RFC1918 / link-local
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(h)) return true;                          // 172.16–31.x
  if (h === '::1' || h.startsWith('fc') || h.startsWith('fd') || h.startsWith('fe80')) return true; // IPv6 private
  return false;
}
// Returns a validated URL (https, non-internal, and — when `allow` is given — host must match an
// allowlisted suffix) or null. Callers MUST treat null as "refuse to fetch".
function safeFetchUrl(raw: string, allow?: string[]): URL | null {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:') return null;
    if (isPrivateHost(u.hostname)) return null;
    if (allow) {
      const h = u.hostname.toLowerCase();
      if (!allow.some(s => h === s || h.endsWith('.' + s))) return null;
    }
    return u;
  } catch { return null; }
}

// Per-user rate limit on the generation routes. Caps runaway abuse (scripted loops burning our
// provider budget) regardless of client-side metering. Generous enough that no human hits it.
const RATE_LIMIT_MAX = 100;     // generation requests
const RATE_LIMIT_WINDOW = 60;   // ...per this many seconds, per user
async function checkRateLimit(userId: string, env: Env): Promise<Response | null> {
  if (!env.RATE_LIMIT || !userId) return null;   // no-op until the KV namespace is bound
  try {
    const bucket = Math.floor(Date.now() / 1000 / RATE_LIMIT_WINDOW);
    const key = `rl:${userId}:${bucket}`;
    const cur = parseInt((await env.RATE_LIMIT.get(key)) || '0', 10);
    if (cur >= RATE_LIMIT_MAX) {
      console.warn('[429] per-user rate-limit hit', 'count=' + cur);
      return new Response(JSON.stringify({ error: 'Too many requests — please slow down and try again shortly.' }), {
        status: 429,
        headers: { 'Content-Type': 'application/json', 'Retry-After': String(RATE_LIMIT_WINDOW), 'Access-Control-Allow-Origin': '*' },
      });
    }
    // KV isn't atomic; a small overshoot during a burst is acceptable for an abuse cap.
    await env.RATE_LIMIT.put(key, String(cur + 1), { expirationTtl: RATE_LIMIT_WINDOW * 2 });
    return null;
  } catch { return null; }   // a limiter failure must never break a legitimate request
}

// Constant-time hex-string compare (for the Stripe webhook signature — avoids leaking bytes via timing).
function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let out = 0;
  for (let i = 0; i < a.length; i++) out |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return out === 0;
}

const bookPreparationEnabled = (env:Env) =>
  (env.ENVIRONMENT==='staging' && env.BOOK_PREPARATION_TRIAL==='053') ||
  (env.ENVIRONMENT==='production' && env.BOOK_PREPARATION_RELEASE==='053');

// An explicitly selected release starts in drain mode. An absent override
// preserves Staging's existing behavior. Neither mode disables settlement.
function bookUploadsPaused(env:Env) {
  if (!bookPreparationEnabled(env)) return false;
  if (env.ENVIRONMENT==='production') {
    const limits=env.RETRIEVAL_DAILY_LIMITS;
    return env.BOOK_PREPARATION_PAUSED!=='false' || !positiveLimits(limits);
  }
  return env.BOOK_PREPARATION_PAUSED!==undefined && env.BOOK_PREPARATION_PAUSED!=='false';
}

export default {
  async fetch(request: Request, env: Env, ctx: { waitUntil: (p: Promise<any>) => void }): Promise<Response> {
    const url = new URL(request.url);

    // Campaign short links — brand-domain redirects carrying utm attribution (typeable in captions
    // where links aren't clickable). 302 so engines never index the short path; reserved codes must
    // not collide with real pages (/features /pricing /faq /about /terms /privacy /guides are taken).
    const SHORT_LINKS: Record<string, string> = {
      '/x': 'x', '/ig': 'instagram', '/xhs': 'xiaohongshu', '/tt': 'tiktok', '/wx': 'wechat_channels',
      '/yt': 'youtube', '/zh': 'zhihu', '/bili': 'bilibili', '/in': 'linkedin', '/th': 'threads',
      '/sub': 'substack', '/md': 'medium', '/rd': 'reddit', '/ph': 'producthunt', '/hn': 'hackernews',
    };
    const shortSrc = SHORT_LINKS[url.pathname];
    if (shortSrc) {
      const medium = ({ youtube: 'video', bilibili: 'video', zhihu: 'article', medium: 'article', substack: 'newsletter', reddit: 'community', hackernews: 'community', producthunt: 'launch' } as Record<string, string>)[shortSrc] || 'social';
      return Response.redirect(`https://decodebook.app/?utm_source=${shortSrc}&utm_medium=${medium}&utm_campaign=launch`, 302);
    }

    if (request.method === 'OPTIONS' && url.pathname.startsWith('/api/')) {
      return new Response(null, {
        headers: {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type, x-goog-api-key, Authorization, X-Db-Action, X-Db-Model, X-Db-Book, X-Db-Session, X-Db-Purpose, X-Db-Usage-Id, X-Db-Chars, X-Db-Cjk, X-Db-Seconds, X-Db-Images',
          'Access-Control-Max-Age': '86400',
        },
      });
    }

    if (url.pathname === '/api/t' && request.method === 'POST') {
      return handleFunnelTrack(request, env);
    }

    if (url.pathname === '/api/config') {
      return new Response(JSON.stringify({
        supabaseUrl: env.SUPABASE_URL || '',
        supabaseAnonKey: env.SUPABASE_ANON_KEY || '',
        deliveryChecks: guardDelivery(env),
        bookIndexSync: env.BOOK_INDEX_SYNC === 'true',
        // Pausing uploads must not send the app back through legacy analysis.
        bookPreparation: bookPreparationEnabled(env),
        stripePlusPriceId: env.STRIPE_PLUS_PRICE_ID || '',
        stripeProPriceId: env.STRIPE_PRO_PRICE_ID || '',
        stripePackPlusSPriceId: env.STRIPE_PACK_PLUS_S_PRICE_ID || '',
        stripePackPlusMPriceId: env.STRIPE_PACK_PLUS_M_PRICE_ID || '',
        stripePackPlusLPriceId: env.STRIPE_PACK_PLUS_L_PRICE_ID || '',
        stripePackProSPriceId: env.STRIPE_PACK_PRO_S_PRICE_ID || '',
        stripePackProMPriceId: env.STRIPE_PACK_PRO_M_PRICE_ID || '',
        stripePackProLPriceId: env.STRIPE_PACK_PRO_L_PRICE_ID || '',
        country: (request as any).cf?.country || null, // Cloudflare geo-IP, for model routing
      }), { headers: { 'Content-Type': 'application/json' } });
    }

    // --- Stripe routes (webhook has no auth) ---
    if (url.pathname === '/api/stripe/webhook' && request.method === 'POST') {
      return handleStripeWebhook(request, env);
    }
    if (url.pathname === '/api/stripe/checkout' && request.method === 'POST') {
      return handleStripeCheckout(request, env);
    }
    if (url.pathname === '/api/stripe/portal' && request.method === 'POST') {
      return handleStripePortal(request, env);
    }
    if (url.pathname === '/api/stripe/pack-checkout' && request.method === 'POST') {
      return handlePackCheckout(request, env);
    }
    if (url.pathname === '/api/stripe/switch' && request.method === 'POST') {
      return handleStripeSwitch(request, env);
    }
    // --- Manage_Plan billing (app-driven plan changes; see "Plan-change billing" below) ---
    if (url.pathname === '/api/billing/checkout/reconcile' && request.method === 'POST') {
      return handleCheckoutReconcile(request, env);
    }
    if (url.pathname === '/api/billing/plan' && request.method === 'GET') {
      return handleBillingPlanState(request, env);
    }
    if (url.pathname === '/api/billing/plan-change' && request.method === 'POST') {
      return handlePlanChange(request, env);
    }
    if (url.pathname === '/api/billing/plan-change/undo' && request.method === 'POST') {
      return handlePlanChangeUndo(request, env);
    }
    if (url.pathname === '/api/billing/plan-change/reconcile' && request.method === 'POST') {
      return handlePlanChangeReconcile(request, env);
    }
    if (url.pathname === '/api/user/tier') {
      const auth = await getUserIdFromAuth(request, env);
      if (auth instanceof Response) return auth;
      return handleGetTier(auth.userId, env, await ultraPreview(env,auth));
    }
    if (url.pathname === '/api/account/delete' && request.method === 'POST') {
      return handleDeleteAccount(request, env);
    }

    // --- Referral routes ---
    if (url.pathname === '/api/ref/code') {
      const auth = await getUserIdFromAuth(request, env);
      if (auth instanceof Response) return auth;
      return handleGetReferralCode(auth.userId, env);
    }
    if (url.pathname === '/api/ref/stats') {
      const auth = await getUserIdFromAuth(request, env);
      if (auth instanceof Response) return auth;
      return handleGetReferralStats(auth.userId, env);
    }
    if (url.pathname === '/api/ref/track' && request.method === 'POST') {
      return handleTrackClick(request, env);
    }
    if (url.pathname === '/api/ref/signup' && request.method === 'POST') {
      return handleReferralSignup(request, env);
    }

    // --- AI routes (auth + credit check) ---
    const aiUser=async()=>{
      const auth=await getUserIdFromAuth(request,env);
      if (auth instanceof Response || !auditRelease(env) ||
          !/^\/api\/(?:book-preparation\/(?:begin|resume|manifest|query)$|chat\/(?:quote|send|embeddings)$|llm\/generate$|fal\/image$|video\/ultra$|seedance\/(?:generate|poll)$|gemini\/(?!video-download))/.test(url.pathname)) return auth;
      // Only verified sessions can cause this bounded read. Never mutate
      // bindings shared by concurrent requests on the same isolate.
      const original=env;
      const scope=await resolveCostWindow(original,()=>billingRpc(original,'billing_cost_window_056',{},AbortSignal.timeout(750)));
      env={...original,[costWindow]:scope?.owner===auth.userId ? scope:undefined};
      return auth;
    };
    const observe = (owner:string,link?:ReturnType<typeof retrievalCosts>,route?:'query'|'legacy'|'quote') =>
      costObserver(env,owner,ctx,link,request,route);
    const links = (owner:string,route:'query'|'legacy'|'quote') =>
      retrievalCosts(env,ctx,owner,request,route,args=>
        billingRpc(env,'billing_record_retrieval_event',args,AbortSignal.timeout(3000)));
    const preparation=url.pathname.match(/^\/api\/book-preparation\/(begin|resume|status|cancel|commit|manifest|block|query)$/)?.[1];
    if (preparation) {
      if (!bookPreparationEnabled(env)) return new Response(null,{status:404});
      const auth=await aiUser();
      if (auth instanceof Response) return auth;
      if (!auth.userId || !env.SUPABASE_SERVICE_ROLE_KEY) return unavailableBilling();
      if (preparation==='begin'||preparation==='resume'||preparation==='query') {
        const rl=await checkRateLimit(auth.userId,env);
        if (rl) return rl;
      }
      try {
        // A missing generation dependency must not lock out existing wallets.
        // Use no provider for status, cancellation, commit or block reads.
        const pause=bookUploadsPaused(env);
        const needsProvider=preparation==='begin' || preparation==='resume' || preparation==='query' ||
          (preparation==='manifest' && !pause);
        const link=preparation==='query' ? links(auth.userId,'query') : undefined;
        const audit=needsProvider ? observe(auth.userId,link,preparation==='query'?'query':undefined) : undefined;
        const provider=needsProvider && env.RETRIEVAL_BUDGET && bookProviderConfigured(env)
          ? createBookProvider(env,fetch,audit) : null;
        const tasks=createBookTasks(auth.userId,(name,args)=>billingRpc(env,name,args),provider,
          // The full book was counted once, before the first paid call. The
          // private ordinal lease prevents a second debit or batch dispatch.
          async(kind,units)=>kind==='prepare'||requireBudget(await reserveRetrieval(env,auth.userId,
            kind==='structure'?'prepare':'query',units)),BOOK_TRIAL_POLICY,pause);
        const result=await handleBookTask(request,preparation,tasks,audit?.bookResult);
        if (preparation==='manifest' && result.ok) reportRetrieval(env,ctx,auth.userId,'test');
        return link ? link.response(result) : audit?.response?.(result) ?? result;
      } catch { return unavailableBilling(); }
    }
    if (url.pathname === '/api/chat/embeddings') {
      const auth = await aiUser();
      if (auth instanceof Response) return auth;
      if (!auth.userId) return new Response(JSON.stringify({ state: 'signed_out' }), { status: 401 });
      const rl = await checkRateLimit(auth.userId, env);
      if (rl) return rl;
      const link=links(auth.userId,'legacy');
      const audit=observe(auth.userId,link,'legacy');
      const result=await handleChatEmbeddings(request, auth.userId, env.GEMINI_EMBEDDING_API_KEY || '',
        (task, count) => reserveRetrieval(env, auth.userId, task, count), audit);
      return link ? link.response(result) : audit?.response?.(result) ?? result;
    }
    const chatRoute = url.pathname.match(/^\/api\/chat\/(quote|send|status|cancel)$/)?.[1];
    if (chatRoute) {
      const auth = await aiUser();
      if (auth instanceof Response) return auth;
      if (!auth.userId || !env.SUPABASE_SERVICE_ROLE_KEY) return unavailableBilling();
      if (chatRoute === 'quote' || chatRoute === 'send') {
        const rl = await checkRateLimit(auth.userId, env);
        if (rl) return rl;
      }
      const link=chatRoute==='quote' ? links(auth.userId,'quote') : undefined;
      return handleChat(request, chatRoute, auth.userId, env.GEMINI_API_KEY,
        (name, args) => billingRpc(env, name, args), ctx, observe(auth.userId,undefined,chatRoute==='quote'?'quote':undefined), link?.decision,
        ()=>reportRetrieval(env,ctx,auth.userId,'settled'));
    }
    if (url.pathname === '/api/llm/generate') {
      const auth = await aiUser();
      if (auth instanceof Response) return auth;
      const rl = await checkRateLimit(auth.userId, env);
      if (rl) return rl;
      // Server-side prompt expansion: the client ships sentinels, never prompt text.
      request = await maybeExpandRequestPrompts(request);
      const body = await request.clone().json() as any;
      if (needsChatQuote(request, body)) return quoteRequired();
      const creditAction = body.creditAction || 'translate';
      const lm = usageMetaFromHeaders(request);
      const model = body.model || 'gemini-3.6-flash';
      if (typeof model!=='string' || typeof creditAction!=='string') return jsonError('Invalid text request.',400);
      return withTextGate(env,auth.userId,request,body,creditAction,model,async hold => {
        const usageId = hold?.usageId || lm.usageId || crypto.randomUUID();
        let proof:ReturnType<CostObserver>|undefined;
        // Start the attempt at dispatch. A locally rejected request (for
        // example a missing key) made no upstream call. A rejected response
        // may still contain measured usage, but never return its raw data.
        const post:TextRequest = async (url,init) => {
          proof=observe(auth.userId)?.({source:'compatible',model,action:creditAction,
            reference:usageId,purpose:lm.purpose,textHold:hold,session:hold?.session,
            thinkingLevel:getProvider(model)==='gemini' ? body.generationConfig?.thinkingConfig?.thinkingLevel : undefined,
            budget:getProvider(model)==='gemini' ? body.generationConfig?.thinkingConfig?.thinkingBudget : undefined});
          const res=await fetch(url,init);
          const data=await res.json() as any;
          if (!res.ok || data?.error) proof?.({outcome:'failed',data});
          return {res,data};
        };
        try {
          const result = await handleUnifiedLLM(body, env, post);
          if (result instanceof Response) return result;
          const {raw,text}=result;
          const u = raw?.usage || {};
          const g = raw?.usageMetadata;
          const inTok=u.prompt_tokens ?? u.input_tokens ?? g?.promptTokenCount ?? 0;
          const outTok=u.completion_tokens ?? u.output_tokens ?? g?.candidatesTokenCount ?? 0;
          const contract=proof || guardDelivery(env) ? textContract(creditAction,body):{};
          const outcome=textOutcome(raw,'compatible',contract,text);
          proof?.({outcome,data:raw});
          const error=guardDelivery(env) && deliveryFailure(outcome,contract,hold?.mediumFull);
          if (error) return jsonError(error,422);
          // The provider's original response, including any hidden reasoning,
          // stays here. Preserve the exact counters used by the current wallet.
          if (hold) await settleText(env,auth.userId,hold,'compatible',raw);
          else if (ctx) ctx.waitUntil(recordUsage(env, auth.userId, {
            action:creditAction, model, book:lm.book, session:lm.session, usageId,
            inTok,outTok,cachedTok:g?.cachedContentTokenCount ?? 0,
          }));
          // Never reflect malformed usage fields (objects or arbitrary text).
          const valid=[inTok,outTok,inTok+outTok].every(n=>Number.isSafeInteger(n) && n>=0);
          return jsonResponse({text,usage:valid ? {prompt_tokens:inTok,completion_tokens:outTok,total_tokens:inTok+outTok} : {}});
        } catch {
          proof?.({outcome:'unknown'});
          return jsonError('Text generation unavailable.',502);
        }
      });
    }

    if (url.pathname === '/api/fal/image') {
      const auth = await aiUser();
      if (auth instanceof Response) return auth;
      const rl = await checkRateLimit(auth.userId, env);
      if (rl) return rl;
      request = await withServerMediaBilling(request, url.pathname);
      const check = await reserveMedia(auth.userId, 'generateImage', env, request);
      if (check) return check;
      return runHeldMedia(env, request, auth.userId, ctx, () => handleFalImage(request, env, auth.userId, ctx));
    }

    if (url.pathname === '/api/video/ultra') {
      if (request.method !== 'POST') return jsonError('Unsupported video request.',405);
      const auth = await aiUser();
      if (auth instanceof Response) return auth;
      const rl = await checkRateLimit(auth.userId,env);
      if (rl) return rl;
      const operation = renderUltra(request,env,auth,{
        reserve:(id,cost)=>reserveAmount(env,auth.userId,id,cost),
        release:id=>releaseHold(env,auth.userId,id),
        settle:(id,counts)=>recordUsage(env,auth.userId,{
          usageId:id,model:ULTRA_VIDEO_MODEL,action:'videoUltra',session:'Video generation#'+id,
          book:usageMetaFromHeaders(request).book?.slice(0,512),
          inTok:counts.input ?? undefined,outTok:counts.output ?? counts.video ?? undefined,
        },undefined,undefined,true),
      }, observe(auth.userId));
      // Finish a settlement already underway even if the browser goes away.
      ctx?.waitUntil(operation.then(()=>{},()=>{}));
      return operation;
    }

    if (url.pathname === '/api/seedance/generate') {
      const auth = await aiUser();
      if (auth instanceof Response) return auth;
      const rl = await checkRateLimit(auth.userId, env);
      if (rl) return rl;
      const body = await request.clone().json() as any;
      const model = body?.model || CORE_VIDEO_MODEL;
      if (!body || typeof model !== 'string') return jsonError('Invalid video request.', 400);
      const issue = videoStartIssue(model, body.resolution, body.duration);
      if (issue) return jsonError(issue, 400);
      if (videoTier(model)==='core' && (typeof body.prompt!=='string' || !body.prompt.trim()))
        return jsonError('A scene description is required to render a clip.',400);
      const isFast = model.includes('fast');
      // Use the same model's clip price at submission and completion.
      request = await injectVideoBilling(request, model);
      const check = await checkCreditBalance(auth.userId, isFast ? 'videoSeedanceFast' : 'videoSeedance', env, request);
      if (check) return check;
      return handleSeedanceGenerate(request, env, observe(auth.userId));
    }

    if (url.pathname === '/api/seedance/poll') {
      const auth = await aiUser();
      if (auth instanceof Response) return auth;
      return handleSeedancePoll(request, env, auth.userId, ctx);
    }

    if (url.pathname === '/api/seedance/download') {
      const auth = await aiUser();
      if (auth instanceof Response) return auth;
      return handleSeedanceDownload(request, env, auth.userId, ctx);
    }

    if (url.pathname.startsWith('/api/gemini/')) {
      const auth = await aiUser();
      if (auth instanceof Response) return auth;
      // This proxy serves single-turn tools, TTS, images and video. Chat has a separate quote flow.
      const rl = await checkRateLimit(auth.userId, env);
      if (rl) return rl;

      if (url.pathname.startsWith('/api/gemini/video-download')) {
        return handleVideoDownload(request, env, auth.userId, ctx);
      }
      const p = url.pathname;
      if ((request.method === 'GET' && /:(?:generateContent|predictLongRunning)$/.test(p)) ||
          (request.method !== 'GET' && (request.method !== 'POST' ||
          !/^\/api\/gemini\/v1(?:beta)?\/(?:models\/[\w.-]+:(?:generateContent|predictLongRunning)|interactions)$/.test(p)))) {
        return jsonError('Unsupported generation request.', 400);
      }
      if (request.headers.get('X-Db-Action') === 'chat') return quoteRequired();
      if (p.includes('/models/'+ULTRA_VIDEO_MODEL+':'))
        return jsonError('Use the video tool to start a new clip.',400);
      let releaseHold = false;
      let requestedBudget:number|undefined;
      let thinkingLevel:unknown;
      let contract:TextContract={};
      if (/:predictLongRunning/.test(p)) {
        // Veo is long-running (create → poll for minutes); a brief hold around create wouldn't
        // cover the charge window, so keep the (accurate) read check here. Inject the real model
        // (from the path) + constant seconds for the gate; the completion charge enforces the veo model.
        const model = p.match(/models\/([^:]+):/)?.[1] || '';
        const issue = videoStartIssue(model);
        if (issue) return jsonError(issue, 410);
        request = await injectVideoBilling(request, model);
        const check = await checkCreditBalance(auth.userId, 'videoVeo', env, request);
        if (check) return check;
      } else if (/\/interactions\b/.test(p)) {
        // Gemini 3.8 TTS uses the Interactions API (POST /v1beta/interactions), NOT generateContent.
        // Gate + meter it as 'tts' (chars/CJK parsed from the interactions body, model from the body).
        request = await withServerMediaBilling(request, p);
        if (!/tts/i.test(request.headers.get('X-Db-Model') || '')) return quoteRequired();
        const check = await reserveMedia(auth.userId, 'tts', env, request);
        if (check) return check;
        releaseHold = true;
      } else if (/:generateContent/.test(p)) {
        // Server-side prompt expansion for the SDK path (text/image/tts generateContent bodies).
        const scene:SceneOptions = {};
        request = await maybeExpandRequestPrompts(request,scene);
        // No paid preparation for a retired renderer or an unsupported size.
        // Old tabs omitted the resolution. Ask them to refresh before spending.
        if (request.headers.get('X-Db-Action') === 'videoPrompt') {
          const tier = scene.videoModel && videoTier(scene.videoModel);
          const preview = scene.videoModel === ULTRA_VIDEO_MODEL && await ultraPreview(env,auth);
          const issue = scene.videoModel && videoStartIssue(scene.videoModel,scene.resolution,undefined,preview);
          if (issue) return jsonError(issue, tier === 'ultra' ? 410 : 400);
          if (!scene.videoModel || scene.resolution === undefined ||
              (preview && scene.format !== ULTRA_VIDEO_FORMAT))
            return jsonError('Refresh the app to check video options. No credits used.',409);
        }
        if (/image/i.test(p)) {
          request = await withServerMediaBilling(request, p); // server-authoritative units/model/usage-id
          const check = await reserveMedia(auth.userId, 'generateImage', env, request);
          if (check) return check;
          releaseHold = true;
        } else if (/tts/i.test(p)) {
          request = await withServerMediaBilling(request, p); // count chars/CJK from the text, not headers
          const check = await reserveMedia(auth.userId, 'tts', env, request);
          if (check) return check;
          releaseHold = true;
        } else {
          const input=await request.clone().json() as any;
          if (needsChatQuote(request,input)) return quoteRequired();
          const metaAction = usageMetaFromHeaders(request).action || 'translate';
          if (guardDelivery(env) || stagingCostReceiptsEnabled(env))
            contract=textContract(metaAction,input);
          if (MEDIA_GATE_ACTIONS.has(metaAction)) return jsonError('Invalid text action.', 400);
          const model = p.match(/models\/([^:]+):/)?.[1] || '';
          return withTextGate(env,auth.userId,request,input,metaAction,model,hold => {
            // Observe exactly what is sent, after applying the server policy.
            const thinking = input?.generationConfig?.thinkingConfig;
            const outbound = hold?.mediumFull || hold?.fitScene ? new Request(request,{body:JSON.stringify(input)}) : request;
            return handleGeminiProxy(outbound,url,env,auth.userId,ctx,thinking?.thinkingBudget,contract,thinking?.thinkingLevel,hold);
          },scene.videoModel,ctx);
        }
      }
      const generate = () => handleGeminiProxy(request, url, env, auth.userId, ctx, requestedBudget, contract, thinkingLevel);
      return releaseHold ? runHeldMedia(env, request, auth.userId, ctx, generate) : generate();
    }

    // Static assets. The HTML shell names the hashed JS/CSS chunks, so it must NEVER be edge/browser
    // cached — a stale index.html points at old chunks and a fresh deploy silently fails to reach
    // users (the "I shipped but it still looks old" lag). Force HTML uncacheable; the content-hashed
    // /assets/* keep their own long/immutable cache (new build = new filename, never stale).
    const assetResp = await env.ASSETS.fetch(request);
    const ct = assetResp.headers.get('content-type') || '';
    if (ct.includes('text/html')) {
      // HTML names the hashed chunks → NEVER cache, or a stale shell points at old chunks.
      const h = new Headers(assetResp.headers);
      h.set('Cache-Control', 'no-store, must-revalidate');
      // Square-thumbnail platforms (WeChat/QQ/Weibo chat cards, WhatsApp classic thumb) crop
      // the wide 1200x630 banner badly — their crawlers get the 1080x1080 og image instead.
      const ua = request.headers.get('User-Agent') || '';
      if (/MicroMessenger|\bQQ\/|QQBrowser|Weibo|WhatsApp|Instagram/i.test(ua)) {
        const html = (await assetResp.text()).replaceAll('/og-banner.png', '/og-banner-square.png');
        h.set('Content-Type', 'text/html; charset=utf-8');
        return new Response(html, { status: assetResp.status, statusText: assetResp.statusText, headers: h });
      }
      return new Response(assetResp.body, { status: assetResp.status, statusText: assetResp.statusText, headers: h });
    }
    if (url.pathname.startsWith('/assets/')) {
      // Content-hashed filenames (new build = new name) → safe to cache forever.
      const h = new Headers(assetResp.headers);
      h.set('Cache-Control', 'public, max-age=31536000, immutable');
      return new Response(assetResp.body, { status: assetResp.status, statusText: assetResp.statusText, headers: h });
    }
    return assetResp;
  },
};

async function verifyAuth(request: Request, env: Env): Promise<Response | null> {
  // Fail CLOSED: if we can't verify tokens (auth backend not configured), reject rather than
  // treat the request as authenticated. A misconfigured deploy must not open every route.
  if (!env.SUPABASE_URL || !env.SUPABASE_ANON_KEY) return jsonError('Auth not configured', 503);

  const authHeader = request.headers.get('Authorization');
  if (!authHeader?.startsWith('Bearer ')) {
    return jsonError('Authentication required', 401);
  }

  const token = authHeader.slice(7);
  try {
    const res = await fetch(`${env.SUPABASE_URL}/auth/v1/user`, {
      headers: {
        'Authorization': `Bearer ${token}`,
        'apikey': env.SUPABASE_ANON_KEY,
      },
    });
    if (!res.ok) return jsonError('Invalid or expired session', 401);
    return null;
  } catch {
    return jsonError('Auth verification failed', 500);
  }
}

function getProvider(model: string): 'gemini' | 'openai' | 'anthropic' | 'deepseek' {
  if (model.startsWith('gpt-') || model.startsWith('o1') || model.startsWith('o3')) return 'openai';
  if (model.startsWith('claude-')) return 'anthropic';
  if (model.startsWith('deepseek')) return 'deepseek';
  return 'gemini';
}

type TextRequest = (url:string,init:RequestInit)=>Promise<{res:Response;data:any}>;
type LlmResult = Response | {text:string;raw:any};

async function handleUnifiedLLM(body:any, env: Env, post:TextRequest): Promise<LlmResult> {
  const model = body.model || 'gemini-3.6-flash';
  const provider = getProvider(model);

  if (provider === 'openai') return callOpenAI(body, env, post);
  if (provider === 'anthropic') return callAnthropic(body, env, post);
  if (provider === 'deepseek') return callDeepSeek(body, env, post);
  return callGemini(body, env, post);
}

async function callGemini(body: any, env: Env, post:TextRequest): Promise<LlmResult> {
  if (!env.GEMINI_API_KEY) return jsonError('Text generation unavailable.', 500);

  const model = body.model || 'gemini-3.6-flash';
  const url = `${GEMINI_BASE}/v1beta/models/${model}:generateContent?key=${env.GEMINI_API_KEY}`;

  const geminiBody: any = { contents: body.contents };
  if (body.systemInstruction) geminiBody.systemInstruction = body.systemInstruction;
  if (body.generationConfig) geminiBody.generationConfig = body.generationConfig;

  const {res,data} = await post(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(geminiBody),
  });

  if (!res.ok || data.error) return jsonError('Text generation failed.', res.ok ? 502 : res.status);
  const text = data.candidates?.[0]?.content?.parts?.filter((p:any)=>!p?.thought && typeof p?.text==='string').map((p:any)=>p.text).join('') || '';
  return {text,raw:data};
}

async function callOpenAI(body: any, env: Env, post:TextRequest): Promise<LlmResult> {
  return callOpenAICompatible(body, env.OPENAI_API_KEY, 'https://api.openai.com/v1/chat/completions', 'OpenAI', post);
}

// DeepSeek uses the OpenAI-compatible Chat Completions API (models: deepseek-v4-flash,
// deepseek-v4-pro). Same request/response shape as OpenAI, different base URL + key.
async function callDeepSeek(body: any, env: Env, post:TextRequest): Promise<LlmResult> {
  return callOpenAICompatible(body, env.DEEPSEEK_API_KEY, 'https://api.deepseek.com/v1/chat/completions', 'DeepSeek', post);
}

async function callOpenAICompatible(body: any, apiKey: string, endpoint: string, providerName: string, post:TextRequest): Promise<LlmResult> {
  if (!apiKey) return providerName==='OpenAI' ? jsonError('Text option not configured.',500) : jsonError('Text generation unavailable.',500);

  const messages: any[] = [];
  if (body.systemInstruction) {
    const sysText = typeof body.systemInstruction === 'string'
      ? body.systemInstruction
      : body.systemInstruction?.parts?.[0]?.text || '';
    if (sysText) messages.push({ role: 'system', content: sysText });
  }

  const contents = Array.isArray(body.contents) ? body.contents : [body.contents];
  for (const c of contents) {
    const role = c.role === 'model' ? 'assistant' : 'user';
    const parts = c.parts || [];
    const text = parts.map((p: any) => p.text || '').filter(Boolean).join('\n');
    if (text) messages.push({ role, content: text });
  }

  const reqBody: any = {
    model: body.model,
    messages,
  };
  if (body.generationConfig?.responseMimeType === 'application/json') {
    reqBody.response_format = { type: 'json_object' };
  }

  const {res,data} = await post(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${apiKey}`,
    },
    body: JSON.stringify(reqBody),
  });

  if (!res.ok || data.error) return jsonError('Text generation failed.',res.ok ? 502 : res.status);
  const content = data.choices?.[0]?.message?.content;
  const text = typeof content==='string' ? content : '';
  return {text,raw:data};
}

async function callAnthropic(body: any, env: Env, post:TextRequest): Promise<LlmResult> {
  if (!env.ANTHROPIC_API_KEY) return jsonError('Text option not configured.',500);

  const messages: any[] = [];
  let system = '';
  if (body.systemInstruction) {
    system = typeof body.systemInstruction === 'string'
      ? body.systemInstruction
      : body.systemInstruction?.parts?.[0]?.text || '';
  }

  const contents = Array.isArray(body.contents) ? body.contents : [body.contents];
  for (const c of contents) {
    const role = c.role === 'model' ? 'assistant' : 'user';
    const parts = c.parts || [];
    const text = parts.map((p: any) => p.text || '').filter(Boolean).join('\n');
    if (text) messages.push({ role, content: text });
  }

  const anthropicBody: any = {
    model: body.model,
    max_tokens: 8192,
    messages,
  };
  if (system) anthropicBody.system = system;

  const {res,data} = await post('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': env.ANTHROPIC_API_KEY,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify(anthropicBody),
  });

  if (!res.ok || data.error) return jsonError('Text generation failed.', res.ok ? 502 : res.status);
  const text = data.content?.filter((p:any)=>p?.type==='text' && typeof p.text==='string').map((p:any)=>p.text).join('') || '';
  return {text,raw:data};
}

async function handleGeminiProxy(request:Request,url:URL,env:Env,userId:string,
    ctx:{waitUntil:(p:Promise<any>)=>void},requestedBudget?:number,contract:TextContract={},thinkingLevel?:unknown,hold?:TextHold): Promise<Response> {
  if (!env.GEMINI_API_KEY) {
    return jsonError('API key not configured on server', 500);
  }

  const path = url.pathname.replace('/api/gemini', '');
  const targetUrl = new URL(`${GEMINI_BASE}${path}`);

  url.searchParams.forEach((v, k) => {
    if (k !== 'key') targetUrl.searchParams.set(k, v);
  });
  targetUrl.searchParams.set('key', env.GEMINI_API_KEY);

  const ALLOWED_HEADERS = ['content-type', 'accept', 'accept-encoding', 'accept-language', 'user-agent', 'x-goog-api-client'];
  const headers = new Headers();
  for (const [k, v] of request.headers.entries()) {
    if (ALLOWED_HEADERS.includes(k.toLowerCase())) headers.set(k, v);
  }

  const meta = usageMetaFromHeaders(request);
  const model = path.match(/models\/([^:]+):/)?.[1] || meta.model || 'unknown';
  const isGenerate = /:generateContent/.test(path);
  const isInteractions = /\/interactions\b/.test(path);
  const isMedia = isInteractions || (isGenerate && /tts|image/i.test(path));
  const isVideo = /:predictLongRunning/.test(path);
  const source = isVideo?'video_start':isInteractions||/tts/i.test(path)?'speech':isMedia?'image':'sdk';
  const observe = costObserver(env,userId,ctx);
  const pollName=observe?.poll && request.method==='GET' && path.includes('/operations/')
    ? path.replace(/^\/v1(?:beta)?\//,'') : null;
  const pollStarted=Date.now();
  const usageId = hold?.usageId || meta.usageId || crypto.randomUUID();
  let requestedSize:string|undefined,requestedSeconds:number|undefined;
  if (observe && (source==='image' || source==='video_start')) {
    let payload:any;
    try { payload=await readMediaProof(request.clone()); } catch { /* Measurement only. */ }
    requestedSize=payload?.generationConfig?.imageConfig?.imageSize ?? payload?.parameters?.resolution;
    requestedBudget=payload?.generationConfig?.thinkingConfig?.thinkingBudget;
    thinkingLevel=payload?.generationConfig?.thinkingConfig?.thinkingLevel;
    requestedSeconds=payload?.parameters?.durationSeconds;
  }
  const proof = (isGenerate || isInteractions || isVideo) ? observe?.({source,model,
    reference:usageId,action:isVideo?'videoVeo':meta.action || 'translate',
    api:isInteractions ? (path.startsWith('/v1/')?'interactions_v1':'interactions_v1beta') :
      (path.startsWith('/v1/')?'v1':'v1beta'),
    budget:requestedBudget,thinkingLevel,requestedSize,requestedSeconds,purpose:meta.purpose,characters:meta.chars,cjkCharacters:meta.cjkChars,
    textHold:hold,session:hold?.session}) : undefined;
  const init: RequestInit = { method: request.method, headers };
  if (request.method !== 'GET' && request.method !== 'HEAD') init.body=request.body;
  let response: Response;
  if (pollName) observe?.poll?.('videoVeo',pollStarted,pollName,'start');
  try {
    response = await fetch(targetUrl.toString(), init);
  } catch {
    if (pollName) observe?.poll?.('videoVeo',pollStarted,pollName,'unknown');
    proof?.({outcome:'unknown'});
    return jsonError('Generation unavailable.',502);
  }
  const resHeaders = new Headers(response.headers);
  resHeaders.set('Access-Control-Allow-Origin', '*');
  if (!response.ok) {
    if (pollName) observe?.poll?.('videoVeo',pollStarted,pollName,'failed');
    console.warn('[generation] non-ok',response.status);
    // Retain the HTTP status for retry handling. The upstream error can echo
    // submitted content or infrastructure details that do not belong in the UI.
    if (proof && ctx && env.ENVIRONMENT==='production') {
      // Only the optional observer reads the rejected body. Extract bounded
      // counters off the response path, including on an HTTP rejection.
      ctx.waitUntil(readMediaProof(response,64*1024).then(
        data=>proof({outcome:'failed',data}),()=>proof({outcome:'failed'})));
    } else {
      proof?.({outcome:'failed'});
      void response.body?.cancel().catch(()=>{});
    }
    return jsonError('Generation failed.',response.status>=400 ? response.status : 502);
  }
  const guardedMedia=isMedia && guardDelivery(env);
  if (guardedMedia || (proof && (isMedia || isVideo))) {
    // The optional guard keeps the original stream moving and settles only
    // once. Release the hold if the response cannot be verified.
    const inspect=async()=>{
      let data:any;
      try { data=await readMediaProof(response.clone()); }
      catch {
        proof?.({outcome:'unknown'});
        if (guardedMedia) await releaseMediaHold(env,request,userId);
        return;
      }
      if (isVideo) {
        proof?.({outcome:data?.name?'accepted':'invalid',task:data?.name,data});
        return;
      }
      const outcome=guardedMedia ? mediaOutcome(data, source === 'image' ? 'image' : 'speech')
        : outputState(data,source);
      proof?.({outcome,data});
      if (!guardedMedia) return;
      if (outcome==='output') meterMediaFromHeaders(env,userId,request,ctx);
      else await releaseMediaHold(env,request,userId);
    };
    ctx.waitUntil(inspect());
  }

  // Veo completion: the client polls the operation through this proxy with X-Db-Action=videoVeo.
  // CLONE the response to read `done` while the ORIGINAL body streams back UNTOUCHED (buffering +
  // re-returning it previously corrupted the SDK's operation parse → unplayable video). Meter once,
  // at completion (done=true); idempotent on usage_id handles repeated polls.
  if (response.ok && !isGenerate && !isInteractions && !isVideo && userId && ctx) {
    const clone = response.clone();
    ctx.waitUntil((async () => {
      let inspected=false;
      try {
        const d = await clone.json();
        // Detect a veo completion from the RESPONSE itself, NOT the client's X-Db-Action header — so
        // dropping/spoofing the action can't skip the charge. Require an ACTUAL downloadable video uri
        // (the exact field the client treats as success, services/gemini.ts) so a done-but-no-video
        // operation — RAI-blocked (e.g. a real person), filtered, or errored — is NOT charged. Model
        // enforced server-side; constant seconds; idempotent on the (stable client) usage id.
        const uri = d?.response?.generatedVideos?.[0]?.video?.uri;
        const veoDone = d?.done === true && !!uri &&
          (!guardDelivery(env) || (typeof uri === 'string' && !!safeFetchUrl(uri,['googleapis.com'])));
        if (d?.done===true && (typeof d.name==='string' || pollName)) {
          observe?.({source:'video_end',action:'videoVeo',model:await resolveVideoModel(env,undefined,'videoVeo'),
            reference:usageId,pollStarted})({outcome:veoDone?'output':d.error?'failed':'empty',task:d.name||pollName,data:d});
        } else if (pollName) {
          observe?.poll?.('videoVeo',pollStarted,d?.name||pollName,d?.error?'failed':'accepted');
        }
        inspected=true;
        if (veoDone) {
          const model = await resolveVideoModel(env, undefined, 'videoVeo');
          await recordUsage(env, userId, {
            action: 'videoVeo', model, book: meta.book, session: meta.session,
            usageId, seconds: LEGACY_VIDEO_COST_SECONDS,
          });
        }
      } catch {
        if (pollName && !inspected) observe?.poll?.('videoVeo',pollStarted,pollName,'unknown');
      }
    })());
    // fall through — do NOT return a re-encoded body
  }

  // TTS + image generateContent return LARGE bodies and are priced from request units, not tokens —
  // meter them from headers without buffering. Only genuine TEXT generateContent gets buffered.
  // Server-AUTHORITATIVE text metering: buffer the small JSON + record UNCONDITIONALLY on success.
  // Never gate on the client-sent usage id — under Phase B the client can't write a credit row, so a
  // request that dropped X-Db-Usage-Id would run FREE otherwise. Mint our own id when absent; cost is
  // token-driven (usageMetadata), model from the path, action best-effort (defaults to translate).
  const isText = isGenerate && !isMedia;
  if (response.ok && isText && userId && (ctx || hold)) {
    const buf = await response.arrayBuffer().catch(()=>null);
    if (!buf) {
      proof?.({outcome:'unknown'});
      return jsonError('Text generation unavailable.',502);
    }
    let data:any;
    try { data=JSON.parse(new TextDecoder().decode(buf)); }
    catch {
      proof?.({outcome:'unknown'});
      return jsonError('Text response unavailable.',502);
    }
    const outcome=textOutcome(data,'sdk',contract);
    proof?.({outcome,data});
    const error=guardDelivery(env) && deliveryFailure(outcome,contract,hold?.mediumFull || hold?.fitScene || hold?.ultraScene);
    if (error) return jsonError(error,422);
    if (hold) {
      const settled=await settleText(env,userId,hold,'sdk',data);
      if (hold.ultraScene && !settled) return jsonError('Could not verify the scene charge. Check Credit History.',502);
    }
    else ctx.waitUntil((async () => {
      try {
        const um = data?.usageMetadata || {};
        await recordUsage(env, userId, {
          action: meta.action || 'translate',
          model: path.match(/models\/([^:]+):/)?.[1] ?? '',
          book: meta.book, session: meta.session, usageId,
          inTok: um.promptTokenCount || 0, outTok: um.candidatesTokenCount || 0,
          cachedTok: um.cachedContentTokenCount || 0, // implicit-cache hit slice → billed at 10%
        });
      } catch { console.warn('[meter] text write unavailable'); }
    })());
    // A reasoning block must never become a client-visible message.
    let filtered=false;
    if (Array.isArray(data?.candidates)) for (const candidate of data.candidates) {
      const parts=candidate?.content?.parts;
      if (Array.isArray(parts) && parts.some(p=>p?.thought)) {
        candidate.content.parts=parts.filter(p=>!p?.thought);
        filtered=true;
      }
    }
    if (filtered) {
      resHeaders.delete('content-length');
      resHeaders.delete('content-encoding');
    }
    return new Response(filtered ? JSON.stringify(data):buf, { status: response.status, statusText: response.statusText, headers: resHeaders });
  }

  if (response.ok && isMedia && !guardedMedia) {
    meterMediaFromHeaders(env, userId, request, ctx); // tts (chars) / image (images) from headers
  }

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: resHeaders,
  });
}

async function handleVideoDownload(request: Request, env: Env, userId?: string, ctx?: { waitUntil: (p: Promise<any>) => void }): Promise<Response> {
  if (!env.GEMINI_API_KEY) {
    return jsonError('API key not configured on server', 500);
  }

  try {
    const { uri } = (await request.json()) as { uri: string };
    // Veo returns file URIs on *.googleapis.com. Only fetch (and only attach the API key) when the
    // target is an allowlisted Google host — otherwise the key would be handed to an attacker host.
    const safe = safeFetchUrl(uri, ['googleapis.com']);
    if (!safe) return jsonError('Invalid download URL', 400);
    const response = await fetch(safe.toString(), {
      headers: { 'x-goog-api-key': env.GEMINI_API_KEY },
    });
    return new Response(response.body, {
      status: response.status,
      headers: response.headers,
    });
  } catch {
    return jsonError('Invalid request', 400);
  }
}

// --- Auth helper that extracts user ID ---

async function getUserIdFromAuth(request: Request, env: Env): Promise<{ userId: string; email?: string; emailConfirmed:boolean } | Response> {
  // Fail CLOSED (see verifyAuth): no auth backend configured → reject, never return an empty userId.
  if (!env.SUPABASE_URL || !env.SUPABASE_ANON_KEY) return jsonError('Auth not configured', 503);
  const authHeader = request.headers.get('Authorization');
  if (!authHeader?.startsWith('Bearer ')) return jsonError('Authentication required', 401);
  const token = authHeader.slice(7);
  try {
    const res = await fetch(`${env.SUPABASE_URL}/auth/v1/user`, {
      headers: { 'Authorization': `Bearer ${token}`, 'apikey': env.SUPABASE_ANON_KEY },
    });
    if (!res.ok) return jsonError('Invalid or expired session', 401);
    const user = await res.json() as any;
    return { userId: user.id, email: user.email, emailConfirmed:!!user.email_confirmed_at };
  } catch {
    return jsonError('Auth verification failed', 500);
  }
}

// --- Acquisition-funnel beacon (/api/t) ---------------------------------------
// Anonymous, unauthenticated, service-role insert into funnel_events. Guarded by an
// event whitelist, a 2KB body cap, and the shared KV rate limiter keyed on client IP.
const FUNNEL_EVENTS = new Set(['landing_view', 'cta_click', 'auth_open', 'auth_submit', 'signup_success']);

async function handleFunnelTrack(request: Request, env: Env): Promise<Response> {
  try {
    const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
    const limited = await checkRateLimit('t:' + ip, env);
    if (limited) return limited;
    const raw = await request.text();
    if (raw.length > 2048) return new Response(null, { status: 413 });
    const body = JSON.parse(raw) as { e?: string; aid?: string; p?: Record<string, unknown>; uid?: string };
    if (!body.e || !FUNNEL_EVENTS.has(body.e)) return new Response(null, { status: 400 });
    const row = {
      event: body.e,
      anon_id: typeof body.aid === 'string' ? body.aid.slice(0, 64) : null,
      user_id: typeof body.uid === 'string' && /^[0-9a-f-]{36}$/.test(body.uid) ? body.uid : null,
      props: body.p && typeof body.p === 'object' ? body.p : null,
      country: (request as any).cf?.country || null,
    };
    await supabaseAdmin(env, '/funnel_events', { method: 'POST', body: JSON.stringify(row) }).catch(() => {});
    return new Response(null, { status: 204 });
  } catch {
    return new Response(null, { status: 204 }); // analytics must never error the client
  }
}

// --- Supabase admin fetch (service role, bypasses RLS) ---

function supabaseAdmin(env: Env, path: string, options: RequestInit = {}) {
  return fetch(`${env.SUPABASE_URL}/rest/v1${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      'apikey': env.SUPABASE_SERVICE_ROLE_KEY,
      'Authorization': `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
      'Prefer': 'return=minimal',
      ...(options.headers || {}),
    },
  });
}

function costObserver(env:Env, owner:string, ctx?:{waitUntil:(p:Promise<any>)=>void},
  link?:ReturnType<typeof retrievalCosts>,request?:Request,route?:'query'|'legacy'|'quote'):CostObserver|undefined {
  if (env.ENVIRONMENT==='production') return productionCostObserver(env,owner,ctx,(p_user,p_rows)=>
    billingRpc(env,'billing_record_cost_audit_056',{p_user,p_rows},AbortSignal.timeout(4000)),request,route);
  return createCostObserver(env,owner,ctx,async(p_user,p_receipt)=>{
    const saved=await billingRpc(env,'billing_record_ai_cost',{p_user,p_receipt},AbortSignal.timeout(4000));
    if (saved===true && link) await link.attempt(p_receipt.attempt_id);
    return saved;
  });
}

// --- Phase-A server-side metering (dual-write) ---
// The worker records the charge itself, idempotent on usage_id so it DEDUPES against the client's
// own write (ON CONFLICT DO NOTHING via the sql/022 unique index). It only engages when the client
// sends X-Db-Usage-Id, so older clients stay pure passthrough — no regression. Always fire-and-forget
// (ctx.waitUntil) and error-swallowing: metering must never block or fail a generation.
function usageMetaFromHeaders(request: Request) {
  const h = request.headers;
  const dec = (v: string | null) => { if (!v) return undefined; try { return decodeURIComponent(v); } catch { return v; } };
  const num = (v: string | null) => { const n = v ? parseInt(v, 10) : NaN; return Number.isFinite(n) ? n : undefined; };
  return {
    usageId: h.get('X-Db-Usage-Id') || undefined,
    action:  h.get('X-Db-Action') || undefined,
    model:   h.get('X-Db-Model') || undefined,
    book:    dec(h.get('X-Db-Book')),      // may contain non-ASCII → the client encodeURIComponent's it
    session: h.get('X-Db-Session') || undefined,
    purpose: h.get('X-Db-Purpose') || undefined, // diagnostic only, never authorizes a discount
    // media billing units (text tokens come from the response instead)
    chars:    num(h.get('X-Db-Chars')),
    cjkChars: num(h.get('X-Db-Cjk')),
    seconds:  num(h.get('X-Db-Seconds')),
    images:   num(h.get('X-Db-Images')),
  };
}

// Phase-1 server-authoritative media billing: return a request whose billing headers are DERIVED from
// the payload instead of trusted from the client. A usage id is always present (so the charge can't be
// skipped by omitting it), the model is the one actually invoked (from the path → correct pricing), and
// the units are measured server-side (image count fixed at 1; TTS chars/CJK counted from the request
// text). Video units stay header-based (Phase 2 threads duration from the generate call).
async function withServerMediaBilling(request: Request, path: string): Promise<Request> {
  const h = new Headers(request.headers);
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(h.get('X-Db-Usage-Id') || '')) {
    h.set('X-Db-Usage-Id', crypto.randomUUID());
  }
  const pathModel = path.match(/models\/([^:]+):/)?.[1];
  if (pathModel) h.set('X-Db-Model', pathModel);
  if (/tts/i.test(path) || /\/interactions\b/.test(path)) {
    if (h.get('X-Db-Action') !== 'podcastAudio') h.set('X-Db-Action', 'tts');
    const interaction = /\/interactions\b/.test(path);
    if (interaction) h.delete('X-Db-Model');
    try {
      const b = await request.clone().json() as any;
      if (interaction && typeof b?.model === 'string') h.set('X-Db-Model',b.model);
      let text = '';
      // generateContent TTS shape: contents[].parts[].text
      for (const c of b?.contents || []) for (const part of c?.parts || []) if (typeof part?.text === 'string') text += part.text;
      // Interactions API TTS shape: input[].content[].text — and the model lives in the body, not the path.
      for (const inp of b?.input || []) for (const c of inp?.content || []) if (typeof c?.text === 'string') text += c.text;
      h.set('X-Db-Chars', String(text.length));
      // Same CJK/Kana/Hangul class the client uses (services/gemini.ts countCjkChars) — these expand
      // into far more audio tokens, so TTS pricing is script-aware.
      h.set('X-Db-Cjk', String((text.match(/[㐀-鿿豈-﫿぀-ヿ가-힯]/g) || []).length));
    } catch { /* unparseable body → fall back to whatever the client sent */ }
  } else {
    if (h.get('X-Db-Action') !== 'redrawFigureTranslated') h.set('X-Db-Action', 'generateImage');
    if (path === '/api/fal/image') {
      const body = await request.clone().json().catch(() => null) as any;
      h.set('X-Db-Model', String(body?.model || 'fal-ai/nano-banana-2'));
    }
    h.set('X-Db-Images', '1'); // Both supported image paths request one output.
  }
  return new Request(request, { headers: h });
}

// ── Phase-2 server-authoritative VIDEO metering ──────────────────────────────────────────────────
// Video is charged at completion. The actual model sent at generation determines the
// clip price. Resolve it from the provider task, independently of the poll headers.
// The legacy seconds constant remains for older tariffs and the cost_cents estimate.
// Defaults MUST track the app's actual per-tier video models (services/gemini.ts _videoModel), so that
// when the stash is absent the fallback still prices the real model — no regression, and a tampered
// client can't drop below it.
const DEFAULT_VIDEO_MODEL: Record<string, string> = {
  videoVeo: 'veo-3.1-fast',                     // premium
  videoSeedance: 'dreamina-seedance-2-0-mini',  // balanced
  videoSeedanceFast: 'dreamina-seedance-2-0-fast',
};
function videoActionForModel(model: string): string {
  if (/^veo/i.test(model)) return 'videoVeo';
  if (/fast/i.test(model)) return 'videoSeedanceFast';
  return 'videoSeedance';
}
// Stash the real generate-time model so the completion charge (a different request) can price it.
// Seedance keys by taskId (generate RESPONSE → poll BODY); veo has no clean thread → not stashed.
async function stashVideoModel(env: Env, key: string | undefined, model: string): Promise<void> {
  if (!env.RATE_LIMIT || !key || !model) return;
  await env.RATE_LIMIT.put(`vidmodel:${key}`, model, { expirationTtl: 3600 }).catch(() => {});
}
// Authoritative model for a video charge: the stashed model if present; else the action's DEFAULT
// (never the client's X-Db-Model header — so a spoof / missing stash can't under-charge).
async function resolveVideoModel(env: Env, key: string | undefined, fallbackAction: string | undefined): Promise<string> {
  if (env.RATE_LIMIT && key) {
    const m = await env.RATE_LIMIT.get(`vidmodel:${key}`).catch(() => null);
    if (m) return m;
  }
  return DEFAULT_VIDEO_MODEL[fallbackAction || ''] || DEFAULT_VIDEO_MODEL.videoSeedance;
}
// Supply server billing metadata and guarantee a usage id for the submission.
async function injectVideoBilling(request: Request, realModel: string): Promise<Request> {
  const h = new Headers(request.headers);
  if (!h.get('X-Db-Usage-Id')) h.set('X-Db-Usage-Id', crypto.randomUUID());
  if (realModel) h.set('X-Db-Model', realModel);
  h.set('X-Db-Seconds', String(videoTier(realModel)==='core' ? CORE_VIDEO_SECONDS : LEGACY_VIDEO_COST_SECONDS));
  return new Request(request, { headers: h });
}
// Record a MEDIA charge from the request's billing headers (chars/seconds/images) — no need to buffer
// the large audio/video/image responses. Fire-and-forget. The usage id is generated if absent so a
// client can't skip the charge by omitting it (idempotency for retries still uses the client's id when
// present). For sync media the headers are server-authoritative (see withServerMediaBilling).
function meterMediaFromHeaders(env: Env, userId: string | undefined, request: Request, ctx?: { waitUntil: (p: Promise<any>) => void }, actionOverride?: string): void {
  const m = usageMetaFromHeaders(request);
  const action = actionOverride || m.action;
  const usageId = m.usageId || crypto.randomUUID();
  if (!userId || !action || !m.model || !ctx) return;
  ctx.waitUntil(recordUsage(env, userId, {
    action, model: m.model, book: m.book, session: m.session, usageId,
    chars: m.chars, cjkChars: m.cjkChars, seconds: m.seconds, images: m.images,
  }));
}

async function recordUsage(env: Env, userId: string, meta: {
  action: string; model: string; book?: string; session?: string; usageId: string;
  inTok?: number; outTok?: number; cachedTok?: number; chars?: number; cjkChars?: number; images?: number; seconds?: number;
}, limit?:number, reader?:{thoughts:number|null;started:number}, confirm=false): Promise<boolean> {
  if (!env.SUPABASE_SERVICE_ROLE_KEY || !userId || !meta.usageId || !meta.action || !meta.model) return false;
  try {
    const units = {
      inTok: meta.inTok, outTok: meta.outTok, cachedTok: meta.cachedTok, chars: meta.chars, cjkChars: meta.cjkChars,
      images: meta.images, seconds: meta.seconds,
    };
    // Preserve the reported output in usage_logs. Only pricing sees verified
    // thoughts that were reported separately. Keep comparison logs in Staging.
    const priced = reader ? {...units, outTok:(units.outTok ?? 0)+(reader.thoughts ?? 0)} : units;
    const trial = stagingCostReceiptsEnabled(env) ? reader : undefined;
    const measured = creditsForAction(meta.action, meta.model, priced);
    const credits = limit == null ? measured : Math.min(limit, measured);
    const costCents = costCentsForAction(meta.action, meta.model, priced);
    const row: any = {
      user_id: userId, action: meta.action, credits_cost: credits, cost_cents: costCents, model: meta.model,
      tokens_used: (meta.inTok || 0) + (meta.outTok || 0),
      input_tokens: meta.inTok || 0, output_tokens: meta.outTok || 0,
      usage_id: meta.usageId,
    };
    if (meta.book) row.book_title = meta.book;
    if (meta.session) row.session_id = meta.session;
    // Always target the usage UUID (the primary key is a different, generated id).
    // Retry an interrupted response with the original UUID. The trigger only runs
    // for the first insert and settles that owner's reservation in the same commit.
    const columns='usage_id,user_id,action,credits_cost,model,session_id';
    const path = '/usage_logs?on_conflict=usage_id' + (confirm ? '&select='+columns : trial ? '&select=credits_cost' : '');
    const post = (body: any) => supabaseAdmin(env, path, {
      method: 'POST',
      headers: { 'Prefer': 'resolution=ignore-duplicates,return=' + (trial || confirm ? 'representation' : 'minimal') },
      ...(confirm ? {signal:AbortSignal.timeout(8000)} : {}),
      body: JSON.stringify(body),
    });
    if (confirm) {
      // On a lost acknowledgement even the retry can time out. Resolve it
      // by reading the exact debit before delivering a paid scene or clip.
      const matches=(rows:any)=>Array.isArray(rows) && rows.length===1 &&
        columns.split(',').every(name=>rows[0]?.[name]===row[name]);
      for (let attempt=0;attempt<2;attempt++) {
        const response=await post(row).catch(()=>null);
        if (!response) continue;
        if (response.ok) {
          if (matches(await response.json().catch(()=>null))) return true;
          break;
        }
        if (response.status<500 && response.status!==429) break;
      }
      const check=await supabaseAdmin(env,'/usage_logs?select='+columns+'&user_id=eq.'+encodeURIComponent(userId)+
        '&usage_id=eq.'+encodeURIComponent(meta.usageId), {signal:AbortSignal.timeout(5000)});
      return check.ok && matches(await check.json());
    }
    let res: Response;
    try { res = await post(row); }
    catch { res = await post(row); }
    if (!res.ok) {
      if (res.status >= 500 || res.status === 429) res = await post(row);
      else if (!guardDelivery(env) && res.status === 400 && (row.session_id || row.book_title)) {
        const { session_id, book_title, ...core } = row;
        res = await post(core);
      }
      if (!res.ok) console.error('[meter] usage write failed', res.status, 'usage=' + meta.usageId, 'action=' + meta.action);
    }
    if (trial && res.ok) {
      // A lost acknowledgement can yield [] on the idempotent retry. Never
      // count it as a second debit, or infer that the first write failed.
      const rows = await res.json().catch(()=>null) as any;
      const posted = Array.isArray(rows) && rows.length===1 && rows[0]?.credits_cost===credits ? credits : null;
      const group = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(meta.session));
      // Only numerical measurements and a per-operation digest, no identifiers,
      // text, title, client headers, balance or generated reasoning.
      console.info('reader-medium-v1 '+JSON.stringify({
        group:Array.from(new Uint8Array(group,0,6),v=>v.toString(16).padStart(2,'0')).join(''),
        elapsed_ms:Date.now()-trial.started, input:units.inTok, output:units.outTok, thought:trial.thoughts,
        old:creditsForAction(meta.action,meta.model,units), full:trial.thoughts==null ? null : measured,
        capped:credits<measured, posted,
      }));
    }
    return res.ok;
  } catch (e) {
    console.error('[meter] usage_logs insert failed', 'action=' + meta.action);
    return false;
  }
}

// --- Tier & quota ---

const unavailableBilling = () => jsonError('Billing is temporarily unavailable. Please try again.', 503);
const quoteRequired = () => jsonError('Refresh the app to check the credit limit before sending.', 409);
function needsChatQuote(request: Request, body: any): boolean {
  return request.headers.get('X-Db-Action') === 'chat' || body?.creditAction === 'chat'
    || !!request.headers.get('X-Db-Session')?.startsWith('Chat#')
    || (Array.isArray(body?.contents) && body.contents.length > 1);
}

async function getCreditSnapshot(userId: string, env: Env) {
  if (!env.SUPABASE_SERVICE_ROLE_KEY) throw new Error('Billing unavailable');
  const res = await supabaseAdmin(env, '/rpc/get_user_credits', {
    method: 'POST', headers: { Prefer: '' }, body: JSON.stringify({ p_user_id: userId }),
  });
  if (!res.ok) throw new Error('Credit read failed');
  const data = await res.json() as any;
  // Migration 041 returns two explicit nulls for a first-time Free reader without a subscription row.
  if (data?.tier === 'free' && data.pack_credits === null && data.pack_purchased === null) {
    data.pack_credits = data.pack_purchased = 0;
  }
  if (!['free','plus','pro'].includes(data?.tier) ||
      ![data.credits_used, data.pack_credits, data.bonus_credits, data.credits_held ?? 0].every(n => Number.isSafeInteger(n) && n >= 0)) {
    throw new Error('Invalid credit response');
  }
  return data;
}

async function handleGetTier(userId: string, env: Env, preview=false): Promise<Response> {
  try {
    const data=await getCreditSnapshot(userId, env);
    if (preview) data.ultraVideoPreview=ULTRA_VIDEO_FORMAT;
    const response=jsonResponse(data);
    response.headers.set('Cache-Control','private, no-store');
    return response;
  }
  catch { return unavailableBilling(); }
}

// Media actions whose real per-request cost is knowable up front (from the client's
// billing units in the request headers) — gate on the ACTUAL cost, not the flat floor,
// so a premium/batch generation can't start underfunded. These are also fail-CLOSED on a
// balance-lookup error (an expensive generation must not run un-verified).
const MEDIA_GATE_ACTIONS = new Set([
  'generateImage', 'redrawFigureTranslated',
  'videoSeedance', 'videoSeedanceFast', 'videoVeo', 'videoUltra',
  'tts', 'podcastAudio',
]);

async function checkCreditBalance(userId: string, action: string, env: Env, request?: Request): Promise<Response | null> {
  // Fail CLOSED on missing config (a deploy with no service-role key must not serve ungated).
  if (!env.SUPABASE_SERVICE_ROLE_KEY) return jsonError('Billing not configured', 503);

  const isMedia = MEDIA_GATE_ACTIONS.has(action);
  // Gate cost = the REAL cost this request will incur. For media the units (images/seconds/
  // chars) + model are in the headers, so creditsForAction() gives the SAME number the charge
  // will (e.g. a premium image ≈ its true cost, not the flat 40 floor). Text tokens aren't
  // known until the response, so text keeps the calibrated flat floor.
  let cost = gateCost(action);
  if (isMedia && request) {
    const m = usageMetaFromHeaders(request);
    if (m.model) {
      const est = creditsForAction(action, m.model, { images: m.images, seconds: m.seconds, chars: m.chars, cjkChars: m.cjkChars });
      if (Number.isFinite(est) && est > 0) cost = est;
    }
  }

  try {
    const data = await getCreditSnapshot(userId, env);
    const tier = data.tier;
    const monthlyCredits = TIER_CREDITS[tier] || TIER_CREDITS.free;
    if (monthlyCredits === Infinity) return null;
    const creditsUsed = data.credits_used || 0;
    const packCredits = data.pack_credits || 0;
    const bonusCredits = data.bonus_credits || 0;
    const available = Math.max(0, Math.max(0, monthlyCredits - creditsUsed) + packCredits + bonusCredits - (data.credits_held ?? 0));
    if (available < cost) {
      return new Response(JSON.stringify({
        error: 'Insufficient credits',
        credits_available: available,
        credits_required: cost,
        tier,
      }), { status: 429, headers: { 'Content-Type': 'application/json' } });
    }
    return null;
  } catch {
    return unavailableBilling();
  }
}

// Exact media cost from the request's billing headers (same creditsForAction the charge uses).
function estimatedMediaCost(action: string, request: Request): number | null {
  if (!MEDIA_GATE_ACTIONS.has(action)) return null;
  const m = usageMetaFromHeaders(request);
  if (!m.model) return null;
  const est = creditsForAction(action, m.model, { images: m.images, seconds: m.seconds, chars: m.chars, cjkChars: m.cjkChars });
  return Number.isFinite(est) && est > 0 ? est : null;
}

// Reserve under the database's per-account transaction lock. If the
// estimate is higher than the spendable balance, a single second attempt
// may reserve the remainder, but only when it still meets the old gate.
async function reserveAmount(env:Env, userId:string, usageId:string, cost:number, floor = cost):Promise<number | Response> {
  if (!env.SUPABASE_SERVICE_ROLE_KEY || !userId || !usageId || !Number.isSafeInteger(cost) ||
      cost < floor || floor < 1) return unavailableBilling();
  try {
    const res = await supabaseAdmin(env, '/rpc/reserve_credits', {
      method:'POST', headers:{Prefer:''},
      body:JSON.stringify({p_user_id:userId, p_usage_id:usageId, p_credits:cost}),
    });
    if (!res.ok) return unavailableBilling();
    const data = await res.json() as any;
    if (data?.idempotent || data?.error === 'reservation_conflict' || data?.error === 'already_settled')
      return jsonError('This request is already being processed or has finished.', 409);
    if (data?.ok === true && !data.error) return cost;
    if (data?.ok === false && Number.isSafeInteger(data.available) && data.available >= 0 &&
        data.available < cost && data.required === cost && !data.error) {
      if (data.available >= floor)
        return reserveAmount(env, userId, usageId, data.available);
      return new Response(JSON.stringify({ error:'Insufficient credits', credits_available:data.available,
        credits_required:floor, tier:data.tier,
      }), {status:429, headers:{'Content-Type':'application/json'}});
    }
    return unavailableBilling();
  } catch { return unavailableBilling(); }
}

async function reserveMedia(userId:string, action:string, env:Env, request:Request):Promise<Response | null> {
  const id = request.headers.get('X-Db-Usage-Id');
  const cost = estimatedMediaCost(action, request);
  if (!id || cost == null) return unavailableBilling();
  const reservation = await reserveAmount(env, userId, id, cost);
  return reservation instanceof Response ? reservation : null;
}

async function releaseHold(env:Env, userId:string, usageId:string) {
  try {
    const res=await supabaseAdmin(env,'/rpc/billing_release_reservation',{
      method:'POST',headers:{Prefer:''},
      body:JSON.stringify({p_user:userId,p_usage:usageId}),
    });
    if (!res.ok) console.error('[meter] hold release failed',res.status);
  } catch { console.error('[meter] hold release unavailable'); }
}

function releaseMediaHold(env:Env, request:Request, userId:string) {
  return releaseHold(env,userId,request.headers.get('X-Db-Usage-Id') || '');
}

type TextHold = NonNullable<ReturnType<typeof textPlan>> & {
  limit:number; started:number; submitted:boolean; book?:string; fitScene?:boolean; ultraScene?:boolean;
};

async function withTextGate(
  env:Env, userId:string, request:Request, body:any, action:string, model:string,
  dispatch:(reservation?:TextHold) => Promise<Response>,
  sceneModel?:string, ctx?:{waitUntil:(p:Promise<any>)=>void},
):Promise<Response> {
  // Older clients can still address analysis through either text endpoint.
  if (bookUploadsPaused(env) && (action==='analyzeBookStructure' || request.headers.get('X-Db-Action')==='analyzeBookStructure'))
    return Response.json({error:uploadPauseMessage,code:uploadPauseCode},
      {status:503,headers:{'Cache-Control':'no-store'}});
  if (!guardDelivery(env)) {
    const check = await checkCreditBalance(userId,action,env,request);
    return check || dispatch();
  }
  const meta = usageMetaFromHeaders(request);
  if (meta.purpose === 'prefetch') return jsonError('Open the page to translate it.',409);
  const plan = textPlan(action,model,meta.usageId || crypto.randomUUID(),meta.session,body,env);
  if (!plan || (meta.action && meta.action !== action))
    return jsonError('Unsupported text request. Refresh the app and try again.',400);
  const started = Date.now();
  // One atomic reservation under the existing wallet lock. The clip part
  // protects the funds while preparing the scene, but cannot be billed by
  // the text operation. Its settlement releases the unused part. The render
  // still checks the latest spendable balance and charges only on completion.
  const tier = action==='videoPrompt' && sceneModel ? videoTier(sceneModel) : undefined;
  const render = tier && sceneModel ? creditsForAction(tier==='ultra'?'videoUltra':'videoSeedance',sceneModel) : 0;
  const held = await reserveAmount(env,userId,plan.usageId,plan.requested+render,render ? render+1 : plan.minimum);
  if (held instanceof Response) return held;
  const limit = held-render;
  const hold:TextHold = { ...plan, limit, started, submitted:false, book:meta.book, ultraScene:tier==='ultra' };
  try {
    if (render && limit<plan.requested) {
      const fit=await fitVideoPrompt(GEMINI_BASE,env.GEMINI_API_KEY,model,body,plan.usageId,limit,
        costObserver(env,userId,ctx));
      if (!fit) return jsonError('Could not verify your credits. Please try again.',503);
      if (fit.required>limit) return Response.json({error:'Insufficient credits',
        credits_available:held,credits_required:render+fit.required},{status:429});
      const previous=body.generationConfig?.maxOutputTokens;
      body.generationConfig={...body.generationConfig,maxOutputTokens:
        Number.isSafeInteger(previous) && previous>0 ? Math.min(previous,fit.maxOutputTokens) : fit.maxOutputTokens};
      hold.fitScene=true;
    }
    if (hold.mediumFull) {
      // Preserve output schema and batch size. Never mix budget and level or
      // request a reasoning transcript. Both text endpoints use this body.
      body.generationConfig = {...body.generationConfig, thinkingConfig:{thinkingLevel:'MEDIUM'}};
      delete body.generationConfig.thinking_config;
      delete body.generation_config;
    }
    return await dispatch(hold);
  } finally {
    // A submitted write may have committed despite a lost acknowledgement.
    // Retain its protection until commit or expiry. Only release our own hold.
    if (!hold.submitted) await releaseHold(env,userId,hold.usageId);
  }
}

async function settleText(env:Env,userId:string,hold:TextHold,source:'sdk'|'compatible',data:any) {
  const units = measuredTextUnits(source,hold.action,hold.model,data);
  // Do not bill sample token counts for a missing/contradictory report, or
  // debit against a later cycle after the reservation may have expired.
  if ((!hold.fixed && !units) || Date.now()-hold.started >= 9*60_000) return;
  hold.submitted = true;
  return recordUsage(env,userId,{
    action:hold.action, model:hold.model, book:hold.book, session:hold.session, usageId:hold.usageId,
    ...units,
  },hold.limit,hold.mediumFull && units ? {thoughts:units.separateThoughts,started:hold.started} : undefined,hold.ultraScene);
}

// A successful job keeps its hold until its usage row commits. Only an
// unsuccessful upstream request releases early. Failed writes retain the TTL.
async function runHeldMedia(env: Env, request: Request, userId: string, ctx: { waitUntil: (p: Promise<any>) => void } | undefined,
  generate: () => Promise<Response>): Promise<Response> {
  let success = false;
  try {
    const response = await generate();
    success = response.ok;
    return response;
  } finally {
    if (!success) {
      const job = releaseMediaHold(env,request,userId);
      if (ctx) ctx.waitUntil(job);
      else await job;
    }
  }
}

// --- Referral handlers ---
// NOTE: the referrer's 100-credit reward is granted server-side by a DB trigger
// (sql/019) when the referred user verifies their email AND spends enough free credits
// to prove a genuine trial — not on paid activation. See award_referral_on_engagement().

async function handleGetReferralCode(userId: string, env: Env): Promise<Response> {
  const res = await fetch(`${env.SUPABASE_URL}/rest/v1/rpc/get_or_create_referral_code`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'apikey': env.SUPABASE_SERVICE_ROLE_KEY,
      'Authorization': `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
    },
    body: JSON.stringify({ p_user_id: userId }),
  });
  if (!res.ok) return jsonError('Failed to get referral code', 500);
  const code = await res.json();
  return jsonResponse({ code });
}

async function handleGetReferralStats(userId: string, env: Env): Promise<Response> {
  const res = await fetch(`${env.SUPABASE_URL}/rest/v1/rpc/get_referral_stats`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'apikey': env.SUPABASE_SERVICE_ROLE_KEY,
      'Authorization': `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
    },
    body: JSON.stringify({ p_user_id: userId }),
  });
  if (!res.ok) return jsonError('Failed to get referral stats', 500);
  const stats = await res.json();
  return jsonResponse(stats);
}

async function handleTrackClick(request: Request, env: Env): Promise<Response> {
  const { code } = await request.json() as { code: string };
  if (!code || !/^[a-f0-9]{6,16}$/i.test(code)) return jsonError('Invalid referral code', 400);

  // Look up referrer by code
  const codeRes = await supabaseAdmin(env, `/referral_codes?code=eq.${encodeURIComponent(code)}&select=user_id`, {
    method: 'GET', headers: { 'Prefer': '' },
  });
  const codes = await codeRes.json() as any[];
  if (!codes?.length) return jsonError('Invalid referral code', 404);
  const referrerId = codes[0].user_id;

  // Record the click for STATS ONLY. Rewards are SIGNUP-ONLY now: the 100-credit reward is granted
  // (via the sql/019 trigger) when a referred user verifies their email AND actually uses their free
  // credits. Click-based credit was removed — raw-IP dedup made it farmable by IP rotation.
  const ip = request.headers.get('cf-connecting-ip') || request.headers.get('x-forwarded-for') || 'unknown';
  const enc = new TextEncoder();
  const hashBuf = await crypto.subtle.digest('SHA-256', enc.encode(ip + referrerId));
  const visitorHash = Array.from(new Uint8Array(hashBuf)).map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 16);
  await supabaseAdmin(env, '/referral_clicks', {
    method: 'POST',
    headers: { 'Prefer': 'resolution=ignore-duplicates' },
    body: JSON.stringify({ referrer_id: referrerId, visitor_hash: visitorHash, credited: false }),
  });

  return jsonResponse({ ok: true, referrer_id: referrerId });
}

async function handleReferralSignup(request: Request, env: Env): Promise<Response> {
  const auth = await getUserIdFromAuth(request, env);
  if (auth instanceof Response) return auth;

  const { referrer_id } = await request.json() as { referrer_id: string };
  if (!referrer_id || referrer_id === auth.userId) return jsonError('Invalid referral', 400);

  // Validate the referrer is a REAL referral-code owner (not an arbitrary uuid the client invented,
  // which was the H7 ring-farming vector). Full click-match is stronger but the reward is already
  // gated on email-verify + real spend (sql/019); this stops targeting a stranger's account.
  const ownerRes = await supabaseAdmin(env, `/referral_codes?user_id=eq.${referrer_id}&select=user_id&limit=1`, {
    method: 'GET', headers: { 'Prefer': '' },
  });
  const owner = await ownerRes.json() as any[];
  if (!owner?.length) return jsonError('Invalid referral', 400);

  // Check not already referred
  const existRes = await supabaseAdmin(env, `/referral_signups?referred_user_id=eq.${auth.userId}&select=id`, {
    method: 'GET', headers: { 'Prefer': '' },
  });
  const existing = await existRes.json() as any[];
  if (existing?.length > 0) return jsonResponse({ ok: true, already: true });

  // Capture the referred user's signup IP (hashed) for abuse review — same-IP clusters
  // across a referrer's referrals flag likely self-farming.
  const ip = request.headers.get('cf-connecting-ip') || request.headers.get('x-forwarded-for') || 'unknown';
  const hashBuf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(ip));
  const ipHash = Array.from(new Uint8Array(hashBuf)).map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 16);

  await supabaseAdmin(env, '/referral_signups', {
    method: 'POST',
    body: JSON.stringify({ referrer_id: referrer_id, referred_user_id: auth.userId, referred_ip_hash: ipHash }),
  });

  return jsonResponse({ ok: true });
}

// --- Stripe handlers ---

// A stored stripe_customer_id can be stale / wrong-mode (e.g. a TEST customer after the account
// switched to the LIVE key) → Stripe answers "No such customer". Detect that so checkout can recover.
function isNoSuchCustomer(err: any): boolean {
  if (!err) return false;
  return (err.code === 'resource_missing' && err.param === 'customer') || /no such customer/i.test(err.message || '');
}

async function handleStripeCheckout(request: Request, env: Env): Promise<Response> {
  if (!env.STRIPE_SECRET_KEY) return jsonError('Stripe not configured', 500);
  const auth = await getUserIdFromAuth(request, env);
  if (auth instanceof Response) return auth;
  const { userId } = auth;
  const { priceId } = await request.json() as { priceId: string };
  // Only the configured subscription prices may start a subscription. The client used to be able to
  // send ANY price id in the account (e.g. a cheaper legacy/test price).
  const allowedPrices = [env.STRIPE_PLUS_PRICE_ID, env.STRIPE_PRO_PRICE_ID, env.STRIPE_PRO_ANNUAL_PRICE_ID].filter(Boolean);
  if (!priceId || !allowedPrices.includes(priceId)) return jsonError('Unknown plan price', 400);

  let row;
  try { row = await getSubRow(env, userId); } catch { return unavailableBilling(); }
  const stripeCustomerId = row?.stripe_customer_id;
  if (row && row.status !== 'canceled' && (row.stripe_subscription_id || row.tier !== 'free' || row.status !== 'active')) {
    return jsonError(row.status === 'past_due'
      ? 'Your subscription has an unpaid renewal. Update your payment method under Billing & invoices.'
      : 'You already have a subscription. Manage it from your account.', 409);
  }

  try {
    if ((await getCreditSnapshot(userId, env)).tier !== 'free') return unavailableBilling();
  } catch { return unavailableBilling(); }
  const userData = { email: auth.email };
  if (!stripeCustomerId && !userData.email) return unavailableBilling();

  for (let pass = 0; pass < 2; pass++) {
    let attempt: any;
    try {
      attempt = await billingRpc<any>(env, 'billing_claim_checkout', {
        p_user: userId, p_price: priceId, p_customer: stripeCustomerId || null,
      });
    } catch { return unavailableBilling(); }
    if (attempt.action === 'inspect') {
      const previous = await stripeRequest(env, 'GET', '/checkout/sessions/' + encodeURIComponent(attempt.session));
      if (!previous.ok) return unavailableBilling();
      const s = previous.data;
      if (s.id !== attempt.session || s.mode !== 'subscription' || s.metadata?.user_id !== userId ||
          s.metadata?.checkout_attempt !== attempt.id || s.client_reference_id !== attempt.id) return unavailableBilling();
      if (s.status === 'expired') {
        if (!await saveCheckout(env,userId,attempt.id,s.id,'expired')) return unavailableBilling();
        continue;
      }
      if (s.status === 'complete') {
        const result = await activateCheckout(env,s);
        if (result.retry) return unavailableBilling();
        return jsonError('This checkout is already complete. Check your account before paying again.',409);
      }
      if (s.status === 'open' && attempt.price === priceId && s.url) return jsonResponse({url:s.url});
      return jsonError('Another checkout is still open. Finish it or wait for it to expire before switching plans.',409);
    }
    if (attempt.action !== 'create' || !UUID_RE.test(attempt.id)) {
      return jsonError('Your subscription is being checked. Refresh your account before paying again.',409);
    }
    const params: Record<string, string> = {
      mode: 'subscription', success_url: `${new URL(request.url).origin}?checkout=success&attempt=${attempt.id}`,
      cancel_url: new URL(request.url).origin,
      'line_items[0][price]': priceId, 'line_items[0][quantity]': '1',
      client_reference_id: attempt.id, expires_at: String(attempt.expires),
      'metadata[user_id]': userId, 'metadata[checkout_attempt]': attempt.id,
      'subscription_data[metadata][user_id]': userId,
      'subscription_data[metadata][checkout_attempt]': attempt.id,
      allow_promotion_codes: 'true', 'automatic_tax[enabled]': 'true', billing_address_collection: 'required',
    };
    if (stripeCustomerId) {
      params.customer = stripeCustomerId;
      params['customer_update[address]'] = 'auto';
    } else if (userData.email) params.customer_email = userData.email;

    const created = await stripeRequest(env, 'POST', '/checkout/sessions', params, 'subscription-checkout-' + attempt.id);
    if (!created.ok) {
      // A timeout could have created a remote session. Retain this attempt and idempotency key.
      if (!stripeTransient(created) && created.status !== 409 && created.data?.error?.type !== 'idempotency_error') {
        await saveCheckout(env,userId,attempt.id,null,'failed');
      }
      return jsonError('Checkout could not be confirmed. Please retry from your account.',503);
    }
    const s = created.data;
    if (!s?.url || !s.id || s.status !== 'open' || s.metadata?.checkout_attempt !== attempt.id ||
        !await saveCheckout(env,userId,attempt.id,s.id,'open')) return unavailableBilling();
    return jsonResponse({url:s.url});
  }
  return unavailableBilling();
}

async function saveCheckout(env: Env,userId: string,id: string,sessionId: string | null,status: string): Promise<boolean> {
  return billingRpc<boolean>(env,'billing_save_checkout',{
    p_user: userId,p_attempt:id,p_session:sessionId,p_status:status,
  }).catch(() => false);
}

async function activateCheckout(env: Env, session: any): Promise<BillingOutcome> {
  const userId = session.metadata?.user_id;
  const attempt = session.metadata?.checkout_attempt || null;
  const subscription = stripeId(session.subscription);
  const customer = stripeId(session.customer);
  if (!UUID_RE.test(userId) || session.mode !== 'subscription' || !session.id ||
      (attempt && (!UUID_RE.test(attempt) || session.client_reference_id !== attempt))) return {review:'checkout_identity'};
  if (session.payment_status !== 'paid' && !(session.payment_status === 'no_payment_required' && session.amount_total === 0)) {
    if (attempt && !await saveCheckout(env,userId,attempt,session.id,'processing')) return {review:'checkout_verification'};
    return {};
  }
  if (!subscription || !customer) return {review:'checkout_binding'};
  const fetched = await stripeRequest(env,'GET','/subscriptions/' + encodeURIComponent(subscription) + '?expand[]=latest_invoice');
  if (!fetched.ok) return {retry:'subscription_read'};
  const sub = fetched.data;
  if (sub?.id !== subscription || stripeId(sub.customer) !== customer || sub.metadata?.user_id !== userId ||
      (attempt && sub.metadata?.checkout_attempt !== attempt)) return {review:'checkout_mismatch'};
  const data = await subscriptionEvidence(env,sub);
  if (!('invoice' in data) || !data.invoice || data.invoice_price !== data.price ||
      (session.invoice && stripeId(session.invoice) !== data.invoice)) {
    if (['incomplete','past_due'].includes(sub.status)) return {retry:'checkout_settling'};
    return {review:'checkout_invoice'};
  }
  const result = await billingRpc<string>(env,'billing_activate_checkout',{
    p_user:userId,p_attempt:attempt,p_session:session.id,p_subscription:subscription,p_customer:customer,p_data:data,
  });
  return result === 'applied' || result === 'duplicate' ? {} : {review:result};
}

// A browser return can repair a missed webhook, but never trusts the query string as proof.
async function handleCheckoutReconcile(request: Request,env: Env): Promise<Response> {
  const auth = await getUserIdFromAuth(request,env);
  if (auth instanceof Response) return auth;
  const body = await request.json().catch(() => null) as any;
  if (!UUID_RE.test(body?.attempt || '')) return jsonError('Invalid checkout.',400);
  try {
    const read = await supabaseAdmin(env,`/subscription_checkouts?user_id=eq.${auth.userId}&id=eq.${body.attempt}&select=status,stripe_session_id&limit=1`,{
      method:'GET',headers:{Prefer:''},
    });
    if (!read.ok) return unavailableBilling();
    const rows = await read.json() as any[];
    if (!Array.isArray(rows) || !rows[0]) return jsonError('Checkout not found.',404);
    const row = rows[0];
    if (!row.stripe_session_id || !['open','processing'].includes(row.status)) return jsonResponse({status:row.status});
    const current = await stripeRequest(env,'GET','/checkout/sessions/' + encodeURIComponent(row.stripe_session_id));
    if (!current.ok) return unavailableBilling();
    const s = current.data;
    if (s.id !== row.stripe_session_id || s.metadata?.user_id !== auth.userId || s.metadata?.checkout_attempt !== body.attempt)
      return jsonError('Checkout mismatch.',409);
    if (s.status !== 'complete') return jsonResponse({status:s.status});
    const result = await activateCheckout(env,s);
    if (result.retry) return unavailableBilling();
    if (result.review) return jsonResponse({status:'review'});
    return jsonResponse({status:s.payment_status === 'unpaid' ? 'processing' : 'applied'});
  } catch { return unavailableBilling(); }
}

// RETIRED. This endpoint used to switch Plus↔Pro in place with immediate proration
// (proration_behavior=always_invoice): an upgrade charged only the prorated difference while SQL
// granted the full Pro allowance, and a downgrade produced an instant proration credit. Plan changes
// now go through /api/billing/plan-change (fixed top-up for upgrades, period-end for downgrades).
// Kept as an explicit refusal so an old cached client gets a clear message instead of a 404.
async function handleStripeSwitch(request: Request, env: Env): Promise<Response> {
  const auth = await getUserIdFromAuth(request, env);
  if (auth instanceof Response) return auth;
  return jsonError('Plan switching has moved. Reload the app and use Plan in My Account.', 410);
}

// ============================================================================
// Plan-change billing (Manage_Plan) — docs/PLAN_BILLING_CONVERSATION_ARCHIVE.md §3/§5
//
//   Plus → Pro        fixed one-time top-up paid in Stripe Checkout; the subscription is switched to
//                     the Pro price with NO proration and the same billing anchor only AFTER the
//                     payment is verified. Monthly allowance for the period becomes 5,000 (usage kept).
//   Pro → Plus        Stripe Subscription Schedule: Plus price starts at the next period. No refund,
//                     no proration credit; Pro stays until then.
//   Plus/Pro → Free   cancel_at_period_end. Benefits stay until the period ends.
//
// Every change is a row in plan_change_orders (sql/045). One in-progress order per subscription.
// All of it is OFF unless explicitly configured (billingCapabilities) — fail closed.
// ============================================================================

type TaxMode = 'inclusive' | 'exclusive';
function billingCapabilities(env: Env): { planChanges: boolean; fixedUpgrade: boolean; taxMode: TaxMode | null; upgradeBlockers: string[] } {
  const planChanges = env.BILLING_PLAN_CHANGES_ENABLED === 'true'
    && !!env.STRIPE_SECRET_KEY && !!env.SUPABASE_SERVICE_ROLE_KEY
    && !!env.STRIPE_PLUS_PRICE_ID && !!env.STRIPE_PRO_PRICE_ID;
  const taxMode: TaxMode | null = env.BILLING_UPGRADE_TAX_MODE === 'inclusive' ? 'inclusive'
    : env.BILLING_UPGRADE_TAX_MODE === 'exclusive' ? 'exclusive' : null;
  const upgradeBlockers: string[] = [];
  if (!planChanges) upgradeBlockers.push('plan_changes_disabled');
  if (!env.STRIPE_UPGRADE_PLUS_TO_PRO_PRICE_ID) upgradeBlockers.push('upgrade_price_missing');
  if (!taxMode) upgradeBlockers.push('tax_mode_unconfirmed');
  return { planChanges, fixedUpgrade: upgradeBlockers.length === 0, taxMode, upgradeBlockers };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const SUB_ROW_COLS = 'user_id,stripe_customer_id,stripe_subscription_id,stripe_price_id,tier,status,current_period_start,current_period_end,cancel_at_period_end,updated_at,billing_version,paid_through,paid_invoice_id,paid_invoice_price_id,stripe_status,billing_issue,stripe_schedule_id,stop_renewal_requested_at';
async function getSubRow(env: Env, userId: string): Promise<any | null> {
  if (!env.SUPABASE_SERVICE_ROLE_KEY) throw new Error('Billing unavailable');
  const res = await supabaseAdmin(env, `/subscriptions?user_id=eq.${userId}&select=${SUB_ROW_COLS}&order=created_at.desc&limit=1`, { method: 'GET', headers: { 'Prefer': '' } });
  if (!res.ok) throw new Error(`subscriptions lookup failed (${res.status})`);
  const rows = await res.json() as any[];
  if (!Array.isArray(rows) || rows.length > 1 || (rows.length && (
    rows[0]?.user_id !== userId || !['free', 'plus', 'pro'].includes(rows[0].tier) ||
    typeof rows[0].status !== 'string' || !rows[0].status))) throw new Error('Invalid subscription response');
  return rows[0] ?? null;
}
const expiredCoverage = (row: any) => !!row?.paid_through && !(Date.parse(row.paid_through) > Date.now());
const effectiveTier = (row: any): 'free' | 'plus' | 'pro' =>
  row && ['plus', 'pro'].includes(row.tier) && ['active', 'trialing'].includes(row.status) && !expiredCoverage(row) ? row.tier : 'free';

// plan_change_orders access. `null` from a list call = the table is unreachable (migration 045 not
// applied / DB error) — callers treat that as "billing not ready" and refuse.
async function listOrders(env: Env, query: string): Promise<any[] | null> {
  const res = await supabaseAdmin(env, `/plan_change_orders?${query}`, { method: 'GET', headers: { 'Prefer': '' } }).catch(() => null);
  if (!res || !res.ok) return null;
  const rows = await res.json().catch(() => null);
  return Array.isArray(rows) ? rows : null;
}
async function getOrder(env: Env, id: string): Promise<any | null> {
  if (!UUID_RE.test(id || '')) return null;
  return (await listOrders(env, `id=eq.${id}&select=*&limit=1`))?.[0] || null;
}
const OPEN_ORDER_STATUSES = 'pending,paid,scheduled';
async function getOpenOrder(env: Env, subscriptionId: string): Promise<any | null | undefined> {
  const rows = await listOrders(env, `stripe_subscription_id=eq.${encodeURIComponent(subscriptionId)}&status=in.(${OPEN_ORDER_STATUSES})&select=*&limit=1`);
  return rows === null ? undefined : rows[0] || null;   // undefined = table unreachable
}
// A refund in progress blocks another charge for this upgrade. It must not
// block a separate request to stop renewal or undo a scheduled change.
async function getUnsettledRefund(env: Env, subscriptionId: string): Promise<any | null | undefined> {
  const rows = await listOrders(env, `stripe_subscription_id=eq.${encodeURIComponent(subscriptionId)}&kind=eq.upgrade_pro&status=eq.refund_required&order=created_at.desc&select=*&limit=1`);
  return rows === null ? undefined : rows[0] || null;
}
// Conditional status transition: only succeeds when the order is still in one of `from`.
// Returns the updated row, or null when nothing matched (someone else moved it) / the write failed.
async function transitionOrder(env: Env, id: string, from: string[], patch: Record<string, any>): Promise<any | null> {
  const res = await supabaseAdmin(env, `/plan_change_orders?id=eq.${id}&status=in.(${from.join(',')})&select=*`, {
    method: 'PATCH', headers: { 'Prefer': 'return=representation' },
    body: JSON.stringify({ ...patch, updated_at: new Date().toISOString() }),
  }).catch(() => null);
  if (!res || !res.ok) return null;
  const rows = await res.json().catch(() => []) as any[];
  return Array.isArray(rows) ? rows[0] || null : null;
}
async function insertOrder(env: Env, order: Record<string, any>): Promise<any | null> {
  const res = await supabaseAdmin(env, '/plan_change_orders?select=*', {
    method: 'POST', headers: { 'Prefer': 'return=representation' }, body: JSON.stringify(order),
  }).catch(() => null);
  if (!res || !res.ok) return null;   // 409 = another change is already in progress (unique index)
  const rows = await res.json().catch(() => []) as any[];
  return Array.isArray(rows) ? rows[0] || null : null;
}
const publicOrder = (o: any) => (o ? {
  id: o.id, kind: o.kind, status: o.status, target: o.to_tier,
  effective_at: o.effective_at || null, amount_cents: o.amount_cents ?? null, refund_status: o.refund_status ?? null,
} : null);

// What the Manage_Plan dialog needs: current tier, what can be done, and anything in flight.
async function buildPlanState(env: Env, userId: string): Promise<Record<string, any>> {
  const caps = billingCapabilities(env);
  const row = await getSubRow(env, userId);
  const tier = effectiveTier(row);
  let pending: any = null;
  let upgrade: any = null;
  let ordersReady = true;
  if (row?.stripe_subscription_id) {
    const open = await getOpenOrder(env, row.stripe_subscription_id);
    if (open === undefined) ordersReady = false;
    else if (open?.status === 'scheduled') {
      pending = { kind: open.kind, target: open.to_tier, effective_at: open.effective_at || row.current_period_end || null, undoable: caps.planChanges };
    } else if (open?.kind === 'upgrade_pro') {
      upgrade = publicOrder(open);
    }
    if (ordersReady && !upgrade && row.status !== 'canceled') {
      const refund = await getUnsettledRefund(env, row.stripe_subscription_id);
      if (refund === undefined) ordersReady = false;
      else if (refund) upgrade = publicOrder(refund);
    }
  }
  // A cancellation made outside the app (Stripe Portal) has no order row but is just as pending.
  if (!pending && row?.stripe_subscription_id && row.status !== 'canceled' && row.cancel_at_period_end) {
    pending = { kind: 'cancel', target: 'free', effective_at: row.current_period_end || null, undoable: caps.planChanges };
  }
  const hasSubscription = !!row?.stripe_subscription_id && row.status !== 'canceled';
  // The previous paid term can still be active while Stripe is collecting the
  // next invoice. Missing proof alone says nothing about payment delinquency.
  const paymentOverdue = hasSubscription && ['past_due', 'unpaid'].includes(row.stripe_status || row.status);
  const blockers = [...caps.upgradeBlockers];
  if (!ordersReady) blockers.push('orders_table_unavailable');
  if (paymentOverdue || row?.billing_issue || expiredCoverage(row)) blockers.push('billing_sync_required');
  if (upgrade?.status === 'refund_required') blockers.push('upgrade_refund_unresolved');
  // The fixed top-up is defined for the standard $9.99 Plus price only; legacy prices are unverified.
  if (tier === 'plus' && row?.stripe_price_id !== env.STRIPE_PLUS_PRICE_ID) blockers.push('non_standard_plus_price');
  return {
    tier,
    subscription_status: row?.status || null,
    period_end: tier === 'free' ? null : row?.current_period_end || null,
    has_billing_profile: !!row?.stripe_customer_id,
    has_subscription: hasSubscription,
    payment_overdue: paymentOverdue,
    payment_attention: hasSubscription && (paymentOverdue || row.status === 'past_due' || !!row.billing_issue || expiredCoverage(row)),
    stop_renewal_pending: !!row?.stop_renewal_requested_at && !row?.cancel_at_period_end,
    can_start_subscription: !row || row.status === 'canceled' || (!row.stripe_subscription_id && row.tier === 'free' && row.status === 'active'),
    capabilities: {
      plan_changes: caps.planChanges && ordersReady,
      fixed_upgrade: blockers.length === 0,
      upgrade_tax_mode: caps.taxMode,
      upgrade_blockers: blockers,
    },
    pending,
    upgrade,
  };
}

async function handleBillingPlanState(request: Request, env: Env): Promise<Response> {
  const auth = await getUserIdFromAuth(request, env);
  if (auth instanceof Response) return auth;
  try {
    const response = jsonResponse(await buildPlanState(env, auth.userId));
    response.headers.set('Cache-Control', 'private, no-store');
    return response;
  }
  catch { return unavailableBilling(); }
}

// Loads + cross-checks the user's subscription on BOTH sides (our row and Stripe). Returns a
// Response on any inconsistency — plan changes never act on a subscription we can't fully identify.
async function loadLiveSubscription(env: Env, userId: string, allowStop = false): Promise<{ row: any; sub: any; item: any; period: { start: number; end: number } } | Response> {
  let row: any;
  try { row = await getSubRow(env, userId); } catch { return jsonError('Billing is temporarily unavailable. Please try again.', 503); }
  if (!row?.stripe_subscription_id || !row.stripe_customer_id) return jsonError('No subscription to change.', 409);
  if (!allowStop && (row.status === 'past_due' || row.billing_issue)) return jsonError('Your subscription has an unpaid renewal. Update your payment method under Billing & invoices first.', 409);
  if (effectiveTier(row) === 'free' && !(allowStop && row.status !== 'canceled' && ['plus','pro'].includes(row.tier)
        && (row.status === 'past_due' || row.billing_issue || expiredCoverage(row)))) return jsonError('No active subscription to change.', 409);

  const got = await stripeRequest(env, 'GET', `/subscriptions/${encodeURIComponent(row.stripe_subscription_id)}`);
  if (!got.ok) return jsonError('Could not load your subscription. Please try again.', stripeTransient(got) ? 503 : 409);
  const sub = got.data;
  const items = sub?.items?.data || [];
  const customerId = typeof sub.customer === 'string' ? sub.customer : sub.customer?.id;
  if (sub.id !== row.stripe_subscription_id || (!['active', 'trialing'].includes(sub.status)
      && !(allowStop && ['past_due','unpaid'].includes(sub.status))) || items.length !== 1 || customerId !== row.stripe_customer_id) {
    return jsonError('Your subscription is not in a state that can be changed here. Please contact support@decodebook.app.', 409);
  }
  const item = items[0];
  if (!allowStop && mapPriceToTier(item.price?.id, env) !== row.tier) {
    // Our row and Stripe disagree on the plan — wait for the webhook / manual resync rather than guess.
    return jsonError('Your plan is still syncing. Please try again in a minute.', 409);
  }
  const period = subPeriod(sub);
  if (!period.start || !period.end) return jsonError('Could not read your billing period. Please try again.', 409);
  return { row, sub, item, period };
}

// Don't start a paid change this close to renewal: the Checkout could complete in the NEXT period.
const UPGRADE_MIN_SECONDS_BEFORE_RENEWAL = 2 * 3600;
const UPGRADE_CHECKOUT_TTL_SECONDS = 31 * 60;      // Stripe's minimum session lifetime is 30 minutes
const STALE_SESSIONLESS_ORDER_MS = 2 * 60 * 1000;  // pending order that never got a Checkout Session

async function handlePlanChange(request: Request, env: Env): Promise<Response> {
  const auth = await getUserIdFromAuth(request, env);
  if (auth instanceof Response) return auth;
  const { userId } = auth;
  const caps = billingCapabilities(env);
  if (!caps.planChanges) return jsonError('Plan changes are not enabled yet.', 503);

  const body = await request.json().catch(() => ({})) as { target?: string };
  const target = body.target;
  if (target !== 'free' && target !== 'plus' && target !== 'pro') return jsonError('Unknown plan', 400);

  const live = await loadLiveSubscription(env, userId, target === 'free');
  if (live instanceof Response) return live;
  const { row, sub, item, period } = live;
  const current: 'plus' | 'pro' = row.tier;
  if (target === current) return jsonError('You are already on this plan.', 400);
  const kind = target === 'free' ? 'cancel' : target === 'pro' ? 'upgrade_pro' : 'downgrade_plus';

  // ── Anything already in flight? Never silently overwrite it. ──
  let open = await getOpenOrder(env, sub.id);
  if (open === undefined) return jsonError('Billing is not ready for plan changes yet.', 503);
  let scheduleId = subScheduleId(sub);
  if (scheduleId && current === 'plus' && !open) {
    const outcome = await releaseAppliedSchedule(env, row, sub);
    if (outcome !== 'done') {
      if (target === 'free') {
        const saved = await supabaseAdmin(env, `/subscriptions?user_id=eq.${userId}&stripe_subscription_id=eq.${encodeURIComponent(sub.id)}&select=user_id`, {
          method: 'PATCH', headers: { Prefer: 'return=representation' },
          body: JSON.stringify({ stop_renewal_requested_at: new Date().toISOString() }),
        }).catch(() => null);
        if (saved?.ok && ((await saved.json()) as any[])[0]?.user_id === userId)
          return jsonError('Your request was saved. Renewal is still on. Retry or contact support@decodebook.app.',503);
      }
      return jsonError('Please wait while your schedule is verified, or contact support@decodebook.app.',409);
    }
    scheduleId = null;
  }
  const cancelPending = sub.cancel_at_period_end === true || !!sub.cancel_at;

  if (open?.status === 'pending' && open.kind === 'downgrade_plus' && scheduleId) {
    // The previous request may have reached Stripe but lost its local write.
    const got = await stripeRequest(env, 'GET', '/subscription_schedules/' + encodeURIComponent(scheduleId));
    if (!got.ok) return unavailableBilling();
    if (!isOwnedDowngrade(got.data, scheduleId, open, sub, env))
      return jsonError('The scheduled change needs confirmation. Contact support@decodebook.app.',409);
    if (!await saveSchedule(env, open.id, scheduleId, false)) return unavailableBilling();
    open = { ...open, status: 'scheduled', schedule_id: scheduleId };
  }
  if (open?.status === 'pending' && open.kind === 'cancel' && cancelPending) {
    const synced = await reconcileSubscriptionEvent(env, sub.id);
    if (synced.retry || !(await getSubRow(env,userId))?.cancel_at_period_end) return unavailableBilling();
    if (kind === 'cancel') return jsonResponse({ action: 'scheduled', state: await buildPlanState(env, userId) });
    return jsonError('A cancellation is already scheduled. Undo it before changing plans.',409);
  }

  if (open?.status === 'paid') return jsonError('An upgrade payment is being applied. Please wait a moment.', 409);

  if (open?.status === 'scheduled' && !scheduleId && !cancelPending) {
    // Our order says "scheduled" but Stripe has nothing pending (released/undone elsewhere) → close it.
    await transitionOrder(env, open.id, ['scheduled'], { status: 'canceled', last_error: 'no pending change on Stripe' });
    open = null;
  }
  if (cancelPending || scheduleId) {
    if (open?.status === 'scheduled' && open.kind === kind &&
        (kind === 'cancel' ? cancelPending : !!scheduleId && scheduleId === open.schedule_id)) {
      return jsonResponse({ action: 'scheduled', state: await buildPlanState(env, userId) });   // same request again
    }
    return jsonError(cancelPending
      ? 'A cancellation is already scheduled. Undo it before changing plans.'
      : 'A plan change is already scheduled. Undo it before choosing another plan.', 409);
  }

  if (open?.status === 'pending') {
    if (!open.checkout_session_id) {
      // Created but never reached Stripe. Fresh → a twin request is mid-flight; stale → abandoned.
      if (Date.now() - new Date(open.created_at).getTime() < STALE_SESSIONLESS_ORDER_MS) {
        return jsonError('A plan change is already in progress. Please try again in a moment.', 409);
      }
      await transitionOrder(env, open.id, ['pending'], { status: 'canceled', last_error: 'abandoned before checkout' });
    } else {
      const sess = await stripeRequest(env, 'GET', `/checkout/sessions/${encodeURIComponent(open.checkout_session_id)}`);
      if (!sess.ok) return jsonError('Could not check your pending upgrade. Please try again.', 503);
      if (sess.data.status === 'complete') {
        // Paid (or processing) but not yet handled → finish it instead of starting anything new.
        await fulfillUpgradeSession(env, sess.data, 'reconcile');
        return jsonResponse({ action: 'processing', order: publicOrder(await getOrder(env, open.id)), state: await buildPlanState(env, userId) });
      }
      if (sess.data.status === 'open' && kind === 'upgrade_pro' && sess.data.url) {
        return jsonResponse({ action: 'checkout', url: sess.data.url, order: publicOrder(open) });   // reuse the same order
      }
      if (sess.data.status === 'open') {
        // The user picked a different change: close the unpaid Checkout first so it can't complete later.
        const exp = await stripeRequest(env, 'POST', `/checkout/sessions/${encodeURIComponent(open.checkout_session_id)}/expire`);
        if (!exp.ok) return jsonError('An upgrade checkout is still open. Please finish or close it first.', 409);
      }
      await transitionOrder(env, open.id, ['pending'], { status: 'canceled', last_error: 'checkout expired' });
    }
  }

  if (kind === 'upgrade_pro') return startFixedUpgrade(request, env, userId, auth.email, caps, row, sub, item, period);
  if (kind === 'downgrade_plus') return scheduleDowngradeToPlus(env, userId, row, sub, item, period);
  return scheduleCancellation(env, userId, row, sub, period);
}

// Plus → Pro: open a Stripe-hosted Checkout for the fixed top-up. Nothing changes until it is paid.
async function startFixedUpgrade(
  request: Request, env: Env, userId: string, email: string | undefined,
  caps: ReturnType<typeof billingCapabilities>, row: any, sub: any, item: any, period: { start: number; end: number },
): Promise<Response> {
  if (!caps.fixedUpgrade || !caps.taxMode) return jsonError('Upgrading to Pro from Plus is not available yet.', 503);
  if (row.tier !== 'plus' || sub.status !== 'active') return jsonError('Only an active Plus subscription can be upgraded here.', 409);
  // Standard $9.99 Plus only — legacy prices mapped to Plus are not covered by the fixed top-up yet.
  if (item.price?.id !== env.STRIPE_PLUS_PRICE_ID) return jsonError('Your plan uses a legacy price. Please contact support@decodebook.app to upgrade.', 409);
  const now = Math.floor(Date.now() / 1000);
  if (period.end - now < UPGRADE_MIN_SECONDS_BEFORE_RENEWAL) {
    return jsonError('Your plan renews very soon. Please upgrade after the renewal.', 409);
  }

  const refund = await getUnsettledRefund(env, sub.id);
  if (refund === undefined) return unavailableBilling();
  if (refund) return jsonError('Your earlier upgrade refund is still being checked. No new payment was started.', 409);
  if (unixFromIso(row.current_period_start) !== period.start || unixFromIso(row.current_period_end) !== period.end)
    return jsonError('Your plan is still syncing. Please try again in a minute.', 409);
  const base = await subscriptionEvidence(env, sub);
  if (!('invoice_price' in base) || base.invoice_price !== env.STRIPE_PLUS_PRICE_ID ||
      (row.paid_invoice_id && row.paid_invoice_id !== base.invoice))
    return jsonError('Could not confirm this period’s Plus payment. Please check Billing & invoices.', 409);
  // The configured Price must be exactly the product we promise: one-time USD 20.00 with the tax
  // behaviour matching the configured mode. Anything else = misconfiguration → refuse to sell.
  const priceId = env.STRIPE_UPGRADE_PLUS_TO_PRO_PRICE_ID!;
  const pr = await stripeRequest(env, 'GET', `/prices/${encodeURIComponent(priceId)}`);
  const p = pr.data || {};
  const taxOk = caps.taxMode === 'exclusive' ? p.tax_behavior === 'exclusive' : p.tax_behavior !== 'exclusive';
  if (!pr.ok || p.active !== true || p.type !== 'one_time' || p.currency !== 'usd' || p.unit_amount !== UPGRADE_PLUS_TO_PRO_CENTS || !taxOk) {
    console.error('[plan-upgrade] upgrade price rejected', priceId, 'ok=', pr.ok, 'active=', p.active, 'type=', p.type, 'currency=', p.currency, 'unit_amount=', p.unit_amount, 'tax_behavior=', p.tax_behavior, 'mode=', caps.taxMode);
    return jsonError('Upgrading to Pro from Plus is not available yet.', 503);
  }
  // inclusive + price marked tax-inclusive → let Stripe Tax carve the tax out of the $20.00;
  // exclusive → Stripe Tax adds it on top. inclusive + unspecified → no tax line at all.
  const automaticTax = caps.taxMode === 'exclusive' || p.tax_behavior === 'inclusive';

  const order = await insertOrder(env, {
    user_id: userId, stripe_subscription_id: sub.id, stripe_customer_id: stripeId(sub.customer), kind: 'upgrade_pro', status: 'pending',
    from_tier: 'plus', to_tier: 'pro',
    period_start: isoFromUnix(period.start), period_end: isoFromUnix(period.end),
    amount_cents: UPGRADE_PLUS_TO_PRO_CENTS, currency: 'usd', tax_mode: caps.taxMode,
  });
  if (!order) return jsonError('A plan change is already in progress. Please try again in a moment.', 409);

  const origin = new URL(request.url).origin;
  const description = 'DecodEbook Pro upgrade — rest of current billing period';
  const params: Record<string, string> = {
    'mode': 'payment',
    'customer': row.stripe_customer_id,
    'client_reference_id': order.id,
    'line_items[0][price]': priceId,
    'line_items[0][quantity]': '1',
    'success_url': `${origin}/?plan=return&order=${order.id}`,
    'cancel_url': `${origin}/?plan=cancelled&order=${order.id}`,
    'expires_at': String(now + UPGRADE_CHECKOUT_TTL_SECONDS),
    'metadata[kind]': 'plan_upgrade',
    'metadata[order_id]': order.id,
    'metadata[user_id]': userId,
    'metadata[subscription_id]': sub.id,
    'payment_intent_data[description]': description,
    'payment_intent_data[metadata][kind]': 'plan_upgrade',
    'payment_intent_data[metadata][order_id]': order.id,
    'invoice_creation[enabled]': 'true',
    'invoice_creation[invoice_data][description]': description,
    'invoice_creation[invoice_data][metadata][order_id]': order.id,
  };
  // No promotion codes / discounts here: the amount is fixed and verified to the cent on payment.
  if (email) params['payment_intent_data[receipt_email]'] = email;
  if (automaticTax) {
    params['automatic_tax[enabled]'] = 'true';
    params['customer_update[address]'] = 'auto';
  }
  const created = await stripeRequest(env, 'POST', '/checkout/sessions', params, `plan-upgrade-checkout-${order.id}`);
  if (!created.ok || !created.data?.url) {
    const msg = created.data?.error?.message || 'checkout session failed';
    console.error('[plan-upgrade] checkout session failed', order.id, msg);
    await transitionOrder(env, order.id, ['pending'], { status: 'canceled', last_error: String(msg).slice(0, 500) });
    return jsonError('Could not start the upgrade checkout. No charge was made.', 502);
  }
  const saved = await transitionOrder(env, order.id, ['pending'], { checkout_session_id: created.data.id });
  if (!saved) {
    // Couldn't record the session → don't hand out a Checkout we can't track.
    await stripeRequest(env, 'POST', `/checkout/sessions/${encodeURIComponent(created.data.id)}/expire`);
    await transitionOrder(env, order.id, ['pending'], { status: 'canceled', last_error: 'could not record checkout session' });
    return jsonError('Could not start the upgrade checkout. No charge was made.', 503);
  }
  return jsonResponse({ action: 'checkout', url: created.data.url, order: publicOrder(saved) });
}

type FulfillResult = 'applied' | 'processing' | 'failed' | 'refunded' | 'review' | 'retry' | 'ignored';

// Handle a Checkout Session for a fixed upgrade. Called from the webhook (completed /
// async_payment_succeeded / async_payment_failed / expired) AND from the return-page reconcile, so it
// must be idempotent and safe to run concurrently. 'retry' = transient failure → the webhook answers
// 500 so Stripe redelivers; the paid order stays 'paid' and is retried, never dropped.
async function fulfillUpgradeSession(env: Env, session: any, source: string): Promise<FulfillResult> {
  const orderId = session?.metadata?.order_id || session?.client_reference_id;
  const order = await getOrder(env, orderId);
  if (!order) {
    // Either the orders table is unreachable (retry) or this session isn't ours.
    const reachable = await listOrders(env, 'select=id&limit=1');
    if (reachable === null) return 'retry';
    console.error('[plan-upgrade] NEEDS REVIEW: session without a matching order', session?.id, 'order=', orderId, 'paid=', session?.payment_status);
    return 'review';
  }
  if (order.kind !== 'upgrade_pro' || (order.checkout_session_id && order.checkout_session_id !== session.id)
      || (session.metadata?.user_id && session.metadata.user_id !== order.user_id)) {
    console.error('[plan-upgrade] NEEDS REVIEW: session/order mismatch', session.id, order.id);
    return 'review';
  }
  if (['applied', 'refunded', 'reversed'].includes(order.status)) return order.status === 'applied' ? 'applied' : 'refunded';
  if (order.status === 'refund_required') return checkUpgradeRefund(env,order);
  if (order.status === 'paid') return applyPaidUpgrade(env, order);

  // order is pending / failed / canceled from here on.
  if (session.status === 'expired') {
    await transitionOrder(env, order.id, ['pending'], { status: 'canceled', last_error: 'checkout expired' });
    return 'failed';
  }
  if (session.payment_status !== 'paid') {
    if (source === 'async_payment_failed') {
      await transitionOrder(env, order.id, ['pending'], { status: 'failed', last_error: 'payment failed' });
      return 'failed';
    }
    return 'processing';   // delayed payment method: wait for async_payment_succeeded
  }

  const paymentIntent = typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id || null;
  if (!paymentIntent || session.mode !== 'payment' || session.status !== 'complete'
      || session.metadata?.order_id !== order.id || session.client_reference_id !== order.id
      || session.metadata?.user_id !== order.user_id || session.metadata?.subscription_id !== order.stripe_subscription_id
      || (order.stripe_customer_id && stripeId(session.customer) !== order.stripe_customer_id)) return 'review';
  const payment = await confirmedPayment(env,session);
  if (payment !== 'paid') return payment;
  // Only publish a paid order after validating it. Both the webhook and reconciliation
  // can observe that state and immediately apply the upgrade.
  const tax = Number(session.total_details?.amount_tax || 0);
  const discount = Number(session.total_details?.amount_discount || 0);
  const expected = Number(order.amount_cents);
  const amountOk = !!paymentIntent && session.currency === 'usd' && discount === 0 && (order.tax_mode === 'exclusive'
    ? session.amount_subtotal === expected && session.amount_total === expected + tax
    : order.tax_mode === 'inclusive' && session.amount_total === expected);
  if (!amountOk) {
    console.error('[plan-upgrade] amount mismatch', order.id, 'total=', session.amount_total, 'currency=', session.currency);
    return refundUpgrade(env, {
      ...order, checkout_session_id: session.id, payment_intent_id: paymentIntent,
      amount_total_cents: session.amount_total ?? null,
    }, 'amount mismatch', ['pending', 'failed', 'canceled']);
  }
  const paid = await transitionOrder(env, order.id, ['pending', 'failed', 'canceled'], {
    status: 'paid', paid_at: new Date().toISOString(), checkout_session_id: session.id,
    payment_intent_id: paymentIntent, amount_total_cents: session.amount_total ?? null, last_error: null,
  });
  if (!paid) {
    // Lost a race (another handler claimed it) or the write failed → re-read and continue from there.
    const again = await getOrder(env, order.id);
    if (again?.status === 'paid') return applyPaidUpgrade(env, again);
    if (again?.status === 'applied') return 'applied';
    return 'retry';
  }

  return applyPaidUpgrade(env, paid, true);
}

// Order is PAID → switch the subscription to Pro (no proration, same anchor), then open Pro in our DB.
async function applyPaidUpgrade(env: Env, order: any, justVerified = false): Promise<FulfillResult> {
  const binding = await getSubRow(env, order.user_id);
  if (!binding || !binding.stripe_customer_id || binding.stripe_subscription_id !== order.stripe_subscription_id) return 'review';
  // Reconciliation may run hours after a transient write failure. Recheck the
  // original transaction before granting benefits or requesting another refund.
  if (!justVerified) {
    if (!order.checkout_session_id || !order.payment_intent_id) return 'review';
    const result = await stripeRequest(env, 'GET', '/checkout/sessions/' + encodeURIComponent(order.checkout_session_id));
    if (!result.ok) return stripeTransient(result) ? 'retry' : 'review';
    const saved = result.data;
    if (saved?.id !== order.checkout_session_id || saved.status !== 'complete' || saved.payment_status !== 'paid' ||
        saved.metadata?.order_id !== order.id || saved.metadata?.user_id !== order.user_id ||
        stripeId(saved.customer) !== binding.stripe_customer_id || stripeId(saved.payment_intent) !== order.payment_intent_id ||
        saved.amount_total !== order.amount_total_cents || saved.currency !== order.currency) return 'review';
    const payment = await confirmedPayment(env,saved);
    if (payment !== 'paid') return payment;
  }
  const got = await stripeRequest(env, 'GET', `/subscriptions/${encodeURIComponent(order.stripe_subscription_id)}?expand[]=latest_invoice`);
  if (!got.ok) {
    if (stripeTransient(got)) return 'retry';
    return got.status === 404 ? refundUpgrade(env, order, 'subscription not found') : 'review';
  }
  const sub = got.data;
  const items = sub?.items?.data || [];
  const item = items[0];
  const period = subPeriod(sub);
  if (sub?.id !== order.stripe_subscription_id || stripeId(sub.customer) !== binding.stripe_customer_id) return 'review';
  const alreadyPro = items.length === 1 && item?.price?.id === env.STRIPE_PRO_PRICE_ID;
  if (alreadyPro && (period.start !== unixFromIso(order.period_start) || period.end !== unixFromIso(order.period_end))) return 'review';
  if (alreadyPro && sub.metadata?.plan_change_order !== order.id) {
    return refundUpgrade(env, order, 'subscription was upgraded by another change');
  }
  const onPro = alreadyPro && sub.status === 'active';
  const samePeriod = period.start === unixFromIso(order.period_start) && period.end === unixFromIso(order.period_end);
  if (samePeriod && sub.status === 'active' && (onPro || item?.price?.id === env.STRIPE_PLUS_PRICE_ID)) {
    const base = await subscriptionEvidence(env, sub);
    if (!('invoice_price' in base) || base.invoice_price !== env.STRIPE_PLUS_PRICE_ID ||
        (binding.paid_invoice_id && binding.paid_invoice_id !== base.invoice) || expiredCoverage(binding)) return 'review';
  }

  if (!onPro) {
    // Bound to the period it was bought for: after a renewal (or any other state change) the
    // top-up no longer buys what was promised → refund instead of applying it to a new period.
    if (sub.status !== 'active' || items.length !== 1 || item?.price?.id !== env.STRIPE_PLUS_PRICE_ID || !samePeriod || period.end*1000 <= Date.now()) {
      return refundUpgrade(env, order, !samePeriod ? 'billing period changed before the upgrade could be applied' : 'subscription no longer eligible');
    }
    const upd = await stripeRequest(env, 'POST', `/subscriptions/${encodeURIComponent(sub.id)}`, {
      'items[0][id]': item.id,
      'items[0][price]': env.STRIPE_PRO_PRICE_ID,
      'proration_behavior': 'none',            // the fixed top-up IS the charge for this period
      // The top-up Checkout is mode=payment and only taxes that one-time invoice. Keep
      // automatic tax enabled on the recurring subscription for its next renewal as well.
      'automatic_tax[enabled]': 'true',
      'metadata[plan_change_order]': order.id,
    }, `plan-upgrade-apply-${order.id}`);
    if (!upd.ok) {
      if (stripeTransient(upd)) return 'retry';
      console.error('[plan-upgrade] subscription update refused', order.id, upd.data?.error?.message);
      return refundUpgrade(env, order, 'subscription update refused');
    }
    const confirmed = await stripeRequest(env, 'GET', '/subscriptions/' + encodeURIComponent(sub.id));
    if (!confirmed.ok) return 'retry';
    const remote = confirmed.data;
    if (remote.id !== sub.id || stripeId(remote.customer) !== binding.stripe_customer_id ||
        remote.status !== 'active' || remote.metadata?.plan_change_order !== order.id ||
        remote.items?.data?.length !== 1 || remote.items.data[0].price?.id !== env.STRIPE_PRO_PRICE_ID
        || subPeriod(remote).start !== period.start || subPeriod(remote).end !== period.end) return 'review';
  }

  // The local price, order status, and final receipt must change in the same transaction.
  try {
    const outcome = await billingRpc<string>(env, 'billing_apply_upgrade', {
      p_order: order.id, p_customer: binding.stripe_customer_id,
      p_price: env.STRIPE_PRO_PRICE_ID, p_plus_price: env.STRIPE_PLUS_PRICE_ID,
    });
    return outcome === 'applied' ? 'applied' : 'review';
  } catch { return 'retry'; }
}

// Paid but cannot be applied → give the money back (same payment, idempotent). If the refund itself
// fails the order stays 'refund_required' for a human — it is never left looking fine.
async function refundUpgrade(env: Env, order: any, reason: string, from = ['paid']): Promise<FulfillResult> {
  const claimed = await transitionOrder(env, order.id, from, {
    status: 'refund_required', last_error: reason.slice(0, 500),
    checkout_session_id: order.checkout_session_id, payment_intent_id: order.payment_intent_id,
    amount_total_cents: order.amount_total_cents,
  });
  if (!claimed) return 'retry';
  if (!claimed.payment_intent_id) {
    console.error('[plan-upgrade] REFUND REQUIRED (no payment intent on order)', order.id, reason);
    return 'review';
  }
  const ref = await stripeRequest(env, 'POST', '/refunds', {
    'payment_intent': claimed.payment_intent_id,
    'metadata[plan_change_order]': order.id,
    'metadata[why]': reason.slice(0, 200),
  }, `plan-upgrade-refund-${order.id}`);
  if (!ref.ok) {
    console.error('[plan-upgrade] REFUND REQUIRED (refund call failed)', order.id, reason, ref.data?.error?.message);
    return 'review';
  }
  return recordUpgradeRefund(env,claimed,ref.data);
}

async function recordUpgradeRefund(env: Env,order: any,refund: any): Promise<FulfillResult> {
  if (!refund?.id || !order?.id || stripeId(refund.payment_intent) !== order.payment_intent_id
      || (refund.metadata?.plan_change_order && refund.metadata.plan_change_order !== order.id)) return 'review';
  try {
    return await billingRpc<FulfillResult>(env,'billing_save_upgrade_refund',{
      p_scope:env.STRIPE_ACCOUNT_ID || 'direct', p_live:/^(?:sk|rk)_live_/.test(env.STRIPE_SECRET_KEY),
      p_order:order.id, p_intent:order.payment_intent_id, p_refund:refund.id,
      p_status:refund.status, p_amount:refund.amount, p_currency:refund.currency,
    });
  } catch { return 'retry'; }
}

// A timeout after POST /refunds can mean Stripe accepted the request. Look up the
// original id/intent instead of ever attempting a second independent refund.
async function checkUpgradeRefund(env: Env,order: any): Promise<FulfillResult> {
  const path = order.refund_id ? '/refunds/' + encodeURIComponent(order.refund_id)
    : '/refunds?payment_intent=' + encodeURIComponent(order.payment_intent_id) + '&limit=100';
  const got = await stripeRequest(env,'GET',path);
  if (!got.ok) return stripeTransient(got) ? 'retry' : 'review';
  const refund = order.refund_id ? got.data : got.data?.data?.find((r: any) => r.metadata?.plan_change_order === order.id);
  return refund ? recordUpgradeRefund(env,order,refund) : 'review';
}

function isOwnedDowngrade(schedule: any, id: string, order: any, sub: any, env: Env): boolean {
  const [current, next] = schedule?.phases || [];
  const period = subPeriod(sub);
  return !!id && schedule?.id === id && (!order.schedule_id || order.schedule_id === id)
    && schedule.metadata?.plan_change_order === order.id && schedule.status === 'active'
    && stripeId(schedule.subscription) === sub.id && stripeId(schedule.customer) === stripeId(sub.customer)
    && schedule.end_behavior === 'release' && schedule.phases?.length === 2
    && current?.start_date === period.start && current?.end_date === period.end
    && next?.start_date === period.end && unixFromIso(order.period_end) === period.end
    && current.items?.length === 1 && next.items?.length === 1
    && (current.items[0].quantity ?? 1) === 1 && (next.items[0].quantity ?? 1) === 1
    && stripeId(current.items[0].price) === env.STRIPE_PRO_PRICE_ID
    && stripeId(next.items[0].price) === env.STRIPE_PLUS_PRICE_ID;
}

// Pro → Plus at the end of the period, via a Subscription Schedule. No refund / proration credit.
async function scheduleDowngradeToPlus(env: Env, userId: string, row: any, sub: any, item: any, period: { start: number; end: number }): Promise<Response> {
  if (row.tier !== 'pro' || item.price?.id !== env.STRIPE_PRO_PRICE_ID) {
    return jsonError('Only a standard Pro subscription can be moved to Plus here.', 409);
  }
  if (sub.discount || sub.discounts?.length || item.discounts?.length) {
    return jsonError('Contact support to schedule this change without losing your existing discount.', 409);
  }
  const order = await insertOrder(env, {
    user_id: userId, stripe_subscription_id: sub.id, kind: 'downgrade_plus', status: 'pending',
    from_tier: 'pro', to_tier: 'plus',
    period_start: isoFromUnix(period.start), period_end: isoFromUnix(period.end), effective_at: isoFromUnix(period.end),
  });
  if (!order) return jsonError('A plan change is already in progress. Please try again in a moment.', 409);
  const fail = async (msg: string, scheduleId?: string) => {
    console.error('[plan-downgrade] unconfirmed', order.id, msg);
    // Never release an unrecognized or subsequently edited schedule. A lost
    // response may mean the expected future phase has already been saved.
    const attached = await stripeRequest(env,'GET','/subscriptions/' + encodeURIComponent(sub.id));
    const currentSub = attached.data;
    let verified = attached.ok && currentSub?.id === sub.id && stripeId(currentSub.customer) === row.stripe_customer_id;
    const id = verified ? subScheduleId(currentSub) : null;
    if (id && id === scheduleId) {
      const path = '/subscription_schedules/' + encodeURIComponent(id);
      const result = await stripeRequest(env, 'GET', path);
      const actual = result.data;
      if (result.ok && isOwnedDowngrade(actual, id, order, currentSub, env)) {
        if (!await saveSchedule(env, order.id, id, false)) return unavailableBilling();
        return jsonResponse({ action: 'scheduled', state: await buildPlanState(env, userId) });
      }
      const only = actual?.phases?.[0];
      verified = false;
      if (result.ok && actual?.id === id && actual.status === 'active' && actual.phases?.length === 1 &&
          !actual.metadata?.plan_change_order && actual.end_behavior === 'release' &&
          stripeId(actual.subscription) === sub.id && stripeId(actual.customer) === row.stripe_customer_id &&
          only?.start_date === period.start && only?.end_date === period.end && only.items?.length === 1 &&
          stripeId(only.items[0].price) === env.STRIPE_PRO_PRICE_ID && (only.items[0].quantity ?? 1) === 1) {
        const rel = await stripeRequest(env,'POST',path+'/release',{ preserve_cancel_date:'true' },'close-incomplete-'+order.id);
        verified = rel.ok && rel.data?.status === 'released' && stripeId(rel.data.released_subscription) === sub.id;
      }
    } else if (id) verified = false;
    await transitionOrder(env, order.id, ['pending'], {
      status: verified ? 'canceled' : 'pending', schedule_id: scheduleId || null, last_error: msg.slice(0,500),
    });
    return jsonError(verified ? 'No downgrade is scheduled. Please try again.'
      : 'Could not verify the scheduled change. Please retry or contact support@decodebook.app.', verified ? 502 : 503);
  };

  const created = await stripeRequest(env, 'POST', '/subscription_schedules', { 'from_subscription': sub.id }, `plan-downgrade-create-${order.id}`);
  if (!created.ok) return fail(created.data?.error?.message || 'schedule create failed');
  const sched = created.data;
  const cur = sched.phases?.[0];
  const curPrice = typeof cur?.items?.[0]?.price === 'string' ? cur.items[0].price : cur?.items?.[0]?.price?.id;
  if (!sched.id || !cur || sched.phases.length !== 1 || curPrice !== env.STRIPE_PRO_PRICE_ID || Number(cur.end_date) !== period.end ||
      Number(cur.start_date) !== period.start || cur.items?.length !== 1 || (cur.items[0].quantity ?? 1) !== 1 ||
      stripeId(sched.subscription) !== sub.id || stripeId(sched.customer) !== row.stripe_customer_id) {
    return fail('unexpected schedule shape', sched.id);
  }
  const base: Record<string, string> = {
    'end_behavior': 'release',              // after one Plus period the schedule lets go; Plus keeps renewing
    'proration_behavior': 'none',
    'metadata[plan_change_order]': order.id,
    'phases[0][items][0][price]': curPrice,
    'phases[0][items][0][quantity]': '1',
    'phases[0][start_date]': String(cur.start_date),
    'phases[0][end_date]': String(cur.end_date),
    'phases[1][items][0][price]': env.STRIPE_PLUS_PRICE_ID,
    'phases[1][items][0][quantity]': '1',
    'phases[1][proration_behavior]': 'none',
  };
  // Phase length parameter differs across Stripe API versions (duration vs. the older iterations).
  let upd = await stripeRequest(env, 'POST', `/subscription_schedules/${encodeURIComponent(sched.id)}`, {
    ...base, 'phases[1][duration][interval]': 'month', 'phases[1][duration][interval_count]': '1',
  });
  if (!upd.ok && upd.status === 400 && /duration/i.test(`${upd.data?.error?.param || ''} ${upd.data?.error?.message || ''}`)) {
    upd = await stripeRequest(env, 'POST', `/subscription_schedules/${encodeURIComponent(sched.id)}`, { ...base, 'phases[1][iterations]': '1' });
  }
  if (!upd.ok || !isOwnedDowngrade(upd.data, sched.id, order, sub, env)) {
    return fail(upd.data?.error?.message || 'schedule update did not produce the expected phases', sched.id);
  }
  if (!await saveSchedule(env, order.id, sched.id, false)) return unavailableBilling();
  return jsonResponse({ action: 'scheduled', state: await buildPlanState(env, userId) });
}

// Stripe already accepted this change. Retry the idempotent local transaction without
// submitting another Stripe mutation or releasing a successfully configured schedule.
async function saveSchedule(env: Env, id: string, schedule: string | null, undo: boolean): Promise<boolean> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return await billingRpc<boolean>(env, 'billing_save_schedule', {
        p_order_id: id, p_schedule: schedule, p_undo: undo,
      });
    } catch { /* A retry observes the same order and receipt key. */ }
  }
  return false;
}

// Plus/Pro → Free: stop renewing at period end. Benefits and monthly credits stay until then.
async function scheduleCancellation(env: Env, userId: string, row: any, sub: any, period: { start: number; end: number }): Promise<Response> {
  const order = await insertOrder(env, {
    user_id: userId, stripe_subscription_id: sub.id, kind: 'cancel', status: 'pending',
    from_tier: row.tier, to_tier: 'free',
    period_start: isoFromUnix(period.start), period_end: isoFromUnix(period.end), effective_at: isoFromUnix(period.end),
  });
  if (!order) return jsonError('A plan change is already in progress. Please try again in a moment.', 409);
  const upd = await stripeRequest(env, 'POST', `/subscriptions/${encodeURIComponent(sub.id)}`, { 'cancel_at_period_end': 'true' }, `plan-cancel-${order.id}`);
  if (!upd.ok || upd.data?.cancel_at_period_end !== true || upd.data?.id !== sub.id ||
      stripeId(upd.data?.customer) !== row.stripe_customer_id) {
    // The API may have committed the request before the response was lost.
    const reread = await stripeRequest(env, 'GET', '/subscriptions/' + encodeURIComponent(sub.id));
    if (!reread.ok || reread.data?.id !== sub.id || stripeId(reread.data.customer) !== row.stripe_customer_id) {
      await transitionOrder(env, order.id, ['pending'], { last_error: 'Stop renewal could not be verified' });
      return jsonError('Renewal status is unconfirmed. Please retry or contact support@decodebook.app.', 503);
    }
    if (reread.data.cancel_at_period_end !== true) {
      await transitionOrder(env, order.id, ['pending'], { status: 'canceled', last_error: 'Renewal still active on read-back' });
      return jsonError('Renewal is still on. Please retry or contact support@decodebook.app.', 502);
    }
  }
  if (row.status === 'past_due' || row.billing_issue || expiredCoverage(row)) {
    const synced = await reconcileSubscriptionEvent(env, sub.id);
    if (synced.retry || !(await getSubRow(env,userId))?.cancel_at_period_end) return unavailableBilling();
  } else if (!await saveSchedule(env, order.id, null, false)) return unavailableBilling();
  return jsonResponse({ action: 'scheduled', state: await buildPlanState(env, userId) });
}

// Undo a scheduled period-end change (ours, or a cancellation made in the Stripe Portal).
async function handlePlanChangeUndo(request: Request, env: Env): Promise<Response> {
  const auth = await getUserIdFromAuth(request, env);
  if (auth instanceof Response) return auth;
  const { userId } = auth;
  if (!billingCapabilities(env).planChanges) return jsonError('Plan changes are not enabled yet.', 503);
  const live = await loadLiveSubscription(env, userId, true);
  if (live instanceof Response) return live;
  const { row, sub } = live;
  const open = await getOpenOrder(env, sub.id);
  if (open === undefined) return jsonError('Billing is not ready for plan changes yet.', 503);
  const scheduleId = subScheduleId(sub);

  if (scheduleId) {
    // Only release a schedule this app created; one made by hand in the Dashboard is not ours to drop.
    if (!(open?.status === 'scheduled' && open.schedule_id === scheduleId)) {
      return jsonError('This scheduled change is managed by support. Please contact support@decodebook.app.', 409);
    }
    const path = '/subscription_schedules/' + encodeURIComponent(scheduleId);
    const got = await stripeRequest(env, 'GET', path);
    if (!got.ok) return unavailableBilling();
    if (!isOwnedDowngrade(got.data,scheduleId,open,sub,env))
      return jsonError('This schedule was modified. Contact support@decodebook.app before undoing it.',409);
    const rel = await stripeRequest(env, 'POST', path + '/release', { preserve_cancel_date:'true' }, 'undo-downgrade-' + open.id);
    if (!rel.ok || rel.data?.status !== 'released' || stripeId(rel.data.released_subscription) !== sub.id) {
      const after = await stripeRequest(env,'GET','/subscriptions/' + encodeURIComponent(sub.id));
      if (!after.ok || after.data?.id !== sub.id || stripeId(after.data?.customer) !== row.stripe_customer_id ||
          subScheduleId(after.data) || subPeriod(after.data).start !== subPeriod(sub).start ||
          stripeId(after.data?.items?.data?.[0]?.price) !== env.STRIPE_PRO_PRICE_ID)
        return jsonError('Could not verify the scheduled change. Please try again.', 502);
    }
    if (!await saveSchedule(env, open.id, scheduleId, true)) return unavailableBilling();
  } else if (sub.cancel_at_period_end === true) {
    const upd = await stripeRequest(env, 'POST', `/subscriptions/${encodeURIComponent(sub.id)}`, { 'cancel_at_period_end': 'false' });
    if (!upd.ok || upd.data?.id !== sub.id || stripeId(upd.data?.customer) !== row.stripe_customer_id ||
        upd.data?.cancel_at_period_end !== false || upd.data?.cancel_at) {
      const actual = await stripeRequest(env, 'GET', '/subscriptions/' + encodeURIComponent(sub.id));
      if (!actual.ok || actual.data?.id !== sub.id || stripeId(actual.data?.customer) !== row.stripe_customer_id ||
          actual.data?.cancel_at_period_end !== false || actual.data?.cancel_at)
        return jsonError('Could not confirm renewal. Please try again.', 502);
    }
    if (!row.billing_issue && row.status !== 'past_due' && !expiredCoverage(row) && open?.kind === 'cancel' && open.status === 'scheduled') {
      if (!await saveSchedule(env, open.id, null, true)) return unavailableBilling();
    } else {
      const synced = await reconcileSubscriptionEvent(env, sub.id);
      if (synced.retry || (await getSubRow(env,userId))?.cancel_at_period_end !== false) return unavailableBilling();
    }
  } else if (open?.status === 'scheduled') {
    await transitionOrder(env, open.id, ['scheduled'], { status: 'canceled', last_error: 'no pending change on Stripe' });
  }
  return jsonResponse({ ok: true, state: await buildPlanState(env, userId) });
}

// Return-from-Checkout (and polling): bring one of the caller's orders up to date with Stripe.
// Read-mostly — it only ever finishes work that a verified payment already authorised.
async function handlePlanChangeReconcile(request: Request, env: Env): Promise<Response> {
  const auth = await getUserIdFromAuth(request, env);
  if (auth instanceof Response) return auth;
  if (!env.STRIPE_SECRET_KEY || !env.SUPABASE_SERVICE_ROLE_KEY) return jsonError('Billing not configured', 503);
  const body = await request.json().catch(() => ({})) as { orderId?: string };
  let order = await getOrder(env, body.orderId || '');
  if (!order || order.user_id !== auth.userId) return jsonError('Order not found', 404);

  if (order.kind === 'upgrade_pro') {
    if (order.status === 'pending' && order.checkout_session_id) {
      const sess = await stripeRequest(env, 'GET', `/checkout/sessions/${encodeURIComponent(order.checkout_session_id)}`);
      if (sess.ok && (sess.data.status === 'complete' || sess.data.status === 'expired')) {
        await fulfillUpgradeSession(env, sess.data, 'reconcile');
      }
    } else if (order.status === 'paid') {
      await applyPaidUpgrade(env, order);
    } else if (order.status === 'refund_required') {
      await checkUpgradeRefund(env,order);
    }
    order = await getOrder(env, order.id) || order;
  }
  return jsonResponse({ order: publicOrder(order), state: await buildPlanState(env, auth.userId) });
}

// Validate the original payment even if its refund webhook has not reached us yet.
async function confirmedPayment(env: Env, session: any): Promise<'paid' | 'review' | 'retry'> {
  const intent = stripeId(session.payment_intent);
  if (!intent) return 'review';
  const res = await stripeRequest(env, 'GET', `/payment_intents/${encodeURIComponent(intent)}?expand[]=latest_charge`);
  if (!res.ok) return stripeTransient(res) ? 'retry' : 'review';
  const payment = res.data;
  const charge = payment?.latest_charge;
  const sameAmount = payment?.amount_received === session.amount_total && payment?.currency === session.currency;
  const presented = session.presentment_details;
  const localAmount = presented && payment.amount_received === presented.presentment_amount && payment.currency === presented.presentment_currency;
  if (payment.id !== intent || payment.status !== 'succeeded' || (!sameAmount && !localAmount)
      || (session.customer && stripeId(payment.customer) !== stripeId(session.customer))
      || !charge?.id || stripeId(charge.payment_intent) !== intent || charge.paid !== true
      || charge.refunded !== false || charge.amount_refunded !== 0 || charge.disputed === true) return 'review';
  return 'paid';
}

async function fulfillPackSession(env: Env, session: any, scope: EventScope): Promise<BillingOutcome> {
  if (session.payment_status !== 'paid') return {};
  const userId = session.metadata?.user_id;
  const tier = session.metadata?.pack_tier;
  const pack = (tier === 'plus' || tier === 'pro') && CREDIT_PACKS[tier as 'plus'|'pro'].find(p => p.type === session.metadata.pack_type);
  if (!UUID_RE.test(userId) || !pack || String(pack.credits) !== session.metadata.credits ||
      session.currency !== 'usd' || session.amount_subtotal !== pack.priceCents ||
      session.amount_total !== pack.priceCents + (session.total_details?.amount_tax || 0) ||
      (session.total_details?.amount_discount || 0) !== 0) return { review: 'pack_order_mismatch' };
  const evidence = await confirmedPayment(env, session);
  if (evidence !== 'paid') return evidence === 'retry' ? { retry: 'pack_payment_read' } : { review: 'pack_payment_check' };
  const result = await billingRpc<string>(env, 'billing_fulfill_pack', {
    ...scope, p_user_id: userId, p_session_id: session.id, p_payment_intent: stripeId(session.payment_intent),
    p_pack_type: pack.type, p_credits: pack.credits, p_amount_cents: session.amount_total, p_customer:stripeId(session.customer),
  });
  if (['duplicate', 'granted', 'already_refunded'].includes(result)) return {};
  return { review: 'pack_' + result };
}

async function handleStripePortal(request: Request, env: Env): Promise<Response> {
  if (!env.STRIPE_SECRET_KEY) return jsonError('Stripe not configured', 500);
  const auth = await getUserIdFromAuth(request, env);
  if (auth instanceof Response) return auth;

  const subRes = await supabaseAdmin(env, `/subscriptions?user_id=eq.${auth.userId}&select=stripe_customer_id&limit=1`, {
    method: 'GET', headers: { 'Prefer': '' },
  });
  if (!subRes.ok) return unavailableBilling();
  const subs = await subRes.json() as any[];
  if (!subs?.length || !subs[0].stripe_customer_id) return jsonError('No subscription found', 404);

  const portalRes = await fetch('https://api.stripe.com/v1/billing_portal/sessions', {
    method: 'POST',
    headers: {
      'Authorization': `Basic ${btoa(env.STRIPE_SECRET_KEY + ':')}`, 'Stripe-Version': '2026-04-22.dahlia',
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({
      'customer': subs[0].stripe_customer_id,
      // The return only reopens the account. The signed subscription events
      // determine whether a cancellation or a payment actually succeeded.
      'return_url': new URL('/?billing=return', request.url).href,
      // Optional dedicated Portal configuration for "Billing & invoices" (payment method, billing
      // details, invoices — plan switching / quantity changes turned OFF in the Dashboard). Unset =
      // the account's default Portal configuration, as before.
      ...(env.STRIPE_BILLING_PORTAL_CONFIGURATION_ID ? { 'configuration': env.STRIPE_BILLING_PORTAL_CONFIGURATION_ID } : {}),
    }).toString(),
  });
  const portal = await portalRes.json() as any;
  if (portal.error) {
    if (isNoSuchCustomer(portal.error)) {
      return jsonError('We could not verify your billing profile. Please contact support@decodebook.app.',409);
    }
    return jsonError(portal.error.message, 400);
  }
  return jsonResponse({ url: portal.url });
}

async function handlePackCheckout(request: Request, env: Env): Promise<Response> {
  if (!env.STRIPE_SECRET_KEY) return jsonError('Stripe not configured', 500);
  const auth = await getUserIdFromAuth(request, env);
  if (auth instanceof Response) return auth;

  const { priceId } = await request.json() as { priceId: string };
  // Identify the pack (its tier + credit grant). Packs are TIER-GATED: the buyer must hold an ACTIVE
  // subscription of the SAME tier (Plus packs ⇒ Plus sub, Pro packs ⇒ Pro sub; Free can't buy any).
  const pack = resolvePack(priceId, env);
  if (!pack) return jsonError('Unknown credit pack', 400);

  let row;
  try { row = await getSubRow(env, auth.userId); } catch { return unavailableBilling(); }
  if (effectiveTier(row) === 'free' || row?.billing_issue) return jsonError('A paid subscription is required to buy credit packs', 403);
  if (row.tier !== pack.tier) {
    return jsonError(pack.tier === 'pro'
      ? 'This pack is for Pro subscribers — upgrade to Pro to buy it'
      : 'This pack is for Plus subscribers only', 403);
  }

  try {
    if ((await getCreditSnapshot(auth.userId, env)).tier !== pack.tier) return unavailableBilling();
  } catch { return unavailableBilling(); }
  const packType = pack.packType;
  const credits = pack.credits;

  const params: Record<string, string> = {
    'mode': 'payment',
    'success_url': `${new URL(request.url).origin}?pack=success`,
    'cancel_url': new URL(request.url).origin,
    'line_items[0][price]': priceId,
    'line_items[0][quantity]': '1',
    'metadata[kind]': 'credit_pack',
    'metadata[user_id]': auth.userId,
    'metadata[pack_type]': packType,
    'metadata[pack_tier]': pack.tier,
    'metadata[credits]': String(credits),
    // A credit pack is a one-time payment → Stripe makes NO invoice by default. Enable it so the
    // buyer gets a proper, downloadable invoice (business/tax friendly), not just a bare charge.
    'invoice_creation[enabled]': 'true',
    // Credit-pack prices are tax-exclusive: Stripe adds jurisdiction-specific tax to the displayed
    // pack price and includes the calculation on the invoice.
    'automatic_tax[enabled]': 'true',
    'billing_address_collection': 'required',
  };
  // A pack can only be fulfilled for a verified customer.
  if (!row.stripe_customer_id) return jsonError('Please verify your billing profile before buying a credit pack.',409);
  params.customer = row.stripe_customer_id;
  params['customer_update[address]'] = 'auto';
  // Guarantee a receipt email for the payment. In LIVE mode a PaymentIntent with receipt_email set
  // sends a receipt regardless of the dashboard "successful payments" toggle (test mode never emails).
  if (auth.email) params['payment_intent_data[receipt_email]'] = auth.email;

  // Never detach a paid subscriber or create a second checkout on an inconclusive reply.
  const result = await stripeRequest(env,'POST','/checkout/sessions',params);
  const session = result.data;
  if (!result.ok || session?.status !== 'open' || !session.url || stripeId(session.customer) !== row.stripe_customer_id) {
    return jsonError('Your pack checkout could not be confirmed. Check Billing & invoices before trying again.',503);
  }
  return jsonResponse({ url: session.url });
}

// Permanently delete the signed-in user's account and all associated data (GDPR/CCPA erasure).
async function handleDeleteAccount(request: Request, env: Env): Promise<Response> {
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) return jsonError('Not configured', 503);
  const auth = await getUserIdFromAuth(request, env);
  if (auth instanceof Response) return auth;
  const uid = auth.userId;
  const svc = { 'apikey': env.SUPABASE_SERVICE_ROLE_KEY, 'Authorization': `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}` };

  // 1) Delete rows in tables whose FK to auth.users has NO ON DELETE CASCADE — otherwise the auth
  //    admin-delete below fails on the constraint. (Cascading tables — profiles, subscriptions,
  //    generations, credit_ledger, user_books, user_notebook, user_reading_state, user_synced_files,
  //    plus sessions/events which SET NULL — are handled automatically when the auth user is deleted.)
  const nonCascade = [
    `/usage_logs?user_id=eq.${uid}`,
    `/user_settings?user_id=eq.${uid}`,
    `/bonus_credits?user_id=eq.${uid}`,
    `/credit_pack_purchases?user_id=eq.${uid}`,
    `/referral_clicks?referrer_id=eq.${uid}`,
    `/referral_signups?referrer_id=eq.${uid}`,
    `/referral_signups?referred_user_id=eq.${uid}`,
    `/referral_codes?user_id=eq.${uid}`,
  ];
  for (const path of nonCascade) {
    const r = await supabaseAdmin(env, path, { method: 'DELETE', headers: { 'Prefer': 'return=minimal' } });
    if (!r.ok) {
      const t = await r.text().catch(() => '');
      console.error('[account/delete] row delete failed', path, r.status, t);
      return jsonError('Failed to delete account data. Please contact support@decodebook.app.', 500);
    }
  }

  // 2) Best-effort: remove the user's private Storage folder ({uid}/ in the book-media bucket). Do not
  //    fail the whole deletion if storage cleanup is incomplete — log and continue. (Nested folders may
  //    need a recursive sweep; the personal data in the database is fully removed by steps 1 + 3.)
  try {
    const listRes = await fetch(`${env.SUPABASE_URL}/storage/v1/object/list/book-media`, {
      method: 'POST',
      headers: { ...svc, 'Content-Type': 'application/json' },
      body: JSON.stringify({ prefix: `${uid}/`, limit: 1000 }),
    });
    if (listRes.ok) {
      const objs = await listRes.json() as any[];
      const names = (objs || []).map(o => `${uid}/${o.name}`).filter(n => n && !n.endsWith('/'));
      if (names.length) {
        await fetch(`${env.SUPABASE_URL}/storage/v1/object/book-media`, {
          method: 'DELETE', headers: { ...svc, 'Content-Type': 'application/json' },
          body: JSON.stringify({ prefixes: names }),
        }).catch(e => console.error('[account/delete] storage remove failed', e));
      }
    }
  } catch (e) { console.error('[account/delete] storage cleanup error', e); }

  // 2b) Explicitly remove the profile avatar: it lives in its own bucket (sql/044) at the one known
  //     path {uid}/avatar, which the book-media sweep above never sees. Same best-effort contract.
  try {
    const avRes = await fetch(`${env.SUPABASE_URL}/storage/v1/object/profile-avatars`, {
      method: 'DELETE', headers: { ...svc, 'Content-Type': 'application/json' },
      body: JSON.stringify({ prefixes: [`${uid}/avatar`] }),
    });
    if (!avRes.ok) console.error('[account/delete] avatar remove failed', avRes.status, await avRes.text().catch(() => ''));
  } catch (e) { console.error('[account/delete] avatar remove error', e); }

  // 3) Delete the auth user — cascades the remaining user tables.
  const res = await fetch(`${env.SUPABASE_URL}/auth/v1/admin/users/${uid}`, { method: 'DELETE', headers: svc });
  if (!res.ok && res.status !== 404) {
    const t = await res.text().catch(() => '');
    console.error('[account/delete] auth admin delete failed', res.status, t);
    return jsonError('Failed to delete account. Please contact support@decodebook.app.', 500);
  }
  return jsonResponse({ deleted: true });
}

// Only our completed, paid, two-phase downgrade may be released. Never release
// unknown schedules, phases planned for the future, or schedules edited by support.
async function releaseAppliedSchedule(env: Env, row: any, sub: any): Promise<'done' | 'external' | 'retry'> {
  const id = subScheduleId(sub);
  if (!id) return 'done';
  const period = subPeriod(sub);
  const item = sub.items?.data?.[0];
  if (sub.status !== 'active' || item?.price?.id !== env.STRIPE_PLUS_PRICE_ID || sub.items?.data?.length !== 1
      || !row.paid_invoice_id || row.tier !== 'plus' || row.status !== 'active' || row.billing_issue
      || unixFromIso(row.paid_through) !== period.end || unixFromIso(row.current_period_start) !== period.start) return 'external';
  const orders = await listOrders(env, 'stripe_subscription_id=eq.' + encodeURIComponent(sub.id)
    + '&schedule_id=eq.' + encodeURIComponent(id) + '&kind=eq.downgrade_plus&status=eq.applied&select=*');
  if (!orders) return 'retry';
  const order = orders[0];
  if (orders.length !== 1 || order.user_id !== row.user_id || (order.period_end && unixFromIso(order.period_end) !== period.start)) return 'external';
  const path = '/subscription_schedules/' + encodeURIComponent(id);
  const result = await stripeRequest(env, 'GET', path);
  if (!result.ok) return stripeTransient(result) ? 'retry' : 'external';
  const schedule = result.data;
  const phases = schedule?.phases || [];
  const last = phases[phases.length - 1];
  if (schedule?.id !== id || schedule.metadata?.plan_change_order !== order.id || schedule.end_behavior !== 'release'
    || stripeId(schedule.customer) !== row.stripe_customer_id || stripeId(schedule.subscription) !== sub.id
    || schedule.status !== 'active' || phases.length > 2 || schedule.current_phase?.start_date !== period.start
    || schedule.current_phase?.end_date !== period.end || last?.start_date !== period.start || last?.end_date !== period.end
    || last?.items?.length !== 1 || (last.items[0].quantity ?? 1) !== 1 || stripeId(last.items[0].price) !== env.STRIPE_PLUS_PRICE_ID)
    return 'external';
  const release = await stripeRequest(env, 'POST', path + '/release', { preserve_cancel_date: 'true' }, 'release-applied-' + order.id);
  if (!release.ok || release.data?.status !== 'released' || stripeId(release.data.released_subscription) !== sub.id) {
    await transitionOrder(env, order.id, ['applied'], { release_status: 'retry', last_error: 'Schedule release unverified' });
    return 'retry';
  }
  const readback = await stripeRequest(env, 'GET', '/subscriptions/' + encodeURIComponent(sub.id));
  const after = readback.data;
  if (!readback.ok || after?.id !== sub.id || stripeId(after.customer) !== row.stripe_customer_id || subScheduleId(after)
    || after.items?.data?.[0]?.price?.id !== item.price.id || subPeriod(after).start !== period.start
    || subPeriod(after).end !== period.end || after.cancel_at_period_end !== sub.cancel_at_period_end
    || (after.cancel_at || null) !== (sub.cancel_at || null) || after.automatic_tax?.enabled !== sub.automatic_tax?.enabled)
    return 'retry';
  const saved = await transitionOrder(env, order.id, ['applied'], { release_status: 'released', released_at: new Date().toISOString(), last_error: null });
  return saved ? 'done' : 'retry';
}

async function reconcileSubscriptionEvent(env: Env, id: string, deletion = false, snapshot?: any): Promise<BillingOutcome> {
  if (!id) return { review: 'unknown_subscription' };
  for (let attempt = 0; attempt < 3; attempt++) {
    const before = await supabaseAdmin(env, `/subscriptions?stripe_subscription_id=eq.${encodeURIComponent(id)}&select=${SUB_ROW_COLS}`, {
      method: 'GET', headers: { Prefer: '' },
    });
    if (!before.ok) return { retry: 'subscription_read' };
    const rows = await before.json() as any[];
    if (!Array.isArray(rows)) return { retry: 'invalid_subscription' };
    if (!rows.length) return {}; // Only verified Checkout can bind a new subscription.
    if (rows.length !== 1) return { review: 'ambiguous_subscription' };
    const row = rows[0];
    let sub = snapshot;
    if (!deletion) {
      const latest = await stripeRequest(env, 'GET', `/subscriptions/${encodeURIComponent(id)}?expand[]=latest_invoice`);
      if (!latest.ok || latest.data?.id !== id || !latest.data.status) return { retry: 'stripe_subscription_read' };
      sub = latest.data;
    }
    if (deletion && sub?.status !== 'canceled') return { review: 'unexpected_deletion' };
    const customer = stripeId(sub.customer);
    if (!customer || row.stripe_customer_id !== customer) return { review: 'subscription_customer_mismatch' };
    const data = await subscriptionEvidence(env, sub);
    const applied = await billingRpc<string>(env, 'billing_sync_subscription', {
      p_user: row.user_id, p_subscription: id, p_customer: customer, p_version: row.billing_version, p_data: data,
    });
    if (applied === 'refresh') continue;
    if (applied === 'awaiting_upgrade') {
      const order = await getOrder(env, data.upgrade_id);
      if (!order || order.user_id !== row.user_id || order.stripe_subscription_id !== id) return { retry:'upgrade_read' };
      if (order.status === 'applied') continue;
      if (order.status !== 'paid') return { review:'upgrade_state' };
      const outcome = await applyPaidUpgrade(env,order);
      if (outcome === 'applied') continue;
      return outcome === 'retry' ? { retry:'upgrade_payment' } : { review:'upgrade_payment' };
    }
    if (applied === 'awaiting_reversal') return { retry:'awaiting_reversal' };
    if (applied === 'stale' || applied === 'ended' || applied === 'awaiting_payment') return {};
    if (applied !== 'applied') return { review: applied };
    if (data.tier === 'plus' && subScheduleId(sub)) {
      const updated = await getSubRow(env, row.user_id);
      if (!updated || updated.stripe_subscription_id !== id) return { review: 'subscription_replaced' };
      const release = await releaseAppliedSchedule(env, updated, sub);
      if (release === 'retry') return { retry: 'schedule_release' };
      if (release === 'external') return { review: 'schedule_owner' };
      continue; // Project the remote read-back after release.
    }
    return {};
  }
  return { retry: 'concurrent_subscription_update' };
}

async function handleStripeWebhook(request: Request, env: Env): Promise<Response> {
  if (!env.STRIPE_SECRET_KEY || !env.STRIPE_WEBHOOK_SECRET) return jsonError('Stripe not configured', 500);
  const signature = request.headers.get('stripe-signature');
  if (!signature) return jsonError('Missing signature', 400);

  const body = await request.text();
  const valid = await verifyStripeSignature(body, signature, env.STRIPE_WEBHOOK_SECRET);
  if (!valid) return jsonError('Invalid signature', 400);

  let event;
  try { event = JSON.parse(body); } catch { return jsonError('Invalid event', 400); }
  return receiveBillingEvent(env, event);
}

// PostgREST RPCs in billing paths must return a verified result. A missing body,
// a busy lease or a failed write never counts as successful fulfillment.
async function billingRpc<T>(env: Env, name: string, args: Record<string, unknown>, signal?:AbortSignal): Promise<T> {
  if (!env.SUPABASE_SERVICE_ROLE_KEY) throw new Error('Missing billing configuration');
  const res = await supabaseAdmin(env, '/rpc/' + name, {
    method: 'POST', headers: { Prefer: 'return=representation' }, body: JSON.stringify(args), signal,
  });
  if (!res.ok) throw new Error(name + ' failed: ' + res.status);
  const result = await res.json() as T;
  if (result == null) throw new Error(name + ' missing result');
  return result;
}

type BillingOutcome = { review?: string; retry?: string; unchanged?: boolean };

function refundExtent(charge: any): 'full' | 'partial' | 'unknown' {
  if (!Number.isSafeInteger(charge?.amount) || charge.amount <= 0 || !Number.isSafeInteger(charge.amount_refunded)) return 'unknown';
  if (charge.refunded === true && charge.amount_refunded === charge.amount) return 'full';
  if (charge.amount_refunded > 0 && charge.amount_refunded < charge.amount) return 'partial';
  return 'unknown';
}

async function receiveBillingEvent(env: Env, event: any): Promise<Response> {
  const obj = event?.data?.object;
  if (!event?.id || !event.type || !obj?.id || typeof event.livemode !== 'boolean') return jsonError('Invalid event', 400);
  const mode = /^(?:sk|rk)_(live|test)_/.exec(env.STRIPE_SECRET_KEY)?.[1];
  if (mode && event.livemode !== (mode === 'live')) return jsonError('Event mode mismatch', 400);
  // The application uses one direct Stripe account per Supabase project. Never handle a
  // connected account event with platform credentials.
  if (event.account && event.account !== env.STRIPE_ACCOUNT_ID) return jsonError('Unexpected Stripe account', 400);
  const scope = { p_scope: env.STRIPE_ACCOUNT_ID || 'direct', p_live: event.livemode };
  const key = { ...scope, p_event: event.id };
  const claim = {
    ...key, p_type: event.type, p_object: obj.id, p_intent: stripeId(obj.payment_intent),
    p_reversal: event.type === 'charge.refunded' ? refundExtent(obj)
      : event.type.startsWith('charge.dispute.') ? 'dispute' : null,
  };
  let token = '';
  try {
    for (const wait of [0, 60, 160, 320]) {
      if (wait) await new Promise(resolve => setTimeout(resolve, wait));
      token = await billingRpc<string>(env, 'billing_claim_event', claim);
      if (token === 'done') return jsonResponse({ received: true });
      if (token !== 'busy') break;
    }
    if (!UUID_RE.test(token)) return jsonError('Billing event in progress', 503);
    const result = await processBillingEvent(env, event, scope);
    const recorded = await billingRpc<boolean>(env, 'billing_finish_event', {
      ...key, p_token: token, p_state: result.retry ? 'retry' : result.review ? 'review' : 'processed',
      p_code: result.retry || result.review || 'ok',
    });
    if (!recorded || result.retry) return jsonError('Billing event pending', 500);
    return jsonResponse({ received: true });
  } catch (error) {
    console.error('[billing] retry', event.id, error instanceof Error ? error.message.slice(0, 100) : 'unavailable');
    if (UUID_RE.test(token)) {
      await billingRpc(env, 'billing_finish_event', { ...key, p_token: token, p_state: 'retry', p_code: 'dependency_error' }).catch(() => {});
    }
    return jsonError('Billing event pending', 500);
  }
}

async function processBillingEvent(env: Env, event: any, scope: EventScope): Promise<BillingOutcome> {
  switch (event.type) {
    case 'checkout.session.completed':
    case 'checkout.session.async_payment_succeeded': {
      const session = event.data.object;
      // Fixed Plus → Pro top-up: verify the payment, then switch the subscription (see fulfillUpgradeSession).
      if (session.mode === 'payment' && session.metadata?.kind === 'plan_upgrade') {
        const r = await fulfillUpgradeSession(env, session, event.type === 'checkout.session.completed' ? 'completed' : 'async_payment_succeeded');
        if (r === 'retry') return { retry: 'upgrade_fulfillment' };
        if (r === 'review') return { review: 'upgrade_payment' };
        break;
      }

      if (session.mode === 'payment' && session.metadata?.pack_type) {
        return fulfillPackSession(env, session, scope);
      }
      if (session.mode === 'subscription') return activateCheckout(env,session);
      break;
    }

    case 'checkout.session.async_payment_failed':
    case 'checkout.session.expired': {
      // Nothing was granted for an unpaid session; just close the upgrade order so the user can retry.
      const session = event.data.object;
      if (session.mode === 'subscription' && session.metadata?.checkout_attempt) {
        if (session.payment_status === 'paid') return activateCheckout(env,session);
        const ok = await saveCheckout(env,session.metadata.user_id,session.metadata.checkout_attempt,session.id,
          event.type === 'checkout.session.expired' ? 'expired' : 'failed');
        if (!ok) return { retry: 'checkout_close' };
        break;
      }
      if (session.mode === 'payment' && session.metadata?.kind === 'plan_upgrade') {
        const src = event.type === 'checkout.session.expired' ? 'expired' : 'async_payment_failed';
        if (await fulfillUpgradeSession(env, session, src) === 'retry') return { retry: 'order_update_pending' };
      }
      break;
    }

    case 'customer.subscription.updated':
    case 'customer.subscription.deleted':
      return reconcileSubscriptionEvent(env, event.data.object.id, event.type === 'customer.subscription.deleted', event.data.object);

    case 'invoice.paid':
    case 'invoice.payment_failed':
    case 'invoice.payment_succeeded': {
      const subscription = invoiceSubscriptionId(event.data.object);
      return subscription ? reconcileSubscriptionEvent(env, subscription) : {};
    }

    case 'refund.created':
    case 'refund.updated':
    case 'refund.failed':
    case 'charge.refund.updated':
      return handleRefundChange(env, scope, event.data.object);
    case 'charge.refunded':
      return handleRefund(env, scope, event.data.object);
    case 'charge.dispute.created':
    case 'charge.dispute.updated':
    case 'charge.dispute.closed':
      return handleDispute(env, scope, event.data.object);
  }
  return {};
}

// Financial evidence and entitlement outcomes are separate. A refund or a new
// dispute never sends a cancellation request for the current subscription.
interface ReversalState {
  source: 'unknown' | 'subscription' | 'credit_pack' | 'plan_upgrade';
  entitlement: string;
  closed: boolean;
  conflict?: boolean;
  stale?: boolean;
}
async function trackReversal(env: Env, scope: EventScope, kind: 'refund' | 'dispute', reference: string,
  proof: ReversalProof): Promise<ReversalState> {
  const record = await billingRpc<ReversalState>(env, 'billing_track_reversal', {
    ...scope, p_kind: kind, p_reference: reference, p_info: proof,
  });
  if (!record.conflict && !record.source) throw new Error('Invalid reversal response');
  return record;
}

async function handleRefundChange(env: Env, scope: EventScope, snapshot: any): Promise<BillingOutcome> {
  const orderId = snapshot.metadata?.plan_change_order;
  if (orderId && UUID_RE.test(orderId)) {
    const order = await getOrder(env, orderId);
    if (order?.kind === 'upgrade_pro' && order.payment_intent_id === stripeId(snapshot.payment_intent)
        && ['refund_required','refunded'].includes(order.status) && (!order.refund_id || order.refund_id === snapshot.id)) {
      const result = await checkUpgradeRefund(env, order);
      return result === 'retry' ? { retry:'refund_read' } : result === 'review' ? { review:'refund_check' } : {};
    }
  }
  const chargeId = stripeId(snapshot.charge);
  const intent = stripeId(snapshot.payment_intent);
  if (chargeId) {
    const lookup = await stripeRequest(env, 'GET', '/charges/' + encodeURIComponent(chargeId));
    if (lookup.ok && lookup.data?.id === chargeId && (!intent || stripeId(lookup.data.payment_intent) === intent)) {
      return handleRefund(env, scope, lookup.data);
    }
    if (stripeTransient(lookup)) return { retry:'refund_charge_lookup' };
  }
  await trackReversal(env, scope, 'refund', intent || snapshot.id, {
    charge:chargeId, intent, customer:null, refund_ids:[snapshot.id], funds:'unknown', code:'refund_charge_missing',
  });
  return { review:'refund_charge_missing' };
}

async function handleDispute(env: Env, scope: EventScope, snapshot: any): Promise<BillingOutcome> {
  const res = await stripeRequest(env, 'GET', '/disputes/' + encodeURIComponent(snapshot.id));
  const dispute = res.ok && res.data?.id === snapshot.id ? res.data : null;
  const chargeId = stripeId(dispute?.charge) || stripeId(snapshot.charge);
  const chargeResult = chargeId ? await stripeRequest(env, 'GET', '/charges/' + encodeURIComponent(chargeId)) : null;
  const charge = chargeResult?.ok && chargeResult.data?.id === chargeId ? chargeResult.data : null;
  const valid = dispute && charge && (!dispute.payment_intent || stripeId(dispute.payment_intent) === stripeId(charge.payment_intent))
    && (!dispute.currency || dispute.currency === charge.currency) && Number.isSafeInteger(dispute.amount) && dispute.amount > 0
    && dispute.amount <= charge.amount;
  const funds = valid ? dispute.status : 'unknown';
  const proof: ReversalProof = {
    ...chargeProof(charge), intent:stripeId(charge?.payment_intent) || stripeId(snapshot.payment_intent), charge:chargeId,
    funds, disputed:valid ? dispute.amount : undefined, code:'dispute_' + funds,
    retry:stripeTransient(res) || !!(chargeResult && stripeTransient(chargeResult)),
  };
  let state = await trackReversal(env, scope, 'dispute', snapshot.id, proof);
  if (state.conflict) return { review:'dispute_mismatch' };
  if (proof.retry) return { retry:'dispute_lookup' };
  if (state.source === 'unknown' && !state.closed && valid) {
    const source = await resolveReversalSource(env, proof);
    state = await trackReversal(env, scope, 'dispute', snapshot.id, source);
    if (source.retry) return { retry:source.code };
  }
  return state.closed ? {} : { review:proof.code };
}

async function handleRefund(env: Env, scope: EventScope, charge: any): Promise<BillingOutcome> {
  let proof = await refundProof(env, charge);
  const intent = proof.intent;
  const original = intent || charge.id;
  let state = await trackReversal(env, scope, 'refund', original, proof);
  if (state.conflict) return { review:'ambiguous_payment' };
  if (state.closed) return {};
  if (proof.retry) return { retry:proof.code };
  if (!intent || state.stale) return { review:'refund_original_payment' };
  if (state.source === 'unknown') {
    proof = await resolveReversalSource(env, proof);
    state = await trackReversal(env, scope, 'refund', original, proof);
    if (state.conflict) return { review:'refund_identity_mismatch' };
    if (state.closed) return {};
    if (proof.retry) return { retry:proof.code };
  }
  if (charge.disputed || proof.funds !== 'succeeded' || refundExtent(charge) !== 'full'
      || state.source === 'unknown' || state.source === 'subscription') {
    return { review:proof.code };
  }
  if (state.source === 'credit_pack') {
    const result = await billingRpc<string>(env, 'billing_reverse_pack', {
      ...scope, p_intent:intent, p_amount:charge.amount, p_customer:stripeId(charge.customer),
    });
    return ['duplicate','debited','blocked'].includes(result) ? {} : { review:'pack_' + result };
  }
  const orders = await listOrders(env, 'payment_intent_id=eq.' + encodeURIComponent(intent) + '&select=*');
  if (!orders) return { retry:'refund_lookup' };
  if (orders.length !== 1) return { review:'ambiguous_payment' };
  const order = orders[0];
  if (order.status === 'paid') {
    // A manual refund can settle after the payment was saved but before the
    // Pro write succeeded. Confirm both sides still show Plus before closing it.
    const row = await getSubRow(env, order.user_id);
    if (proof.refund_ids?.length !== 1 || proof.settled !== order.amount_total_cents || proof.currency !== order.currency ||
        !row || row.tier !== 'plus' || row.stripe_subscription_id !== order.stripe_subscription_id ||
        row.stripe_customer_id !== proof.customer) return { review:'refund_before_upgrade' };
    const actual = await stripeRequest(env,'GET','/subscriptions/' + encodeURIComponent(order.stripe_subscription_id));
    if (!actual.ok) return stripeTransient(actual) ? { retry:'upgrade_read' } : { review:'upgrade_read' };
    const remote = actual.data;
    if (remote?.id !== order.stripe_subscription_id || stripeId(remote.customer) !== proof.customer ||
        remote.items?.data?.length !== 1 || remote.items.data[0].price?.id !== env.STRIPE_PLUS_PRICE_ID ||
        remote.metadata?.plan_change_order === order.id) return { review:'refund_before_upgrade' };
    if (!await transitionOrder(env,order.id,['paid'],{ status:'refund_required', last_error:'Payment returned before upgrade' }))
      return { retry:'refund_order_changed' };
    order.status='refund_required';
  }
  if (order.status === 'refund_required') {
    if (proof.refund_ids?.length !== 1) return { review:'multiple_refunds' };
    const result = await recordUpgradeRefund(env, order, {
      id:proof.refund_ids[0], payment_intent:intent, status:'succeeded', amount:proof.settled, currency:proof.currency,
    });
    return result === 'refunded' ? {} : result === 'retry' ? { retry:'refund_write' } : { review:'refund_check' };
  }
  const outcome = await handleUpgradeRefund(env, order, charge);
  const status = outcome.retry ? 'retry' : outcome.review ? 'review' :
    order.status === 'refunded' || outcome.unchanged ? 'unchanged' : 'restored';
  if (!await billingRpc<boolean>(env,'billing_reversal_outcome',{
    ...scope,p_intent:intent,p_state:status,p_code:outcome.retry || outcome.review || 'upgrade_' + status,
  })) return { retry:'upgrade_refund_write' };
  return outcome;
}

async function handleUpgradeRefund(env: Env, order: any, charge: any): Promise<BillingOutcome> {
  if (order.kind !== 'upgrade_pro' || order.amount_total_cents !== charge.amount || order.currency !== charge.currency)
    return { review: 'upgrade_refund_mismatch' };
  if (['reversed','refunded'].includes(order.status)) return { unchanged: order.status === 'refunded' || !!order.last_error?.includes('period already renewed') };
  const row = await getSubRow(env, order.user_id);
  if (!row || row.stripe_subscription_id !== order.stripe_subscription_id || !row.stripe_customer_id
    || row.stripe_customer_id !== stripeId(charge.customer)) return { review: 'upgrade_binding' };
  const got = await stripeRequest(env, 'GET', `/subscriptions/${encodeURIComponent(order.stripe_subscription_id)}`);
  if (!got.ok) return stripeTransient(got) ? { retry: 'upgrade_read' } : { review: 'upgrade_read' };
  const sub = got.data;
  const item = sub?.items?.data?.[0];
  if (sub.id !== order.stripe_subscription_id || stripeId(sub.customer) !== row.stripe_customer_id ||
      sub.items?.data?.length !== 1 || sub.status !== 'active') return { review: 'upgrade_identity' };
  if (order.status !== 'applied') return { review: 'upgrade_refund_timing' };
  const period = subPeriod(sub);
  const proof = await subscriptionEvidence(env, sub);
  if (!('invoice_price' in proof) || !proof.invoice) return { review: 'upgrade_base_invoice' };
  if (period.start > unixFromIso(order.period_start) && period.start === unixFromIso(row.current_period_start)
      && row.status === 'active' && row.tier === 'pro' && item?.price?.id === env.STRIPE_PRO_PRICE_ID
      && proof.invoice_price === env.STRIPE_PRO_PRICE_ID && row.paid_invoice_id === proof.invoice) {
    // No effect on the next independently paid cycle.
    return await transitionOrder(env, order.id, ['applied'], { status: 'reversed', last_error: 'period already renewed — plan not changed' })
      ? { unchanged:true } : { retry: 'upgrade_reversal_write' };
  }
  if (proof.invoice_price !== env.STRIPE_PLUS_PRICE_ID ||
      !order.period_end || period.start !== unixFromIso(order.period_start) || period.end !== unixFromIso(order.period_end)
      || sub.metadata?.plan_change_order !== order.id || subScheduleId(sub)
      || row.status !== 'active' || unixFromIso(row.current_period_start) !== period.start) return { review: 'upgrade_period' };
  if (item.price?.id === env.STRIPE_PRO_PRICE_ID) {
    const changed = await stripeRequest(env, 'POST', `/subscriptions/${encodeURIComponent(sub.id)}`, {
      'items[0][id]': item.id, 'items[0][price]': env.STRIPE_PLUS_PRICE_ID, 'proration_behavior': 'none',
    }, `plan-upgrade-reverse-${order.id}`);
    if (!changed.ok) {
      if (stripeTransient(changed)) return { retry: 'upgrade_price_write' };
      await transitionOrder(env, order.id, ['applied'], { last_error: 'Refund settled. Plus restoration requires review.' });
      return { review: 'upgrade_price_refused' };
    }
  } else if (item.price?.id !== env.STRIPE_PLUS_PRICE_ID) return { review: 'upgrade_unexpected_price' };
  const checked = await stripeRequest(env, 'GET', `/subscriptions/${encodeURIComponent(sub.id)}`);
  if (!checked.ok) return { retry: 'upgrade_recheck' };
  const actual = checked.data;
  if (actual.id !== sub.id || actual.status !== 'active' || stripeId(actual.customer) !== row.stripe_customer_id
    || subPeriod(actual).start !== period.start || subPeriod(actual).end !== period.end
    || subScheduleId(actual) || !!actual.cancel_at_period_end !== !!sub.cancel_at_period_end
    || !!actual.automatic_tax?.enabled !== !!sub.automatic_tax?.enabled || actual.items?.data?.length !== 1 || actual.items.data[0].price?.id !== env.STRIPE_PLUS_PRICE_ID)
    return { review: 'upgrade_price_not_restored' };
  return await billingRpc<boolean>(env, 'billing_restore_plus', {
    p_order: order.id, p_customer: row.stripe_customer_id, p_price: env.STRIPE_PLUS_PRICE_ID, p_intent: order.payment_intent_id,
  }) ? {} : { review: 'upgrade_binding_changed' };
}

async function verifyStripeSignature(payload: string, header: string, secret: string): Promise<boolean> {
  const parts = header.split(',');
  const tPart = parts.find(p => p.startsWith('t='));
  const vPart = parts.find(p => p.startsWith('v1='));
  if (!tPart || !vPart) return false;

  const timestamp = tPart.split('=')[1];
  const sig = vPart.split('=')[1];
  if (Math.abs(Math.floor(Date.now() / 1000) - parseInt(timestamp)) > 300) return false;

  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = await crypto.subtle.sign('HMAC', key, enc.encode(`${timestamp}.${payload}`));
  const expected = Array.from(new Uint8Array(mac)).map(b => b.toString(16).padStart(2, '0')).join('');
  return timingSafeEqualHex(expected, sig);
}

// --- Seedance handlers ---

async function handleFalImage(request: Request, env: Env, userId?: string, ctx?: { waitUntil: (p: Promise<any>) => void }): Promise<Response> {
  if (!env.FAL_API_KEY) return jsonError('Image generation unavailable.', 500);

  const body = await request.json() as any;
  const endpoint = body.model || 'fal-ai/nano-banana-2';

  const proof=userId && ctx ? costObserver(env,userId,ctx)?.({source:'fal',action:'generateImage',model:endpoint,
    reference:usageMetaFromHeaders(request).usageId,requestedSize:body.resolution || '2K'}) : undefined;
  let res:Response, data:any;
  try {
    res = await fetch(`https://fal.run/${endpoint}`, {
      method: 'POST',
      headers: {
        'Authorization': `Key ${env.FAL_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        prompt: body.prompt,
        num_images: 1,
        aspect_ratio: body.aspect_ratio || '1:1',
        output_format: 'png',
        resolution: body.resolution || '2K',
        safety_tolerance: '4',
      }),
    });

    data = await res.json();
  } catch {
    proof?.({outcome:'unknown'});
    return jsonError('Image generation unavailable.',502);
  }
  const imageUrl = data?.images?.[0]?.url;
  const malformed = guardDelivery(env) && !!imageUrl &&
    (typeof imageUrl !== 'string' || !safeFetchUrl(imageUrl));
  proof?.({outcome:!res.ok ? 'failed' : malformed ? 'invalid' : outputState(data,'fal'),data});
  if (!res.ok) return jsonError('Image generation failed.',res.status);
  if (!imageUrl || malformed) return jsonError('No image generated',guardDelivery(env)?422:500);

  meterMediaFromHeaders(env, userId, request, ctx, 'generateImage'); // idempotent dual-write (flat per image)
  return jsonResponse({ imageUrl });
}

async function handleSeedanceGenerate(request: Request, env: Env, observe?:CostObserver): Promise<Response> {
  if (!env.BYTEPLUS_API_KEY) return jsonError('Video generation unavailable.', 500);

  const body = await request.json() as any;
  const model=body.model || CORE_VIDEO_MODEL;
  const isCore=videoTier(model)==='core';
  const resolution=isCore ? CORE_VIDEO_SIZE : (body.resolution || '1080p');
  const duration=isCore ? CORE_VIDEO_SECONDS : (body.duration || CORE_VIDEO_SECONDS);
  const proof=observe?.({source:'video_start',action:videoActionForModel(model),model,
    reference:usageMetaFromHeaders(request).usageId,requestedSeconds:duration,requestedSize:resolution});
  let res:Response, data:any;
  try {
    res = await fetch(`${BYTEPLUS_BASE}/contents/generations/tasks`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${env.BYTEPLUS_API_KEY}`,
      },
      body: JSON.stringify({
        model,
        content: [{ type: 'text', text: isCore ? coreRenderPrompt(body.prompt) : body.prompt }],
        resolution,
        ratio: isCore ? '16:9' : (body.ratio || '16:9'),
        duration,
        generate_audio: isCore ? true : (body.generate_audio || false),
        watermark: false,
      }),
    });

    data = await res.json();
  } catch {
    proof?.({outcome:'unknown'});
    return jsonError('Video generation unavailable.',502);
  }
  proof?.({outcome:!res.ok?'failed':data?.id?'accepted':'invalid',task:data?.id,data});
  if (!res.ok || !data?.id) return jsonError('Video generation failed.', res.ok ? 502:res.status);
  // Stash the REAL model keyed by taskId so the poll-success charge prices it (not a spoofable header).
  await stashVideoModel(env, data.id, model);
  return jsonResponse({ taskId: data.id });
}

async function handleSeedancePoll(request: Request, env: Env, userId?: string, ctx?: { waitUntil: (p: Promise<any>) => void }): Promise<Response> {
  if (!env.BYTEPLUS_API_KEY) return jsonError('Video generation unavailable.', 500);

  const { taskId } = await request.json() as { taskId: string };
  // taskId is interpolated into a URL that carries the BytePlus key — validate its charset and
  // encode it so it can't inject path segments / alter where the keyed request goes.
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(taskId || '')) return jsonError('Invalid task id', 400);
  const observe=userId && ctx ? costObserver(env,userId,ctx) : undefined;
  const pollStarted=Date.now();
  observe?.poll?.('videoSeedance',pollStarted,taskId,'start');
  let res:Response,data:any;
  try {
    res = await fetch(`${BYTEPLUS_BASE}/contents/generations/tasks/${encodeURIComponent(taskId)}`, {
      headers: { 'Authorization': `Bearer ${env.BYTEPLUS_API_KEY}` },
    });
    data = await res.json();
  } catch (error) {
    observe?.poll?.('videoSeedance',pollStarted,taskId,'unknown');
    throw error;
  }
  if (!res.ok) {
    observe?.poll?.('videoSeedance',pollStarted,taskId,'failed');
    return jsonError('Video status unavailable.', res.status);
  }
  const url = data.content?.video_url;
  const videoUrl = guardDelivery(env) && (typeof url !== 'string' || !safeFetchUrl(url)) ? null : url;
  // Meter at GENERATION COMPLETION (the poll that reports success), not on download — matches our
  // provider cost and doesn't depend on the user fetching the file. Idempotent on usage_id.
  if (['succeeded','failed','cancelled','expired'].includes(data.status) && userId && ctx) {
    const m = usageMetaFromHeaders(request);
    const usageId=m.usageId || crypto.randomUUID();
    ctx.waitUntil((async()=>{
      const model=await resolveVideoModel(env,taskId,m.action);
      const action=videoActionForModel(model);
      observe?.({source:'video_end',action,model,reference:usageId,pollStarted})({
        outcome:data.status!=='succeeded'?'failed':videoUrl?'output':'empty',
        task:taskId,data,
      });
      if (data.status==='succeeded' && (!guardDelivery(env) || videoUrl)) await recordUsage(env,userId,{
        action,model,book:m.book,session:m.session,usageId,seconds:LEGACY_VIDEO_COST_SECONDS,
      });
    })());
  } else observe?.poll?.('videoSeedance',pollStarted,taskId,'accepted');
  return jsonResponse({
    status: data.status,
    videoUrl: videoUrl || null,
    tokensUsed: data.usage?.total_tokens || 0,
  });
}

async function handleSeedanceDownload(request: Request, env: Env, userId?: string, ctx?: { waitUntil: (p: Promise<any>) => void }): Promise<Response> {
  const { url } = await request.json() as { url: string };
  // No secret is attached here, but the URL is user-supplied — require https and block internal
  // hosts so the worker can't be used to probe/relay non-public targets.
  const safe = safeFetchUrl(url);
  if (!safe) return jsonError('Invalid download URL', 400);
  const response = await fetch(safe.toString());
  return new Response(response.body, {
    status: response.status,
    headers: {
      'Content-Type': response.headers.get('Content-Type') || 'video/mp4',
      'Access-Control-Allow-Origin': '*',
    },
  });
}

// Client-visible error text must never name an upstream vendor/model (mirrors
// utils/scrubVendor.ts). Covers raw upstream messages passed into jsonError.
const VENDOR_RE = /gemini[a-z0-9.\-]*|googleapis|google ai|veo[-\s]?[0-9.]*|seedance[a-z0-9.\-]*|dreamina[a-z0-9.\-]*|byteplus|doubao[a-z0-9.\-]*|deepseek[a-z0-9.\-]*|openai|gpt-[a-z0-9.\-]+|anthropic|claude[a-z0-9.\-]*|fal\.ai|generativelanguage|vertex ai/gi;
function jsonError(message: string, status: number): Response {
  return new Response(JSON.stringify({ error: String(message).replace(VENDOR_RE, 'AI engine') }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function jsonResponse(data: any): Response {
  return new Response(JSON.stringify(data), {
    headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
  });
}
