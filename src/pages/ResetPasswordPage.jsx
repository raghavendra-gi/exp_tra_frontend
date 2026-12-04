import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../AuthContext';
import { useToast } from '../context/ToastContext';
import { expenseAPI } from '../api/client';
import { cleanCode, friendlyError, passwordProblem, PASSWORD_MIN } from '../utils/passwordRules';
import { AuthShell, Banner, PasswordField, UserIcon, CodeIcon, ArrowIcon } from '../components/AuthBits';

/*
 * Step 2 of "forgot password". Two ways in, both from the same e-mail:
 *   • the LINK     …/#/reset-password?token=…   -> only the new password is asked for
 *   • the CODE     typed here (6 digits)        -> username/e-mail + code + new password
 * Using either one cancels the other, and a new request cancels the older ones (the server enforces this).
 * Failures are shown in plain words; the server never says whether an account exists.
 */
const RESEND_SECONDS = 60;                // the server sends at most one e-mail a minute per account
const SENT_NOTICE = 'If an account matches, a 6-digit code was sent to its e-mail address. It works for 15 minutes. Check your Spam folder too.';
const RESENT_NOTICE = 'If an account matches, a new code was sent. Use the newest e-mail: older codes stop working.';

export default function ResetPasswordPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const [params] = useSearchParams();
  const toast = useToast();
  const { user, logout } = useAuth();

  const token = (params.get('token') || '').trim();
  const viaLink = token.length > 0;
  const requested = !!location.state?.requested;

  const [identifier, setIdentifier] = useState(location.state?.identifier || '');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState(requested ? SENT_NOTICE : '');
  const [busy, setBusy] = useState(false);
  const [resending, setResending] = useState(false);
  const [wait, setWait] = useState(requested ? RESEND_SECONDS : 0);
  const [slow, setSlow] = useState(false);

  useEffect(() => { document.title = 'Reset password · Expense Tracker'; }, []);

  useEffect(() => {
    if (wait <= 0) return undefined;
    const t = setTimeout(() => setWait((s) => s - 1), 1000);
    return () => clearTimeout(t);
  }, [wait]);

  useEffect(() => {
    if (!busy) { setSlow(false); return undefined; }
    const t = setTimeout(() => setSlow(true), 5000);
    return () => clearTimeout(t);
  }, [busy]);

  const resend = async () => {
    const value = identifier.trim();
    if (!value) { setError('Enter your username or e-mail first, then ask for a new code.'); return; }
    setError('');
    setResending(true);
    try {
      await expenseAPI('/auth/forgot-password', { method: 'POST', body: JSON.stringify({ identifier: value }) });
      setNotice(RESENT_NOTICE);
      setWait(RESEND_SECONDS);
    } catch (err) {
      setError(friendlyError(err, 'Could not send a new code. Please try again.'));
    } finally {
      setResending(false);
    }
  };

  const submit = async (e) => {
    e.preventDefault();
    setError('');
    setNotice('');

    if (!viaLink) {
      if (!identifier.trim()) { setError('Enter your username or e-mail address.'); return; }
      if (cleanCode(code).length !== 6) { setError('Enter the 6-digit code from the e-mail.'); return; }
    }
    const problem = passwordProblem(password);
    if (problem) { setError(problem); return; }
    if (password !== confirm) { setError('The two passwords do not match.'); return; }

    setBusy(true);
    try {
      const body = viaLink
        ? { token, new_password: password }
        : { identifier: identifier.trim(), code: cleanCode(code), new_password: password };
      await expenseAPI('/auth/reset-password', { method: 'POST', body: JSON.stringify(body) });
      if (user) await logout();                    // someone else was signed in on this device: start clean
      toast('Password updated. Sign in with your new password.', 'success');
      navigate('/login', { replace: true });
    } catch (err) {
      setError(friendlyError(err, 'Could not reset the password. Please try again.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthShell
      label="Reset password"
      title={viaLink ? 'Choose a new password' : 'Enter your code'}
      subtitle={viaLink
        ? 'Pick a new password for your account.'
        : 'Type the 6-digit code from the e-mail, then choose a new password.'}
    >
      <form onSubmit={submit} noValidate>
        {notice && <Banner kind="info">{notice}</Banner>}

        {!viaLink && (
          <>
            <div className="form-group">
              <label htmlFor="rp-identifier">Username or e-mail</label>
              <div className="lf-field">
                <UserIcon />
                <input
                  type="text"
                  id="rp-identifier"
                  name="identifier"
                  required
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  autoComplete="username"
                  autoCapitalize="off"
                  spellCheck={false}
                  autoFocus={!identifier}
                  disabled={busy}
                />
              </div>
            </div>

            <div className="form-group">
              <label htmlFor="rp-code">6-digit code</label>
              <div className="lf-field">
                <CodeIcon />
                <input
                  type="text"
                  id="rp-code"
                  name="code"
                  className="otp-input"
                  required
                  inputMode="numeric"
                  pattern="[0-9]*"
                  maxLength={6}
                  placeholder="000000"
                  value={code}
                  onChange={(e) => setCode(cleanCode(e.target.value))}
                  autoComplete="one-time-code"
                  autoFocus={!!identifier}
                  disabled={busy}
                />
              </div>
            </div>
          </>
        )}

        <PasswordField
          id="rp-password"
          label="New password"
          value={password}
          onChange={setPassword}
          disabled={busy}
          autoFocus={viaLink}
          describedBy="rp-hint"
        />
        <p className="login-hint" id="rp-hint">At least {PASSWORD_MIN} characters.</p>
        <PasswordField
          id="rp-confirm"
          label="Confirm new password"
          value={confirm}
          onChange={setConfirm}
          disabled={busy}
        />

        {error && <Banner kind="error">{error}</Banner>}

        <button type="submit" className={`btn btn-primary btn-block ${busy ? 'is-busy' : ''}`} disabled={busy}>
          <span>Update password</span>
          <ArrowIcon />
        </button>
        {slow && (
          <p className="login-slow" role="status">
            Starting the server. This can take up to a minute the first time today.
          </p>
        )}
      </form>

      <div className="login-alt">
        <Link to="/login">Back to sign in</Link>
        {viaLink ? (
          <Link to="/forgot-password">Request a new code</Link>
        ) : (
          <button type="button" className="login-linkbtn" onClick={resend} disabled={wait > 0 || resending || busy}>
            {wait > 0 ? `Send a new code in ${wait}s` : 'Send a new code'}
          </button>
        )}
      </div>
    </AuthShell>
  );
}
