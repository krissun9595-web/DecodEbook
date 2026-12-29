import { useCallback, useEffect, useRef, useState, type ReactNode, type Ref } from 'react';
import { AlertTriangle, Check, Clock3, ExternalLink, Loader2 } from 'lucide-react';
import { Pro } from './ui/glyphs';
import type { PlanMessage } from '../services/notifications';
import {
  UserTier, BillingPlanState, PlanOrder, PlanTarget,
  createCheckoutSession, createPackCheckout, fetchPlanState, requestPlanChange, undoPlanChange, reconcilePlanOrder, openCustomerPortal,
} from '../services/stripe';
import {
  CREDIT_PACKS, PLAN_CATALOG, PLAN_ORDER, UPGRADE_PLUS_TO_PRO_CENTS,
  type CreditPack, type PlanId, formatUsd, planRank,
} from '../services/planCatalog';

// Set by App.tsx when the browser comes back from the Stripe-hosted upgrade Checkout
// (?plan=return|cancelled&order=<id>); consumed once by the account section.
const PLAN_RETURN_KEY = 'plan_return';

interface Props {
  tierInfo: UserTier | null;
  balanceUnavailable: boolean;
  plusPriceId: string;
  proPriceId: string;
  // The plan (or something about it) changed — the owner refetches tier/credits.
  onChanged: () => void;
  onMessage: (message: PlanMessage | null) => void;
  planSectionRef: Ref<HTMLElement>;
  packSectionRef: Ref<HTMLElement>;
  // Keep one subscription snapshot for the profile, plan controls and balance.
  children: (parts: { billingLink: ReactNode; planControls: ReactNode; downgradeNotice: string | null }) => ReactNode;
}

type Notice = PlanMessage;
type BillingAction = 'change' | 'undo' | 'portal' | CreditPack['type'] | null;

const POLL_MS = 3000;
const POLL_MAX = 12;
const PROGRESS_DELAY_MS = 1200;
const PLAN_REFRESH_MS = 30_000;
const BILLING_ATTENTION_MS = 10_000;
const PLAN_RETRY_MS = 5_000;
const PLAN_TIMEOUT_MS = 10_000;

// Refresh the wallet and ledger when the confirmed subscription changes. Routine
// reads must leave the current preview alone and never generate a receipt.
function subscriptionChanged(before: BillingPlanState, after: BillingPlanState) {
  return before.tier !== after.tier || before.period_end !== after.period_end
    || before.subscription_status !== after.subscription_status
    || before.payment_attention !== after.payment_attention
    || before.pending?.kind !== after.pending?.kind || before.pending?.effective_at !== after.pending?.effective_at
    || before.stop_renewal_pending !== after.stop_renewal_pending;
}

const fmtDate = (iso?: string | null): string =>
  iso ? new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : 'the end of this period';
const periodTime = (iso: string | null) => iso ? Date.parse(iso) : null;
const perMonth = (id: PlanId) => `${formatUsd(PLAN_CATALOG[id].priceCents)}/month`;
const plusCreditTerms = 'Unused Pro monthly credits expire then. Bonus and purchased credits carry over.';

function orderNotice(order: PlanOrder | null): Notice | null {
  if (!order) return { title: 'Checking payment', text: 'Waiting for the latest payment status.', progress: true };
  switch (order.status) {
    case 'applied': return null; // The ledger supplies the single, openable success receipt.
    case 'paid': return { title: 'Payment received', text: 'Your Pro upgrade is being applied.', progress: true };
    case 'pending': return { title: 'Payment pending', text: 'Pro activates after payment is confirmed.', progress: true };
    case 'failed': return { title: 'Payment failed', text: 'Your current plan continues. You can try again.', error: true };
    case 'canceled': return { title: 'Checkout closed', text: 'Your current plan continues.' };
    case 'refunded': return { title: 'Upgrade refunded', text: 'The upgrade could not be applied. Your payment was refunded.' };
    case 'refund_required': return order.refund_status === 'pending'
      ? { title: 'Refund pending', text: 'Your upgrade payment is being refunded. Your original plan is unchanged.' }
      : { title: 'Upgrade needs attention', text: 'Your payment was received. Contact support@decodebook.app about your refund.', error: true };
    case 'reversed': return { title: 'Upgrade reversed', text: 'Your upgrade payment was reversed. Check your current plan and billing details.' };
    case 'scheduled': return { title: 'Plan change scheduled', text: 'The change takes effect at the end of your billing period.' };
    default: return null;
  }
}

