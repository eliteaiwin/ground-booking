import { useState, useEffect, useRef, useCallback } from 'react';
import { useAuth } from '../context/AuthContext';
import { api, takeLoginNotice } from '../services/api';
import { Mail, ArrowLeft } from 'lucide-react';
import { Capacitor } from '@capacitor/core';
import { SocialLogin } from '@capgo/capacitor-social-login';
import { SignInWithApple } from '@capacitor-community/apple-sign-in';
import { getCountryCallingCode } from 'libphonenumber-js/max';
import { PhoneInput } from '@/components/PhoneInput';
import { isValidNational, lastCountry, parseSavedPhone, rememberCountry, toE164, formatNational, type CountryCode } from '@/lib/phoneNumber';

declare global {
  interface Window {
    google?: {
      accounts: {
        id: {
          initialize: (config: {
            client_id: string;
            callback: (response: { credential: string }) => void;
            auto_select?: boolean;
          }) => void;
          renderButton: (
            element: HTMLElement,
            config: { theme?: string; size?: string; width?: number; text?: string }
          ) => void;
        };
      };
    };
  }
}

const GOOGLE_CLIENT_ID = import.meta.env.VITE_GOOGLE_CLIENT_ID || '';
const APPLE_CLIENT_ID = 'com.elitedev.turfbooking';
const APPLE_SIGN_IN_AVAILABLE = Capacitor.getPlatform() === 'ios';
// Phone apps use the phone's own Google sign-in; iPhone also needs its iOS client ID (and URL scheme in Info.plist).
const GOOGLE_IOS_CLIENT_ID = import.meta.env.VITE_GOOGLE_IOS_CLIENT_ID || '';
const NATIVE_GOOGLE = Capacitor.isNativePlatform();
const GOOGLE_AVAILABLE = !!GOOGLE_CLIENT_ID && (Capacitor.getPlatform() !== 'ios' || !!GOOGLE_IOS_CLIENT_ID);
const LAST_ID = 'last_login_identifier';

const GoogleIcon = () => (
  <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
    <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/>
    <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/>
    <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/>
    <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/>
  </svg>
);

const AppleIcon = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d="M16.37 12.7c.02 2.9 2.54 3.86 2.57 3.88-.02.07-.4 1.38-1.33 2.73-.8 1.17-1.63 2.33-2.94 2.35-1.29.02-1.7-.76-3.17-.76-1.47 0-1.93.74-3.15.79-1.26.05-2.22-1.26-3.03-2.42-1.65-2.39-2.91-6.75-1.22-9.69.84-1.46 2.35-2.39 3.98-2.41 1.24-.02 2.41.84 3.17.84.76 0 2.18-1.03 3.68-.88.63.03 2.39.25 3.52 1.91-.09.06-2.1 1.23-2.08 3.66zM13.94 5.5c.67-.81 1.12-1.94 1-3.06-.97.04-2.13.64-2.83 1.45-.62.72-1.16 1.87-1.01 2.97 1.08.08 2.17-.55 2.84-1.36z"/>
  </svg>
);

/** Lime "E" mark used on the login screen and in the sidebar. */
export const BrandMark = ({ size = 64 }: { size?: number }) => (
  <div className="flex items-center justify-center bg-brand-lime font-display font-bold text-brand-deep"
    style={{ width: size, height: size, borderRadius: size * 0.28, fontSize: size * 0.47 }}>E</div>
);

interface Props {
  onSwitchToRegister?: () => void;
  onForgotPassword?: () => void;
  isAddUserMode?: boolean;
}

type LoginMode = 'phone' | 'email' | 'google';

const btnPrimary = 'h-[52px] w-full rounded-xl text-base font-bold transition-colors active:scale-[0.99] disabled:cursor-not-allowed bg-brand text-white hover:bg-brand-dark disabled:bg-[#DDE3DD] disabled:text-muted';
const btnOutline = 'flex h-12 w-full items-center justify-center gap-2.5 rounded-xl border border-[#DDE3DD] bg-white text-[15px] font-semibold text-ink transition-colors hover:bg-canvas active:bg-[#E8EDE8] disabled:opacity-60';
const fieldCls = 'h-12 w-full rounded-xl border-[1.5px] border-[#DDE3DD] bg-white px-3 text-base text-ink outline-none focus:border-brand placeholder:text-[#8A958E]';

