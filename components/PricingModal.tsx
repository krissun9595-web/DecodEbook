import React, { useState, useEffect, useRef } from 'react';
import { Zap, Crown, Key as KeyIcon, Loader2, BarChart3, Shield, Github, Mail, Eye, EyeOff, LogIn, UserPlus, LogOut, RefreshCw, Gift, Share2, Copy, Check, Facebook, Linkedin, Instagram, Wallet, Trash2 } from 'lucide-react';
import { CloseButton } from './ui/CloseButton';
import { Privacy, Pro } from './ui/glyphs';
import { UserTier, TIER_CREDITS, fetchUserTier } from '../services/stripe';
import { PLAN_CATALOG, formatUsd } from '../services/planCatalog';
import { creditMeter, type PlanMessage } from '../services/notifications';
import { ManagePlan } from './ManagePlan';
import { CreditHistory } from './CreditHistory';
import { StatusMessage } from './ui/StatusMessage';
import { StatusBadge } from './ui/StatusBadge';
import { InfoTooltip, InfoSection } from './ui/InfoTooltip';
import {
  signIn, signUp, signInWithOAuth, signOut, resetPassword, deleteAccount,
  isSupabaseConfigured, linkProvider, unlinkProvider, getIdentities, getSupabase
} from '../services/supabase';
import { getReferralCode, getShareUrl, shareOnTwitter, shareOnFacebook, shareOnLinkedIn, shareOnInstagram } from '../services/referral';
import type { User } from '@supabase/supabase-js';
import { trackAuth } from '../utils/analytics';
import { AccountAvatar } from './AccountAvatar';

export type AccountSection = 'overview' | 'upgrade' | 'packs';

interface Props {
  section: AccountSection;
  key?: string;
  isOpen: boolean;
  onClose: () => void;
  user: User | null;
  onAuthChange: (user: User | null) => void;
  plusPriceId: string;
  proPriceId: string;
  proAnnualPriceId: string;
  // Called after a plan change is applied / scheduled / undone so the app-wide tier refreshes.
  onTierChanged?: () => void;
  onPlanMessage: (message: PlanMessage | null) => void;
}

// Signed-out "Plans" teaser rows. Names/prices come from the shared catalog (services/planCatalog.ts);
// the plan cards themselves live in ManagePlan.
const PLANS = [
  { id: 'free' as const, name: PLAN_CATALOG.free.name, price: '$0', period: '', icon: Zap, color: 'zinc-400' },
  { id: 'plus' as const, name: PLAN_CATALOG.plus.name, price: formatUsd(PLAN_CATALOG.plus.priceCents), period: '/month', icon: Crown, color: 'neon-cyan' },
  { id: 'pro' as const, name: PLAN_CATALOG.pro.name, price: formatUsd(PLAN_CATALOG.pro.priceCents), period: '/month', icon: Pro, color: 'neon-cyan' },
];

