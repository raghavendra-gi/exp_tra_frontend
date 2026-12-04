import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { expenseAPI } from '../api/client';
import { friendlyError } from '../utils/passwordRules';
import { AuthShell, Banner, UserIcon, ArrowIcon } from '../components/AuthBits';

/*
 * Step 1 of "forgot password": the person says who they are (username or e-mail) and the server e-mails
 * a 6-digit code and a link. The server always answers the same way, whether or not the account exists
 * or has an e-mail address, so this page can never be used to find out who has an account. That is why
 * it moves on to the next screen without saying "sent to <address>".
 */
export default function ForgotPasswordPage() {
  const navigate = useNavigate();
  const [identifier, setIdentifier] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [slow, setSlow] = useState(false);

  useEffect(() => { document.title = 'Forgot password · Expense Tracker'; }, []);

  // A sleeping free-tier server can take a while: say so instead of a silent spinner.
  useEffect(() => {
    if (!busy) { setSlow(false); return undefined; }
    const t = setTimeout(() => setSlow(true), 5000);
    return () => clearTimeout(t);
  }, [busy]);

  const submit = async (e) => {
    e.preventDefault();
    const value = identifier.trim();
    if (!value) { setError('Enter your username or e-mail address.'); return; }
    setError('');
    setBusy(true);
    try {
      await expenseAPI('/auth/forgot-password', { method: 'POST', body: JSON.stringify({ identifier: value }) });
      navigate('/reset-password', { state: { identifier: value, requested: true } });
    } catch (err) {
      setError(friendlyError(err, 'Could not send the code. Please try again.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthShell
      label="Forgot password"
      title="Forgot your password?"
      subtitle="Enter your username or e-mail. We will send a 6-digit code to the e-mail address saved on your account."
    >
      <form onSubmit={submit} noValidate>
        <div className="form-group">
          <label htmlFor="identifier">Username or e-mail</label>
          <div className="lf-field">
            <UserIcon />
            <input
              type="text"
              id="identifier"
              name="identifier"
              required
              placeholder="e.g. emp1"
              value={identifier}
              onChange={(e) => setIdentifier(e.target.value)}
              autoComplete="username"
              autoCapitalize="off"
              spellCheck={false}
              autoFocus
              disabled={busy}
            />
          </div>
        </div>

        {error && <Banner kind="error">{error}</Banner>}

        <button type="submit" className={`btn btn-primary btn-block ${busy ? 'is-busy' : ''}`} disabled={busy}>
          <span>Send code</span>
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
        <Link to="/reset-password">I already have a code</Link>
      </div>
      <p className="login-hint login-hint-center">No e-mail address on your account? Ask the Accounts team to reset your password.</p>
    </AuthShell>
  );
}
