import { useEffect, useRef, useState, type ClipboardEvent, type FormEvent, type KeyboardEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useApi } from '../api/client';
import { MOCK } from '../api/mockApi';
import type { ApiError, LoginChallenge } from '../api/types';
import { config } from '../config';
import { defaultLanding, safeNext } from '../lib/safeNext';
import { setAppSession } from '../lib/session';
import '../styles/login.css';

/*
 * Front-door sign-in: a React port of aitken-spence-login (index.html, styles.css, app.js), same
 * look and wording. Backed by OUR /api/auth/request-otp and /verify-otp: the code goes out
 * through our WF-02 workflow. On success it writes the same app-wide session as OtpGate.
 */

const MAX_ATTEMPTS = 3;
/** Pause on "You're signed in" before opening the next screen, as the original page does. */
export const REDIRECT_DELAY_MS = 1200;

type Mode = 'emp' | 'phone';
type Step = 'id' | 'otp' | 'done';

function initials(name: string) {
  return name
    .split(/\s+/)
    .map((w) => w[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();
}

/** "77 123 4567", keeping an optional leading 0. */
function formatPhone(raw: string) {
  const d = raw.replace(/\D/g, '').slice(0, 10);
  const lead = d.startsWith('0') ? '0' : '';
  const n = d.slice(lead.length);
  return lead + [n.slice(0, 2), n.slice(2, 5), n.slice(5, 9)].filter(Boolean).join(' ');
}

function LogoMark({ size, colors }: { size: [number, number]; colors: [string, string, string] }) {
  return (
    <svg viewBox="0 0 20 24" width={size[0]} height={size[1]} aria-hidden="true">
      <polygon points="10,0 0,8 10,24 20,8" fill={colors[0]} />
      <polygon points="10,0 5,8 15,8" fill={colors[1]} />
      <polygon points="5,8 15,8 10,24" fill={colors[2]} />
    </svg>
  );
}

const Arrow = () => (
  <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M5 12h14M13 6l6 6-6 6" />
  </svg>
);

export function LoginPage() {
  const api = useApi();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const next = safeNext(params.get('next'));

  const [step, setStep] = useState<Step>('id');
  const [mode, setMode] = useState<Mode>('emp');
  const [empId, setEmpId] = useState('');
  const [phone, setPhone] = useState('');
  const [idError, setIdError] = useState('');
  const [idInvalid, setIdInvalid] = useState(false);
  const [sending, setSending] = useState(false);

  const [challenge, setChallenge] = useState<LoginChallenge | null>(null);
  const [digits, setDigits] = useState<string[]>(['', '', '', '', '', '']);
  const [attempts, setAttempts] = useState(MAX_ATTEMPTS);
  const [otpError, setOtpError] = useState('');
  const [otpInvalid, setOtpInvalid] = useState(false);
  const [shake, setShake] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [resendLabel, setResendLabel] = useState('Resend code');
  const [resending, setResending] = useState(false);
  const [welcome, setWelcome] = useState('');

  const empRef = useRef<HTMLInputElement>(null);
  const phoneRef = useRef<HTMLInputElement>(null);
  const boxes = useRef<(HTMLInputElement | null)[]>([]);

  useEffect(() => {
    document.title = 'Sign in · Aitken Spence';
  }, []);
  useEffect(() => {
    if (step === 'id') (mode === 'emp' ? empRef : phoneRef).current?.focus();
    if (step === 'otp') boxes.current[0]?.focus();
  }, [step, mode]);

  const phoneDigits = () => phone.replace(/\D/g, '').replace(/^0/, '');
  const idValid = mode === 'emp' ? /^[A-Za-z0-9-]{3,20}$/.test(empId.trim()) : /^7\d{8}$/.test(phoneDigits());
  const code = digits.join('');
  const locked = attempts === 0;

  function pickMode(m: Mode) {
    setMode(m);
    setIdError('');
    setIdInvalid(false);
  }

  async function sendCode() {
    const value = mode === 'emp' ? empId.trim() : phoneDigits();
    const r = await api.loginRequestOtp({ mode, value, ...(next ? { next } : {}) });
    setChallenge(r);
    setAttempts(MAX_ATTEMPTS);
    setDigits(['', '', '', '', '', '']);
    setOtpInvalid(false);
    setOtpError('');
  }

  async function onSubmitId(e: FormEvent) {
    e.preventDefault();
    if (!idValid) {
      setIdInvalid(true);
      setIdError(mode === 'emp' ? 'Enter a valid User ID.' : 'Enter a valid Sri Lankan mobile number, e.g. 77 123 4567.');
      return;
    }
    setIdInvalid(false);
    setIdError('');
    setSending(true);
    try {
      await sendCode();
      setStep('otp');
    } catch (err) {
      const er = err as ApiError;
      if (er.code === 'NOT_FOUND') setIdInvalid(true);
      setIdError(er.code === 'NETWORK' ? 'Can’t reach the server. Check your connection and try again.' : er.message || 'We couldn’t send the code. Please try again.');
    } finally {
      setSending(false);
    }
  }

  function setDigit(i: number, raw: string) {
    const v = raw.replace(/\D/g, '').slice(-1);
    setDigits((d) => d.map((x, j) => (j === i ? v : x)));
    if (v && i < 5) boxes.current[i + 1]?.focus();
    setOtpInvalid(false);
  }

  function onKey(i: number, e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Backspace' && !digits[i] && i > 0) boxes.current[i - 1]?.focus();
    if (e.key === 'ArrowLeft' && i > 0) boxes.current[i - 1]?.focus();
    if (e.key === 'ArrowRight' && i < 5) boxes.current[i + 1]?.focus();
  }

  function onPaste(e: ClipboardEvent<HTMLInputElement>) {
    const t = e.clipboardData.getData('text').replace(/\D/g, '').slice(0, 6);
    if (!t) return;
    e.preventDefault();
    setDigits(Array.from({ length: 6 }, (_, j) => t[j] || ''));
    boxes.current[Math.min(t.length, 5)]?.focus();
  }

  async function onSubmitOtp(e: FormEvent) {
    e.preventDefault();
    if (code.length !== 6 || !challenge) return;
    setVerifying(true);
    setOtpError('');
    try {
      const r = await api.loginVerifyOtp({ challengeId: challenge.challengeId, code });
      const expiresAt = r.expiresAt ?? new Date(Date.now() + r.expiresInSeconds * 1000).toISOString();
      setAppSession({
        token: r.token,
        expiresAt,
        user: {
          role: r.user.role,
          name: r.user.name || r.user.fullName,
          email: r.user.email ?? '',
          userCode: r.user.userCode,
          ...(r.user.partner ? { partner: r.user.partner } : {}),
          ...(r.user.branch ? { branch: r.user.branch } : {}),
          ...(r.user.epfNo ? { epfNo: r.user.epfNo } : {}),
          ...(r.user.access ? { access: r.user.access } : {}),
          ...(r.user.insurer ? { insurer: r.user.insurer } : {}),
          ...(r.user.team ? { team: r.user.team } : {}),
        },
      });
      setWelcome(`Welcome, ${r.user.fullName || r.user.userCode}`);
      setStep('done');
      const target = next ?? defaultLanding(r.user.role, r.user.access);
      setTimeout(() => navigate(target, { replace: true }), REDIRECT_DELAY_MS);
    } catch (err) {
      const er = err as ApiError;
      let left = attempts;
      if (er.code === 'OTP_INCORRECT' || er.code === 'OTP_LOCKED' || er.code === 'OTP_EXPIRED') {
        left = er.code === 'OTP_INCORRECT' ? er.attemptsLeft ?? Math.max(0, attempts - 1) : 0;
        setAttempts(left);
        setOtpInvalid(true);
        setShake(true);
        setTimeout(() => setShake(false), 400);
      }
      setOtpError(
        er.code === 'OTP_INCORRECT'
          ? `That code is not correct. ${left} attempt${left === 1 ? '' : 's'} left.`
          : er.message || 'The code could not be checked. Please try again.',
      );
      setDigits(['', '', '', '', '', '']);
      if (left > 0) boxes.current[0]?.focus();
    } finally {
      setVerifying(false);
    }
  }

  async function onResend() {
    setResending(true);
    setResendLabel('Sending…');
    try {
      await sendCode();
      boxes.current[0]?.focus();
      setResendLabel('Code sent ✓');
      setTimeout(() => setResendLabel('Resend code'), 2000);
    } catch (err) {
      setResendLabel('Resend code');
      setOtpError((err as ApiError).message || 'We couldn’t send a new code. Please try again.');
    } finally {
      setResending(false);
    }
  }

  return (
    <div className="as-login">
      <div className="shell">
        <aside className="brand-panel" aria-hidden="false">
          <svg className="gem" viewBox="0 0 400 560" aria-hidden="true">
            <defs>
              <linearGradient id="g1" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" stopColor="#4A90D9" stopOpacity=".55" />
                <stop offset="1" stopColor="#1E5FA8" stopOpacity=".15" />
              </linearGradient>
              <linearGradient id="g2" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0" stopColor="#2F7BC8" stopOpacity=".45" />
                <stop offset="1" stopColor="#0E3F7A" stopOpacity=".1" />
              </linearGradient>
            </defs>
            <g stroke="#7FB2E8" strokeOpacity=".35" strokeWidth="1">
              <polygon points="210,0 0,182 105,182" fill="url(#g2)" />
              <polygon points="210,0 105,182 312,182" fill="url(#g1)" />
              <polygon points="210,0 312,182 400,120 400,182" fill="url(#g2)" />
              <polygon points="0,182 105,182 210,556" fill="url(#g2)" />
              <polygon points="105,182 312,182 210,556" fill="url(#g1)" />
              <polygon points="312,182 400,182 400,300 210,556" fill="url(#g2)" />
            </g>
          </svg>
          <div className="logo">
            <LogoMark size={[18, 22]} colors={['#5BB8F5', '#A9DBFF', '#2E8FD8']} />
            <span>Aitken Spence</span>
          </div>
          <div className="brand-copy">
            <h1>Welcome back to the team.</h1>
            <p className="lede">Sign in with your User ID or registered mobile number. We'll send a one-time code to keep your account secure.</p>
          </div>
        </aside>

        <main className="form-panel">
          <div className="logo logo-mobile">
            <LogoMark size={[16, 20]} colors={['#2E8FD8', '#5BB8F5', '#0B5CAD']} />
            <span>Aitken Spence</span>
          </div>

          {step === 'id' ? (
            <section className="card" aria-labelledby="t-id">
              <div className="icon-tile" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <circle cx="12" cy="8" r="4" />
                  <path d="M4 21c0-4 3.6-7 8-7s8 3 8 7" />
                </svg>
              </div>
              <h2 id="t-id">Sign in</h2>
              <p className="sub">Choose how you'd like to receive your one-time code.</p>

              <div className="tabs" role="tablist" aria-label="Sign in with">
                <button type="button" role="tab" aria-selected={mode === 'emp'} onClick={() => pickMode('emp')}>
                  User ID
                </button>
                <button type="button" role="tab" aria-selected={mode === 'phone'} onClick={() => pickMode('phone')}>
                  Phone number
                </button>
              </div>

              <form noValidate onSubmit={onSubmitId}>
                {mode === 'emp' ? (
                  <div className="field">
                    <label htmlFor="emp-id">User ID</label>
                    <div className={`input-wrap${idInvalid ? ' invalid' : ''}`}>
                      <span className="prefix" aria-hidden="true">
                        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                          <rect x="3" y="5" width="18" height="14" rx="2" />
                          <circle cx="9" cy="12" r="2.2" />
                          <path d="M14 10h4M14 14h3" />
                        </svg>
                      </span>
                      <input
                        ref={empRef}
                        id="emp-id"
                        name="empId"
                        type="text"
                        autoComplete="username"
                        placeholder="e.g. ASL12345"
                        maxLength={20}
                        value={empId}
                        onChange={(e) => setEmpId(e.target.value.toUpperCase())}
                      />
                    </div>
                  </div>
                ) : (
                  <div className="field">
                    <label htmlFor="phone">Mobile number</label>
                    <div className={`input-wrap${idInvalid ? ' invalid' : ''}`}>
                      <span className="prefix cc" aria-hidden="true">
                        +94
                      </span>
                      <input
                        ref={phoneRef}
                        id="phone"
                        name="phone"
                        type="tel"
                        inputMode="numeric"
                        autoComplete="tel-national"
                        placeholder="77 123 4567"
                        maxLength={12}
                        value={phone}
                        onChange={(e) => setPhone(formatPhone(e.target.value))}
                      />
                    </div>
                  </div>
                )}

                {idError ? (
                  <p className="error" role="alert">
                    {idError}
                  </p>
                ) : null}

                <button className={`btn${sending ? ' loading' : ''}`} type="submit" disabled={sending || !idValid}>
                  <span className="btn-label">Send code</span>
                  <Arrow />
                </button>
              </form>

              <p className="foot">Not registered or changed your number? Please contact HR or IT Support.</p>
            </section>
          ) : null}

          {step === 'otp' && challenge ? (
            <section className="card" aria-labelledby="t-otp">
              <div className="icon-tile" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="5" y="11" width="14" height="10" rx="2" />
                  <path d="M8 11V8a4 4 0 0 1 8 0v3" />
                </svg>
              </div>
              <h2 id="t-otp">Enter your code</h2>
              <p className="sub">We sent a 6-digit code to your registered mobile.</p>

              <div className="employee" aria-label="Employee">
                <div className="avatar" aria-hidden="true">
                  {initials(challenge.fullName || challenge.userCode)}
                </div>
                <dl>
                  <div>
                    <dt>Name</dt>
                    <dd>{challenge.fullName || '—'}</dd>
                  </div>
                  <div>
                    <dt>User ID</dt>
                    <dd>{challenge.userCode}</dd>
                  </div>
                  <div>
                    <dt>Mobile</dt>
                    <dd>{challenge.maskedPhone}</dd>
                  </div>
                </dl>
              </div>

              <form noValidate onSubmit={onSubmitOtp}>
                <div className={`otp${otpInvalid ? ' invalid' : ''}${shake ? ' shake' : ''}`} role="group" aria-label="6-digit code">
                  {digits.map((d, i) => (
                    <input
                      key={i}
                      ref={(el) => {
                        boxes.current[i] = el;
                      }}
                      inputMode="numeric"
                      autoComplete={i === 0 ? 'one-time-code' : 'off'}
                      maxLength={1}
                      aria-label={`Digit ${i + 1}`}
                      value={d}
                      disabled={locked}
                      onChange={(e) => setDigit(i, e.target.value)}
                      onKeyDown={(e) => onKey(i, e)}
                      onPaste={onPaste}
                    />
                  ))}
                </div>

                {otpError ? (
                  <p className="error" role="alert">
                    {otpError}
                  </p>
                ) : null}

                <button className={`btn${verifying ? ' loading' : ''}`} type="submit" disabled={verifying || code.length !== 6 || locked}>
                  <span className="btn-label">Verify and sign in</span>
                  <Arrow />
                </button>
              </form>

              <div className="row">
                <button type="button" className="link" onClick={() => setStep('id')}>
                  ← Change details
                </button>
                <button type="button" className="link" onClick={onResend} disabled={resending}>
                  {resendLabel}
                </button>
              </div>

              <p className="foot">The code expires in 5 minutes. You have 3 attempts.</p>
            </section>
          ) : null}

          {step === 'done' ? (
            <section className="card" aria-labelledby="t-done">
              <div className="icon-tile ok" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M5 12.5l4.5 4.5L19 7.5" />
                </svg>
              </div>
              <h2 id="t-done">{welcome || 'You’re signed in'}</h2>
              <p className="sub">Opening your portal…</p>
              <div className="spinner" aria-hidden="true" />
            </section>
          ) : null}

          <p className="secure">
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z" />
            </svg>
            Secured with one-time codes. No passwords stored.
          </p>
        </main>
      </div>
      {config.useMockApi ? (
        <p className="demo" role="note">
          Mock API · User IDs {MOCK.financeUserCode} (finance), {MOCK.insurerUserCode} (insurer) · code {MOCK.signInCode}
        </p>
      ) : null}
    </div>
  );
}