const GoogleIcon = (<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z"/><path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/><path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"/><path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"/></svg>);
const XIcon = (<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"/></svg>);
const DiscordIcon = (<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M20.317 4.37a19.791 19.791 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028c.462-.63.874-1.295 1.226-1.994a.076.076 0 0 0-.041-.106 13.107 13.107 0 0 1-1.872-.892.077.077 0 0 1-.008-.128 10.2 10.2 0 0 0 .372-.292.074.074 0 0 1 .077-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.299 12.299 0 0 1-1.873.892.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.839 19.839 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.03zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z"/></svg>);

const PROVIDERS: { key: string; matches: string[]; label: string; icon: React.ReactNode }[] = [
  { key: 'google', matches: ['google'], label: 'Google', icon: GoogleIcon },
  { key: 'github', matches: ['github'], label: 'GitHub', icon: <Github size={14} /> },
  { key: 'x', matches: ['twitter', 'x'], label: 'X', icon: XIcon },
  { key: 'discord', matches: ['discord'], label: 'Discord', icon: DiscordIcon },
];

export function AccountPanel({ isOpen, section, onClose, user, onAuthChange, plusPriceId, proPriceId, proAnnualPriceId, onTierChanged, onPlanMessage }: Props) {
  const planSection = useRef<HTMLElement>(null);
  const packSection = useRef<HTMLElement>(null);
  const [snapshot, setSnapshot] = useState<{ owner: string; data: UserTier } | null>(null);
  const tierInfo = snapshot && snapshot.owner === user?.id ? snapshot.data : null;
  const [syncFailed, setSyncFailed] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(false);
  const [expandedAnnual, setExpandedAnnual] = useState(false);

  const [refCode, setRefCode] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [identities, setIdentities] = useState<any[]>(user?.identities || []);
  const [linkingProvider, setLinkingProvider] = useState<string | null>(null);
  const [bindMsg, setBindMsg] = useState('');

  const [authMode, setAuthMode] = useState<'login' | 'signup' | 'forgot'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [agreedToTerms, setAgreedToTerms] = useState(false);
  const [authLoading, setAuthLoading] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [nameOverride, setNameOverride] = useState<{ userId: string; name: string } | null>(null);

  useEffect(() => {
    if (!isOpen || !user?.id) return;
    let active = true;
    getReferralCode().then(code => { if (active) setRefCode(code); }).catch(() => {});
    return () => { active = false; setRefCode(null); };
  }, [isOpen, user?.id]);

  useEffect(() => {
    if (!isOpen || !user?.id) return;
    const owner = user.id;
    let timer: ReturnType<typeof setTimeout>;
    let attempt = 0;
    let active = true;
    let inFlight = false;
    const reload = async () => {
      if (!active || inFlight) return;
      clearTimeout(timer);
      inFlight = true;
      try {
        const data = await fetchUserTier();
        if (!active) return;
        setSnapshot({ owner, data });
        setSyncFailed(false);
        attempt = 0;
        if (data.credits_held) timer = setTimeout(reload, 5000);
      } catch {
        if (!active) return;
        setSyncFailed(true);
        timer = setTimeout(reload, Math.min(30000, 2000 * 2 ** attempt++));
      } finally {
        inFlight = false;
        if (active) setLoading(false);
      }
    };
    setLoading(true);
    reload();
    window.addEventListener('online', reload);
    window.addEventListener('focus', reload);
    return () => {
      active = false;
      clearTimeout(timer);
      window.removeEventListener('online', reload);
      window.removeEventListener('focus', reload);
    };
  }, [isOpen, user?.id, refresh]);

  const handlePlanChanged = React.useCallback(() => {
    setRefresh(value => value + 1);
    onTierChanged?.();
  }, [onTierChanged]);

  const handleAuth = async () => {
    if (!email || !password) { setError('Email and password required'); return; }
    if (authMode === 'signup' && !agreedToTerms) { setError('You must agree to the Terms of Service and Privacy Policy'); return; }
    setAuthLoading(true); setError(''); setSuccess('');
    try {
      if (authMode === 'signup') {
        await signUp(email, password);
        trackAuth('sign_up', { method: 'email' });
        setSuccess('Account created! Check your email to confirm.');
      } else {
        const data = await signIn(email, password);
        trackAuth('sign_in', { method: 'email' });
        onAuthChange(data.user);
        setSuccess('Logged in');
      }
    } catch (e: any) { setSuccess(''); setError(e.message || 'Authentication failed'); }
    finally { setAuthLoading(false); }
  };

  const handleForgotPassword = async () => {
    if (!email) { setError('Enter your email address first'); return; }
    setAuthLoading(true); setError(''); setSuccess('');
    try { await resetPassword(email); setSuccess('Password reset email sent!'); }
    catch (e: any) { setSuccess(''); setError(e.message || 'Failed to send reset email'); }
    finally { setAuthLoading(false); }
  };

  const handleOAuth = async (provider: 'google' | 'github' | 'x' | 'discord') => {
    setAuthLoading(true); setError(''); setSuccess('');
    try { await signInWithOAuth(provider); }
    catch (e: any) { setError(e.message || 'OAuth failed'); setAuthLoading(false); }
  };

  useEffect(() => { setIdentities(user?.identities || []); }, [user]);

  // RESET PASSWORD (signed-in): sends the same Supabase recovery email as "Forgot Password?" to
  // the account's own address. Feedback replaces the link text in place (no layout shift).
  const [resetState, setResetState] = useState<{ status: 'idle' | 'sending' | 'sent' | 'error'; msg: string }>({ status: 'idle', msg: '' });
  useEffect(() => { if (!isOpen) setResetState({ status: 'idle', msg: '' }); }, [isOpen, user?.id]);
  const handleSendPasswordReset = async () => {
    if (resetState.status === 'sending' || resetState.status === 'sent') return;
    const to = user?.email;
    if (!to) { setResetState({ status: 'error', msg: 'No email on this account' }); return; }
    setResetState({ status: 'sending', msg: '' });
    try {
      await resetPassword(to);
      trackAuth('password_reset_requested');
      setResetState({ status: 'sent', msg: `Reset link sent to ${to}` });
    } catch (e: any) {
      setResetState({ status: 'error', msg: e?.message || 'Failed to send reset email' });
    }
  };

  const handleToggleBind = async (p: { key: string; matches: string[]; label: string }) => {
    const identity = identities.find(i => p.matches.includes(i.provider));
    setLinkingProvider(p.key); setBindMsg('');
    try {
      if (identity) {
        if (identities.length <= 1) { setBindMsg("Can't unbind your only sign-in method."); return; }
        await unlinkProvider(identity);
        setIdentities(await getIdentities());
        setBindMsg(`${p.label} unbound.`);
      } else {
        setBindMsg(`Redirecting to ${p.label}…`);
        await linkProvider(p.key); // redirects to the provider's OAuth, returns linked
      }
    } catch (e: any) {
      setBindMsg(e.message || `Couldn't ${identity ? 'unbind' : 'bind'} ${p.label}.`);
    } finally { setLinkingProvider(null); }
  };


  const handleSignOut = async () => {
    trackAuth('sign_out');
    await signOut();
    onAuthChange(null);
    setSnapshot(null);
    setSuccess('Signed out');
  };

  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const handleDeleteAccount = async () => {
    setDeleting(true); setError('');
    try {
      await deleteAccount();
      trackAuth('account_deleted');
      onAuthChange(null);
      setSnapshot(null);
      onClose();
      // Full reload clears in-memory + local caches for the now-deleted account.
      window.location.href = '/';
    } catch (e: any) {
      setError(e?.message || 'Failed to delete account.');
      setDeleting(false);
      setConfirmingDelete(false);
    }
  };

  const handleSwitchAccount = async () => {
    await handleSignOut();
    setEmail('');
    setPassword('');
    setAuthMode('login');
    setError('');
    setSuccess('');
  };

  const focusSection = (target: HTMLElement | null) => {
    if (!target) return;
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: 'nearest' });
  };

  useEffect(() => {
    if (!isOpen || !tierInfo) return;
    if (section === 'upgrade') focusSection(planSection.current);
    if (section === 'packs') focusSection(packSection.current ?? planSection.current);
  }, [isOpen, section, tierInfo?.tier]);

  if (!isOpen) return null;

  const currentTier = tierInfo?.tier || 'free';
  const meta: any = user?.user_metadata || {};
  const accountName = user ? (meta.full_name || meta.name || meta.user_name || meta.preferred_username || user.email?.split('@')[0] || 'User') : '';
  // Display name — edited in the Edit Profile dialog (AccountAvatar). Saves to auth
  // user_metadata.full_name; the USER_UPDATED auth event propagates the fresh user object app-wide.
  // Resolves to an error message (shown inside the dialog) or null on success / no change.
  const shownName = nameOverride && nameOverride.userId === user?.id ? nameOverride.name : accountName;
  const saveName = async (raw: string): Promise<string | null> => {
    const t = raw.trim().slice(0, 30);
    if (!t) return 'Enter a name.';
    if (t === shownName) return null;
    const client = getSupabase();
    if (!client || !user) return 'Name not saved: auth unavailable';
    try {
      // supabase-js resolves with {error} instead of throwing — surface it (silent failure looked
      // "saved" until reload). refreshSession persists the new metadata into the stored JWT claims.
      const { error: e } = await client.auth.updateUser({ data: { full_name: t } });
      console.log('[name-edit] updateUser error =', e?.message || null);
      if (e) return `Name not saved: ${e.message}`;
    } catch (e: any) {
      return `Name not saved: ${e?.message || 'network error'}`;
    }
    setNameOverride({ userId: user.id, name: t });
    try { const { error: re } = await client.auth.refreshSession(); console.log('[name-edit] refreshSession error =', re?.message || null); } catch {}
    return null;
  };
  const monthlyCredits = TIER_CREDITS[currentTier] || 100;
  const meter = user && tierInfo ? creditMeter(user.id, tierInfo) : { used: 0, bonus: 0 };
  const creditPct = monthlyCredits === Infinity ? 0 : Math.min(((meter.used ?? 0) / monthlyCredits) * 100, 100);
  // Theme-colored progress: red ≥95%, amber ≥60%, else cyan.
  const barText = (p: number) => p >= 95 ? 'text-neon-red' : p >= 60 ? 'text-neon-amber' : 'text-neon-cyan';
  const barBg = (p: number) => p >= 95 ? 'bg-neon-red' : p >= 60 ? 'bg-neon-amber' : 'bg-neon-cyan';
  // Credit packs: persistent wallet drawn down after monthly runs out (see sql/018).
  // Total = cumulative purchased (bar denominator); remaining = current balance. Guard against a stale
  // pack_purchased (older rows written before migration 018 tracked it can be 0 while the balance is
  // non-zero) — never render below the real spendable balance, so the pack can't falsely show "0".
  const packRemaining = tierInfo?.pack_credits || 0;
  const packTotal = Math.max(tierInfo?.pack_purchased || 0, packRemaining);
  const packUsed = Math.max(0, packTotal - packRemaining);
  const packPct = packTotal > 0 ? Math.min((packUsed / packTotal) * 100, 100) : 0;

  return (
    <div role="dialog" aria-modal="true" aria-label="My Account" className="fixed inset-0 bg-void-0/90 backdrop-blur-md z-[10000] flex items-center justify-center p-4 animate-fade-in font-sans" onClick={onClose}>
      <div className="bg-void-1 border-x border-b border-zinc-800 rounded-lg w-full max-w-2xl h-[90dvh] shadow-[0_0_50px_rgba(0,0,0,0.8)] flex flex-col overflow-hidden animate-fade-in-up scale-in relative" onClick={e => e.stopPropagation()}>
        <div className="absolute top-0 left-0 w-full h-[2px] bg-gradient-to-r from-neon-cyan to-neon-red"></div>

        <div className="max-sm:relative px-5 md:px-6 py-[14px] md:py-[19px] border-b border-zinc-800 flex items-center justify-between shrink-0">
          <h2 className="text-xl font-black text-fg-hi uppercase tracking-widest font-mono">My_Account</h2>
          {/* Anchor the help panel to the full header on narrow screens so its left edge stays inside the dialog. */}
          <div className="flex items-center gap-3 max-sm:[&>div]:static max-sm:[&_[role=tooltip]]:right-1">
            <InfoTooltip label="About My_Account">
              <InfoSection title="Account_Info">
                <p>View your account details and manage your linked sign-in accounts.</p>
              </InfoSection>
              <InfoSection title="MANAGE_PLAN">
                <p>Compare Free, Plus and Pro under Update Subscription. Downgrades take effect at the end of the billing period.</p>
                <p>Select Plus or Pro to preview its Credit Packs. You can only buy packs for your active paid plan.</p>
              </InfoSection>
              <InfoSection title="Credit_Balance">
                <p>View your monthly, pack and bonus credits. For actions that support both modes, Credit History shows whether you used Core or Ultra.</p>
              </InfoSection>
              <InfoSection title="Earn_Free_Credits">
                <p>Share your referral link: earn <span className="text-zinc-300">100 credits</span> when a new user you referred signs up and starts using their free credits (up to 1,000 credits).</p>
              </InfoSection>
              <InfoSection title="Rights & terms">
                <p>Credits are prepaid usage units, non-transferable and non-refundable except as required by law. Billing runs on a secure provider; we never store card details. Abuse of referrals may reverse bonus credits.</p>
              </InfoSection>
            </InfoTooltip>
            <CloseButton onClick={onClose} />
          </div>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto custom-scrollbar">
          {user ? (
            <div key={user.id} className="px-5 md:px-6 py-6 space-y-[1.6rem]">

              <ManagePlan
                tierInfo={tierInfo}
                balanceUnavailable={syncFailed || loading}
                plusPriceId={plusPriceId}
                proPriceId={proPriceId}
                onChanged={handlePlanChanged}
                onMessage={onPlanMessage}
                planSectionRef={planSection}
                packSectionRef={packSection}
              >
                {({ billingLink, planControls, downgradeNotice }) => (
                  <>
                    <div className="space-y-3">
                      <div className="flex items-center gap-2 text-neon-cyan mb-2">
                        <Privacy size={18} />
                        <label className="text-xs font-bold uppercase tracking-widest font-mono">Account_Info</label>
                      </div>
                      <div className="content-panel flex h-[210px] flex-col justify-between gap-1 overflow-x-hidden overflow-y-auto rounded-sm p-4 custom-scrollbar">
                        <div className="shrink-0">
                          <AccountAvatar
                            userId={user.id}
                            name={shownName}
                            onSaveName={saveName}
                            badge={tierInfo && (
                              <StatusBadge accent={currentTier !== 'free'} className="absolute -right-2 -top-1">
                                <span className="sr-only">Current plan: </span>{PLAN_CATALOG[currentTier].name}
                              </StatusBadge>
                            )}
                            details={(user.email || billingLink) && (
                              <div className="flex min-w-0 items-center justify-between gap-2">
                                {user.email && (
                                  <span className="account-email select-all truncate font-mono text-[clamp(9px,4.1cqi,10px)] leading-3 text-zinc-500" title={user.email}>
                                    {user.email}
                                  </span>
                                )}
                                {billingLink}
                              </div>
                            )}
                          />
                          {error && <div className="py-1"><StatusMessage variant="error" title={error} inline /></div>}
                        </div>

                        <div className="flex shrink-0 flex-col">
                          <div className="space-y-1.5">
                            {/* Label + status message share ONE row (message right-aligned, truncates) so a
                                bind/unbind message never adds a line below and squeezes the button grid. */}
                            <div className="flex items-center justify-between gap-2 min-w-0">
                              <p className="text-[10px] leading-[11px] text-zinc-500 font-mono shrink-0">Binded accounts:</p>
                              {bindMsg && <p title={bindMsg} className="text-[10px] leading-[11px] text-zinc-500 font-mono truncate text-right min-w-0">{bindMsg}</p>}
                            </div>
                            <div className="grid grid-cols-4 gap-2">
                              {PROVIDERS.map(p => {
                                const linked = identities.some(i => p.matches.includes(i.provider));
                                return (
                                  <button key={p.key} onClick={() => handleToggleBind(p)} disabled={linkingProvider === p.key}
                                    title={linked ? `Unbind ${p.label}` : `Bind ${p.label}`}
                                    className={`h-8 !min-h-0 rounded-sm border transition active:scale-[0.98] flex items-center justify-center ${linked ? 'border-neon-cyan/40 text-neon-cyan bg-neon-cyan/5 hover:bg-neon-cyan/10' : 'border-zinc-800 text-zinc-600 hover:text-zinc-400 hover:border-zinc-700'}`}>
                                    {linkingProvider === p.key ? <Loader2 size={12} className="animate-spin" /> : p.icon}
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                          <button onClick={handleSignOut} className="account-action mt-[2.5px] sm:mt-[9.5px] bg-zinc-900 hover:bg-neon-red/10 text-zinc-400 hover:text-neon-red border-zinc-800 hover:border-neon-red/40 transition-all gap-1.5">
                            <LogOut size={10} /> Sign Out
                          </button>
                          {/* A single fixed-height control keeps the Sign Out row pinned while feedback changes. */}
                          <div className="mt-2 flex h-4 shrink-0 items-center justify-center text-center" aria-live="polite">
                            <button
                              type="button"
                              onClick={handleSendPasswordReset}
                              disabled={resetState.status === 'sending' || resetState.status === 'sent'}
                              title={resetState.msg || `Email a password reset link to ${user.email ?? 'your account'}`}
                              className={`block h-full max-w-full truncate p-0 text-[9px] !min-h-0 font-mono uppercase leading-4 tracking-widest transition-colors ${resetState.status === 'error' ? 'text-neon-red hover:brightness-110' : resetState.status === 'sent' ? 'text-neon-cyan' : 'text-zinc-600 hover:text-neon-cyan'}`}
                            >
                              {resetState.status === 'sending' ? 'Sending…' : resetState.msg || 'Reset Password'}
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>
                    {planControls}

                    {/* ── Credits Dashboard ── */}
                    <div className="space-y-3">
                      <div className="flex items-center gap-2 text-neon-cyan mb-2">
                        <Wallet size={18} />
                        <label className="text-xs font-bold uppercase tracking-widest font-mono">Credit_Balance</label>
                      </div>

                      {syncFailed && <p role="status" className="text-[10px] text-zinc-400">
                        {tierInfo ? 'Showing your last confirmed balance. Retrying…' : 'Syncing your balance. Retrying…'}
                      </p>}
                      {loading && !tierInfo ? (
                        <div className="flex items-center justify-center py-6">
                          <Loader2 size={16} className="animate-spin text-zinc-500" />
                        </div>
                      ) : tierInfo ? (
                        <div className="content-panel account-billing-panel flex flex-col gap-2">
                          <div className="flex items-center justify-between text-xs">
                            <span className="flex items-center gap-1.5">
                              <span className="text-neon-cyan font-mono font-bold">{currentTier === 'free' ? 'Free credits' : 'Monthly credits'}</span>
                              {meter.used !== null && meter.bonus > 0 && (
                                <span className="text-[9px] text-neon-amber font-mono border border-neon-amber/30 rounded-sm px-1 py-px leading-none" title="Bonus credits are used after monthly credits and before packs">
                                  +{meter.bonus} bonus
                                </span>
                              )}
                            </span>
                            <span className={`font-mono font-bold ${meter.used === null ? 'text-zinc-400' : barText(creditPct)}`}
                              title={meter.used === null ? 'Includes bonus credits.' : meter.used !== tierInfo.credits_used ? 'Includes your unspent starter credits from before you upgraded.' : undefined}>
                              {meter.used === null ? `${meter.bonus} remaining` : `${meter.used} / ${monthlyCredits} used`}
                            </span>
                          </div>
                          <div className="h-2 bg-zinc-800 rounded-full overflow-hidden">
                            <div
                              className={`h-full rounded-full transition-all ${barBg(creditPct)}`}
                              style={{ width: `${creditPct}%` }}
                            />
                          </div>
                          {downgradeNotice && (
                            <p role="status" className="text-[9px] text-neon-amber/90 font-mono -mt-0.5">
                              {downgradeNotice}
                            </p>
                          )}
                          {currentTier !== 'free' && tierInfo.cancel_at_period_end && tierInfo.period_end && (
                            <p className="text-[9px] text-neon-amber/90 font-mono -mt-0.5">
                              {PLAN_CATALOG[currentTier].name} cancels {new Date(tierInfo.period_end).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })} — reverts to Free. Your credits stay until then.
                            </p>
                          )}
                          {(currentTier !== 'free' || packTotal > 0) && (
                            <>
                              <div className="flex items-center justify-between text-xs">
                                <span className="text-neon-cyan font-mono font-bold">Credit pack</span>
                                <span className={`font-mono font-bold ${packTotal > 0 ? barText(packPct) : 'text-zinc-500'}`}>
                                  {packTotal > 0 ? `${packUsed} / ${packTotal} used` : '0'}
                                </span>
                              </div>
                              <div className="h-2 bg-zinc-800 rounded-full overflow-hidden">
                                <div
                                  className={`h-full rounded-full transition-all ${barBg(packPct)}`}
                                  style={{ width: `${packPct}%` }}
                                />
                              </div>
                            </>
                          )}

                          {/* Credit history (consume / earn / renewal) */}
                          {!!tierInfo.credits_held && <p role="status" className="text-[9px] font-mono text-zinc-400">
                            {tierInfo.credits_held.toLocaleString('en-US')} credits reserved for work in progress
                          </p>}
                          <CreditHistory userId={user?.id} account={tierInfo ? { tier: tierInfo.tier, periodStart: tierInfo.period_start, monthly: TIER_CREDITS[tierInfo.tier] || 0, used: tierInfo.credits_used || 0, pack: tierInfo.pack_credits || 0, bonus: tierInfo.bonus_credits || 0 } : undefined} />
                        </div>
                      ) : null}
                    </div>
                  </>
                )}
              </ManagePlan>

              {/* ── Earn Free Credits ── */}
              {refCode && (
                <div className="space-y-3">
                  <div className="flex items-center gap-2 text-neon-cyan mb-2">
                    <Gift size={18} />
                    <label className="text-xs font-bold uppercase tracking-widest font-mono">Earn_Free_Credits</label>
                  </div>
                  <div className="content-panel account-billing-panel space-y-2 flex flex-col">
                    {/* Share link */}
                    <div className="space-y-2">
                      <p className="text-xs text-neon-cyan font-mono font-bold">Limited Time Offer</p>
                      <p className="text-[10px] text-zinc-400 font-mono">Earn <span className="text-neon-cyan">100 credits</span> when a new user you referred signs up and starts using their free credits (up to 1,000 credits).</p>
                      <div className="flex items-center gap-2">
                        <div className="flex-1 bg-void-1 border border-zinc-800 rounded-sm px-3 py-1.5 text-[10px] font-mono text-neon-cyan truncate">
                          {getShareUrl(refCode)}
                        </div>
                        <button
                          onClick={() => { navigator.clipboard.writeText(getShareUrl(refCode)); setCopied(true); setTimeout(() => setCopied(false), 2000); }}
                          aria-label="Copy referral link"
                          className="shrink-0 p-1.5 !min-h-0 aspect-square flex items-center justify-center border border-zinc-800 rounded-sm text-zinc-500 hover:text-neon-cyan hover:border-neon-cyan/30 transition active:scale-90"
                        >
                          {copied ? <Check size={12} className="text-neon-cyan" /> : <Copy size={12} />}
                        </button>
                      </div>
                      <p className="text-[9px] text-zinc-600 font-mono">Send the URL to friends directly; Quick sharing buttons below copies the caption to your clipboard automatically - paste it into the post that opens.</p>
                      <div className="grid grid-cols-4 gap-2">
                        <button onClick={() => shareOnTwitter(refCode)} className="text-[9px] font-mono uppercase tracking-widest py-2 !min-h-0 border border-zinc-800 rounded-sm text-zinc-500 hover:text-neon-cyan hover:border-neon-cyan/30 transition active:scale-95 flex items-center justify-center"><span className="text-[13px] leading-none">𝕏</span></button>
                        <button onClick={() => shareOnFacebook(refCode)} title="Copies the caption, then opens Facebook" className="text-[9px] font-mono uppercase tracking-widest py-2 !min-h-0 border border-zinc-800 rounded-sm text-zinc-500 hover:text-neon-cyan hover:border-neon-cyan/30 transition active:scale-95 flex items-center justify-center"><Facebook size={14} /></button>
                        <button onClick={() => shareOnLinkedIn(refCode)} title="Copies the caption, then opens LinkedIn" className="text-[9px] font-mono uppercase tracking-widest py-2 !min-h-0 border border-zinc-800 rounded-sm text-zinc-500 hover:text-neon-cyan hover:border-neon-cyan/30 transition active:scale-95 flex items-center justify-center"><Linkedin size={14} /></button>
                        <button onClick={() => shareOnInstagram(refCode)} title="Copies the caption, then opens Instagram" className="text-[9px] font-mono uppercase tracking-widest py-2 !min-h-0 border border-zinc-800 rounded-sm text-zinc-500 hover:text-neon-cyan hover:border-neon-cyan/30 transition active:scale-95 flex items-center justify-center"><Instagram size={14} /></button>
                      </div>
                    </div>


                    {/* Program terms — always shown; the list scrolls within the remaining space, like the Credit History table area. */}
                    <div className="flex flex-col min-h-0 flex-1">
                      <p className="text-[10px] font-mono text-zinc-600">Program terms</p>
                      <ul className="mt-2 space-y-1 text-[9px] text-zinc-500 font-mono leading-relaxed list-disc list-inside overflow-y-auto custom-scrollbar min-h-0 flex-1 max-h-[220px] pr-2">
                        <li>Bonus credits are promotional store credit for use within DecodEbook only — they have no cash value and are not redeemable, transferable, or refundable.</li>
                        <li>Credits earned never expire. They are applied after your monthly credits and before any purchased packs.</li>
                        <li>Rewards: 100 credits when a new user you referred signs up, verifies their email, and starts using their free credits (up to 1,000 credits total).</li>
                        <li>Self-referrals, duplicate or automated signups, and other abuse do not qualify and may result in credit reversal or account action.</li>
                        <li>This is a limited-time promotion. DecodEbook may change, suspend, or end it at any time; credits already earned are unaffected.</li>
                      </ul>
                    </div>
                  </div>
                </div>
              )}


              {/* Delete account (danger zone) — a small grey link below Earn_Free_Credits that expands
                  into a red confirmation with DELETE / CANCEL (same height as the binded-account buttons). */}
              <div>
                {!confirmingDelete ? (
                  <div className="text-center">
                    <button onClick={() => { setConfirmingDelete(true); setError(''); }} className="text-[9px] !min-h-0 font-mono uppercase tracking-widest text-zinc-600 hover:text-neon-red transition-colors">
                      Delete Account
                    </button>
                  </div>
                ) : (
                  <div className="space-y-2">
                    <p className="text-[10px] text-neon-red font-mono leading-relaxed text-center">This cannot be undone, remaining credit balance cannot be refunded, still Delete?</p>
                    <div className="grid grid-cols-2 gap-2">
                      <button onClick={handleDeleteAccount} disabled={deleting} className="py-2 !min-h-0 rounded-sm border border-neon-red/50 bg-neon-red/10 text-neon-red hover:bg-neon-red/20 text-[10px] font-mono uppercase tracking-widest transition active:scale-[0.98] disabled:opacity-50 flex items-center justify-center gap-1.5">
                        {deleting ? <Loader2 size={11} className="animate-spin" /> : null}Delete
                      </button>
                      <button onClick={() => setConfirmingDelete(false)} disabled={deleting} className="py-2 !min-h-0 rounded-sm border border-zinc-800 bg-zinc-900 text-zinc-400 hover:bg-zinc-800 text-[10px] font-mono uppercase tracking-widest transition active:scale-[0.98] disabled:opacity-50 flex items-center justify-center">
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
              </div>

            </div>
          ) : (
            /* ── Auth View ── */
            <div className="px-5 md:px-6 py-6 space-y-6">
              {/* FIXED message slot — error/success swap in place; the form below never shifts */}
              <div className="min-h-7 flex items-center justify-center">
                {error ? <StatusMessage variant="error" title={error} inline />
                  : success ? <StatusMessage variant="success" title={success} inline /> : null}
              </div>

              {authMode === 'forgot' ? (
                <div className="space-y-4">
                  <p className="text-xs text-zinc-500 font-mono leading-relaxed">Enter your email to receive a password reset link.</p>
                  <div className="flex items-center gap-2 content-panel rounded-sm px-3 py-2.5">
                    <Mail size={14} className="text-zinc-600 shrink-0" />
                    <input id="acct-reset-email" name="email" autoComplete="email" value={email} onChange={e => setEmail(e.target.value)} type="email" placeholder="email@example.com" className="bg-transparent text-xs text-zinc-300 outline-none w-full font-mono" onKeyDown={e => e.key === 'Enter' && handleForgotPassword()} />
                  </div>
                  <button onClick={handleForgotPassword} disabled={authLoading} className="w-full min-h-[2.75rem] py-2.5 bg-neon-cyan text-[var(--on-accent)] font-bold rounded-sm text-xs font-mono uppercase tracking-widest hover:brightness-110 transition-all active:scale-[0.98] disabled:opacity-50 flex items-center justify-center gap-2 shadow-glow-cyan">
                    {authLoading && <Loader2 size={14} className="animate-spin" />}
                    Send Reset Link
                  </button>
                  <button onClick={() => { setAuthMode('login'); setError(''); setSuccess(''); }} className="w-full py-2 text-zinc-500 hover:text-neon-cyan text-[10px] font-mono uppercase tracking-widest transition-colors">
                    Back to Sign In
                  </button>
                </div>
              ) : (
                <div className="space-y-4">
                  <div className="space-y-3">
                    <div className="flex items-center gap-2 content-panel rounded-sm px-3 py-2.5">
                      <Mail size={14} className="text-zinc-600 shrink-0" />
                      <input id="acct-auth-email" name="email" autoComplete="email" value={email} onChange={e => setEmail(e.target.value)} type="email" placeholder="email@example.com" className="bg-transparent text-xs text-zinc-300 outline-none w-full font-mono" onKeyDown={e => e.key === 'Enter' && handleAuth()} />
                    </div>
                    <div className="flex items-center gap-2 content-panel rounded-sm px-3 py-2.5">
                      <KeyIcon size={14} className="text-zinc-600 shrink-0" />
                      <input id="acct-auth-password" name="password" autoComplete={authMode === 'signup' ? 'new-password' : 'current-password'} value={password} onChange={e => setPassword(e.target.value)} type={showPassword ? 'text' : 'password'} placeholder="password" className="bg-transparent text-xs text-zinc-300 outline-none w-full font-mono" onKeyDown={e => e.key === 'Enter' && handleAuth()} />
                      <button type="button" onClick={() => setShowPassword(!showPassword)} aria-label={showPassword ? 'Hide password' : 'Show password'} className="text-zinc-600 hover:text-zinc-400 transition-colors shrink-0 !min-h-0 aspect-square flex items-center justify-center">
                        {showPassword ? <EyeOff size={14} /> : <Eye size={14} />}
                      </button>
                    </div>
                  </div>

                  {/* Fixed-height slot (reuses the AuthGate fix) so the Sign In / Create Account button
                      below keeps the same position whether this row shows the login "Forgot Password?"
                      link or the taller signup terms checkbox — otherwise the button jumps/shrinks
                      between modes. !mt-3 tightens the password→slot gap against space-y-4. */}
                  <div className="min-h-[2.75rem] sm:min-h-[1.25rem] flex items-center !mt-3">
                    {authMode === 'login' && (
                      <div className="w-full flex justify-end">
                        <button onClick={() => { setAuthMode('forgot'); setError(''); setSuccess(''); }} className="text-[10px] text-zinc-500 hover:text-neon-cyan font-mono uppercase tracking-widest transition-colors">Forgot Password?</button>
                      </div>
                    )}
                    {authMode === 'signup' && (
                      <label className="flex items-start gap-2 cursor-pointer">
                        <input id="acct-agree-terms" name="agree-terms" type="checkbox" checked={agreedToTerms} onChange={e => setAgreedToTerms(e.target.checked)} className="mt-0.5 accent-neon-cyan" />
                        <span className="text-[10px] text-zinc-500 font-mono leading-relaxed">
                          I agree to the <a href="/terms" target="_blank" className="text-neon-cyan hover:underline">Terms of Service</a> and <a href="/privacy" target="_blank" className="text-neon-cyan hover:underline">Privacy Policy</a>
                        </span>
                      </label>
                    )}
                  </div>

                  <button onClick={handleAuth} disabled={authLoading || (authMode === 'signup' && !agreedToTerms)} className="w-full min-h-[2.75rem] py-2.5 bg-neon-cyan text-[var(--on-accent)] font-bold rounded-sm text-xs font-mono uppercase tracking-widest hover:brightness-110 transition-all active:scale-[0.98] disabled:opacity-50 flex items-center justify-center gap-2 shadow-glow-cyan">
                    {authLoading ? <Loader2 size={14} className="animate-spin" /> : authMode === 'login' ? <LogIn size={14} /> : <UserPlus size={14} />}
                    {authMode === 'login' ? 'Sign In' : 'Create Account'}
                  </button>

                  {isSupabaseConfigured() && (
                    <>
                      <div className="flex items-center gap-2">
                        <div className="flex-1 h-[1px] bg-zinc-800"></div>
                        <span className="text-[10px] text-zinc-600 font-mono uppercase">or</span>
                        <div className="flex-1 h-[1px] bg-zinc-800"></div>
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        <button onClick={() => handleOAuth('google')} disabled={authLoading} className="py-2 min-h-[2.75rem] bg-zinc-900 hover:bg-zinc-800 text-zinc-400 border border-zinc-800 rounded-sm text-xs font-mono uppercase tracking-widest transition-all active:scale-[0.98] flex items-center justify-center gap-2 disabled:opacity-50">
                          <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z"/><path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/><path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"/><path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"/></svg> Google
                        </button>
                        <button onClick={() => handleOAuth('github')} disabled={authLoading} className="py-2 min-h-[2.75rem] bg-zinc-900 hover:bg-zinc-800 text-zinc-400 border border-zinc-800 rounded-sm text-xs font-mono uppercase tracking-widest transition-all active:scale-[0.98] flex items-center justify-center gap-2 disabled:opacity-50">
                          <Github size={14} /> GitHub
                        </button>
                        <button onClick={() => handleOAuth('x')} disabled={authLoading} className="py-2 min-h-[2.75rem] bg-zinc-900 hover:bg-zinc-800 text-zinc-400 border border-zinc-800 rounded-sm text-xs font-mono uppercase tracking-widest transition-all active:scale-[0.98] flex items-center justify-center gap-2 disabled:opacity-50">
                          <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"/></svg> X
                        </button>
                        <button onClick={() => handleOAuth('discord')} disabled={authLoading} className="py-2 min-h-[2.75rem] bg-zinc-900 hover:bg-zinc-800 text-zinc-400 border border-zinc-800 rounded-sm text-xs font-mono uppercase tracking-widest transition-all active:scale-[0.98] flex items-center justify-center gap-2 disabled:opacity-50">
                          <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M20.317 4.37a19.791 19.791 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028c.462-.63.874-1.295 1.226-1.994a.076.076 0 0 0-.041-.106 13.107 13.107 0 0 1-1.872-.892.077.077 0 0 1-.008-.128 10.2 10.2 0 0 0 .372-.292.074.074 0 0 1 .077-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.299 12.299 0 0 1-1.873.892.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.839 19.839 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.03zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z"/></svg> Discord
                        </button>
                      </div>
                    </>
                  )}

                  <div className="flex items-center justify-center">
                    <button onClick={() => { setAuthMode(authMode === 'login' ? 'signup' : 'login'); setError(''); setSuccess(''); setAgreedToTerms(false); }} className="text-[10px] text-zinc-500 hover:text-neon-cyan font-mono uppercase tracking-widest transition-colors">
                      {authMode === 'login' ? 'Create Account' : 'Already have an account?'}
                    </button>
                  </div>

                  <p className="text-[9px] text-zinc-500 font-mono text-center leading-relaxed">
                    By continuing, you agree to our <a href="/terms" target="_blank" className="text-zinc-500 hover:text-neon-cyan underline">Terms of Service</a> and <a href="/privacy" target="_blank" className="text-zinc-500 hover:text-neon-cyan underline">Privacy Policy</a>
                  </p>
                </div>
              )}

              {/* Plans teaser */}
              <div className="border-t border-zinc-800 pt-4">
                <div className="flex items-center gap-2 text-neon-cyan mb-3">
                  <Pro size={16} />
                  <label className="text-[10px] font-bold uppercase tracking-widest font-mono">Plans</label>
                </div>
                <div className="space-y-2">
                  {PLANS.map(plan => (
                    <div key={plan.id} className="flex items-center justify-between p-3 rounded-sm content-panel">
                      <div className="flex items-center gap-2">
                        <plan.icon size={14} className={`text-${plan.color}`} />
                        <span className={`text-xs font-mono font-bold tracking-widest text-${plan.color}`}>{plan.name}</span>
                      </div>
                      <div>
                        <span className="text-sm font-bold text-fg-hi">{plan.price}</span>
                        {plan.period && <span className="text-[10px] text-zinc-600 ml-0.5">{plan.period}</span>}
                      </div>
                    </div>
                  ))}
                </div>
                <p className="text-[9px] text-zinc-600 font-mono text-center mt-2">Sign in to manage your subscription</p>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
