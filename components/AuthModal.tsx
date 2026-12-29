
import React, { useState, useEffect } from 'react';
import { trackFunnel } from '../utils/funnel';
import { LogIn, UserPlus, Github, Mail, Key, Loader2, Eye, EyeOff, ArrowLeft, AlertTriangle } from 'lucide-react';
import { Privacy } from './ui/glyphs';
import { StatusMessage } from './ui/StatusMessage';
import BrandMark from './ui/BrandMark';
import {
  signIn, signUp, signInWithOAuth, resetPassword, updatePassword,
  isSupabaseConfigured
} from '../services/supabase';
import type { User } from '@supabase/supabase-js';
import { trackAuth } from '../utils/analytics';

function isInAppBrowser(): boolean {
  const ua = navigator.userAgent || '';
  return /FBAN|FBAV|Instagram|Twitter|Line\/|wv|WebView|; wv\)/i.test(ua)
    || ((/iPhone|iPad|iPod/.test(ua) && !/Safari/.test(ua)))
    || (/Android/.test(ua) && /Version\//.test(ua) && !/Chrome/.test(ua));
}

// Full-page auth gate — shown before the app when not logged in
interface AuthGateProps {
  onAuthChange: (user: User | null) => void;
  initialMode?: 'login' | 'signup';
  /** Escape hatch back to the landing page (renders a ← Back button). */
  onBack?: () => void;
  /** A message to show up front (e.g. why an emailed auth link was rejected). */
  initialError?: string;
  /** Non-null while a password-recovery session is active: the gate shows ONLY the
   *  set-new-password form (value = the account email, may be ''). */
  recoveryEmail?: string | null;
  onRecoveryComplete?: () => void;
  onRecoveryCancel?: () => void | Promise<void>;
}

const MIN_PASSWORD_LENGTH = 8;