export function ManagePlan({ tierInfo, balanceUnavailable, plusPriceId, proPriceId, onChanged, onMessage, planSectionRef, packSectionRef, children }: Props) {
  const [preview, setPreview] = useState<PlanId | null>(null);
  const [planState, setPlanState] = useState<BillingPlanState | null>(null);
  const current = tierInfo?.tier ?? planState?.tier ?? 'free';
  const selected = preview ?? current;
  const [stateLoaded, setStateLoaded] = useState(false);
  const [stateFailed, setStateFailed] = useState(false);
  const planRead = useRef<AbortController | null>(null);
  // undefined = first load, null = a failed read. Retain the last display while retrying.
  const confirmed = useRef<BillingPlanState | null | undefined>(undefined);
  const [busy, setBusy] = useState<BillingAction>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const pollTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const alive = useRef(true);

  // Default selection = the current plan (also after the tier loads or changes).
  useEffect(() => { setPreview(null); }, [current]);

  const cancelRead = useCallback(() => {
    planRead.current?.abort();
    planRead.current = null;
  }, []);

  const confirmState = useCallback((state: BillingPlanState) => {
    cancelRead();
    confirmed.current = state;
    setPlanState(state);
    setStateFailed(false);
    setStateLoaded(true);
  }, [cancelRead]);

  const loadState = useCallback(async () => {
    if (document.hidden || planRead.current) return;
    const request = new AbortController();
    planRead.current = request;
    const timeout = setTimeout(() => request.abort(), PLAN_TIMEOUT_MS);
    const next = await fetchPlanState(request.signal);
    clearTimeout(timeout);
    if (!alive.current || planRead.current !== request) return;
    planRead.current = null;
    if (!next) {
      confirmed.current = null;
      setStateFailed(true);
      setStateLoaded(true);
      return;
    }
    const previous = confirmed.current;
    confirmState(next);
    if (previous !== undefined && (!previous || subscriptionChanged(previous, next))) {
      setPreview(null);
      setNotice(null);
      onChanged();
    }
  }, [confirmState, onChanged]);

  useEffect(() => {
    alive.current = true;
    void loadState();
    return () => {
      alive.current = false;
      cancelRead();
      if (pollTimer.current) clearTimeout(pollTimer.current);
    };
  }, [loadState, cancelRead]);

  const fresh = stateLoaded && !stateFailed ? planState : null;
  const caps = fresh?.capabilities;
  const ordersUnavailable = caps?.upgrade_blockers?.includes('orders_table_unavailable');
  // ManagePlan exists only while My Account is open. The refresh reads the
  // database snapshot. Stripe webhooks remain the source of paid coverage.
  const refreshMs = stateFailed || ordersUnavailable ? PLAN_RETRY_MS
    : planState?.payment_attention || planState?.stop_renewal_pending ? BILLING_ATTENTION_MS
    : (planState?.has_subscription ?? (current !== 'free')) ? PLAN_REFRESH_MS : null;
  useEffect(() => {
    if (busy) { cancelRead(); return; }
    const onVisibility = () => { if (document.hidden) cancelRead(); else void loadState(); };
    const timer = refreshMs && setInterval(loadState, refreshMs);
    window.addEventListener('online', loadState);
    window.addEventListener('focus', loadState);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      if (timer) clearInterval(timer);
      window.removeEventListener('online', loadState);
      window.removeEventListener('focus', loadState);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [busy, cancelRead, loadState, refreshMs]);

  // A cached page can return without a Checkout result or a focus event.
  // Discard the old selection and fetch the outcome without assuming payment or cancellation.
  useEffect(() => {
    const reset = (e: PageTransitionEvent) => {
      if (!e.persisted) return;
      cancelRead();
      setBusy(null);
      setPreview(null);
      setNotice(null);
      setStateLoaded(false);
      confirmed.current = undefined;
      void loadState();
      onChanged();
    };
    window.addEventListener('pageshow', reset);
    return () => window.removeEventListener('pageshow', reset);
  }, [cancelRead, loadState, onChanged]);

  // Follow one upgrade order until it settles (webhook and this poll both finish it idempotently).
  const follow = useCallback(async (orderId: string, attempt: number) => {
    try {
      const { order, state } = await reconcilePlanOrder(orderId);
      if (!alive.current) return;
      confirmState(state);
      setNotice(orderNotice(order));
      if (order?.status === 'applied') { setPreview(null); onChanged(); return; }
      if ((order?.status === 'paid' || order?.status === 'pending' || order?.refund_status === 'pending') && attempt < POLL_MAX) {
        pollTimer.current = setTimeout(() => follow(orderId, attempt + 1), POLL_MS);
      }
    } catch (e) {
      if (!alive.current) return;
      if (attempt < POLL_MAX) pollTimer.current = setTimeout(() => follow(orderId, attempt + 1), POLL_MS);
      else setNotice({ title: 'Payment status unavailable', text: 'Reopen My Account in a minute to check again.', error: true });
    }
  }, [confirmState, onChanged]);

  // Return to the plan controls after Stripe Checkout.
  useEffect(() => {
    let raw: string | null = null;
    try { raw = sessionStorage.getItem(PLAN_RETURN_KEY); } catch {}
    if (!raw) return;
    try { sessionStorage.removeItem(PLAN_RETURN_KEY); } catch {}
    let info: { result?: string; order?: string } = {};
    try { info = JSON.parse(raw); } catch {}
    if (info.result === 'cancelled') {
      setNotice({ title: 'Checkout closed', text: 'Your current plan continues.' });
    } else if (info.order) {
      setNotice(orderNotice(null));
      follow(info.order, 0);
    }
  }, [follow]);

  const pending = fresh?.pending || null;
  const upgradeInFlight = fresh?.upgrade || null;
  const periodEnd = fresh?.period_end || tierInfo?.period_end || null;
  const isUpgrade = planRank(selected) > planRank(current);
  const curName = PLAN_CATALOG[current].name;
  // A selection alone is only a preview. Use the confirmed schedule for the
  // persistent reminder, including when reopening My Account on another device.
  const switchDate = pending?.kind === 'downgrade_plus' ? pending.effective_at || periodEnd : null;
  const downgradeNotice = current === 'pro' && fresh?.tier === 'pro' &&
    !tierInfo?.cancel_at_period_end && switchDate
    ? `Plus starts ${fmtDate(switchDate)}. ${plusCreditTerms}`
    : null;

  // The account and plan are independent reads. A webhook can land between
  // them on portal return, before this component has a previous plan to compare.
  const walletMismatch = !!fresh && !!tierInfo && (fresh.tier !== tierInfo.tier ||
    (fresh.tier !== 'free' && (periodTime(fresh.period_end) !== periodTime(tierInfo.period_end)
      || !!tierInfo.cancel_at_period_end !== (pending?.kind === 'cancel'))));
  useEffect(() => {
    if (!walletMismatch || busy || balanceUnavailable) return;
    const timer = setTimeout(() => {
      if (document.hidden) return;
      void loadState();
      onChanged();
    }, PLAN_RETRY_MS);
    return () => clearTimeout(timer);
  }, [walletMismatch, busy, balanceUnavailable, loadState, onChanged]);
  const missingProfile = fresh?.has_subscription === true && !fresh.has_billing_profile;
  const inSync = !!fresh && !!tierInfo && !walletMismatch && !balanceUnavailable
    && !fresh.payment_attention && !ordersUnavailable && !missingProfile;
  // This is the confirmed subscription timeline, even while previewing another card.
  const date = pending?.effective_at || fresh?.period_end;
  const showDate = inSync && current !== 'free' && fresh?.subscription_status === 'active'
    && fresh.has_billing_profile && fresh.has_subscription !== false && !fresh.stop_renewal_pending
    && (!tierInfo?.cancel_at_period_end || pending?.kind === 'cancel')
    && !!date && Date.parse(date) > Date.now();
  const dateLabel = pending?.kind === 'downgrade_plus' ? 'Plus starts'
    : pending?.kind === 'cancel' ? `${curName} ends` : `${curName} renews`;
  const shortDateLabel = pending?.kind === 'downgrade_plus' ? 'Plus on'
    : pending?.kind === 'cancel' ? dateLabel : 'Renews';
  // A billing customer may have no subscription (e.g. a manually granted Plus).
  // Never use a previous successful read to authorize changes after an outage.
  const canOpenPortal = !!planState?.has_billing_profile || (stateFailed && current !== 'free');
  const canChangeInApp = caps?.plan_changes === true && !ordersUnavailable && fresh?.has_subscription === true && fresh.has_billing_profile;
  const canStopInApp = canChangeInApp && !pending && upgradeInFlight?.status !== 'paid';
  const hasRenewal = planState?.has_subscription ?? (current !== 'free' || !!fresh?.payment_attention);
  const portalForRenewal = (stateFailed || !!fresh) && hasRenewal && !pending && !canChangeInApp && canOpenPortal;
  const portalAction = portalForRenewal && (selected === current || selected === 'free');
  const available = current === 'free'
    ? fresh?.can_start_subscription === true
    : canChangeInApp && (selected !== 'pro' || caps?.fixed_upgrade === true);
  // A confirmed subscription can still be stopped if only the credit balance is unavailable.
  const stop = selected === 'free' && current !== 'free' && !walletMismatch && fresh?.tier === current;
  const showRecovery = fresh?.payment_attention || stateFailed || ordersUnavailable || missingProfile || (walletMismatch && !balanceUnavailable);
  const canAct = (inSync || stop) && selected !== current && !busy && !pending && upgradeInFlight?.status !== 'paid' && available;
  const canBuy = inSync && selected !== 'free' && selected === current && !busy;

  const message = (): Notice | null => {
    if (notice) return notice;
    if (busy || (!tierInfo && !stop)) return null;
    if (preview === 'free' && current !== 'free' && portalForRenewal) return {
      title: 'Manage renewal in Billing & invoices',
      text: 'Open the billing portal to review your subscription and stop renewal.',
    };
    if (preview === 'free' && current !== 'free' && fresh?.has_subscription === false) return {
      title: 'No renewal scheduled',
      text: 'This account has no recurring subscription.',
    };
    // Only an explicit selection needs a preview. A refetch after UPDATE or
    // Undo must not turn the resulting account state into another receipt.
    if (preview !== null && !inSync && !stop) return { title: 'Checking your plan', text: 'Purchases will be available once your account is synced.' };
    if (preview === null) return upgradeInFlight ? orderNotice(upgradeInFlight) : null;
    if (pending) {
      const date = fmtDate(pending.effective_at);
      return pending.kind === 'cancel'
        ? { title: 'Renewal canceled', text: `${curName} ends ${date}. Your purchased credits stay in your account.` }
        : { title: 'Change to Plus scheduled', text: `Pro stays active until ${date}. ${plusCreditTerms} Plus renews at ${perMonth('plus')} plus applicable tax.` };
    }
    if (upgradeInFlight && (upgradeInFlight.status === 'paid' || selected === current ||
        (selected === 'pro' && upgradeInFlight.status === 'refund_required'))) return orderNotice(upgradeInFlight);
    if (selected === current) return null;
    if (current === 'free') {
      const carry = tierInfo && tierInfo.credits_used < PLAN_CATALOG.free.credits
        ? ' Unused Free credits carry over once.' : '';
      return {
        title: `Subscribe to ${PLAN_CATALOG[selected].name}`,
        text: `Continue to checkout at ${perMonth(selected)}.${carry}`,
      };
    }
    if (!stateLoaded) return { title: 'Checking availability', text: 'Loading your subscription details…' };
    if (!available) return {
      title: 'Plan change unavailable',
      text: selected === 'pro' ? 'The Plus to Pro upgrade is currently unavailable.' : 'This change is currently unavailable.',
    };
    const date = fmtDate(periodEnd);
    if (selected === 'pro') {
      const tax = caps?.upgrade_tax_mode === 'exclusive' ? ' plus applicable tax' : caps?.upgrade_tax_mode === 'inclusive' ? ' (tax included)' : '';
      const credits = Math.max(0, PLAN_CATALOG.pro.credits - (tierInfo?.credits_used || 0));
      return {
        title: `Upgrade today for ${formatUsd(UPGRADE_PLUS_TO_PRO_CENTS)}${tax}`,
        text: `Estimated monthly credits remaining: ${credits.toLocaleString()}. Renews ${date} at ${perMonth('pro')}.`,
      };
    }
    if (selected === 'plus') return {
      title: 'Switch to Plus at the end of this period',
      text: `Pro stays active until ${date}. ${plusCreditTerms} Plus renews at ${perMonth('plus')} plus applicable tax. No refund for this period.`,
    };
    return {
      title: 'Stop renewal',
      text: `${curName} benefits and monthly credits end ${date}. No refund for this period. Purchased credits stay in your account.`,
    };
  };
  const { title, text, error, progress } = message() || {};
  useEffect(() => {
    const next = title && text ? { title, text, error, progress, transient: true } : null;
    if (!progress) { onMessage(next); return; }
    // Fast confirmations go straight to the ledger receipt. A slow or delayed
    // payment still gets an explicit pending state, never an invitation to pay again.
    onMessage(null);
    const timer = setTimeout(() => onMessage(next), PROGRESS_DELAY_MS);
    return () => clearTimeout(timer);
  }, [title, text, error, progress, onMessage]);

  const selectPlan = (id: PlanId) => {
    setPreview(id);
    setNotice(null);
  };

  const handleAction = async () => {
    if (!canAct) return;
    setBusy('change');
    setNotice(null);
    try {
      if (current === 'free') {
        const priceId = selected === 'plus' ? plusPriceId : proPriceId;
        if (!priceId) throw new Error(`The ${PLAN_CATALOG[selected].name} price is not configured.`);
        const url = await createCheckoutSession(priceId);
        setPreview(null);
        window.location.href = url;
        return;                                   // leaving for Stripe — keep the spinner
      }
      const res = await requestPlanChange(selected as PlanTarget);
      if (res.action === 'checkout') { setPreview(null); window.location.href = res.url; return; }
      confirmState(res.state);
      if (res.action === 'scheduled') {
        setPreview(null);
        onChanged();
      } else {
        setNotice(orderNotice(res.order));
        if (res.order) follow(res.order.id, 0);
      }
      setBusy(null);
    } catch (e) {
      setNotice({ title: 'Plan change failed', error: true, text: e instanceof Error ? e.message : 'Unable to change plan.' });
      setBusy(null);
      if (current !== 'free') void loadState();
    }
  };

  const handleStopRenewal = async () => {
    if (busy || !canStopInApp || !fresh?.payment_attention) return;
    setBusy('change');
    try {
      const result = await requestPlanChange('free');
      if (result.action !== 'scheduled') throw new Error('Please check your billing status before retrying.');
      confirmState(result.state);
      setPreview(null);
      setNotice(null);
      onChanged();
    } catch (e) {
      setNotice({ title: 'Renewal not confirmed', error: true, text: e instanceof Error ? e.message : 'Retry or contact support.' });
      void loadState();
    } finally { setBusy(null); }
  };

  const handleUndo = async () => {
    if (busy || !canChangeInApp || !pending?.undoable) return;
    setBusy('undo');
    setNotice(null);
    try {
      const res = await undoPlanChange();
      confirmState(res.state);
      setPreview(null);
      // The subscription ledger distinguishes a released downgrade from
      // resumed renewal. Both are confirmed through the inbox refresh.
      onChanged();
    } catch (e) {
      setNotice({ title: 'Could not undo change', error: true, text: e instanceof Error ? e.message : 'Unable to undo.' });
      void loadState();
    } finally { setBusy(null); }
  };

  const handlePortal = async () => {
    if (busy || !canOpenPortal) return;
    setBusy('portal');
    setNotice(null);
    try {
      const url = await openCustomerPortal();
      if (alive.current) window.location.href = url;
    }
    catch {
      if (!alive.current) return;
      setNotice({ title: 'Billing unavailable', error: true, text: 'Try Billing & invoices again or contact support@decodebook.app.' });
      setBusy(null);
    }
  };

  const handleBuyPack = async (type: CreditPack['type']) => {
    if (!canBuy) return;
    setBusy(type);
    setNotice(null);
    try {
      // Only the active tier can start Checkout, even while another catalog is visible.
      const priceId = localStorage.getItem(`stripe_pack_${current}_${type.toLowerCase()}_price_id`);
      if (!priceId) throw new Error('This credit pack is not configured.');
      window.location.href = await createPackCheckout(priceId);
    } catch (error) {
      setNotice({
        title: 'Credit pack checkout failed',
        text: error instanceof Error ? error.message : 'Unable to start checkout.',
        error: true,
      });
      setBusy(null);
    }
  };

  const billingLink = canOpenPortal ? (
    <button type="button" onClick={handlePortal} disabled={!!busy} className="account-billing-link">
      <ExternalLink size={9} aria-hidden="true" />
      <span>{busy === 'portal' ? 'Opening…' : 'Billing & invoices'}</span>
    </button>
  ) : null;
  const undoLink = canChangeInApp && pending?.undoable && (
    <div className="mt-2 flex items-center justify-center">
      <button type="button" onClick={handleUndo} disabled={!!busy} aria-label="Undo scheduled change"
        className="h-4 !min-h-0 p-0 font-mono text-[9px] uppercase tracking-widest text-neon-cyan underline underline-offset-2 hover:brightness-125 disabled:opacity-50">
        {busy === 'undo' ? 'Undoing…' : <>Undo <span className="hidden sm:inline">scheduled </span>change</>}
      </button>
    </div>
  );

  const paymentLabel = fresh?.payment_overdue ? 'Payment overdue' : 'Check billing';
  const planControls = (
    <section ref={planSectionRef} id="manage-plan" tabIndex={-1} aria-labelledby="manage-plan-title" className="scroll-mb-20 outline-none">
      <div className="manage-plan-heading" aria-live="polite" aria-atomic="true">
        <h3 id="manage-plan-title" className="flex shrink-0 items-center gap-2 text-xs font-bold uppercase tracking-widest font-mono text-neon-cyan">
          <Pro size={18} aria-hidden="true" /> MANAGE_PLAN
        </h3>
        {showDate && (
          <time className="manage-plan-date" dateTime={date} aria-label={`${dateLabel} ${fmtDate(date)}`}>
            <span className="plan-date-full">{dateLabel}</span><span className="plan-date-short">{shortDateLabel}</span> {fmtDate(date)}
          </time>
        )}
        {fresh?.payment_attention && (canOpenPortal ? (
          <button type="button" className="plan-billing-alert" data-overdue={!!fresh.payment_overdue} onClick={handlePortal} disabled={!!busy}
            aria-label={`${paymentLabel}. Open Billing & invoices`} aria-describedby="billing-recovery">
            {fresh.payment_overdue ? <AlertTriangle size={12} aria-hidden="true" /> : <Clock3 size={12} aria-hidden="true" />}
            <span>{paymentLabel}</span>
            <ExternalLink size={10} aria-hidden="true" />
          </button>
        ) : <span className="plan-billing-alert" data-overdue={!!fresh.payment_overdue}>{paymentLabel}</span>)}
        {(stateFailed || (ordersUnavailable && !fresh?.payment_attention)) && (
          <button type="button" className="plan-billing-alert" onClick={loadState} disabled={!!busy}
            aria-describedby="billing-recovery">Retry plan</button>
        )}
      </div>
      <div className="content-panel account-billing-panel account-offer-panel custom-scrollbar"
        data-tier={tierInfo?.tier ?? planState?.tier}>
        {!tierInfo && (!planState || current === 'free') ? (
          <span role="status" className="m-auto flex items-center gap-2 text-[10px] text-zinc-400"><Loader2 size={16} className="animate-spin" /> Syncing your plan…</span>
        ) : (
          <>
            <Subscription
              current={current}
              selected={selected}
              busy={busy}
              onSelect={selectPlan}
              onAction={portalAction ? handlePortal : handleAction}
              canAct={portalAction ? !busy : canAct}
              portalAction={portalAction}
              buttonLabel={portalAction ? 'Manage renewal' : selected === current ? 'Current' : isUpgrade ? 'Upgrade' : 'Update'}
            />
            <CreditPacks
              sectionRef={packSectionRef}
              current={current}
              selected={selected}
              busy={busy}
              canBuy={canBuy}
              onBuy={handleBuyPack}
            />
          </>
        )}
      </div>
      {showRecovery && (
        <div className="mt-2 text-center font-mono text-[11px] leading-4 text-zinc-400">
          <p id="billing-recovery">
            {stateFailed ? 'Plan details are unavailable. Retrying…'
              : missingProfile ? 'We couldn’t verify your billing profile.'
              : fresh?.payment_overdue ? (portalForRenewal ? 'Review your payment and manage renewal in Billing & invoices.'
                : 'Check Billing & invoices for your payment status.')
              : fresh?.payment_attention ? 'We’re verifying your billing status.'
              : ordersUnavailable ? 'Plan changes are temporarily unavailable. Retrying…'
              : 'Your plan and credit balance are syncing. Retrying…'}
            {portalForRenewal && !fresh?.payment_overdue && ' Manage renewal in Billing & invoices.'}
            {fresh?.payment_attention && (pending?.kind === 'cancel'
              ? ' Renewal is off. Outstanding invoices are still due.'
              : ' Stopping renewal leaves outstanding invoices due.')}
            {(stateFailed || !canOpenPortal || ordersUnavailable) && <> Need help? Contact{' '}
              <a className="text-neon-cyan underline" href="mailto:support@decodebook.app">support@decodebook.app</a>.</>}
          </p>
          {canStopInApp && fresh?.payment_attention && (
            <button type="button" className="mt-1 text-neon-cyan underline underline-offset-2" disabled={!!busy}
              onClick={handleStopRenewal}>Stop renewal</button>
          )}
        </div>
      )}
      {fresh?.stop_renewal_pending && <p role="status" className="mt-2 text-center text-[10px] text-zinc-400">Renewal is still on. Retry or contact support@decodebook.app.</p>}
      {undoLink}
    </section>
  );
  return children({ billingLink, planControls, downgradeNotice });
}

interface SubscriptionProps {
  current: PlanId;
  selected: PlanId;
  busy: BillingAction;
  canAct: boolean;
  portalAction: boolean;
  buttonLabel: string;
  onSelect: (id: PlanId) => void;
  onAction: () => void;
}

function Subscription({ current, selected, busy, canAct, portalAction, buttonLabel, onSelect, onAction }: SubscriptionProps) {
  const acting = busy === (portalAction ? 'portal' : 'change');
  return (
    <div className="manage-subscription flex flex-1 flex-col">
      <div className="flex items-center justify-between gap-2">
        <h4 id="subscription-title" className="text-xs text-neon-cyan font-mono font-bold">Update Subscription</h4>
        <a href="/docs/compare-plans" target="_blank" rel="noopener" className="plan-compare-link">
          <ExternalLink size={9} aria-hidden="true" /> Compare Plans
        </a>
      </div>
      <div role="radiogroup" aria-labelledby="subscription-title" className="mt-2 grid flex-1 grid-cols-3 gap-2">
        {PLAN_ORDER.map(id => {
          const plan = PLAN_CATALOG[id];
          const isSelected = selected === id;
          return (
            <label key={id} className="relative flex min-w-0 cursor-pointer flex-col text-center">
              <input type="radio" name="account-plan" value={id} checked={isSelected} disabled={!!busy}
                aria-label={plan.name} aria-current={current === id ? 'true' : undefined}
                aria-describedby={`account-plan-${id}`} className="peer sr-only"
                onChange={() => onSelect(id)} />
              <span id={`account-plan-${id}`} className="manage-plan-card transition-colors peer-checked:border-neon-cyan peer-focus-visible:outline peer-focus-visible:outline-1 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-neon-cyan">
                <span aria-hidden="true" className={`grid h-4 w-4 shrink-0 place-items-center rounded-full border ${isSelected ? 'border-neon-cyan bg-neon-cyan text-[color:var(--on-accent)]' : 'border-zinc-500'}`}>
                  {isSelected && <Check size={12} strokeWidth={3} />}
                </span>
                <span aria-hidden="true" className="manage-plan-name font-mono text-neon-cyan">{plan.name}</span>
                <span className="manage-plan-price">
                  {formatUsd(plan.priceCents).replace('.00', '')}
                  {!plan.creditsOneTime && <span className="manage-plan-period">/mo</span>}
                </span>
              </span>
            </label>
          );
        })}
      </div>
      <button type="button" onClick={onAction} disabled={!canAct} aria-busy={acting}
        title={portalAction ? 'Manage renewal in Billing & invoices' : undefined}
        className="account-action plan-action">
        {acting ? <Loader2 size={10} className="animate-spin" /> : portalAction && <ExternalLink size={11} aria-hidden="true" />}
        {buttonLabel}
      </button>
    </div>
  );
}

interface CreditPacksProps {
  sectionRef: Ref<HTMLElement>;
  current: PlanId;
  selected: PlanId;
  busy: BillingAction;
  canBuy: boolean;
  onBuy: (type: CreditPack['type']) => void;
}

function CreditPacks({ sectionRef, current, selected, busy, canBuy, onBuy }: CreditPacksProps) {
  const packs = selected === 'free' ? [] : CREDIT_PACKS[selected];
  // Only cards for the active paid plan have purchase controls. A single
  // read-only label spans the preview so it fits even on a narrow screen.
  const previewLabel = selected === 'free' ? 'Locked'
    : selected === current ? null
    : current === 'pro' ? 'Unlocks when Plus starts' : 'Upgrade to unlock';
  return (
    <section ref={sectionRef} id="credit-packs" tabIndex={-1} aria-labelledby="credit-packs-title" className="flex flex-1 flex-col scroll-mb-20 outline-none">
      <div className="flex items-center justify-between gap-2">
        <h4 id="credit-packs-title" className="text-xs text-neon-cyan font-mono font-bold">Credit Packs</h4>
        <span className="font-mono text-[10px] text-zinc-400" role="status">
          {selected !== 'free' && PLAN_CATALOG[selected].name}
        </span>
      </div>
      <div className="mt-2 grid flex-1 grid-cols-3 gap-2">
        {selected === 'free' ? (
          <p className="col-span-3 flex items-center justify-center rounded-sm border border-zinc-800 bg-void-1 px-2 text-center font-mono text-xs text-zinc-400">
            Credit packs are available on Plus and Pro.
          </p>
        ) : packs.map(pack => (
          <div key={pack.type} id={`pack-${pack.type}`} className="manage-pack-card min-w-0">
            <span className="manage-pack-amount">
              {pack.credits.toLocaleString('en-US')}{' '}
              <span className="manage-pack-unit font-mono text-[9px] font-normal uppercase text-zinc-400">credits</span>
            </span>
            <span className="text-xs font-bold text-neon-cyan">{formatUsd(pack.priceCents)}</span>
          </div>
        ))}
      </div>
      {previewLabel ? (
        <div role="status" className="pack-preview-status">{previewLabel}</div>
      ) : (
        <div className="grid grid-cols-3 gap-2">
          {packs.map(pack => (
            <button type="button" key={pack.type} className="account-action plan-action"
              onClick={() => onBuy(pack.type)} disabled={!canBuy} aria-busy={busy === pack.type}
              aria-describedby={`pack-${pack.type}`}>
              {busy === pack.type ? <><Loader2 size={10} className="animate-spin" /><span className="sr-only sm:not-sr-only">Buying…</span></> : 'Buy'}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