export default function LoginPage({ isAddUserMode }: Props) {
  const { loginWithOTP, requestOTP, loginWithGoogle, loginWithApple } = useAuth();
  const last = localStorage.getItem(LAST_ID) || '';
  const lastIsEmail = last.includes('@');
  const [loginMode, setLoginMode] = useState<LoginMode>('phone');
  const [phone, setPhone] = useState<{ iso: CountryCode; national: string }>(() =>
    lastIsEmail || !last ? { iso: lastCountry(), national: '' } : parseSavedPhone(last, undefined, lastCountry()));
  const [email, setEmail] = useState(lastIsEmail ? last : '');
  const [allowed, setAllowed] = useState<string[] | null>(null);
  const [otp, setOtp] = useState('');
  const [otpSent, setOtpSent] = useState(false);
  const [otpDemo, setOtpDemo] = useState('');
  const [resendIn, setResendIn] = useState(0);
  const [info, setInfo] = useState(takeLoginNotice);
  const [isNewUser, setIsNewUser] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const googleBtnRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (resendIn <= 0) return;
    const t = setTimeout(() => setResendIn(s => s - 1), 1000);
    return () => clearTimeout(t);
  }, [resendIn]);

  useEffect(() => { api.getSmsCountries().then(r => setAllowed(r.allowed)).catch(() => {}); }, []);

  const isEmailMode = loginMode === 'email';
  const phoneValid = isValidNational(phone.national, phone.iso);
  const emailValid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
  const identifier = isEmailMode ? email.trim().toLowerCase() : toE164(phone.national, phone.iso);
  const countryCode = isEmailMode ? undefined : getCountryCallingCode(phone.iso);
  const shownId = isEmailMode ? identifier : `+${countryCode} ${formatNational(phone.national, phone.iso)}`;

  const signedIn = () => localStorage.removeItem(LAST_ID);

  const handleGoogleCallback = useCallback(async (response: { credential: string }) => {
    setError('');
    setLoading(true);
    try {
      await loginWithGoogle(response.credential);
      signedIn();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Google login failed');
    } finally {
      setLoading(false);
    }
  }, [loginWithGoogle]);

  const handleNativeGoogleLogin = async () => {
    setError('');
    setLoading(true);
    try {
      await SocialLogin.initialize({
        google: {
          webClientId: GOOGLE_CLIENT_ID,
          iOSClientId: GOOGLE_IOS_CLIENT_ID || undefined,
          iOSServerClientId: GOOGLE_CLIENT_ID,
          mode: 'online',
          // Only the ID token is needed; skips an extra Android step that can hang in a plain Capacitor activity.
          skipAuthOnlyAuthorizationAfterSignIn: true,
        },
      });
      // No scopes: email/profile are the defaults, and Android rejects any scopes on a plain Capacitor activity.
      const res = await SocialLogin.login({ provider: 'google', options: {} });
      const idToken = (res.result as { idToken?: string | null }).idToken;
      if (!idToken) throw new Error('Google did not return a sign-in token. Please try again.');
      await loginWithGoogle(idToken);
      signedIn();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : '';
      if (!/cancel/i.test(msg)) setError(msg || 'Google login failed');
    } finally {
      setLoading(false);
    }
  };

  const handleAppleLogin = async () => {
    setError('');
    setLoading(true);
    try {
      const { response } = await SignInWithApple.authorize({
        clientId: APPLE_CLIENT_ID,
        redirectURI: 'https://elite-turf-booking.fly.dev/auth/apple/callback',
        scopes: 'email name',
      });
      await loginWithApple(response.identityToken, response.givenName, response.familyName);
      signedIn();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : '';
      if (!/cancel/i.test(msg)) setError(msg || 'Apple login failed');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (loginMode !== 'google' || !GOOGLE_CLIENT_ID) return;
    const renderGoogleButton = () => {
      if (!window.google || !googleBtnRef.current) return;
      window.google.accounts.id.initialize({ client_id: GOOGLE_CLIENT_ID, callback: handleGoogleCallback });
      window.google.accounts.id.renderButton(googleBtnRef.current, { theme: 'outline', size: 'large', width: 320, text: 'signin_with' });
    };
    if (window.google) { renderGoogleButton(); return; }
    const interval = setInterval(() => {
      if (window.google) { clearInterval(interval); renderGoogleButton(); }
    }, 100);
    return () => clearInterval(interval);
  }, [loginMode, handleGoogleCallback]);

  const handleRequestOTP = async (resend?: boolean) => {
    setError('');
    setInfo('');
    if (isEmailMode ? !emailValid : !phoneValid) return;
    setLoading(true);
    try {
      const res = await requestOTP(identifier, countryCode);
      setOtpSent(true);
      setResendIn(30);
      if (resend) {
        setOtp('');
        setInfo('A new code was sent. Use the latest code; earlier ones no longer work.');
      }
      localStorage.setItem(LAST_ID, identifier);
      if (!isEmailMode) rememberCountry(phone.iso);
      setIsNewUser(Boolean(res.new_user));
      if (res.otp_demo) setOtpDemo(res.otp_demo);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to send OTP');
    } finally {
      setLoading(false);
    }
  };

  const handleOTPLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      await loginWithOTP(identifier, otp, countryCode);
      localStorage.setItem(LAST_ID, identifier);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'OTP verification failed');
    } finally {
      setLoading(false);
    }
  };

  const switchMode = (m: LoginMode) => {
    setLoginMode(m); setError(''); setOtpSent(false); setOtp(''); setOtpDemo(''); setResendIn(0); setInfo('');
  };

  const card = (
    <div className="flex flex-col gap-4" data-testid="login-card">
      <div className="flex flex-col gap-1">
        <h2 className="font-display text-xl font-bold text-ink">{otpSent ? 'Enter code' : 'Sign in'}</h2>
        <p className="text-[13px] text-muted">
          {otpSent ? <>We sent a 6-digit code to <strong className="text-ink">{shownId}</strong>.{isNewUser && " We'll create your account when you verify it."}</>
            : isEmailMode ? "We'll email you a 6-digit code." : "We'll text you a 6-digit code."}
        </p>
      </div>
      {error && <div className="rounded-xl bg-[#FEECEB] p-3 text-sm text-[#B42318]" role="alert">{error}</div>}
      {info && <div className="rounded-xl bg-brand-soft p-3 text-sm text-[#0E6B35]" data-testid="login-info">{info}</div>}

      {loginMode === 'google' ? (
        <div className="flex flex-col items-center gap-4 py-2">
          <div ref={googleBtnRef} className="flex justify-center" />
          {loading && <p className="text-sm text-muted">Signing in with Google...</p>}
          <button type="button" onClick={() => switchMode('phone')} className="flex h-11 items-center gap-1 text-sm font-semibold text-brand-dark">
            <ArrowLeft size={16} /> Other ways to sign in
          </button>
        </div>
      ) : !otpSent ? (
        <>
          {isEmailMode ? (
            <div className="flex flex-col gap-1.5">
              <label htmlFor="login-email" className="text-[13px] font-semibold text-[#2F3B33]">Email</label>
              <input id="login-email" type="email" inputMode="email" autoComplete="email" value={email} placeholder="you@example.com"
                onChange={e => setEmail(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') void handleRequestOTP(); }}
                className={fieldCls} data-testid="email-input" />
            </div>
          ) : (
            <div className="flex flex-col gap-1.5">
              <label htmlFor="phone" className="text-[13px] font-semibold text-[#2F3B33]">Mobile number</label>
              <PhoneInput iso={phone.iso} national={phone.national} onChange={setPhone} allowed={allowed} />
            </div>
          )}
          <button type="button" className={btnPrimary} data-testid="send-code"
            disabled={loading || (isEmailMode ? !emailValid : !phoneValid)} onClick={() => handleRequestOTP()}>
            {loading ? 'Sending code...' : 'Send code'}
          </button>
          <div className="flex items-center gap-2.5 text-xs text-[#6B766F]"><span className="h-px flex-1 bg-line" />or<span className="h-px flex-1 bg-line" /></div>
          {APPLE_SIGN_IN_AVAILABLE && (
            <button type="button" className={btnOutline} onClick={handleAppleLogin} disabled={loading}><AppleIcon /> Sign in with Apple</button>
          )}
          {GOOGLE_AVAILABLE && (
            <button type="button" className={btnOutline} disabled={loading} data-testid="google-login"
              onClick={NATIVE_GOOGLE ? handleNativeGoogleLogin : () => switchMode('google')}><GoogleIcon /> Continue with Google</button>
          )}
          {isEmailMode
            ? <button type="button" className={btnOutline} onClick={() => switchMode('phone')} data-testid="phone-login">Continue with mobile number</button>
            : <button type="button" className={btnOutline} onClick={() => switchMode('email')} data-testid="email-login"><Mail size={18} /> Continue with email</button>}
        </>
      ) : (
        <form onSubmit={handleOTPLogin} className="flex flex-col gap-4">
          {otpDemo && <div className="rounded-xl bg-canvas p-3 text-sm text-ink">Demo code: <strong>{otpDemo}</strong></div>}
          <div className="flex flex-col gap-1.5">
            <label htmlFor="otp" className="text-[13px] font-semibold text-[#2F3B33]">6-digit code</label>
            <input id="otp" type="text" inputMode="numeric" autoComplete="one-time-code" placeholder="••••••" autoFocus
              value={otp} onChange={e => setOtp(e.target.value.replace(/\D/g, '').slice(0, 6))} maxLength={6} required
              className={`${fieldCls} text-center text-xl tracking-[0.4em]`} />
          </div>
          <button type="submit" className={btnPrimary} disabled={loading || otp.length !== 6}>
            {loading ? 'Verifying...' : 'Verify and sign in'}
          </button>
          <button type="button" data-testid="resend-code" onClick={() => handleRequestOTP(true)} disabled={resendIn > 0 || loading}
            className="h-11 text-sm font-semibold text-brand-dark disabled:font-medium disabled:text-muted">
            {resendIn > 0 ? `Resend code in ${resendIn}s` : 'Resend code'}
          </button>
          <button type="button" onClick={() => { setOtpSent(false); setOtpDemo(''); setOtp(''); setIsNewUser(false); setResendIn(0); setInfo(''); }}
            className="-mt-3 h-11 text-sm font-semibold text-brand-dark">
            {isEmailMode ? 'Change email' : 'Change mobile number'}
          </button>
        </form>
      )}
      <p className="text-center text-xs leading-[18px] text-muted">By continuing you agree to the Terms and Privacy Policy.</p>
    </div>
  );

  if (isAddUserMode) return <div className="p-5">{card}</div>;

  const turf = 'repeating-linear-gradient(90deg, #1B6B3A 0 32px, #17603A 32px 64px)';
  return (
    <div className="min-h-screen bg-canvas font-sans text-ink xl:flex" data-testid="login-page">
      {/* Phone and tablet: turf header with the card overlapping it */}
      <div className="xl:hidden">
        <div className="flex h-[300px] flex-col items-center justify-center gap-3 text-white" style={{ background: turf, paddingTop: 'var(--sat, 0px)' }}>
          <BrandMark />
          <h1 className="font-display text-[26px] font-bold">Elite Turf Booking</h1>
          <span className="text-sm text-[#DCEBE1]">Find a game. Book your spot.</span>
        </div>
        <div className="relative mx-4 -mt-7 max-w-[420px] rounded-3xl bg-white px-5 py-6 shadow-lift sm:mx-auto">{card}</div>
        <div className="h-8" />
      </div>
      {/* Desktop: split screen */}
      <div className="relative hidden w-1/2 flex-col justify-between p-14 text-white xl:flex" style={{ background: turf }}>
        <div className="flex items-center gap-3"><BrandMark size={48} /><span className="font-display text-xl font-bold">Elite Turf Booking</span></div>
        <div className="max-w-[520px]">
          <h1 className="font-display text-[56px] font-bold leading-[1.08]">Find a game.<br />Book your spot.</h1>
          <p className="mt-5 text-lg leading-relaxed text-[#DCEBE1]">Join weekly football games at grounds near you. Waitlist, payments and chat in one place.</p>
        </div>
        <div className="flex gap-3">
          {['Weekly games', 'Fair waitlist', 'Split payments'].map(t => (
            <span key={t} className="rounded-full bg-[rgba(15,26,20,0.35)] px-4 py-2 text-sm font-semibold">{t}</span>
          ))}
        </div>
      </div>
      <div className="hidden w-1/2 items-center justify-center p-10 xl:flex">
        <div className="w-full max-w-[420px] rounded-3xl bg-white p-8 shadow-lift">{card}</div>
      </div>
    </div>
  );
}