export const AuthGate: React.FC<AuthGateProps> = ({ onAuthChange, initialMode = 'login', onBack, initialError = '', recoveryEmail = null, onRecoveryComplete, onRecoveryCancel }) => {
  const recovering = recoveryEmail !== null;
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [recoveryDone, setRecoveryDone] = useState(false);
  const [mode, setMode] = useState<'login' | 'signup' | 'forgot'>(initialMode);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [agreedToTerms, setAgreedToTerms] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(initialError);
  const [success, setSuccess] = useState('');
  const inAppBrowser = isInAppBrowser();
  const callbackError = error && error === initialError ? error.split(/(?<=\.) /, 2) : null;
  // The notice is set after bootstrap, which can be after this gate first mounted.
  useEffect(() => { if (initialError) setError(initialError); }, [initialError]);

  const handleSetNewPassword = async () => {
    if (loading || recoveryDone) return;
    if (newPassword.length < MIN_PASSWORD_LENGTH) { setError(`Password must be at least ${MIN_PASSWORD_LENGTH} characters`); return; }
    if (newPassword !== confirmPassword) { setError('Passwords do not match'); return; }
    setLoading(true); setError('');
    try {
      await updatePassword(newPassword);
      trackAuth('password_reset');
      setRecoveryDone(true);
      setSuccess('Password updated. Signing you in…');
      setTimeout(() => onRecoveryComplete?.(), 1200);
    } catch (e: any) { setError(e.message || 'Could not update password'); }
    finally { setLoading(false); }
  };

  const handleCancelRecovery = async () => {
    if (loading || recoveryDone) return;
    setLoading(true); setError(''); setSuccess('');
    try { await onRecoveryCancel?.(); }
    finally { setLoading(false); setNewPassword(''); setConfirmPassword(''); }
  };

  useEffect(() => { trackFunnel('auth_open'); }, []); // funnel: gate shown
  const handleAuth = async () => {
    trackFunnel('auth_submit', { mode, provider: 'email' });
    if (!email || !password) { setError('Email and password required'); return; }
    if (mode === 'signup' && !agreedToTerms) { setError('You must agree to the Terms of Service and Privacy Policy'); return; }
    setLoading(true); setError('');
    try {
      if (mode === 'signup') {
        await signUp(email, password);
        trackAuth('sign_up', { method: 'email' });
        setSuccess('Account created! Check your email to confirm.');
      } else {
        const data = await signIn(email, password);
        trackAuth('sign_in', { method: 'email' });
        onAuthChange(data.user);
      }
    } catch (e: any) { setError(e.message || 'Authentication failed'); }
    finally { setLoading(false); }
  };

  const handleForgotPassword = async () => {
    if (!email) { setError('Enter your email address first'); return; }
    setLoading(true); setError('');
    try { await resetPassword(email); setSuccess('Password reset email sent! Check your inbox.'); }
    catch (e: any) { setError(e.message || 'Failed to send reset email'); }
    finally { setLoading(false); }
  };

  const handleOAuth = async (provider: 'google' | 'github' | 'x' | 'discord') => {
    trackFunnel('auth_submit', { mode: 'oauth', provider });
    setLoading(true); setError('');
    try { await signInWithOAuth(provider); }
    catch (e: any) { setError(e.message || 'OAuth failed'); setLoading(false); }
  };

  return (
    <div className="fixed inset-0 z-[300] flex justify-center overflow-y-auto bg-void-0">
      <div className="absolute inset-0 bg-grid opacity-20 pointer-events-none"></div>
      {onBack && !recovering && (
        <button type="button" onClick={onBack}
          className="absolute left-4 top-4 z-20 flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-widest text-zinc-500 transition-colors hover:text-neon-cyan">
          <ArrowLeft size={13} /> Back
        </button>
      )}

      <div className="w-full max-w-[25rem] p-8 relative z-10 my-auto">
        <div className="text-center mb-8">
          <BrandMark stacked className="text-[2.25rem] mb-3" />
          <p className="text-[10px] text-zinc-600 font-mono uppercase tracking-widest">V.1.0 // Book Decoding Interface</p>
        </div>

        {callbackError ? (
          <div role="alert" className="mb-4 flex flex-col items-center gap-1.5 text-center font-mono text-[11px] leading-5 text-neon-red">
            <AlertTriangle size={16} aria-hidden="true" />
            <div>
              {callbackError.map(line => <p key={line}>{line}</p>)}
            </div>
          </div>
        ) : error && <div className="mb-4"><StatusMessage variant="error" title={error} inline /></div>}
        {success && <div className="mb-4"><StatusMessage variant="success" title={success} inline /></div>}

        {inAppBrowser && !recovering && (
          <div className="mb-4 p-3 bg-amber-950/20 border border-amber-900/40 rounded-lg space-y-2">
            <p className="text-[11px] text-amber-400 font-mono leading-relaxed text-center">
              Open in your browser for the best experience
            </p>
            <p className="text-[9px] text-zinc-500 font-mono text-center leading-relaxed">
              Tap <span className="text-zinc-300">⋯</span> or <span className="text-zinc-300">Safari / Chrome</span> icon above to open in browser
            </p>
          </div>
        )}

        {recovering ? (
          <form className="space-y-4" onSubmit={e => { e.preventDefault(); handleSetNewPassword(); }}>
            <p className="text-xs text-zinc-500 font-mono leading-relaxed text-center">
              Set a new password{recoveryEmail ? <> for <span className="text-zinc-300 break-all">{recoveryEmail}</span></> : null}.
            </p>
            {/* Hidden username field so password managers file the new password under this account. */}
            <input type="email" name="email" autoComplete="username" value={recoveryEmail || ''} readOnly hidden />
            <div className="space-y-3">
              <div className="flex items-center gap-2 bg-void-1 border border-zinc-800 rounded px-3 py-2.5">
                <Key size={14} className="text-zinc-600 shrink-0" />
                <input id="gate-new-password" name="new-password" autoComplete="new-password" autoFocus aria-label="New password" value={newPassword} onChange={e => setNewPassword(e.target.value)} type={showPassword ? 'text' : 'password'} placeholder="new password" className="bg-transparent text-xs text-zinc-300 outline-none w-full font-mono" />
                <button type="button" onClick={() => setShowPassword(!showPassword)} aria-label={showPassword ? 'Hide password' : 'Show password'} className="!min-h-0 p-1 -my-1 text-zinc-600 hover:text-zinc-400 transition-colors shrink-0">
                  {showPassword ? <EyeOff size={14} /> : <Eye size={14} />}
                </button>
              </div>
              <div className="flex items-center gap-2 bg-void-1 border border-zinc-800 rounded px-3 py-2.5">
                <Key size={14} className="text-zinc-600 shrink-0" />
                <input id="gate-confirm-password" name="confirm-password" autoComplete="new-password" aria-label="Confirm new password" value={confirmPassword} onChange={e => setConfirmPassword(e.target.value)} type={showPassword ? 'text' : 'password'} placeholder="confirm new password" className="bg-transparent text-xs text-zinc-300 outline-none w-full font-mono" />
              </div>
            </div>
            <button type="submit" disabled={loading || recoveryDone} className="w-full min-h-[2.75rem] py-2.5 bg-neon-cyan text-[var(--on-accent)] font-bold rounded text-xs font-mono uppercase tracking-widest hover:brightness-110 transition-all disabled:opacity-50 flex items-center justify-center gap-2">
              {loading && <Loader2 size={14} className="animate-spin" />}
              Save New Password
            </button>
            <button type="button" onClick={handleCancelRecovery} disabled={loading || recoveryDone} className="w-full py-2 text-zinc-500 hover:text-neon-cyan text-[10px] font-mono uppercase tracking-widest transition-colors disabled:opacity-50">
              Cancel &amp; Sign Out
            </button>
          </form>
        ) : mode === 'forgot' ? (
          <div className="space-y-4">
            <p className="text-xs text-zinc-500 font-mono leading-relaxed text-center">
              Enter your email to receive a password reset link.
            </p>
            <div className="flex items-center gap-2 bg-void-1 border border-zinc-800 rounded px-3 py-2.5">
              <Mail size={14} className="text-zinc-600 shrink-0" />
              <input id="gate-reset-email" name="email" autoComplete="email" value={email} onChange={e => setEmail(e.target.value)} type="email" placeholder="email@example.com" className="bg-transparent text-xs text-zinc-300 outline-none w-full font-mono" onKeyDown={e => e.key === 'Enter' && handleForgotPassword()} />
            </div>
            <button onClick={handleForgotPassword} disabled={loading} className="w-full min-h-[2.75rem] py-2.5 bg-neon-cyan text-[var(--on-accent)] font-bold rounded text-xs font-mono uppercase tracking-widest hover:brightness-110 transition-all disabled:opacity-50 flex items-center justify-center gap-2">
              {loading && <Loader2 size={14} className="animate-spin" />}
              Send Reset Link
            </button>
            <button onClick={() => { setMode('login'); setError(''); setSuccess(''); }} className="w-full py-2 text-zinc-500 hover:text-neon-cyan text-[10px] font-mono uppercase tracking-widest transition-colors">
              Back to Sign In
            </button>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="space-y-3">
              <div className="flex items-center gap-2 bg-void-1 border border-zinc-800 rounded px-3 py-2.5">
                <Mail size={14} className="text-zinc-600 shrink-0" />
                <input id="gate-auth-email" name="email" autoComplete="email" value={email} onChange={e => setEmail(e.target.value)} type="email" placeholder="email@example.com" className="bg-transparent text-xs text-zinc-300 outline-none w-full font-mono" onKeyDown={e => e.key === 'Enter' && handleAuth()} />
              </div>
              <div className="flex items-center gap-2 bg-void-1 border border-zinc-800 rounded px-3 py-2.5">
                <Key size={14} className="text-zinc-600 shrink-0" />
                <input
                  id="gate-auth-password"
                  name="password"
                  autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
                  value={password}
                  onChange={e => setPassword(e.target.value)}
                  type={showPassword ? 'text' : 'password'}
                  placeholder="password"
                  className="bg-transparent text-xs text-zinc-300 outline-none w-full font-mono"
                  onKeyDown={e => e.key === 'Enter' && handleAuth()}
                />
                <button type="button" onClick={() => setShowPassword(!showPassword)} aria-label={showPassword ? 'Hide password' : 'Show password'} className="!min-h-0 p-1 -my-1 text-zinc-600 hover:text-zinc-400 transition-colors shrink-0">
                  {showPassword ? <EyeOff size={14} /> : <Eye size={14} />}
                </button>
              </div>
            </div>

            {/* Fixed-height slot so the submit button below holds the same position whether
                this row shows the login "Forgot Password?" link or the signup terms checkbox.
                !mt-3 keeps the password->button region tighter than the rest (space-y-4). */}
            <div className="min-h-[2.75rem] sm:min-h-[1.25rem] flex items-center !mt-3">
              {mode === 'login' && (
                <div className="w-full flex justify-end">
                  <button onClick={() => { setMode('forgot'); setError(''); setSuccess(''); }} className="text-[10px] text-zinc-500 hover:text-neon-cyan font-mono uppercase tracking-widest transition-colors">
                    Forgot Password?
                  </button>
                </div>
              )}

              {mode === 'signup' && (
                <label className="flex items-start gap-2 cursor-pointer">
                  <input id="gate-agree-terms" name="agree-terms" type="checkbox" checked={agreedToTerms} onChange={e => setAgreedToTerms(e.target.checked)} className="mt-0.5 accent-neon-cyan" />
                  <span className="text-[10px] text-zinc-500 font-mono leading-relaxed">
                    I agree to the{' '}
                    <a href="/terms" target="_blank" className="text-neon-cyan hover:underline">Terms of Service</a>
                    {' '}and{' '}
                    <a href="/privacy" target="_blank" className="text-neon-cyan hover:underline">Privacy Policy</a>
                  </span>
                </label>
              )}
            </div>

            <button onClick={handleAuth} disabled={loading || (mode === 'signup' && !agreedToTerms)} className="w-full min-h-[2.75rem] py-2.5 bg-neon-cyan text-[var(--on-accent)] font-bold rounded text-xs font-mono uppercase tracking-widest hover:brightness-110 transition-all disabled:opacity-50 flex items-center justify-center gap-2 !mt-3">
              {loading ? <Loader2 size={14} className="animate-spin" /> : mode === 'login' ? <LogIn size={14} /> : <UserPlus size={14} />}
              {mode === 'login' ? 'Sign In' : 'Create Account'}
            </button>

            {isSupabaseConfigured() && (
              <>
                <div className="flex items-center gap-2">
                  <div className="flex-1 h-[1px] bg-zinc-800"></div>
                  <span className="text-[10px] text-zinc-600 font-mono uppercase">or</span>
                  <div className="flex-1 h-[1px] bg-zinc-800"></div>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <button onClick={() => handleOAuth('google')} disabled={loading || inAppBrowser} className={`py-2 min-h-[2.75rem] bg-zinc-900 hover:bg-zinc-800 text-zinc-400 border border-zinc-800 rounded text-xs font-mono uppercase tracking-widest transition-all flex items-center justify-center gap-2 disabled:opacity-50 ${inAppBrowser ? 'opacity-30 cursor-not-allowed' : ''}`} title={inAppBrowser ? 'Open in browser to use Google sign-in' : ''}>
                    <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z"/><path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/><path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"/><path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"/></svg> Google
                  </button>
                  <button onClick={() => handleOAuth('github')} disabled={loading} className="py-2 min-h-[2.75rem] bg-zinc-900 hover:bg-zinc-800 text-zinc-400 border border-zinc-800 rounded text-xs font-mono uppercase tracking-widest transition-all flex items-center justify-center gap-2 disabled:opacity-50">
                    <Github size={14} /> GitHub
                  </button>
                  <button onClick={() => handleOAuth('x')} disabled={loading} className="py-2 min-h-[2.75rem] bg-zinc-900 hover:bg-zinc-800 text-zinc-400 border border-zinc-800 rounded text-xs font-mono uppercase tracking-widest transition-all flex items-center justify-center gap-2 disabled:opacity-50">
                    <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"/></svg> X
                  </button>
                  <button onClick={() => handleOAuth('discord')} disabled={loading} className="py-2 min-h-[2.75rem] bg-zinc-900 hover:bg-zinc-800 text-zinc-400 border border-zinc-800 rounded text-xs font-mono uppercase tracking-widest transition-all flex items-center justify-center gap-2 disabled:opacity-50">
                    <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M20.317 4.37a19.791 19.791 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028c.462-.63.874-1.295 1.226-1.994a.076.076 0 0 0-.041-.106 13.107 13.107 0 0 1-1.872-.892.077.077 0 0 1-.008-.128 10.2 10.2 0 0 0 .372-.292.074.074 0 0 1 .077-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.299 12.299 0 0 1-1.873.892.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.839 19.839 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.03zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z"/></svg> Discord
                  </button>
                </div>
              </>
            )}

            <div className="flex items-center justify-center">
              <button onClick={() => { setMode(mode === 'login' ? 'signup' : 'login'); setError(''); setSuccess(''); setAgreedToTerms(false); }} className="text-[10px] text-zinc-500 hover:text-neon-cyan font-mono uppercase tracking-widest transition-colors">
                {mode === 'login' ? 'Create Account' : 'Already have an account?'}
              </button>
            </div>

            {/* Always occupies space so the card is identical height in both modes (so toggling
                Sign In/Sign Up doesn't resize/re-center the card); hidden in sign-in. */}
            <p className={`text-[9px] text-zinc-500 font-mono text-center leading-relaxed ${mode === 'signup' ? '' : 'invisible'}`} aria-hidden={mode !== 'signup'}>
              By continuing, you agree to our{' '}
              <a href="/terms" target="_blank" className="text-zinc-500 hover:text-neon-cyan underline">Terms of Service</a>
              {' '}and{' '}
              <a href="/privacy" target="_blank" className="text-zinc-500 hover:text-neon-cyan underline">Privacy Policy</a>
            </p>
          </div>
        )}
      </div>
    </div>
  );
};
