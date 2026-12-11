import { useEffect, useState } from 'react';
import GlobalHeader from '../GlobalHeader';
import Footer from '../Footer';
import AdminIcon from './AdminIcon';
import logo from '../data/Logo.png';
import { route } from '../config/routes';
import { authApi, setAuthToken } from '../config/api';
import { dashboardPathForRole, ROLES } from '../data/demoStore';

const isValidNewPassword = (password) => password.length >= 4
  && password.length <= 12
  && /[\p{L}\p{N}]/u.test(password);

// AdminLogin is the dedicated entry point for staff (/admin/login).
//
// It intentionally does NOT offer a role picker: unlike the public login screen,
// the admin portal only ever authenticates the ADMIN role (see authenticateAdmin
// in the demo store). This mirrors how a real deployment would expose a separate
// staff sign-in rather than a public role switcher.

const navigate = (href) => { window.location.href = route(href); };

function AdminLogin({ onLogin, isModal = false, onClose }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [showForgot, setShowForgot] = useState(false);
  const [forgotSent, setForgotSent] = useState(false);
  const [resetCode, setResetCode] = useState('');
  const [newPassword, setNewPassword] = useState('');

  useEffect(() => {
    if (!isModal) return undefined;
    const previousOverflow = document.body.style.overflow;
    const closeOnEscape = (event) => {
      if (event.key === 'Escape') onClose?.();
    };
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', closeOnEscape);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', closeOnEscape);
    };
  }, [isModal, onClose]);

  const requestReset = async () => {
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) {
      setError('Enter a valid email address first.');
      return;
    }
    setError('');
    try {
      await authApi.requestPasswordReset(email.trim().toLowerCase());
      setForgotSent(true);
    } catch (requestError) {
      setError(requestError.message || 'Unable to request a reset code.');
    }
  };

  const resetPassword = async (event) => {
    event.preventDefault();
    if (!isValidNewPassword(newPassword)) {
      setError('Password must be 4 to 12 characters and include at least one letter or number.');
      return;
    }
    setError('');
    try {
      const result = await authApi.resetPassword({
        email: email.trim().toLowerCase(),
        code: resetCode,
        password: newPassword,
      });
      setError(result.message);
      setShowForgot(false);
      setForgotSent(false);
      setPassword('');
    } catch (requestError) {
      setError(requestError.message || 'Unable to reset the password.');
    }
  };

  const completeLogin = (user) => {
    const nextSession = {
      userId: user.id,
      role: user.role,
      email: user.email,
      profile: user,
      issuedAt: new Date().toISOString(),
    };
    setAuthToken(true);
    if (onLogin) onLogin(nextSession);
    navigate(dashboardPathForRole(ROLES.ADMIN));
  };

  const submit = async (event) => {
    event.preventDefault();

    const normalizedEmail = email.trim().toLowerCase();
    if (!normalizedEmail) { setError('Email is required.'); return; }
    if (!/^\S+@\S+\.\S+$/.test(normalizedEmail)) { setError('Please enter a valid email address.'); return; }
    if (!password) { setError('Password is required.'); return; }

    setIsSubmitting(true);
    setError('');

    try {
      const result = await authApi.login({ email: normalizedEmail, password, role: ROLES.ADMIN });
      if (!result?.csrfToken || result.user?.role !== ROLES.ADMIN) {
        throw new Error('The backend did not return an administrator session.');
      }

      completeLogin(result.user);
    } catch (error) {
      if (error.code === 'ACCOUNT_TYPE_MISMATCH') {
        setError('These credentials are not for an administrator account. Choose the matching account type on the public login page.');
        return;
      }
      setError(error?.message || 'Unable to sign in. Please try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const card = (
    <section className="admin-auth-card" aria-labelledby="admin-login-title">
          <header className="admin-auth-head">
            <img className="admin-auth-logo" src={logo} alt="CLIFT" />
            <span className="section-kicker">ADMIN PORTAL</span>
          </header>

          <div className="admin-auth-copy">
            <h1 id="admin-login-title">Welcome back, Admin</h1>
            <p>Sign in with your administrator credentials to manage the CLIFT platform.</p>
          </div>

          <form className="admin-auth-form" onSubmit={submit} noValidate>
            <label className="form-field">
              <span>Email Address<b>*</b></span>
              <input
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                placeholder="admin@example.com"
                autoComplete="username"
                required
              />
            </label>
            <label className="form-field">
              <span>Password<b>*</b></span>
              <div className="password-field">
                <input
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  placeholder="Enter your password"
                  autoComplete="current-password"
                  required
                />
                <button
                  type="button"
                  className="password-toggle"
                  onClick={() => setShowPassword((value) => !value)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                >
                  {showPassword ? 'Hide' : 'Show'}
                </button>
              </div>
            </label>

            {error && <p className="admin-auth-error" role="alert" aria-live="polite">{error}</p>}

            <div className="admin-auth-row">
              <button type="button" className="admin-link-btn" onClick={() => { setShowForgot(true); setForgotSent(false); setError(''); }}>
                Forgot password?
              </button>
            </div>

            <button type="submit" className="btn btn-primary admin-auth-submit" disabled={isSubmitting}>
              {isSubmitting ? 'PLEASE WAIT...' : 'SIGN IN'}
              {!isSubmitting && <span aria-hidden="true">→</span>}
            </button>
          </form>

          {showForgot && (
            <div className="admin-forgot-note" role="status">
              <AdminIcon name="bell" size={16} />
              {forgotSent ? (
                <form onSubmit={resetPassword}>
                  <p>If an active account matches, a reset code has been sent.</p>
                  <label className="form-field"><span>Reset code</span><input value={resetCode} onChange={(event) => setResetCode(event.target.value.replace(/\D/g, '').slice(0, 6))} autoComplete="one-time-code" required /></label>
                  <label className="form-field"><span>New password</span><input type="password" value={newPassword} onChange={(event) => setNewPassword(event.target.value)} minLength={4} maxLength={12} autoComplete="new-password" required /></label>
                  <button type="submit" className="admin-link-btn">Update password</button>
                </form>
              ) : (
                <span>
                  Request a one-time reset code by email.
                  <button type="button" className="admin-link-btn" onClick={requestReset}>Request reset code</button>
                </span>
              )}
            </div>
          )}

          <p className="admin-auth-footnote">
            <AdminIcon name="shield" size={14} /> This is a restricted area for platform administrators.
          </p>
    </section>
  );

  if (isModal) {
    return (
      <div className="login-modal-backdrop admin-login-backdrop" onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose?.();
      }}>
        <section className="login-modal-dialog admin-login-dialog" role="dialog" aria-modal="true" aria-labelledby="admin-login-title">
          <button type="button" className="popup-close-button login-modal-close" onClick={onClose} aria-label="Close" title="Close">×</button>
          <main className="admin-auth-main admin-auth-modal-main">{card}</main>
        </section>
      </div>
    );
  }

  return (
    <div className="admin-auth-page">
      <GlobalHeader />
      <main className="admin-auth-main">{card}</main>
      <Footer />
    </div>
  );
}

export default AdminLogin;