import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { authApi, bookingApi, getAuthToken, matchApi, paymentApi, registrationApi, setAuthToken, staffApi, tournamentApi, turfApi, turfPlayerRequestApi } from './config/api';
import { normalizePath, route } from './config/routes';
import {
  buildPaymentReturnUrl,
  getPendingTournamentPaymentId,
  startTournamentCheckout,
  verifyPendingTournamentPayment,
} from './utils/paymentCheckout';
import { sports } from './data/homeData';
import logo from './data/Logo.png';
import { maskBankAccountNumber, normalizeStaffBankDetails } from './data/staffBankDetails';
import GlobalHeader from './GlobalHeader';
import Footer from './Footer';
import ConnectedOwnerDashboard from './OwnerDashboard';
import PlayerTeams from './PlayerTeams';
import AdminIcon from './admin/AdminIcon';
import AdminLogin from './admin/AdminLogin';
import AdminPage from './admin/AdminPage';
import { adaptMatch, adaptTournament, adaptTurf } from './config/resourceAdapters';
import {
  calculateAge,
  checkAdminAccess,
  dashboardPathForRole,
  LOGIN_ROLES,
  ROLES,
} from './data/demoStore';
import { Toast } from './admin/AdminUI';
import AccountNotifications from './AccountNotifications';
import { PaginatedList } from './components/Pagination';
import { getTournamentDisplayStatus, getTournamentTimeline, isTournamentCurrentlyVisible } from './data/tournamentTimeline';

const PASSWORD_POLICY_MESSAGE = 'Password must be 4 to 12 characters and include at least one letter or number.';
const isValidNewPassword = (password) => password.length >= 4
  && password.length <= 12
  && /[\p{L}\p{N}]/u.test(password);
const GOOGLE_SIGNUP_PROFILE_KEY = 'cliftGoogleSignupProfile';

const readGoogleSignupProfile = () => {
  try {
    const profile = JSON.parse(sessionStorage.getItem(GOOGLE_SIGNUP_PROFILE_KEY) || 'null');
    if (typeof profile?.email !== 'string' || typeof profile?.fullName !== 'string') return {};
    return { email: profile.email, fullName: profile.fullName };
  } catch {
    return {};
  }
};

const useGoogleSignupProfile = () => {
  const [profile] = useState(readGoogleSignupProfile);
  useEffect(() => {
    try { sessionStorage.removeItem(GOOGLE_SIGNUP_PROFILE_KEY); } catch {}
  }, []);
  return profile;
};

const appNav = [
  { label: 'Dashboard', href: '/player/dashboard' },
  { label: 'My Teams', href: '/player/dashboard#player-teams' },
  { label: 'My Profile', href: '/player/profile' },
  { label: 'Find Turf', href: '/player/dashboard#find-turf' },
  { label: 'Tournaments', href: '/player/dashboard#player-team-tournaments' },
];

const blankForm = {
  firstName: '', surname: '', dob: '', mobile: '', email: '', password: '',
  house: '', street: '', landmark: '', city: '', state: '', pincode: '', sports: [], sportIds: [], selectedTurfIds: [], profileImage: '',
};

const getPlayerGames = (player) => {
  const values = [player?.sports, player?.games, player?.sportIds].find((items) => Array.isArray(items) && items.length)
    || [player?.sportId];
  return [...new Set(values.filter(Boolean).map((value) => {
    const game = sports.find((item) => item.id === value || item.name.toLowerCase() === String(value).toLowerCase());
    return game?.name || String(value);
  }))];
};

const getPlayerTurfIds = (player) => [...new Set(
  (Array.isArray(player?.selectedTurfIds) && player.selectedTurfIds.length
    ? player.selectedTurfIds
    : [player?.selectedTurfId]).filter(Boolean),
)];

const turfSupportsSport = (turf, sportName) => (turf?.sports || []).some(
  (name) => String(name).toLowerCase() === String(sportName).toLowerCase(),
);

const getGameTurfSelections = (sportNames, turfIds, turfs) => sportNames.flatMap((sportName) => {
  const sport = sports.find((item) => item.name === sportName);
  return turfIds
    .map((turfId) => turfs.find((turf) => String(turf.id) === String(turfId)))
    .filter((turf) => turf && turfSupportsSport(turf, sportName))
    .map((turf) => ({ sportId: sport?.id || sportName, sportName, turfId: turf.id }));
});

const sanitizeSessionProfile = (profile) => {
  if (!profile || typeof profile !== 'object') return null;
  const nextProfile = { ...profile };
  delete nextProfile.password;
  delete nextProfile.confirmPassword;
  if (nextProfile.profile && typeof nextProfile.profile === 'object') {
    nextProfile.profile = { ...nextProfile.profile };
    delete nextProfile.profile.bankDetails;
  }
  return nextProfile;
};

const sessionRoleToStateCollection = {
  [ROLES.PLAYER]: 'players',
  [ROLES.TURF_OWNER]: 'owners',
  [ROLES.SCORER]: 'scorers',
  [ROLES.COACH]: 'coaches',
  [ROLES.ADMIN]: 'admins',
};

const stateAccountFromSession = (session) => {
  const profile = session?.profile;
  if (!profile) return null;
  const id = profile.id || session.userId;
  const common = {
    id,
    role: session.role,
    email: profile.email || session.email,
    active: profile.active !== false,
    createdAt: profile.createdAt || session.issuedAt,
  };

  if (session.role === ROLES.PLAYER) {
    return {
      ...common,
      firstName: profile.profile?.firstName || profile.fullName?.split(' ')[0] || '',
      surname: profile.profile?.surname || profile.fullName?.split(' ').slice(1).join(' ') || '',
      ...profile.profile,
      mobile: profile.phone || '',
    };
  }
  if (session.role === ROLES.TURF_OWNER) {
    return {
      ...common,
      name: profile.fullName,
      mobile: profile.phone || '',
      ...(profile.profile || {}),
      turfIds: session.turf ? [session.turf.id] : [],
    };
  }
  return {
    ...common,
    name: profile.fullName,
    fullName: profile.fullName,
    mobile: profile.phone || '',
    ...(profile.profile || {}),
  };
};

const staffProfilePhoto = (profile) => profile?.profilePhoto || profile?.profile?.profilePhoto || '';

const stateForSession = (session) => {
  const state = {
    players: [], owners: [], scorers: [], coaches: [], admins: [],
    registeredTurfs: [], requests: [], matches: [], tournaments: [],
    teams: [], registrations: [], activities: [],
  };
  const collectionName = sessionRoleToStateCollection[session?.role];
  const account = stateAccountFromSession(session);
  if (!collectionName || !account) return state;
  state[collectionName] = [account];
  return state;
};

const resolvePlayerForSession = (state, session) => {
  if (!state || !session) return null;
  const sessionEmail = String(session.email || '').trim().toLowerCase();
  return (state.players || []).find((player) => (
    player.id === session.userId
    || String(player.email || '').trim().toLowerCase() === sessionEmail
    || String(player.email || '').trim().toLowerCase() === String(session.userId || '').trim().toLowerCase()
  )) || null;
};

function RegistrationTermsReminder({ children }) {
  const [isOpen, setIsOpen] = useState(false);
  const viewButtonRef = useRef(null);
  const closeButtonRef = useRef(null);

  useEffect(() => {
    const timer = window.setTimeout(() => setIsOpen(true), 2000);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (!isOpen) return undefined;
    const previousOverflow = document.body.style.overflow;
    const previouslyFocused = document.activeElement;
    document.body.style.overflow = 'hidden';

    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        setIsOpen(false);
        return;
      }
      if (event.key !== 'Tab') return;

      const firstButton = viewButtonRef.current;
      const lastButton = closeButtonRef.current;
      if (event.shiftKey && document.activeElement === firstButton) {
        event.preventDefault();
        lastButton?.focus();
      } else if (!event.shiftKey && document.activeElement === lastButton) {
        event.preventDefault();
        firstButton?.focus();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    closeButtonRef.current?.focus({ preventScroll: true });

    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.body.style.overflow = previousOverflow;
      previouslyFocused?.focus?.({ preventScroll: true });
    };
  }, [isOpen]);

  return (
    <>
      {children}
      {isOpen && createPortal(
        <div className="terms-reminder-backdrop">
          <section
            className="terms-reminder-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="terms-reminder-title"
            aria-describedby="terms-reminder-description"
          >
            <span className="section-kicker">BEFORE YOU REGISTER</span>
            <h2 id="terms-reminder-title">A quick note before you continue</h2>
            <p className="terms-reminder-copy" id="terms-reminder-description">
              Please read the <strong>Terms &amp; Conditions</strong> before completing your registration.
            </p>
            <div className="terms-reminder-actions">
              <a ref={viewButtonRef} className="btn btn-primary" href={route('/terms-and-conditions')}>View</a>
              <button ref={closeButtonRef} type="button" className="terms-reminder-close" onClick={() => setIsOpen(false)}>Close</button>
            </div>
          </section>
        </div>,
        document.body
      )}
    </>
  );
}

const navigate = (href) => {
  window.location.href = route(href);
};
const navigatePlayer = (href) => {
  const target = route(href);
  const targetUrl = new URL(target, window.location.href);
  if (targetUrl.href === window.location.href) {
    const targetId = targetUrl.hash.slice(1);
    if (targetId) {
      document.getElementById(targetId)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } else {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
    return;
  }
  window.history.pushState({}, '', target);
  window.dispatchEvent(new Event('clift:player-navigation'));
};
const closeAdminLogin = () => navigate('/');

const formatDate = (value) => {
  if (!value) return '';
  const dateValue = /^\d{4}-\d{2}-\d{2}$/.test(String(value)) ? `${value}T00:00:00` : value;
  return new Date(dateValue).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
};

const compressImage = (file) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => {
    const image = new Image();
    image.onload = () => {
      const scale = Math.min(1, 720 / Math.max(image.width, image.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(image.width * scale);
      canvas.height = Math.round(image.height * scale);
      canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
      resolve(canvas.toDataURL('image/jpeg', 0.78));
    };
    image.onerror = reject;
    image.src = reader.result;
  };
  reader.onerror = reject;
  reader.readAsDataURL(file);
});

const compressStaffProfilePhoto = (file) => new Promise((resolve, reject) => {
  if (!file.type.startsWith('image/')) {
    reject(new Error('Choose an image file for your profile photo.'));
    return;
  }
  if (file.size > 10_000_000) {
    reject(new Error('Choose an image smaller than 10 MB.'));
    return;
  }
  const reader = new FileReader();
  reader.onload = () => {
    const image = new Image();
    image.onload = () => {
      const canvas = document.createElement('canvas');
      const scale = Math.min(1, 480 / Math.max(image.width, image.height));
      canvas.width = Math.max(1, Math.round(image.width * scale));
      canvas.height = Math.max(1, Math.round(image.height * scale));
      const context = canvas.getContext('2d');
      if (!context) {
        reject(new Error('Unable to process this profile photo.'));
        return;
      }
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      let quality = 0.78;
      let photo = canvas.toDataURL('image/jpeg', quality);
      while (photo.length > 400_000 && quality > 0.4) {
        quality -= 0.08;
        photo = canvas.toDataURL('image/jpeg', quality);
      }
      if (photo.length > 400_000) {
        reject(new Error('This photo is too detailed. Choose a smaller image.'));
        return;
      }
      resolve(photo);
    };
    image.onerror = () => reject(new Error('This profile photo could not be opened.'));
    image.src = reader.result;
  };
  reader.onerror = () => reject(new Error('Unable to read this profile photo.'));
  reader.readAsDataURL(file);
});

function PlayerApp() {
  const [routeLocation, setRouteLocation] = useState(() => (
    `${window.location.pathname}${window.location.search}${window.location.hash}`
  ));
  const path = normalizePath(new URL(routeLocation, window.location.origin).pathname);
  const [session, setCurrentSession] = useState(null);
  const [sessionStatus, setSessionStatus] = useState('loading');
  const sessionRevision = useRef(0);
  const [state, setState] = useState(() => stateForSession(session));
  const refresh = () => setState(stateForSession(session));
  const acceptSession = (nextSession) => {
    sessionRevision.current += 1;
    setAuthToken(true);
    setCurrentSession(nextSession);
    setState(stateForSession(nextSession));
    setSessionStatus('authenticated');
  };

  useEffect(() => {
    let active = true;
    const revisionAtStart = sessionRevision.current;
    authApi.me().then(({ user, turf }) => {
      if (!active || revisionAtStart !== sessionRevision.current) return;
      if (!user) {
        setCurrentSession(null);
        setState(stateForSession(null));
        setSessionStatus('unauthenticated');
        return;
      }
      const restoredSession = {
        userId: user.id,
        role: user.role,
        email: user.email,
        profile: user,
        turf: turf || null,
        turfId: turf?.id,
        issuedAt: new Date().toISOString(),
      };
      acceptSession(restoredSession);
    }).catch((error) => {
      if (!active || revisionAtStart !== sessionRevision.current) return;
      setAuthToken(false);
      setCurrentSession(null);
      setState(stateForSession(null));
      setSessionStatus(error.status === 401 ? 'unauthenticated' : 'error');
    });
    return () => { active = false; };
  }, []);
  const logout = async () => {
    try {
      await authApi.logout();
    } finally {
      setAuthToken(null);
      setCurrentSession(null);
      setState(stateForSession(null));
      navigate('/login');
    }
  };
  const updateSessionProfile = (user) => {
    const updatedSession = { ...session, email: user.email, profile: user };
    setCurrentSession(updatedSession);
    setState(stateForSession(updatedSession));
  };

  useEffect(() => {
    const updateRoute = () => setRouteLocation(
      `${window.location.pathname}${window.location.search}${window.location.hash}`
    );
    window.addEventListener('clift:player-navigation', updateRoute);
    window.addEventListener('popstate', updateRoute);
    return () => {
      window.removeEventListener('clift:player-navigation', updateRoute);
      window.removeEventListener('popstate', updateRoute);
    };
  }, []);

  useEffect(() => {
    const targetId = new URL(routeLocation, window.location.origin).hash.slice(1);
    if (targetId) {
      window.requestAnimationFrame(() => {
        document.getElementById(targetId)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    } else if (path === '/player/dashboard') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }, [path, routeLocation, sessionStatus]);

  if (path === '/signup') return <SignupPage />;
  if (path === '/scorer/register') return <RegistrationTermsReminder><StaffRegistration role={ROLES.SCORER} /></RegistrationTermsReminder>;
  if (path === '/coach/register') return <RegistrationTermsReminder><StaffRegistration role={ROLES.COACH} /></RegistrationTermsReminder>;
  if (path === '/player/register') return <RegistrationTermsReminder><PlayerRegistration onCreated={(nextSession) => { setCurrentSession(nextSession); setState(stateForSession(nextSession)); }} /></RegistrationTermsReminder>;
  if (path === '/turf-owner/register') return <RegistrationTermsReminder><TurfOwnerRegistration /></RegistrationTermsReminder>;
  if (path === '/turf-owner/success') return <TurfRegistrationSuccess />;
  if (path === '/login') return <LoginPage onLogin={acceptSession} />;
  const requiresSession = path.startsWith('/turf-owner')
    || path.startsWith('/scorer')
    || path.startsWith('/coach')
    || (path.startsWith('/admin') && path !== '/admin/login' && path !== '/admin')
    || path === '/player/profile'
    || path.startsWith('/player/');
  if (requiresSession && sessionStatus === 'loading') {
    return <SessionStatusPage loading />;
  }
  if (requiresSession && sessionStatus === 'error') {
    return <SessionStatusPage onRetry={() => window.location.reload()} />;
  }
  if (path.startsWith('/turf-owner')) {
    if (!session) return <ProtectedMessage role={ROLES.TURF_OWNER} />;
    if (session.role !== ROLES.TURF_OWNER) return <AccessDenied session={session} />;
    return <ConnectedOwnerDashboard state={state} session={session} refresh={refresh} logout={logout} onProfileUpdated={updateSessionProfile} />;
  }
  if (path.startsWith('/scorer') || path.startsWith('/coach')) {
    const role = path.startsWith('/scorer') ? ROLES.SCORER : ROLES.COACH;
    if (!session || session.role !== role) return <ProtectedMessage role={role === ROLES.COACH ? 'coach' : 'scorer'} />;
    const profile = (role === ROLES.COACH ? state.coaches : state.scorers).find((account) => account.id === session.userId);
    if (!profile) return <ProtectedMessage role={role === ROLES.COACH ? 'coach' : 'scorer'} />;
    if (role === ROLES.COACH) {
      return <CoachDashboard profile={profile} onLogout={logout} onProfileUpdated={updateSessionProfile} />;
    }
    return <StaffProfilePage profile={profile} onLogout={logout} onProfileUpdated={updateSessionProfile} />;
  }
  // Admin login is available only from the dedicated /admin entry point.
  // The public login role picker never includes the admin role.
  if (path.startsWith('/admin')) {
    if (path === '/admin/login') {
      const access = checkAdminAccess(session);
      if (access.allowed) {
        navigate(dashboardPathForRole(ROLES.ADMIN));
        return null;
      }
      return <AdminLogin onLogin={acceptSession} />;
    }
    const access = checkAdminAccess(session);
    if (!access.allowed) {
      if (access.reason === 'guest') {
        return <AdminLogin isModal onClose={closeAdminLogin} onLogin={acceptSession} />;
      }
      return <AccessDenied session={session} />;
    }
    const admin = (state.admins || []).find((item) => item.id === session.userId);
    return <AdminPage admin={admin} state={state} logout={logout} />;
  }
  if (path === '/player/profile') {
    if (!session || session.role !== ROLES.PLAYER) return <AccessDenied session={session} />;
    return <ProfilePage state={state} session={session} refresh={refresh} logout={logout} onProfileUpdated={updateSessionProfile} />;
  }
  if (path === '/player/dashboard' || path.startsWith('/player/')) {
    if (!session || session.role !== ROLES.PLAYER) return <AccessDenied session={session} />;
    return <PlayerDashboard state={state} session={session} refresh={refresh} logout={logout} />;
  }
  return <LoginPage onLogin={acceptSession} />;
}

export function AuthModalHost() {
  const [activeModal, setActiveModal] = useState(null);
  const triggerRef = useRef(null);
  const closeButtonRef = useRef(null);

  useEffect(() => {
    const openModal = (modal) => () => {
      triggerRef.current = document.activeElement;
      setActiveModal(modal);
    };
    const openLogin = openModal('login');
    const openRegistration = openModal('registration');
    window.addEventListener('clift:open-login-modal', openLogin);
    window.addEventListener('clift:open-registration-modal', openRegistration);
    return () => {
      window.removeEventListener('clift:open-login-modal', openLogin);
      window.removeEventListener('clift:open-registration-modal', openRegistration);
    };
  }, []);

  useEffect(() => {
    if (!activeModal) return undefined;

    const scrollY = window.scrollY;
    const bodyStyle = document.body.style;
    const previousStyles = {
      position: bodyStyle.position,
      top: bodyStyle.top,
      left: bodyStyle.left,
      right: bodyStyle.right,
      width: bodyStyle.width,
      overflow: bodyStyle.overflow,
    };
    bodyStyle.position = 'fixed';
    bodyStyle.top = `-${scrollY}px`;
    bodyStyle.left = '0';
    bodyStyle.right = '0';
    bodyStyle.width = '100%';
    bodyStyle.overflow = 'hidden';

    const closeOnEscape = (event) => {
      if (event.key === 'Escape' && !event.defaultPrevented) setActiveModal(null);
    };
    window.addEventListener('keydown', closeOnEscape);
    closeButtonRef.current?.focus?.({ preventScroll: true });

    return () => {
      window.removeEventListener('keydown', closeOnEscape);
      Object.assign(bodyStyle, previousStyles);
      window.scrollTo({ left: 0, top: scrollY, behavior: 'instant' });
      triggerRef.current?.focus?.({ preventScroll: true });
    };
  }, [activeModal]);

  if (!activeModal) return null;
  const isRegistration = activeModal === 'registration';
  const closeModal = () => setActiveModal(null);

  return (
    <div className="login-modal-backdrop" onClick={(event) => {
      if (event.target === event.currentTarget) closeModal();
    }}>
      <section className={`login-modal-dialog ${isRegistration ? 'registration-modal-dialog' : ''}`} role="dialog" aria-modal="true" aria-label={isRegistration ? 'Choose registration type' : 'Log in'}>
        <button ref={closeButtonRef} type="button" className="popup-close-button login-modal-close" onClick={closeModal} aria-label="Close" title="Close">×</button>
        <div className="login-modal-scroll">
          {isRegistration
            ? <SignupPage isModal onComplete={closeModal} />
            : <LoginPage isModal onLogin={closeModal} />}
        </div>
      </section>
    </div>
  );
}

// Cross-role access: a signed-in user hitting another role's protected URL is
// redirected to their own authorized dashboard; guests are sent to login.
function AccessDenied({ session }) {
  useEffect(() => {
    if (!session) return undefined;
    const ownDashboard = dashboardPathForRole(session.role);
    const timer = window.setTimeout(() => navigate(ownDashboard), 2200);
    return () => window.clearTimeout(timer);
  }, [session]);

  if (session) {
    return (
      <div className="player-app"><GlobalHeader /><div className="access-denied container"><span className="section-kicker">ACCESS DENIED</span><h1>This area is not available for your account.</h1><p>You are signed in as a {session.role.split('-').join(' ')}. Redirecting you to your own dashboard...</p><button type="button" className="btn btn-primary" onClick={() => navigate(dashboardPathForRole(session.role))}>Go to my dashboard</button></div><Footer /></div>
    );
  }
  return <ProtectedMessage role="member" />;
}

function AuthFrame({ children, eyebrow, title, text, isModal = false }) {
  const pageContent = <><div className="auth-visual"><div className="auth-visual-copy"><span className="eyebrow">VADODARA SPORTS PLATFORM</span><strong>YOUR GAME.<br />YOUR PLACE.</strong><span>Discover. Connect. Compete.</span></div></div><main className="auth-panel"><div className="auth-heading"><span className="section-kicker">{eyebrow}</span><h1>{title}</h1><p>{text}</p></div>{children}</main></>;

  if (isModal) return <div className="auth-page login-modal-page">{pageContent}</div>;

  return <div className="player-app"><GlobalHeader /><div className="auth-page">{pageContent}</div><Footer /></div>;
}

function SessionStatusPage({ loading = false, onRetry }) {
  return (
    <AuthFrame
      eyebrow="ACCOUNT ACCESS"
      title={loading ? 'RESTORING YOUR SESSION.' : 'SESSION CHECK FAILED.'}
      text={loading
        ? 'Checking your secure sign-in before opening this dashboard.'
        : 'We could not confirm your sign-in. Check your connection and try again.'}
    >
      {!loading && <button type="button" className="btn btn-primary form-submit" onClick={onRetry}>Retry</button>}
    </AuthFrame>
  );
}

function EmailVerificationStep({
  challengeId,
  email,
  successMessage = 'Your email is verified. You can now sign in.',
  loginRole = ROLES.PLAYER,
}) {
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [verified, setVerified] = useState(false);
  const loginPath = `/login?role=${encodeURIComponent(loginRole)}`;

  const verify = async (event) => {
    event.preventDefault();
    setSubmitting(true);
    setError('');
    try {
      const result = await authApi.verifyEmail({ challengeId, email, code });
      setVerified(true);
      setMessage(result.welcomeEmailSent === false
        ? `${successMessage} We could not send your welcome email just now.`
        : successMessage);
    } catch (requestError) {
      setError(requestError.message || 'Unable to verify this code.');
    } finally {
      setSubmitting(false);
    }
  };

  const resend = async () => {
    setSubmitting(true);
    setError('');
    setMessage('');
    setVerified(false);
    try {
      const result = await authApi.resendVerification(email);
      setMessage(result.message);
    } catch (requestError) {
      setError(requestError.message || 'Unable to send a new verification code.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AuthFrame eyebrow="EMAIL VERIFICATION" title="CHECK YOUR INBOX." text={`Verify ${email || 'your email address'} before signing in.`}>
      {email ? (
        <div className="auth-form auth-verification-flow">
          <form className="auth-verification-form" onSubmit={verify}>
            <Field label="6-digit verification code" value={code} onChange={(value) => { setCode(value.replace(/\D/g, '').slice(0, 6)); setMessage(''); }} inputMode="numeric" autoComplete="one-time-code" required />
            {error && <InlineError role="alert">{error}</InlineError>}
            {message && <p role="status">{message}</p>}
            {!verified && <button type="submit" className="btn btn-primary form-submit" disabled={submitting || code.length !== 6}>{submitting ? 'VERIFYING...' : 'VERIFY EMAIL'}</button>}
            <button type="button" className="btn btn-secondary form-submit" onClick={resend} disabled={submitting}>Send a new code</button>
          </form>
          {verified
            ? <button type="button" className="btn btn-primary form-submit" onClick={() => navigate(loginPath)}>Continue to sign in</button>
            : <button type="button" className="btn btn-secondary form-submit" onClick={() => navigate(loginPath)}>Already verified? Sign in</button>}
        </div>
      ) : (
        <div className="auth-form auth-verification-flow">
          <p role="status">If this email is eligible, a verification code has been sent. Return to sign in or use resend verification.</p>
          <button type="button" className="btn btn-primary form-submit" onClick={() => navigate(loginPath)}>Continue to sign in</button>
        </div>
      )}
    </AuthFrame>
  );
}

function PasswordResetStep({ onBack, initialEmail = '', isModal = false }) {
  const [email, setEmail] = useState(initialEmail);
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [requested, setRequested] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const requestCode = async () => {
    setSubmitting(true);
    setError('');
    try {
      const result = await authApi.requestPasswordReset(email.trim().toLowerCase());
      setRequested(true);
      setMessage(result.message);
    } catch (requestError) {
      setError(requestError.message || 'Unable to request a reset code.');
    } finally {
      setSubmitting(false);
    }
  };

  const reset = async (event) => {
    event.preventDefault();
    if (!isValidNewPassword(password)) {
      setError(PASSWORD_POLICY_MESSAGE);
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      const result = await authApi.resetPassword({
        email: email.trim().toLowerCase(),
        code,
        password,
      });
      setMessage(result.message);
    } catch (requestError) {
      setError(requestError.message || 'Unable to reset your password.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AuthFrame eyebrow="ACCOUNT RECOVERY" title="RESET YOUR PASSWORD." text="Request a one-time code using your account email." isModal={isModal}>
      <form className="auth-form" onSubmit={reset}>
        <Field label="Email Address" type="email" value={email} onChange={setEmail} autoComplete="email" required />
        {requested && <>
          <Field label="Reset code" value={code} onChange={(value) => setCode(value.replace(/\D/g, '').slice(0, 6))} inputMode="numeric" autoComplete="one-time-code" required />
          <Field label="New password" type="password" value={password} onChange={setPassword} placeholder="4-12 characters; include a letter or number" minLength={4} maxLength={12} autoComplete="new-password" required />
        </>}
        {error && <InlineError>{error}</InlineError>}
        {message && <p role="status">{message}</p>}
        {!requested ? (
          <button type="button" className="btn btn-primary form-submit" onClick={requestCode} disabled={submitting || !email}>{submitting ? 'SENDING...' : 'SEND RESET CODE'}</button>
        ) : !message.startsWith('Password updated') ? (
          <button type="submit" className="btn btn-primary form-submit" disabled={submitting || code.length !== 6 || !isValidNewPassword(password)}>{submitting ? 'UPDATING...' : 'UPDATE PASSWORD'}</button>
        ) : (
          <button type="button" className="btn btn-primary form-submit" onClick={onBack}>Return to sign in</button>
        )}
        <button type="button" className="btn btn-secondary form-submit" onClick={onBack}>Back to sign in</button>
      </form>
    </AuthFrame>
  );
}

function SignupPage({ isModal = false, onComplete }) {
  const [registrationType, setRegistrationType] = useState('');
  const [googleError, setGoogleError] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const routes = {
    player: '/player/register',
    turf: '/turf-owner/register',
    scorer: '/scorer/register',
    coach: '/coach/register',
  };
  const continueToRegistration = () => {
    if (!routes[registrationType]) return;
    onComplete?.();
    navigate(routes[registrationType]);
  };
  const continueWithGoogle = async (idToken) => {
    if (!routes[registrationType]) return;
    setIsSubmitting(true);
    setGoogleError('');
    try {
      const profile = await authApi.googleProfile(idToken);
      sessionStorage.setItem(GOOGLE_SIGNUP_PROFILE_KEY, JSON.stringify(profile));
      navigate(routes[registrationType]);
    } catch (error) {
      setGoogleError(error.message || 'Unable to verify your Google account. Please try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <AuthFrame eyebrow="JOIN THE PLATFORM" title="REGISTER TO THE PLATFORM." text="Choose your registration type to continue." isModal={isModal}>
      <div className="auth-form">
        <label className="form-field">
          <span>Registration Type</span>
          <ResponsiveSelect
            value={registrationType}
            placeholder="Select registration type"
            ariaLabel="Registration type"
            options={[
              { value: 'player', label: 'Player' },
              { value: 'turf', label: 'Turf' },
              { value: 'scorer', label: 'Scorer' },
              { value: 'coach', label: 'Coach' },
            ]}
            onChange={setRegistrationType}
          />
        </label>
        <button type="button" className="btn btn-primary form-submit" onClick={continueToRegistration} disabled={!registrationType || isSubmitting}>REGISTER</button>
        <AuthProviderDivider />
        <GoogleIdentityButton
          onCredential={continueWithGoogle}
          disabled={!registrationType || isSubmitting}
        />
        {googleError && <InlineError>{googleError}</InlineError>}
        <p className="google-auth-note">Google does not share passwords. You will create your CLIFT password during registration.</p>
      </div>
      <p className="auth-footer-note signup-footer-note">Already part of the platform? <button type="button" onClick={() => navigate('/login')}>Login here</button></p>
    </AuthFrame>
  );
}

function AuthProviderDivider() {
  return <div className="auth-provider-divider" aria-hidden="true"><span>OR</span></div>;
}

function GoogleIdentityButton({ onCredential, disabled = false }) {
  const buttonRef = useRef(null);
  const callbackRef = useRef(onCredential);
  const [loadError, setLoadError] = useState(false);
  const [setupMessage, setSetupMessage] = useState('');
  const clientId = String(import.meta.env?.VITE_GOOGLE_CLIENT_ID || '').trim();

  useEffect(() => { callbackRef.current = onCredential; }, [onCredential]);

  useEffect(() => {
    if (!clientId || !buttonRef.current) return undefined;
    let active = true;
    let renderedWidth = 0;
    let initialized = false;
    let script = document.querySelector('script[data-clift-google-identity]');

    const renderGoogleButton = () => {
      if (!active || !buttonRef.current || !window.google?.accounts?.id) return;
      const width = Math.min(400, Math.floor(buttonRef.current.getBoundingClientRect().width));
      if (!width || width === renderedWidth) return;
      if (!initialized) {
        window.google.accounts.id.initialize({
          client_id: clientId,
          callback: (response) => callbackRef.current?.(response.credential),
          auto_select: false,
        });
        initialized = true;
      }
      renderedWidth = width;
      buttonRef.current.replaceChildren();
      window.google.accounts.id.renderButton(buttonRef.current, {
        theme: 'outline',
        size: 'large',
        text: 'continue_with',
        shape: 'rect',
        logo_alignment: 'left',
        width,
      });
    };
    const handleLoadError = () => { if (active) setLoadError(true); };
    const observer = new ResizeObserver(renderGoogleButton);
    observer.observe(buttonRef.current);

    if (window.google?.accounts?.id) {
      renderGoogleButton();
    } else {
      if (!script) {
        script = document.createElement('script');
        script.src = 'https://accounts.google.com/gsi/client';
        script.async = true;
        script.defer = true;
        script.dataset.cliftGoogleIdentity = 'true';
      }
      script.addEventListener('load', renderGoogleButton);
      script.addEventListener('error', handleLoadError);
      if (!script.isConnected) document.head.appendChild(script);
    }

    return () => {
      active = false;
      observer.disconnect();
      script?.removeEventListener('load', renderGoogleButton);
      script?.removeEventListener('error', handleLoadError);
    };
  }, [clientId]);

  if (!clientId) {
    return (
      <div className="google-auth-control">
        <button
          type="button"
          className="google-auth-fallback"
          disabled={disabled}
          onClick={() => setSetupMessage('Google sign-in needs the same Web Client ID in frontend and backend settings.')}
        >
          <svg className="google-auth-mark" viewBox="0 0 48 48" aria-hidden="true">
            <path fill="#4285F4" d="M43.6 24.5c0-1.6-.1-3.1-.4-4.5H24v8.5h11c-.5 2.7-2 5-4.3 6.5l7 5.4c4.1-3.8 6.5-9.4 6.5-15.9z" />
            <path fill="#34A853" d="M24 44c5.4 0 9.9-1.8 13.2-4.8l-7-5.4c-1.8 1.2-4 1.9-6.2 1.9-4.8 0-8.9-3.2-10.4-7.5l-7.3 5.7C9.6 40 16.3 44 24 44z" />
            <path fill="#FBBC05" d="M13.6 28.2c-.4-1.2-.7-2.6-.7-4.2s.2-2.9.7-4.2l-7.3-5.7C4.9 16.4 4 20.1 4 24s.9 7.6 2.3 9.9z" />
            <path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.5l6.7-6.7C35.8 2.5 30.4 0 24 0 16.3 0 9.6 4 6.3 10.1l7.3 5.7C15.1 12.7 19.2 9.5 24 9.5z" />
          </svg>
          Continue with Google
        </button>
        <small role={setupMessage ? 'alert' : undefined}>{setupMessage || 'Google sign-in needs an OAuth client ID.'}</small>
      </div>
    );
  }

  return (
    <div className={`google-auth-control ${disabled ? 'is-disabled' : ''}`}>
      <div className="google-auth-target" ref={buttonRef} />
      {loadError && <small role="alert">Google sign-in could not load. Check your connection and try again.</small>}
    </div>
  );
}

function ResponsiveSelect({ value, options, onChange, placeholder, ariaLabel }) {
  const id = useId().replace(/:/g, '');
  const triggerRef = useRef(null);
  const menuRef = useRef(null);
  const optionRefs = useRef([]);
  const [isOpen, setIsOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [position, setPosition] = useState(null);
  const selectedIndex = options.findIndex((option) => option.value === value);
  const selectedOption = selectedIndex >= 0 ? options[selectedIndex] : null;

  const closeMenu = (restoreFocus = false) => {
    setIsOpen(false);
    setPosition(null);
    if (restoreFocus) triggerRef.current?.focus({ preventScroll: true });
  };

  const openMenu = (direction = 0) => {
    const nextIndex = selectedIndex >= 0
      ? (selectedIndex + direction + options.length) % options.length
      : direction < 0 ? options.length - 1 : 0;
    setActiveIndex(nextIndex);
    setPosition(null);
    setIsOpen(true);
  };

  useLayoutEffect(() => {
    if (!isOpen) return undefined;

    const updatePosition = () => {
      const rect = triggerRef.current?.getBoundingClientRect();
      if (!rect) return;
      const viewportPadding = 8;
      const gap = 6;
      const width = Math.min(rect.width, window.innerWidth - viewportPadding * 2);
      const left = Math.max(viewportPadding, Math.min(rect.left, window.innerWidth - width - viewportPadding));
      const desiredHeight = Math.min(options.length * 48 + 10, 260);
      const spaceBelow = Math.max(0, window.innerHeight - rect.bottom - gap - viewportPadding);
      const spaceAbove = Math.max(0, rect.top - gap - viewportPadding);
      const opensUp = spaceBelow < desiredHeight && spaceAbove >= spaceBelow * 0.9;
      const availableHeight = opensUp ? spaceAbove : spaceBelow;
      const height = Math.min(desiredHeight, availableHeight);
      const top = opensUp ? rect.top - gap - height : rect.bottom + gap;

      setPosition({ top: Math.max(viewportPadding, top), left, width, height });
    };

    updatePosition();
    const focusFrame = window.requestAnimationFrame(() => optionRefs.current[activeIndex]?.scrollIntoView({ block: 'nearest' }));
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      window.cancelAnimationFrame(focusFrame);
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [activeIndex, isOpen, options.length]);

  useEffect(() => {
    if (!isOpen) return undefined;
    const closeOutside = (event) => {
      if (triggerRef.current?.contains(event.target) || menuRef.current?.contains(event.target)) return;
      closeMenu();
    };
    const closeOnEscape = (event) => {
      if (event.key === 'Escape') closeMenu(true);
    };
    document.addEventListener('pointerdown', closeOutside);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', closeOutside);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [isOpen]);

  const moveActive = (index) => {
    const nextIndex = Math.max(0, Math.min(index, options.length - 1));
    setActiveIndex(nextIndex);
    window.requestAnimationFrame(() => optionRefs.current[nextIndex]?.scrollIntoView({ block: 'nearest' }));
  };

  const handleTriggerKeyDown = (event) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const direction = event.key === 'ArrowDown' ? 1 : -1;
      if (isOpen) moveActive((activeIndex + direction + options.length) % options.length);
      else openMenu(direction);
    } else if (isOpen && event.key === 'Home') {
      event.preventDefault();
      moveActive(0);
    } else if (isOpen && event.key === 'End') {
      event.preventDefault();
      moveActive(options.length - 1);
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      if (isOpen) {
        onChange(options[activeIndex].value);
        closeMenu(true);
      }
      else openMenu();
    } else if (event.key === 'Escape' && isOpen) {
      event.preventDefault();
      closeMenu(true);
    } else if (event.key === 'Tab' && isOpen) {
      closeMenu();
    }
  };

  return (
    <>
      <button
        ref={triggerRef}
        id={`${id}-trigger`}
        type="button"
        className="responsive-select-trigger"
        role="combobox"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        aria-controls={`${id}-listbox`}
        aria-activedescendant={isOpen ? `${id}-option-${activeIndex}` : undefined}
        onClick={() => (isOpen ? closeMenu() : openMenu())}
        onKeyDown={handleTriggerKeyDown}
      >
        <span className={selectedOption ? '' : 'is-placeholder'}>{selectedOption?.label || placeholder}</span>
        <span className={`responsive-select-chevron ${isOpen ? 'is-open' : ''}`} aria-hidden="true" />
      </button>
      {isOpen && position && createPortal(
        <div
          ref={menuRef}
          id={`${id}-listbox`}
          className="responsive-select-menu"
          role="listbox"
          aria-label={ariaLabel}
          style={{ top: position.top, left: position.left, width: position.width, height: position.height }}
        >
          {options.map((option, index) => (
            <div
              key={option.value}
              ref={(element) => { optionRefs.current[index] = element; }}
              id={`${id}-option-${index}`}
              role="option"
              aria-selected={option.value === value}
              className={`responsive-select-option ${option.value === value ? 'is-selected' : ''} ${index === activeIndex ? 'is-active' : ''}`}
              onMouseEnter={() => setActiveIndex(index)}
              onPointerDown={(event) => event.preventDefault()}
              onClick={() => { onChange(option.value); closeMenu(true); }}
            >
              {option.label}
            </div>
          ))}
        </div>,
        document.body
      )}
    </>
  );
}

function StaffRegistration({ role }) {
  const isCoach = role === ROLES.COACH;
  const roleLabel = isCoach ? 'Coach' : 'Scorer';
  const sportPrompt = isCoach ? 'Which Game/Sport do you coach?' : 'Which Game/Sport do you score?';
  const googleProfile = useGoogleSignupProfile();
  const [form, setForm] = useState(() => {
    return {
      fullName: googleProfile.fullName || '',
      mobile: '',
      email: googleProfile.email || '',
      address: '', area: '', city: '', state: '', pincode: '', experience: '', sports: [], password: '', confirmPassword: '',
      profilePhoto: '',
      bankDetails: { bankName: '', accountHolderName: '', accountNumber: '', ifscCode: '', mobileNumber: '' },
    };
  });
  const [errors, setErrors] = useState({});
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [verification, setVerification] = useState(null);
  const [verifiedPincode, setVerifiedPincode] = useState('');

  const update = (key, value) => setForm((current) => ({ ...current, [key]: value }));
  const updatePincode = (value) => {
    update('pincode', value.replace(/\D/g, '').slice(0, 6));
    setVerifiedPincode('');
  };
  const updateProfilePhoto = async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      const profilePhoto = await compressStaffProfilePhoto(file);
      update('profilePhoto', profilePhoto);
      setErrors((current) => ({ ...current, profilePhoto: '' }));
    } catch (error) {
      setErrors((current) => ({ ...current, profilePhoto: error.message }));
    } finally {
      event.target.value = '';
    }
  };

  const toggleSport = (sportName) => setForm((current) => {
    const selected = current.sports || [];
    return {
      ...current,
      sports: selected.includes(sportName)
        ? selected.filter((item) => item !== sportName)
        : [...selected, sportName],
    };
  });

  const validate = () => {
    const next = {};
    const selectedSports = Array.isArray(form.sports) ? form.sports.filter(Boolean) : [];
    if (!form.fullName.trim()) next.fullName = 'Full name is required.';
    if (!/^\d{10}$/.test(form.mobile.replace(/\D/g, ''))) next.mobile = 'Enter a valid 10-digit mobile number.';
    if (!/^\S+@\S+\.\S+$/.test(form.email.trim())) next.email = 'Enter a valid email address.';
    if (!form.address.trim()) next.address = 'Address is required.';
    if (!/^\d{6}$/.test(form.pincode)) next.pincode = 'Enter a valid 6-digit Indian pincode.';
    else if (verifiedPincode !== form.pincode) next.pincode = 'Verify your pincode and select the correct post office area.';
    if (form.experience === '' || !Number.isFinite(Number(form.experience)) || Number(form.experience) < 0) next.experience = 'Enter valid years of experience.';
    if (!selectedSports.length) next.sport = 'Select at least one game or sport.';
    if (!isValidNewPassword(form.password)) next.password = PASSWORD_POLICY_MESSAGE;
    if (form.confirmPassword !== form.password) next.confirmPassword = 'Passwords do not match.';
    const bankValidation = normalizeStaffBankDetails(form.bankDetails);
    Object.assign(next, bankValidation.errors);
    setErrors(next);
    return Object.keys(next).length === 0;
  };

  const submit = async (event) => {
    event.preventDefault();
    if (isSubmitting || !validate()) return;
    setIsSubmitting(true);

    try {
      const result = await authApi.register({
        role,
        fullName: form.fullName.trim(),
        email: form.email.trim().toLowerCase(),
        password: form.password,
        phone: form.mobile.replace(/\D/g, ''),
        address: [form.address.trim(), form.area, form.city, form.state, form.pincode].filter(Boolean).join(', '),
        experience: Number(form.experience),
        sport: form.sports[0] || '',
        sports: form.sports,
        ...(form.profilePhoto ? { profilePhoto: form.profilePhoto } : {}),
        bankDetails: normalizeStaffBankDetails(form.bankDetails).bankDetails,
      });
      setVerification({ challengeId: result.challengeId, email: form.email.trim().toLowerCase() });
    } catch (error) {
      setErrors({ form: error?.message || 'Unable to register. Please try again.' });
    } finally {
      setIsSubmitting(false);
    }
  };

  if (verification) return <EmailVerificationStep {...verification} />;

  return (
    <div className="player-app registration-page">
      <GlobalHeader />
      <main className="registration-main container">
        <div className="registration-heading"><span className="section-kicker">{roleLabel.toUpperCase()} REGISTRATION</span><h1>REGISTER AS A {roleLabel.toUpperCase()}.</h1><p>Create your {roleLabel.toLowerCase()} profile to join the Vadodara sports community.</p></div>
        <form className="registration-form" onSubmit={submit} noValidate>
          {errors.form && <div className="form-alert" role="alert">{errors.form}</div>}
          <section className="form-section">
            <FormSectionTitle number="01" title={`${roleLabel} Information`} />
            <div className="form-grid two">
              <Field label="Full Name" value={form.fullName} onChange={(value) => update('fullName', value)} placeholder="Enter your full name" error={errors.fullName} required />
              <Field label="Mobile Number" value={form.mobile} onChange={(value) => update('mobile', value.replace(/\D/g, '').slice(0, 10))} placeholder="10-digit mobile number" error={errors.mobile} required />
              <Field label="Email Address" type="email" value={form.email} onChange={(value) => update('email', value)} placeholder="you@example.com" error={errors.email} required />
              <Field label="Years of Experience" type="number" value={form.experience} onChange={(value) => update('experience', value)} placeholder="e.g. 3" error={errors.experience} required />
              <Field label="House / Street Address" value={form.address} onChange={(value) => update('address', value)} placeholder="House, street or building" error={errors.address} required />
              <PincodeField
                value={form.pincode}
                onChange={updatePincode}
                error={errors.pincode}
                required
                onVerificationChange={(pincode, isVerified) => setVerifiedPincode(isVerified ? pincode : '')}
                onLocationResolved={({ area, city, state }) => setForm((current) => ({ ...current, area, city, state }))}
              />
              <Field label="City / District" value={form.city} readOnly placeholder="Detected from pincode" />
              <Field label="State" value={form.state} readOnly placeholder="Detected from pincode" />
              <Field label="Password" type="password" value={form.password} onChange={(value) => update('password', value)} placeholder="4-12 characters; include a letter or number" minLength={4} maxLength={12} error={errors.password} required />
              <Field label="Confirm Password" type="password" value={form.confirmPassword} onChange={(value) => update('confirmPassword', value)} placeholder="Re-enter your password" minLength={4} maxLength={12} error={errors.confirmPassword} required />
              <div className="staff-photo-field">
                <span className="form-field-label">{roleLabel} Profile Photo</span>
                <div className="staff-photo-control">
                  {form.profilePhoto
                    ? <img className="staff-photo-preview" src={form.profilePhoto} alt={`${roleLabel} profile preview`} />
                    : <span className="staff-photo-preview staff-photo-placeholder" aria-hidden="true"><AdminIcon name="user" size={24} /></span>}
                  <label className="btn btn-secondary staff-photo-upload">
                    {form.profilePhoto ? 'Change photo' : 'Upload photo'}
                    <input type="file" accept="image/*" onChange={updateProfilePhoto} aria-label={`Upload ${roleLabel.toLowerCase()} profile photo`} />
                  </label>
                  {form.profilePhoto && <button type="button" className="text-button" onClick={() => update('profilePhoto', '')}>Remove photo</button>}
                </div>
                <small className="form-section-note">Optional. JPG, PNG or another image; compressed securely before upload.</small>
                {errors.profilePhoto && <small className="inline-error" role="alert">{errors.profilePhoto}</small>}
              </div>
            </div>
          </section>

          <section className="form-section">
            <FormSectionTitle number="02" title="Game / Sport Selection" />
            <p className="form-section-note">Select all the games you {isCoach ? 'coach' : 'score'}.</p>
            <div className="sport-choice-grid">
              {['Cricket', 'Football', 'Pickleball', 'Tennis', 'Badminton', 'Volleyball'].map((sportName) => (
                <button type="button" key={sportName} className={`sport-choice ${form.sports.includes(sportName) ? 'selected' : ''}`} onClick={() => toggleSport(sportName)}>
                  <span>{sportName === 'Cricket' ? '🏏' : sportName === 'Football' ? '⚽' : sportName === 'Pickleball' ? '🏓' : sportName === 'Tennis' ? '🎾' : sportName === 'Badminton' ? '🏸' : '🏐'}</span>
                  <strong>{sportName}</strong>
                  <i>{form.sports.includes(sportName) ? 'Selected' : 'Available'}</i>
                </button>
              ))}
            </div>
            {errors.sport && <small className="inline-error">{errors.sport}</small>}
          </section>

          <section className="form-section">
            <FormSectionTitle number="03" title="Bank Details" />
            <div className="form-grid two">
              <Field label="Bank Name" value={form.bankDetails.bankName} onChange={(value) => update('bankDetails', { ...form.bankDetails, bankName: value })} placeholder="Enter bank name" error={errors.bankName} required />
              <Field label="Account Holder Name" value={form.bankDetails.accountHolderName} onChange={(value) => update('bankDetails', { ...form.bankDetails, accountHolderName: value })} placeholder="Name on bank account" error={errors.accountHolderName} required />
              <Field label="Bank Account Number" value={form.bankDetails.accountNumber} onChange={(value) => update('bankDetails', { ...form.bankDetails, accountNumber: value.replace(/\D/g, '').slice(0, 18) })} placeholder="9–18 digits" error={errors.accountNumber} required inputMode="numeric" maxLength={18} />
              <Field label="IFSC Code" value={form.bankDetails.ifscCode} onChange={(value) => update('bankDetails', { ...form.bankDetails, ifscCode: value.replace(/[^a-z\d]/gi, '').toUpperCase().slice(0, 11) })} placeholder="e.g. SBIN0001234" error={errors.ifscCode} required maxLength={11} />
              <Field label="Bank Mobile Number" value={form.bankDetails.mobileNumber} onChange={(value) => update('bankDetails', { ...form.bankDetails, mobileNumber: value.replace(/\D/g, '').slice(0, 10) })} placeholder="10-digit Indian mobile" error={errors.mobileNumber} required inputMode="numeric" maxLength={10} />
            </div>
          </section>

          <div className="registration-actions">
            <button type="button" className="btn btn-secondary" onClick={() => navigate('/signup')}>Back</button>
            <button type="submit" className="btn btn-primary" disabled={isSubmitting}>{isSubmitting ? 'REGISTERING...' : `Register as ${roleLabel}`}</button>
          </div>
        </form>
      </main>
      <Footer />
    </div>
  );
}

function CoachDashboard({ profile, onLogout, onProfileUpdated }) {
  const sections = [
    { id: 'Overview', icon: 'grid' },
    { id: 'Upcoming Tournaments', icon: 'trophy' },
    { id: 'My Applications', icon: 'clipboard' },
    { id: 'Coach Profile', icon: 'user' },
    { id: 'Bank Details', icon: 'shield' },
  ];
  const [section, setSection] = useState('Overview');
  const [collapsed, setCollapsed] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const [tournaments, setTournaments] = useState([]);
  const [applications, setApplications] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [notice, setNotice] = useState('');
  const [profileError, setProfileError] = useState('');
  const [profileForm, setProfileForm] = useState({
    fullName: profile.fullName || profile.name || '',
    mobile: profile.mobile || '',
    address: profile.address || '',
    experience: String(profile.experience || ''),
    sports: (Array.isArray(profile.sports) && profile.sports.length ? profile.sports : [profile.sport].filter(Boolean)).join(', '),
    profilePhoto: staffProfilePhoto(profile),
  });
  const [profileEditing, setProfileEditing] = useState(false);
  const [savingProfile, setSavingProfile] = useState(false);
  const [bankDetails, setBankDetails] = useState({});
  const [bankForm, setBankForm] = useState({});
  const [bankEditing, setBankEditing] = useState(false);
  const [bankErrors, setBankErrors] = useState({});
  const [bankError, setBankError] = useState('');
  const [savingBank, setSavingBank] = useState(false);
  const [bankLoading, setBankLoading] = useState(true);
  const coachSports = (Array.isArray(profile.sports) && profile.sports.length
    ? profile.sports
    : [profile.sport].filter(Boolean)).map((sport) => String(sport).trim().toLowerCase());

  useEffect(() => {
    const profilePhoto = staffProfilePhoto(profile);
    setProfileForm((current) => current.profilePhoto === profilePhoto ? current : { ...current, profilePhoto });
  }, [profile.profilePhoto, profile.profile?.profilePhoto]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadError('');
    Promise.all([
      tournamentApi.listPage({
        page: 1,
        limit: 100,
        sortBy: 'startDate',
        order: 'asc',
        startDateFrom: new Date().toISOString().slice(0, 10),
      }),
      staffApi.listApplications(),
    ]).then(([tournamentResult, applicationResult]) => {
      if (!active) return;
      const now = new Date();
      const upcoming = (tournamentResult.tournaments || []).filter((item) => {
        const startDate = item.startDate ? new Date(item.startDate).getTime() : NaN;
        const sport = String(item.sport || '').trim().toLowerCase();
        return Number.isFinite(startDate)
          && isTournamentCurrentlyVisible(item, now)
          && ['open', 'closed', 'live'].includes(item.status)
          && coachSports.includes(sport);
      }).map((item) => ({
        ...item,
        id: String(item._id || item.id),
      }));
      setTournaments(upcoming);
      setApplications(applicationResult || []);
    }).catch((error) => {
      if (active) setLoadError(error.message || 'Unable to load coach dashboard data.');
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [profile.id, coachSports.join('|'), refreshKey]);

  useEffect(() => {
    let active = true;
    authApi.privateProfile().then(({ profile: privateProfile }) => {
      if (active) setBankDetails(privateProfile.bankDetails || {});
    }).catch((error) => {
      if (active) setBankError(error.message || 'Unable to load private bank details.');
    }).finally(() => {
      if (active) setBankLoading(false);
    });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!menuOpen) return undefined;
    const previousOverflow = document.body.style.overflow;
    const closeOnEscape = (event) => {
      if (event.key === 'Escape') setMenuOpen(false);
    };
    document.body.style.overflow = 'hidden';
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [menuOpen]);

  const chooseSection = (next) => {
    setSection(next);
    setMenuOpen(false);
    setNotice('');
  };
  const applicationForTournament = (tournamentId) => applications.find((application) => (
    String(application.tournament?.id || application.tournamentId || '') === String(tournamentId)
  ));
  const applyToTournament = async (tournament) => {
    setNotice('');
    try {
      await staffApi.createApplication({
        role: ROLES.COACH,
        tournament: tournament.id,
        details: `Coach application for ${tournament.name}`,
      });
      setRefreshKey((value) => value + 1);
      setNotice(`Your application for ${tournament.name} was sent to the admin team.`);
    } catch (error) {
      setNotice(error.message || 'Unable to submit your application. Please try again.');
    }
  };
  const saveCoachProfile = async () => {
    setSavingProfile(true);
    setProfileError('');
    try {
      const sportsList = profileForm.sports.split(',').map((sport) => sport.trim()).filter(Boolean);
      const { user } = await authApi.updateProfile({
        fullName: profileForm.fullName.trim(),
        phone: profileForm.mobile.trim(),
        profile: {
          address: profileForm.address.trim(),
          experience: Number(profileForm.experience),
          sports: sportsList,
          sport: sportsList[0] || '',
          profilePhoto: profileForm.profilePhoto,
        },
      });
      onProfileUpdated(user);
      setProfileEditing(false);
      setNotice('Coach profile updated.');
    } catch (error) {
      setProfileError(error.message || 'Unable to update the coach profile.');
    } finally {
      setSavingProfile(false);
    }
  };
  const openCoachProfileEditor = () => {
    const sports = Array.isArray(profile.sports) && profile.sports.length ? profile.sports : [profile.sport].filter(Boolean);
    setProfileForm({
      fullName: profile.fullName || profile.name || '',
      mobile: profile.mobile || profile.phone || '',
      address: profile.address || '',
      experience: String(profile.experience || ''),
      sports: sports.join(', '),
      profilePhoto: staffProfilePhoto(profile),
    });
    setProfileError('');
    setProfileEditing(true);
  };
  const saveBankDetails = async (event) => {
    event.preventDefault();
    const normalized = normalizeStaffBankDetails(bankForm);
    setBankErrors(normalized.errors);
    if (!normalized.valid) return;
    setSavingBank(true);
    setBankError('');
    try {
      const { user } = await authApi.updateProfile({ profile: { bankDetails: normalized.bankDetails } });
      onProfileUpdated(user);
      setBankDetails(user.profile.bankDetails || {});
      setBankEditing(false);
      setNotice('Bank details updated.');
    } catch (error) {
      setBankError(error.message || 'Unable to save bank details.');
    } finally {
      setSavingBank(false);
    }
  };
  const pendingCount = applications.filter((application) => application.status === 'pending').length;
  const approvedCount = applications.filter((application) => application.status === 'approved').length;
  const displayedTournaments = section === 'Overview' ? tournaments.slice(0, 3) : tournaments;
  const initials = String(profile.name || profile.fullName || 'Coach').trim().split(/\s+/).slice(0, 2).map((part) => part[0]).join('').toUpperCase();

  return (
    <div className={`dashboard-shell dashboard-page coach-dashboard ${collapsed ? 'sidebar-collapsed' : ''}`}>
      <header className="app-topbar dashboard-topbar owner-dashboard-bar">
        <div className="topbar-inner">
          <button type="button" className="mobile-dashboard-menu" onClick={() => setMenuOpen((value) => !value)} aria-label="Toggle coach navigation" aria-expanded={menuOpen} aria-controls="coach-dashboard-navigation"><AdminIcon name="menu" size={20} /></button>
          <span className="dashboard-role-title">Coach Dashboard</span>
          <span className="owner-topbar-spacer" aria-hidden="true" />
          <div className="owner-topbar-actions">
            <div className="topbar-account">{staffProfilePhoto(profile) ? <img className="topbar-avatar" src={staffProfilePhoto(profile)} alt={`${profile.name || profile.fullName} profile`} /> : <span className="topbar-avatar-initials">{initials}</span>}<span className="topbar-account-name">{profile.name || profile.fullName}</span></div>
            <button type="button" className="dashboard-logout-btn" onClick={onLogout}><AdminIcon name="logout" size={18} /><span>Logout</span></button>
          </div>
        </div>
      </header>
      {menuOpen && <button type="button" className="dashboard-drawer-scrim" aria-label="Close coach navigation" onClick={() => setMenuOpen(false)} />}
      <aside id="coach-dashboard-navigation" className={`dashboard-sidebar-wrap owner-sidebar-wrap ${menuOpen ? 'open' : ''} ${collapsed ? 'is-collapsed' : ''}`} aria-label="Coach dashboard navigation">
        <div className="dashboard-sidebar">
          <div className="dashboard-sidebar-brand">
            <button type="button" className="dashboard-collapse-btn owner-sidebar-collapse" onClick={() => setCollapsed((value) => !value)} aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} aria-pressed={collapsed}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M9 5l7 7-7 7" /><path d="M15 5l7 7-7 7" /></svg>
            </button>
            <img className="brand-logo-img" src={logo} alt="CLIFT" />
          </div>
          <nav className="dashboard-sidebar-nav">
            <ul className="nav-list">{sections.map((item) => <li key={item.id}><button type="button" className={`nav-item ${section === item.id ? 'active' : ''}`} aria-current={section === item.id ? 'page' : undefined} title={collapsed ? item.id : undefined} onClick={() => chooseSection(item.id)}><span className="nav-icon"><AdminIcon name={item.icon} size={18} /></span><span className="nav-label">{item.id}</span></button></li>)}</ul>
          </nav>
          <div className="dashboard-sidebar-footer"><div className="dashboard-sidebar-account">{staffProfilePhoto(profile) ? <img className="dashboard-sidebar-avatar profile-avatar-image" src={staffProfilePhoto(profile)} alt={`${profile.name || profile.fullName} profile`} /> : <span className="dashboard-sidebar-avatar">{initials}</span>}<div className="account-meta"><strong>{profile.name || profile.fullName}</strong><small>Coach</small></div></div></div>
        </div>
      </aside>
      <main className={`dashboard-main with-sidebar coach-dashboard-main ${collapsed ? 'has-collapsed-sidebar' : ''}`}>
        <div className="dashboard-container">
          <div className="content-padding">
            <div className="page-title-row coach-page-heading">
              <div><span className="section-kicker">COACH WORKSPACE / {profile.sports?.join?.(', ') || profile.sport || 'SPORTS'}</span><h1>{section.toUpperCase()}.</h1><p>Manage tournament opportunities and track your coaching requests.</p></div>
              <span className="owner-badge">COACH ACCOUNT</span>
            </div>
            {notice && <p className="coach-notice" role="status">{notice}</p>}
            {loadError && <div className="coach-state-message" role="alert"><p>{loadError}</p><button type="button" className="btn btn-secondary" onClick={() => setRefreshKey((value) => value + 1)}>Retry loading</button></div>}
            {!loadError && loading && <div className="coach-state-message" role="status">Loading your tournaments and applications…</div>}
            {!loadError && !loading && section === 'Overview' && <>
              <div className="coach-stat-grid">
                <article className="coach-stat-card"><span>UPCOMING FOR YOUR SPORTS</span><strong>{tournaments.length}</strong><small>Published tournaments from the platform</small></article>
                <article className="coach-stat-card"><span>PENDING REQUESTS</span><strong>{pendingCount}</strong><small>Waiting for an admin decision</small></article>
                <article className="coach-stat-card"><span>APPROVED REQUESTS</span><strong>{approvedCount}</strong><small>Confirmed tournament assignments</small></article>
              </div>
              <div className="coach-section-heading"><div><span className="section-kicker">MATCHED TO YOUR SPORTS</span><h2>Upcoming tournaments</h2></div><button type="button" className="btn btn-secondary" onClick={() => chooseSection('Upcoming Tournaments')}>View all tournaments</button></div>
              <CoachTournamentList tournaments={displayedTournaments} applicationForTournament={applicationForTournament} onApply={applyToTournament} emptyText="No upcoming tournaments for your selected sports yet." />
            </>}
            {!loadError && !loading && section === 'Overview' && <AccountNotifications />}
            {!loadError && !loading && section === 'Upcoming Tournaments' && <CoachTournamentList tournaments={displayedTournaments} applicationForTournament={applicationForTournament} onApply={applyToTournament} emptyText="No upcoming tournaments for your selected sports yet. Admin-created tournaments will appear here when published." />}
            {!loadError && !loading && section === 'My Applications' && <section className="coach-panel"><div className="coach-section-heading"><div><span className="section-kicker">ADMIN REVIEW</span><h2>Your tournament requests</h2></div><button type="button" className="btn btn-secondary" onClick={() => setRefreshKey((value) => value + 1)}>Refresh status</button></div>{applications.length ? <PaginatedList items={applications} pageSize={10} label="Coach application pages">{(pageApplications) => <div className="coach-application-list">{pageApplications.map((application) => <article className="coach-application-card" key={application.id}><div><span className="section-kicker">{application.tournament?.sport || 'TOURNAMENT REQUEST'}</span><h3>{application.tournament?.name || 'Tournament'}</h3><p>Submitted {formatDate(application.createdAt)}</p></div><span className={`status-pill status-${application.status}`}>{application.status}</span></article>)}</div>}</PaginatedList> : <div className="coach-empty-state"><strong>No requests submitted</strong><p>Choose a matching upcoming tournament to send your coaching request to the admin team.</p></div>}</section>}
            {!loadError && !loading && section === 'Coach Profile' && <section className="coach-panel"><div className="coach-section-heading"><div><span className="section-kicker">YOUR INFORMATION</span><h2>Coach profile</h2></div><button type="button" className="btn btn-secondary" onClick={openCoachProfileEditor}>Edit profile</button></div><div className="review-grid"><ReviewItem label="Name" value={profile.name || profile.fullName} /><ReviewItem label="Mobile" value={profile.mobile || profile.phone} /><ReviewItem label="Email" value={profile.email} /><ReviewItem label="Address" value={profile.address} /><ReviewItem label="Experience" value={`${profile.experience || 0} years`} /><ReviewItem label="Game/Sport" value={profile.sports?.join?.(', ') || profile.sport || '—'} /></div></section>}
            {!loadError && !loading && section === 'Bank Details' && <section className="coach-panel"><div className="coach-section-heading"><div><span className="section-kicker">PRIVATE PAYMENT INFORMATION</span><h2>Bank details</h2></div><button type="button" className="btn btn-secondary" onClick={() => { setBankForm({ bankName: bankDetails.bankName || '', accountHolderName: bankDetails.accountHolderName || '', accountNumber: bankDetails.accountNumber || '', ifscCode: bankDetails.ifscCode || '', mobileNumber: bankDetails.mobileNumber || '' }); setBankErrors({}); setBankError(''); setBankEditing(true); }}>{bankDetails.accountNumber ? 'Edit bank details' : 'Add bank details'}</button></div>{bankLoading ? <p role="status">Loading private bank details…</p> : bankDetails.accountNumber ? <div className="review-grid"><ReviewItem label="Account Holder" value={bankDetails.accountHolderName} /><ReviewItem label="Bank" value={bankDetails.bankName} /><ReviewItem label="Account Number" value={maskBankAccountNumber(bankDetails.accountNumber)} /><ReviewItem label="IFSC Code" value={bankDetails.ifscCode} /><ReviewItem label="Bank Mobile" value={bankDetails.mobileNumber} /></div> : <div className="coach-empty-state"><strong>No bank details added</strong><p>Your bank information is private and only visible to you.</p></div>}</section>}
          </div>
        </div>
      </main>
      {profileEditing && (
        <div className="review-modal-backdrop">
          <section className="review-modal staff-profile-modal" role="dialog" aria-modal="true" aria-labelledby="coach-profile-title">
            <button type="button" className="popup-close-button modal-close" onClick={() => setProfileEditing(false)} aria-label="Close" title="Close" disabled={savingProfile}>×</button>
            <span className="section-kicker">COACH PROFILE</span>
            <h2 id="coach-profile-title">EDIT COACH PROFILE</h2>
            {profileError && !profileEditing && <p className="form-alert" role="alert">{profileError}</p>}
            <div className="coach-profile-form">
              <div className="staff-photo-field"><span className="form-field-label">Profile Photo</span><div className="staff-photo-control">{profileForm.profilePhoto ? <img className="staff-photo-preview" src={profileForm.profilePhoto} alt="Coach profile preview" /> : <span className="staff-photo-preview staff-photo-placeholder" aria-hidden="true"><AdminIcon name="user" size={24} /></span>}<label className="btn btn-secondary staff-photo-upload">Change photo<input type="file" accept="image/*" aria-label="Upload coach profile photo" onChange={async (event) => { const file = event.target.files?.[0]; if (!file) return; try { const profilePhoto = await compressStaffProfilePhoto(file); setProfileForm((current) => ({ ...current, profilePhoto })); setProfileError(''); } catch (error) { setProfileError(error.message || 'Unable to process profile photo.'); } finally { event.target.value = ''; } }} /></label>{profileForm.profilePhoto && <button type="button" className="text-button" onClick={() => setProfileForm((current) => ({ ...current, profilePhoto: '' }))}>Remove photo</button>}</div></div>
              <Field label="Full Name" value={profileForm.fullName} onChange={(value) => setProfileForm((current) => ({ ...current, fullName: value }))} />
              <Field label="Mobile" value={profileForm.mobile} onChange={(value) => setProfileForm((current) => ({ ...current, mobile: value }))} />
              <Field label="Address" value={profileForm.address} onChange={(value) => setProfileForm((current) => ({ ...current, address: value }))} />
              <Field label="Experience (years)" type="number" value={profileForm.experience} onChange={(value) => setProfileForm((current) => ({ ...current, experience: value }))} />
              <Field label="Sports (comma separated)" value={profileForm.sports} onChange={(value) => setProfileForm((current) => ({ ...current, sports: value }))} />
              <Field label="Email" value={profile.email} readOnly />
              <div className="staff-bank-form-actions">
                <button type="button" className="btn btn-secondary" onClick={() => setProfileEditing(false)} disabled={savingProfile}>Cancel</button>
                <button type="button" className="btn btn-primary" disabled={savingProfile} onClick={saveCoachProfile}>{savingProfile ? 'Saving…' : 'Save profile'}</button>
              </div>
            </div>
          </section>
        </div>
      )}
      {bankEditing && (
        <div className="review-modal-backdrop">
          <section className="review-modal staff-bank-modal" role="dialog" aria-modal="true" aria-labelledby="coach-bank-title">
            <button type="button" className="popup-close-button modal-close" onClick={() => setBankEditing(false)} aria-label="Close" title="Close" disabled={savingBank}>×</button>
            <span className="section-kicker">COACH PROFILE</span>
            <h2 id="coach-bank-title">{bankDetails.accountNumber ? 'UPDATE BANK DETAILS' : 'ADD BANK DETAILS'}</h2>
            {bankError && <p className="form-alert" role="alert">{bankError}</p>}
            <form className="form-grid two" onSubmit={saveBankDetails} noValidate>
              <Field label="Bank Name" value={bankForm.bankName || ''} onChange={(value) => setBankForm((current) => ({ ...current, bankName: value }))} placeholder="Enter bank name" error={bankErrors.bankName} required />
              <Field label="Account Holder Name" value={bankForm.accountHolderName || ''} onChange={(value) => setBankForm((current) => ({ ...current, accountHolderName: value }))} placeholder="Name on bank account" error={bankErrors.accountHolderName} required />
              <Field label="Bank Account Number" value={bankForm.accountNumber || ''} onChange={(value) => setBankForm((current) => ({ ...current, accountNumber: value.replace(/\D/g, '').slice(0, 18) }))} placeholder="9–18 digits" error={bankErrors.accountNumber} required inputMode="numeric" maxLength={18} />
              <Field label="IFSC Code" value={bankForm.ifscCode || ''} onChange={(value) => setBankForm((current) => ({ ...current, ifscCode: value.replace(/[^a-z\d]/gi, '').toUpperCase().slice(0, 11) }))} placeholder="e.g. SBIN0001234" error={bankErrors.ifscCode} required maxLength={11} />
              <Field label="Bank Mobile Number" value={bankForm.mobileNumber || ''} onChange={(value) => setBankForm((current) => ({ ...current, mobileNumber: value.replace(/\D/g, '').slice(0, 10) }))} placeholder="10-digit Indian mobile" error={bankErrors.mobileNumber} required inputMode="numeric" maxLength={10} />
              <div className="staff-bank-form-actions">
                <button type="button" className="btn btn-secondary" onClick={() => setBankEditing(false)} disabled={savingBank}>Cancel</button>
                <button type="submit" className="btn btn-primary" disabled={savingBank}>{savingBank ? 'SAVING...' : 'Save Changes'}</button>
              </div>
            </form>
          </section>
        </div>
      )}
    </div>
  );
}

function CoachTournamentList({ tournaments, applicationForTournament, onApply, emptyText }) {
  if (!tournaments.length) return <div className="coach-empty-state"><strong>No matching tournaments</strong><p>{emptyText}</p></div>;
  return <PaginatedList items={tournaments} pageSize={8} label="Tournament opportunity pages">{(pageTournaments) => <div className="coach-tournament-grid">{pageTournaments.map((tournament) => {
    const application = applicationForTournament(tournament.id);
    const startDate = tournament.startDate ? formatDate(tournament.startDate) : 'Date to be announced';
    return <article className="coach-tournament-card" key={tournament.id}>
      {tournament.image ? <img src={tournament.image} alt="" /> : <div className="coach-tournament-art"><AdminIcon name="trophy" size={30} /></div>}
      <div className="coach-tournament-content"><TournamentStatusLabel tournament={tournament} sport={tournament.sport} /><h3>{tournament.name}</h3><p>{startDate} · {tournament.city || tournament.turf?.city || 'Location pending'}</p><div className="coach-tournament-actions">{application && !['rejected', 'withdrawn'].includes(application.status) ? <span className={`status-pill status-${application.status}`}>{application.status}</span> : <button type="button" className="btn btn-primary" onClick={() => onApply(tournament)}>{application ? 'Request again' : 'Request coach assignment'}</button>}</div></div>
    </article>;
  })}</div>}</PaginatedList>;
}

function TournamentStatusLabel({ tournament, sport }) {
  const timeline = getTournamentTimeline(tournament);
  return <>
    <span className="section-kicker">{sport} / {getTournamentDisplayStatus(tournament)}</span>
    {timeline.startsToday && <span className="tournament-start-highlight">STARTS TODAY</span>}
  </>;
}

function StaffProfilePage({ profile, onLogout, onProfileUpdated }) {
  const roleLabel = profile.role === ROLES.COACH ? 'Coach' : 'Scorer';
  const sections = [
    { id: 'Overview', icon: 'grid' },
    { id: 'Tournaments', icon: 'trophy' },
    { id: 'My Applications', icon: 'clipboard' },
    { id: `${roleLabel} Profile`, icon: 'user' },
    { id: 'Bank Details', icon: 'shield' },
  ];
  const [section, setSection] = useState('Overview');
  const [collapsed, setCollapsed] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [editingProfile, setEditingProfile] = useState(false);
  const [profileForm, setProfileForm] = useState({
    fullName: profile.fullName || profile.name || '',
    mobile: profile.mobile || '',
    address: profile.address || '',
    experience: String(profile.experience || ''),
    sports: (Array.isArray(profile.sports) && profile.sports.length ? profile.sports : [profile.sport].filter(Boolean)).join(', '),
    profilePhoto: staffProfilePhoto(profile),
  });
  const [profileError, setProfileError] = useState('');
  const [isSavingProfile, setIsSavingProfile] = useState(false);
  const [notice, setNotice] = useState('');
  const [tournaments, setTournaments] = useState([]);
  const [applications, setApplications] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [refreshKey, setRefreshKey] = useState(0);
  const [bankEditorOpen, setBankEditorOpen] = useState(false);
  const [bankForm, setBankForm] = useState(() => ({
    bankName: profile.bankDetails?.bankName || '',
    accountHolderName: profile.bankDetails?.accountHolderName || '',
    accountNumber: profile.bankDetails?.accountNumber || '',
    ifscCode: profile.bankDetails?.ifscCode || '',
    mobileNumber: profile.bankDetails?.mobileNumber || '',
  }));
  const [bankErrors, setBankErrors] = useState({});
  const [bankToast, setBankToast] = useState(null);
  const [isSavingBankDetails, setIsSavingBankDetails] = useState(false);
  const [bankDetails, setBankDetails] = useState({});
  const [isLoadingBankDetails, setIsLoadingBankDetails] = useState(true);
  const initials = String(profile.name || profile.fullName || roleLabel).trim().split(/\s+/).slice(0, 2).map((part) => part[0]).join('').toUpperCase();

  useEffect(() => {
    const profilePhoto = staffProfilePhoto(profile);
    setProfileForm((current) => current.profilePhoto === profilePhoto ? current : { ...current, profilePhoto });
  }, [profile.profilePhoto, profile.profile?.profilePhoto]);

  useEffect(() => {
    if (!menuOpen) return undefined;
    const previousOverflow = document.body.style.overflow;
    const closeOnEscape = (event) => {
      if (event.key === 'Escape') setMenuOpen(false);
    };
    document.body.style.overflow = 'hidden';
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [menuOpen]);

  const chooseSection = (next) => {
    setSection(next);
    setMenuOpen(false);
    setNotice('');
    setProfileError('');
  };

  useEffect(() => {
    let active = true;
    authApi.privateProfile()
      .then(({ profile: privateProfile }) => {
        if (active) setBankDetails(privateProfile.bankDetails || {});
      })
      .catch((error) => {
        if (active) setBankToast({
          tone: 'danger',
          title: 'Unable to load private profile details',
          text: error.message || 'Please try again.',
        });
      })
      .finally(() => {
        if (active) setIsLoadingBankDetails(false);
      });
    return () => { active = false; };
  }, []);

  const sportMatches = Array.isArray(profile.sports) && profile.sports.length
    ? profile.sports
    : [profile.sport].filter(Boolean);

  const applicationForTournament = (tournamentId) => applications.find((application) => (
    String(application.tournament?._id || application.tournament?.id || application.tournamentId || application.tournament || '') === String(tournamentId)
    && (!application.role || application.role === profile.role)
  ));

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadError('');
    Promise.all([
      tournamentApi.listPage({
        page: 1,
        limit: 100,
        sortBy: 'startDate',
        order: 'asc',
        startDateFrom: new Date().toISOString().slice(0, 10),
      }),
      staffApi.listApplications(),
    ]).then(([tournamentResult, applicationResult]) => {
      if (!active) return;
      const now = new Date();
      const matchingTournaments = (tournamentResult.tournaments || []).filter((tournament) => {
        const startDate = tournament.startDate ? new Date(tournament.startDate).getTime() : NaN;
        const sport = String(tournament.sport || '').trim().toLowerCase();
        return Number.isFinite(startDate)
          && isTournamentCurrentlyVisible(tournament, now)
          && ['open', 'closed', 'live'].includes(tournament.status)
          && sportMatches.some((match) => String(match).trim().toLowerCase() === sport);
      }).map((tournament) => ({
        ...tournament,
        id: String(tournament._id || tournament.id),
      }));
      setTournaments(matchingTournaments);
      setApplications(applicationResult || []);
    }).catch((error) => {
      if (active) setLoadError(error.message || 'Unable to load scorer dashboard data.');
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [profile.id, profile.role, sportMatches.join('|'), refreshKey]);

  const handleApply = async (tournament) => {
    setNotice('');
    try {
      await staffApi.createApplication({
        role: profile.role,
        tournament: String(tournament.id),
        details: `${roleLabel} application for ${tournament.name}`,
      });
      setRefreshKey((value) => value + 1);
      setNotice(`Application submitted for ${tournament.name}.`);
    } catch (error) {
      setNotice(error.message || 'Unable to save your application. Please try again.');
    }
  };

  const refreshDashboard = () => setRefreshKey((value) => value + 1);

  const openProfileEditor = () => {
    const sports = Array.isArray(profile.sports) && profile.sports.length ? profile.sports : [profile.sport].filter(Boolean);
    setProfileForm({
      fullName: profile.fullName || profile.name || '',
      mobile: profile.mobile || profile.phone || '',
      address: profile.address || '',
      experience: String(profile.experience || ''),
      sports: sports.join(', '),
      profilePhoto: staffProfilePhoto(profile),
    });
    setProfileError('');
    setEditingProfile(true);
  };

  const openBankEditor = () => {
    setBankForm({
      bankName: bankDetails.bankName || '',
      accountHolderName: bankDetails.accountHolderName || '',
      accountNumber: bankDetails.accountNumber || '',
      ifscCode: bankDetails.ifscCode || '',
      mobileNumber: bankDetails.mobileNumber || '',
    });
    setBankErrors({});
    setBankEditorOpen(true);
  };

  const saveProfile = async () => {
    setIsSavingProfile(true);
    setProfileError('');
    try {
      const sports = profileForm.sports.split(',').map((sport) => sport.trim()).filter(Boolean);
      const { user } = await authApi.updateProfile({
        fullName: profileForm.fullName.trim(),
        phone: profileForm.mobile.trim(),
        profile: {
          address: profileForm.address.trim(),
          experience: Number(profileForm.experience),
          sports,
          sport: sports[0] || '',
          profilePhoto: profileForm.profilePhoto,
        },
      });
      onProfileUpdated(user);
      setEditingProfile(false);
    } catch (error) {
      setProfileError(error.message || 'Unable to update your profile. Please try again.');
    } finally {
      setIsSavingProfile(false);
    }
  };

  const saveBankDetails = async (event) => {
    event.preventDefault();
    if (isSavingBankDetails) return;
    const normalized = normalizeStaffBankDetails(bankForm);
    setBankErrors(normalized.errors);
    if (!normalized.valid) return;

    setIsSavingBankDetails(true);
    try {
      const { user } = await authApi.updateProfile({ profile: { bankDetails: normalized.bankDetails } });
      onProfileUpdated(user);
      setBankDetails(user.profile.bankDetails || {});
      setBankForm(user.profile.bankDetails || {});
      setBankEditorOpen(false);
      setBankToast({ tone: 'success', title: 'Bank details updated successfully.' });
    } catch (error) {
      setBankToast({
        tone: 'danger',
        title: 'Unable to update bank details',
        text: error.message || 'Please try again.',
      });
    } finally {
      setIsSavingBankDetails(false);
    }
  };

  const renderTournaments = (items) => (
    <PaginatedList items={items} pageSize={8} label="Scoring tournament pages">{(pageItems) => <div className="coach-tournament-grid">
      {pageItems.length ? pageItems.map((tournament) => {
        const application = applicationForTournament(tournament.id);
        const image = tournament.image || tournament.coverImage || tournament.posterImage;
        return (
          <article key={tournament.id} className="coach-tournament-card">
            {image ? <img src={image} alt={`${tournament.name} tournament`} /> : <div className="coach-tournament-art" aria-hidden="true"><AdminIcon name="trophy" size={30} /></div>}
            <div className="coach-tournament-content">
              <TournamentStatusLabel tournament={tournament} sport={tournament.sport || 'General'} />
              <h3>{tournament.name}</h3>
              <p>{tournament.startDate || tournament.date ? formatDate(tournament.startDate || tournament.date) : 'Date to be announced'} · {tournament.city || tournament.turf?.city || 'Location pending'}</p>
              <div className="coach-tournament-actions">
                {application && !['rejected', 'withdrawn'].includes(application.status)
                  ? <span className={`status-pill status-${application.status}`}>{application.status}</span>
                  : <button type="button" className="btn btn-primary" onClick={() => handleApply(tournament)}>{application ? 'Request again' : 'Select tournament for scorer'}</button>}
              </div>
            </div>
          </article>
        );
      }) : <div className="coach-empty-state"><strong>No tournaments available</strong><p>Matching tournament opportunities for your selected sports will appear here.</p></div>}
    </div>}</PaginatedList>
  );
  const displayedApplications = applications.filter((application) => !application.role || application.role === profile.role);
  const profileSection = `${roleLabel} Profile`;
  const pendingCount = displayedApplications.filter((application) => application.status === 'pending').length;
  const approvedCount = displayedApplications.filter((application) => application.status === 'approved').length;

  return (
    <div className={`dashboard-shell dashboard-page coach-dashboard scorer-dashboard ${collapsed ? 'sidebar-collapsed' : ''}`}>
      <header className="app-topbar dashboard-topbar owner-dashboard-bar">
        <div className="topbar-inner">
          <button type="button" className="mobile-dashboard-menu" onClick={() => setMenuOpen((value) => !value)} aria-label="Toggle scorer navigation" aria-expanded={menuOpen} aria-controls="scorer-dashboard-navigation"><AdminIcon name="menu" size={20} /></button>
          <span className="dashboard-role-title">Scorer Dashboard</span>
          <span className="owner-topbar-spacer" aria-hidden="true" />
          <div className="owner-topbar-actions">
            <div className="topbar-account">{staffProfilePhoto(profile) ? <img className="topbar-avatar" src={staffProfilePhoto(profile)} alt={`${profile.name || profile.fullName} profile`} /> : <span className="topbar-avatar-initials">{initials}</span>}<span className="topbar-account-name">{profile.name || profile.fullName}</span></div>
            <button type="button" className="dashboard-logout-btn" onClick={onLogout}><AdminIcon name="logout" size={18} /><span>Logout</span></button>
          </div>
        </div>
      </header>
      {menuOpen && <button type="button" className="dashboard-drawer-scrim" aria-label="Close scorer navigation" onClick={() => setMenuOpen(false)} />}
      <aside id="scorer-dashboard-navigation" className={`dashboard-sidebar-wrap owner-sidebar-wrap ${menuOpen ? 'open' : ''} ${collapsed ? 'is-collapsed' : ''}`} aria-label="Scorer dashboard navigation">
        <div className="dashboard-sidebar">
          <div className="dashboard-sidebar-brand">
            <button type="button" className="dashboard-collapse-btn owner-sidebar-collapse" onClick={() => setCollapsed((value) => !value)} aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} aria-pressed={collapsed}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M9 5l7 7-7 7" /><path d="M15 5l7 7-7 7" /></svg>
            </button>
            <img className="brand-logo-img" src={logo} alt="CLIFT" />
          </div>
          <nav className="dashboard-sidebar-nav">
            <ul className="nav-list">{sections.map((item) => <li key={item.id}><button type="button" className={`nav-item ${section === item.id ? 'active' : ''}`} aria-current={section === item.id ? 'page' : undefined} title={collapsed ? item.id : undefined} onClick={() => chooseSection(item.id)}><span className="nav-icon"><AdminIcon name={item.icon} size={18} /></span><span className="nav-label">{item.id}</span></button></li>)}</ul>
          </nav>
          <div className="dashboard-sidebar-footer"><div className="dashboard-sidebar-account">{staffProfilePhoto(profile) ? <img className="dashboard-sidebar-avatar profile-avatar-image" src={staffProfilePhoto(profile)} alt={`${profile.name || profile.fullName} profile`} /> : <span className="dashboard-sidebar-avatar">{initials}</span>}<div className="account-meta"><strong>{profile.name || profile.fullName}</strong><small>Scorer</small></div></div></div>
        </div>
      </aside>
      <main className={`dashboard-main with-sidebar coach-dashboard-main ${collapsed ? 'has-collapsed-sidebar' : ''}`}>
        <div className="dashboard-container">
          <div className="content-padding">
            <div className="page-title-row coach-page-heading">
              <div><span className="section-kicker">SCORER WORKSPACE / {sportMatches.join(', ') || 'SPORTS'}</span><h1>{section.toUpperCase()}.</h1><p>Manage scoring opportunities, track tournament requests and keep your scorer profile up to date.</p></div>
              <span className="owner-badge">SCORER ACCOUNT</span>
            </div>
            {notice && <p className="coach-notice" role="status">{notice}</p>}
            {profileError && !editingProfile && <p className="form-alert" role="alert">{profileError}</p>}
            {loadError && <div className="coach-state-message" role="alert"><p>{loadError}</p><button type="button" className="btn btn-secondary" onClick={refreshDashboard}>Retry loading</button></div>}
            {!loadError && loading && <div className="coach-state-message" role="status">Loading live tournaments and your scoring requests…</div>}
            {!loadError && !loading && <>
            {section === 'Overview' && <>
              <div className="coach-stat-grid">
                <article className="coach-stat-card"><span>AVAILABLE TOURNAMENTS</span><strong>{tournaments.length}</strong><small>Matched to your scoring sports</small></article>
                <article className="coach-stat-card"><span>PENDING REQUESTS</span><strong>{pendingCount}</strong><small>Waiting for an admin decision</small></article>
                <article className="coach-stat-card"><span>APPROVED REQUESTS</span><strong>{approvedCount}</strong><small>Confirmed scoring assignments</small></article>
              </div>
              <div className="coach-section-heading"><div><span className="section-kicker">MATCHED TO YOUR SPORTS</span><h2>Tournament opportunities</h2></div><button type="button" className="btn btn-secondary" onClick={() => chooseSection('Tournaments')}>View all tournaments</button></div>
              {renderTournaments(tournaments.slice(0, 3))}
              <div className="coach-section-heading"><div><span className="section-kicker">ADMIN REVIEW</span><h2>Recent applications</h2></div><button type="button" className="btn btn-secondary" onClick={() => chooseSection('My Applications')}>View applications</button></div>
              {displayedApplications.length ? <div className="coach-application-list">{displayedApplications.slice(0, 3).map((application) => <article className="coach-application-card" key={application.id}><div><span className="section-kicker">TOURNAMENT REQUEST</span><h3>{application.tournament?.name || application.tournamentName || 'Tournament'}</h3><p>Submitted {formatDate(application.createdAt || application.appliedAt) || 'recently'}</p></div><span className={`status-pill status-${application.status}`}>{application.status}</span></article>)}</div> : <div className="coach-empty-state"><strong>No scoring requests yet</strong><p>Choose a tournament above to send your scoring request to the admin team.</p></div>}
            </>}
            {section === 'Overview' && <AccountNotifications />}
            {section === 'Tournaments' && <section className="coach-panel"><div className="coach-section-heading"><div><span className="section-kicker">SCORING OPPORTUNITIES</span><h2>Available tournaments</h2></div></div>{renderTournaments(tournaments)}</section>}
            {section === 'My Applications' && <section className="coach-panel"><div className="coach-section-heading"><div><span className="section-kicker">ADMIN REVIEW</span><h2>Your tournament requests</h2></div><button type="button" className="btn btn-secondary" onClick={refreshDashboard}>Refresh status</button></div>{displayedApplications.length ? <PaginatedList items={displayedApplications} pageSize={10} label="Scorer application pages">{(pageApplications) => <div className="coach-application-list">{pageApplications.map((application) => <article className="coach-application-card" key={application.id}><div><span className="section-kicker">TOURNAMENT REQUEST</span><h3>{application.tournament?.name || 'Tournament'}</h3><p>Submitted {formatDate(application.createdAt) || 'recently'}</p></div><span className={`status-pill status-${application.status}`}>{application.status}</span></article>)}</div>}</PaginatedList> : <div className="coach-empty-state"><strong>No scoring requests submitted</strong><p>Choose a matching tournament to send your scoring request to the admin team.</p></div>}</section>}
            {section === profileSection && <section className="coach-panel"><div className="coach-section-heading"><div><span className="section-kicker">YOUR INFORMATION</span><h2>Scorer profile</h2></div><button type="button" className="btn btn-secondary" onClick={openProfileEditor}>Edit profile</button></div><div className="review-grid"><ReviewItem label="Name" value={profile.name || profile.fullName} /><ReviewItem label="Mobile" value={profile.mobile || profile.phone} /><ReviewItem label="Email" value={profile.email} /><ReviewItem label="Address" value={profile.address} /><ReviewItem label="Experience" value={`${profile.experience || 0} years`} /><ReviewItem label="Game/Sport" value={sportMatches.join(', ') || '—'} /><ReviewItem label="Registration Type" value="Scorer" /></div></section>}
            {section === 'Bank Details' && <section className="coach-panel"><div className="coach-section-heading"><div><span className="section-kicker">PRIVATE PAYMENT INFORMATION</span><h2>Bank details</h2></div><button type="button" className="btn btn-secondary" onClick={openBankEditor}>{bankDetails.accountNumber ? 'Edit bank details' : 'Add bank details'}</button></div>{isLoadingBankDetails ? <div className="coach-state-message" role="status">Loading private bank details…</div> : bankDetails.accountNumber ? <div className="review-grid staff-bank-details"><ReviewItem label="Account Holder Name" value={bankDetails.accountHolderName} /><ReviewItem label="Bank Name" value={bankDetails.bankName} /><ReviewItem label="Account Number" value={maskBankAccountNumber(bankDetails.accountNumber)} /><ReviewItem label="IFSC Code" value={bankDetails.ifscCode} /><ReviewItem label="Bank Mobile Number" value={bankDetails.mobileNumber} /></div> : <div className="coach-empty-state"><strong>Bank details not added yet</strong><p>Add your bank information to keep payment details current.</p></div>}</section>}
            </>}
          </div>
        </div>
      </main>
      {editingProfile && (
        <div className="review-modal-backdrop">
          <section className="review-modal staff-profile-modal" role="dialog" aria-modal="true" aria-labelledby="staff-profile-title">
            <button type="button" className="popup-close-button modal-close" onClick={() => setEditingProfile(false)} aria-label="Close" title="Close" disabled={isSavingProfile}>×</button>
            <span className="section-kicker">{roleLabel.toUpperCase()} PROFILE</span>
            <h2 id="staff-profile-title">EDIT {roleLabel.toUpperCase()} PROFILE</h2>
            {profileError && <p className="form-alert" role="alert">{profileError}</p>}
            <div className="coach-profile-form">
              <div className="staff-photo-field"><span className="form-field-label">Profile Photo</span><div className="staff-photo-control">{profileForm.profilePhoto ? <img className="staff-photo-preview" src={profileForm.profilePhoto} alt={`${roleLabel} profile preview`} /> : <span className="staff-photo-preview staff-photo-placeholder" aria-hidden="true"><AdminIcon name="user" size={24} /></span>}<label className="btn btn-secondary staff-photo-upload">{profileForm.profilePhoto ? 'Change photo' : 'Upload photo'}<input type="file" accept="image/*" aria-label={`Upload ${roleLabel.toLowerCase()} profile photo`} onChange={async (event) => { const file = event.target.files?.[0]; if (!file) return; try { const profilePhoto = await compressStaffProfilePhoto(file); setProfileForm((current) => ({ ...current, profilePhoto })); setProfileError(''); } catch (error) { setProfileError(error.message || `Unable to process ${roleLabel.toLowerCase()} profile photo.`); } finally { event.target.value = ''; } }} /></label>{profileForm.profilePhoto && <button type="button" className="text-button" onClick={() => setProfileForm((current) => ({ ...current, profilePhoto: '' }))}>Remove photo</button>}</div></div>
              <Field label="Full Name" value={profileForm.fullName} onChange={(value) => setProfileForm((current) => ({ ...current, fullName: value }))} />
              <Field label="Mobile" value={profileForm.mobile} onChange={(value) => setProfileForm((current) => ({ ...current, mobile: value }))} />
              <Field label="Address" value={profileForm.address} onChange={(value) => setProfileForm((current) => ({ ...current, address: value }))} />
              <Field label="Experience (years)" type="number" value={profileForm.experience} onChange={(value) => setProfileForm((current) => ({ ...current, experience: value }))} />
              <Field label="Sports (comma separated)" value={profileForm.sports} onChange={(value) => setProfileForm((current) => ({ ...current, sports: value }))} />
              <Field label="Email" value={profile.email} readOnly />
              <div className="staff-bank-form-actions">
                <button type="button" className="btn btn-secondary" onClick={() => setEditingProfile(false)} disabled={isSavingProfile}>Cancel</button>
                <button type="button" className="btn btn-primary" disabled={isSavingProfile} onClick={saveProfile}>{isSavingProfile ? 'Saving…' : 'Save profile'}</button>
              </div>
            </div>
          </section>
        </div>
      )}
      {bankEditorOpen && (
        <div className="review-modal-backdrop">
          <section className="review-modal staff-bank-modal" role="dialog" aria-modal="true" aria-labelledby="staff-bank-title">
            <button type="button" className="popup-close-button modal-close" onClick={() => setBankEditorOpen(false)} aria-label="Close" title="Close">×</button>
            <span className="section-kicker">{roleLabel.toUpperCase()} PROFILE</span>
            <h2 id="staff-bank-title">{bankDetails.accountNumber ? 'UPDATE BANK DETAILS' : 'ADD BANK DETAILS'}</h2>
            <form className="form-grid two" onSubmit={saveBankDetails} noValidate>
              <Field label="Bank Name" value={bankForm.bankName} onChange={(value) => setBankForm((current) => ({ ...current, bankName: value }))} placeholder="Enter bank name" error={bankErrors.bankName} required />
              <Field label="Account Holder Name" value={bankForm.accountHolderName} onChange={(value) => setBankForm((current) => ({ ...current, accountHolderName: value }))} placeholder="Name on bank account" error={bankErrors.accountHolderName} required />
              <Field label="Bank Account Number" value={bankForm.accountNumber} onChange={(value) => setBankForm((current) => ({ ...current, accountNumber: value.replace(/\D/g, '').slice(0, 18) }))} placeholder="9–18 digits" error={bankErrors.accountNumber} required inputMode="numeric" maxLength={18} />
              <Field label="IFSC Code" value={bankForm.ifscCode} onChange={(value) => setBankForm((current) => ({ ...current, ifscCode: value.replace(/[^a-z\d]/gi, '').toUpperCase().slice(0, 11) }))} placeholder="e.g. SBIN0001234" error={bankErrors.ifscCode} required maxLength={11} />
              <Field label="Bank Mobile Number" value={bankForm.mobileNumber} onChange={(value) => setBankForm((current) => ({ ...current, mobileNumber: value.replace(/\D/g, '').slice(0, 10) }))} placeholder="10-digit Indian mobile" error={bankErrors.mobileNumber} required inputMode="numeric" maxLength={10} />
              <div className="staff-bank-form-actions">
                <button type="button" className="btn btn-secondary" onClick={() => setBankEditorOpen(false)} disabled={isSavingBankDetails}>Cancel</button>
                <button type="submit" className="btn btn-primary" disabled={isSavingBankDetails}>{isSavingBankDetails ? 'SAVING...' : 'Save Changes'}</button>
              </div>
            </form>
          </section>
        </div>
      )}
      <Toast toast={bankToast} onDismiss={() => setBankToast(null)} />
    </div>
  );
}

const defaultOpeningHours = () => ({
  Monday: { open: true, from: '06:00', to: '23:00' },
  Tuesday: { open: true, from: '06:00', to: '23:00' },
  Wednesday: { open: true, from: '06:00', to: '23:00' },
  Thursday: { open: true, from: '06:00', to: '23:00' },
  Friday: { open: true, from: '06:00', to: '23:00' },
  Saturday: { open: true, from: '07:00', to: '22:30' },
  Sunday: { open: false, from: '09:00', to: '21:00' },
});

const openingDays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

const formatTimeLabel = (value) => {
  if (!value) return '';
  const [hours, minutes] = value.split(':').map(Number);
  if (Number.isNaN(hours) || Number.isNaN(minutes)) return value;
  const suffix = hours >= 12 ? 'PM' : 'AM';
  const displayHour = hours % 12 || 12;
  return `${displayHour}:${String(minutes).padStart(2, '0')} ${suffix}`;
};

const formatOpeningHours = (hours) => openingDays
  .filter((day) => hours[day]?.open)
  .map((day) => `${day} ${formatTimeLabel(hours[day].from)} to ${formatTimeLabel(hours[day].to)}`)
  .join(' • ');

function TurfOwnerRegistration() {
  const googleProfile = useGoogleSignupProfile();
  const [form, setForm] = useState({
    ownerName: googleProfile.fullName || "",
    ownerMobile: "",
    ownerEmail: googleProfile.email || "",
    password: "",
    confirmPassword: "",
    bankDetails: {
      bankName: "",
      accountHolderName: "",
      accountNumber: "",
      ifscCode: "",
      mobileNumber: "",
    },
    alternateMobile: "",
    profilePhoto: "",
    ownerHouse: "",
    ownerStreet: "",
    ownerCity: "Vadodara",
    ownerState: "Gujarat",
    ownerPincode: "",
    turfName: "",
    turfDescription: "",
    pricePerHour: "",
    paymentQrCode: "",
    whatsappQrCode: "",
    whatsappNumber: "",
    turfType: "",
    turfLength: "",
    turfWidth: "",
    turfSizeUnit: "ft",
    playingAreas: "",
    sports: ["Cricket"],
    facilities: ["Parking"],
    openingHours: defaultOpeningHours(),
    turfHouse: "",
    turfStreet: "",
    turfArea: "",
    turfCity: "Vadodara",
    turfState: "Gujarat",
    turfPincode: "",
    locationLabel: "",
    turfImages: [],
    primaryImage: "",
    contactNumber: "",
    turfEmail: "",
    bookingInstructions: "",
    rules: "",
  });
  const [errors, setErrors] = useState({});
  const [review, setReview] = useState(false);
  const [verification, setVerification] = useState(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [registrationError, setRegistrationError] = useState("");
  const [verifiedPincodes, setVerifiedPincodes] = useState({
    ownerPincode: "",
    turfPincode: "",
  });
  const submissionLock = useRef(false);

  const setField = (key, value) => {
    setForm((current) => ({ ...current, [key]: value }));
    setErrors((current) =>
      current[key] ? { ...current, [key]: "" } : current,
    );
  };

  const setBankField = (key, value) => {
    setForm((current) => ({
      ...current,
      bankDetails: { ...current.bankDetails, [key]: value },
    }));
    setErrors((current) => ({ ...current, [key]: "" }));
  };

  const setPincode = (key, value) => {
    setField(key, value.replace(/\D/g, "").slice(0, 6));
    setVerifiedPincodes((current) => ({ ...current, [key]: "" }));
  };

  const toggleSelection = (key, value) =>
    setForm((current) => {
      const list = current[key] || [];
      return {
        ...current,
        [key]: list.includes(value)
          ? list.filter((item) => item !== value)
          : [...list, value],
      };
    });

  const handleOpeningToggle = (day) => {
    setForm((current) => ({
      ...current,
      openingHours: {
        ...current.openingHours,
        [day]: {
          ...current.openingHours[day],
          open: !current.openingHours[day].open,
        },
      },
    }));
  };

  const updateOpeningTime = (day, field, value) => {
    setForm((current) => ({
      ...current,
      openingHours: {
        ...current.openingHours,
        [day]: {
          ...current.openingHours[day],
          [field]: value,
        },
      },
    }));
  };

  const validate = () => {
    const nextErrors = {};
    const ownerMobile = form.ownerMobile.replace(/\s/g, "");
    const turfMobile = (form.contactNumber || ownerMobile).replace(/\s/g, "");

    if (!form.ownerName.trim())
      nextErrors.ownerName = "Owner name is required.";
    if (!/^\d{10}$/.test(ownerMobile))
      nextErrors.ownerMobile = "Enter a valid 10-digit mobile number.";
    if (!/^\S+@\S+\.\S+$/.test(form.ownerEmail.trim()))
      nextErrors.ownerEmail = "Enter a valid email address.";
    if (
      form.alternateMobile.trim() &&
      !/^\d{10}$/.test(form.alternateMobile.replace(/\s/g, ""))
    ) {
      nextErrors.alternateMobile =
        "Enter a valid 10-digit alternate mobile number.";
    }
    if (!isValidNewPassword(form.password))
      nextErrors.password = PASSWORD_POLICY_MESSAGE;
    if (!form.confirmPassword)
      nextErrors.confirmPassword = "Confirm password is required.";
    else if (form.password !== form.confirmPassword)
      nextErrors.confirmPassword = "Passwords do not match.";
    const bankValidation = normalizeStaffBankDetails(form.bankDetails);
    Object.assign(nextErrors, bankValidation.errors);
    if (!form.profilePhoto)
      nextErrors.profilePhoto = "Please upload an owner profile photo.";
    if (!form.ownerCity.trim())
      nextErrors.ownerCity = "Owner city is required.";
    if (!form.ownerState.trim())
      nextErrors.ownerState = "Owner state is required.";
    if (!form.ownerHouse.trim())
      nextErrors.ownerHouse = "House or shop number is required.";
    if (!form.ownerStreet.trim())
      nextErrors.ownerStreet = "Street or area is required.";
    if (!/^\d{6}$/.test(form.ownerPincode))
      nextErrors.ownerPincode = "Enter a valid 6-digit pincode.";
    else if (verifiedPincodes.ownerPincode !== form.ownerPincode)
      nextErrors.ownerPincode =
        "Verify the owner pincode and select the correct post office area.";
    if (!form.turfName.trim()) nextErrors.turfName = "Turf name is required.";
    if (
      form.pricePerHour === "" ||
      !Number.isFinite(Number(form.pricePerHour)) ||
      Number(form.pricePerHour) < 0
    ) {
      nextErrors.pricePerHour = "Enter a valid hourly price.";
    }
    if (!form.turfDescription.trim())
      nextErrors.turfDescription = "A short description is required.";
    if (!form.turfLength && !form.turfWidth && !form.turfType)
      nextErrors.turfSize = "Enter turf size or dimensions.";
    if (!form.sports.length) nextErrors.sports = "Select at least one sport.";
    if (!Object.values(form.openingHours).some((day) => day.open))
      nextErrors.openingHours = "Set at least one open day.";
    if (!form.turfHouse.trim())
      nextErrors.turfHouse = "Turf house or plot number is required.";
    if (!form.turfStreet.trim())
      nextErrors.turfStreet = "Turf street or locality is required.";
    if (!form.turfCity.trim()) nextErrors.turfCity = "Turf city is required.";
    if (!form.turfState.trim())
      nextErrors.turfState = "Turf state is required.";
    if (!/^\d{6}$/.test(form.turfPincode))
      nextErrors.turfPincode = "Enter a valid 6-digit turf pincode.";
    else if (verifiedPincodes.turfPincode !== form.turfPincode)
      nextErrors.turfPincode =
        "Verify the turf pincode and select the correct post office area.";
    if (!form.primaryImage)
      nextErrors.primaryImage = "Please upload a primary turf image.";
    if (!/^\d{10}$/.test(turfMobile))
      nextErrors.contactNumber =
        "Turf contact number should be a valid 10-digit mobile number.";
    if (!/^\d{10}$/.test(form.whatsappNumber.replace(/\s/g, "")))
      nextErrors.whatsappNumber = "Enter a valid 10-digit WhatsApp number.";
    if (!/^\S+@\S+\.\S+$/.test((form.turfEmail || form.ownerEmail).trim()))
      nextErrors.turfEmail = "Enter a valid turf email address.";
    setErrors(nextErrors);
    return Object.keys(nextErrors).length === 0;
  };

  const handlePhoto = async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      const result = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const image = new Image();
          image.onload = () => {
            const scale = Math.min(
              1,
              900 / Math.max(image.width, image.height),
            );
            const canvas = document.createElement("canvas");
            canvas.width = Math.round(image.width * scale);
            canvas.height = Math.round(image.height * scale);
            canvas
              .getContext("2d")
              .drawImage(image, 0, 0, canvas.width, canvas.height);
            resolve(canvas.toDataURL("image/jpeg", 0.8));
          };
          image.onerror = reject;
          image.src = reader.result;
        };
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });
      setField("profilePhoto", result);
      setErrors((current) => ({ ...current, profilePhoto: "" }));
    } catch {
      setErrors((current) => ({
        ...current,
        profilePhoto: "This profile photo could not be processed.",
      }));
    }
  };

  const handleTurfImages = async (event) => {
    const files = Array.from(event.target.files || []);
    if (!files.length) return;
    try {
      const processed = await Promise.all(
        files.map(
          (file) =>
            new Promise((resolve, reject) => {
              const reader = new FileReader();
              reader.onload = () => {
                const image = new Image();
                image.onload = () => {
                  const scale = Math.min(
                    1,
                    1200 / Math.max(image.width, image.height),
                  );
                  const canvas = document.createElement("canvas");
                  canvas.width = Math.round(image.width * scale);
                  canvas.height = Math.round(image.height * scale);
                  canvas
                    .getContext("2d")
                    .drawImage(image, 0, 0, canvas.width, canvas.height);
                  resolve(canvas.toDataURL("image/jpeg", 0.8));
                };

                const handleQrImage = async (field, event) => {
                  const file = event.target.files?.[0];
                  event.target.value = "";
                  if (!file) return;
                  if (!file.type.startsWith("image/")) {
                    setErrors((current) => ({
                      ...current,
                      [field]: "Choose a valid image file.",
                    }));
                    return;
                  }
                  try {
                    const dataUrl = await new Promise((resolve, reject) => {
                      const reader = new FileReader();
                      reader.onload = () => {
                        const image = new Image();
                        image.onload = () => {
                          const scale = Math.min(
                            1,
                            900 / Math.max(image.width, image.height),
                          );
                          const canvas = document.createElement("canvas");
                          canvas.width = Math.max(
                            1,
                            Math.round(image.width * scale),
                          );
                          canvas.height = Math.max(
                            1,
                            Math.round(image.height * scale),
                          );
                          const context = canvas.getContext("2d");
                          if (!context) {
                            reject(
                              new Error("Image processing is unavailable."),
                            );
                            return;
                          }
                          context.drawImage(
                            image,
                            0,
                            0,
                            canvas.width,
                            canvas.height,
                          );
                          resolve(canvas.toDataURL("image/jpeg", 0.82));
                        };
                        image.onerror = () =>
                          reject(
                            new Error("This image could not be processed."),
                          );
                        image.src = String(reader.result);
                      };
                      reader.onerror = () =>
                        reject(new Error("This image could not be read."));
                      reader.readAsDataURL(file);
                    });
                    setField(field, dataUrl);
                    setErrors((current) => ({ ...current, [field]: "" }));
                  } catch (error) {
                    setErrors((current) => ({
                      ...current,
                      [field]:
                        error.message || "This image could not be processed.",
                    }));
                  }
                };
                image.onerror = reject;
                image.src = reader.result;
              };
              reader.onerror = reject;
              reader.readAsDataURL(file);
            }),
        ),
      );
      const nextImages = [...(form.turfImages || []), ...processed];
      setForm((current) => ({
        ...current,
        turfImages: nextImages,
        primaryImage: current.primaryImage || nextImages[0] || "",
      }));
      setErrors((current) => ({ ...current, primaryImage: "" }));
    } catch {
      setErrors((current) => ({
        ...current,
        primaryImage: "One or more turf images could not be processed.",
      }));
    }
  };

  const submit = (event) => {
    event.preventDefault();
    setRegistrationError("");
    if (validate()) setReview(true);
  };

  const registerTurf = async () => {
    if (submissionLock.current) return;
    submissionLock.current = true;
    setIsSubmitting(true);
    setRegistrationError("");
    try {
      const payload = {
        ownerName: form.ownerName.trim(),
        ownerMobile: form.ownerMobile.replace(/\s/g, ""),
        ownerEmail: form.ownerEmail.trim(),
        password: form.password,
        bankDetails: normalizeStaffBankDetails(form.bankDetails).bankDetails,
        alternateMobile: form.alternateMobile.trim(),
        profilePhoto: form.profilePhoto || "",
        ownerHouse: form.ownerHouse.trim(),
        ownerStreet: form.ownerStreet.trim(),
        ownerCity: form.ownerCity.trim(),
        ownerState: form.ownerState.trim(),
        ownerPincode: form.ownerPincode,
        turfName: form.turfName.trim(),
        turfDescription: form.turfDescription.trim(),
        pricePerHour: Number(form.pricePerHour),
        paymentQrCode: form.paymentQrCode,
        whatsappQrCode: form.whatsappQrCode,
        whatsappNumber: form.whatsappNumber.replace(/\s/g, ""),
        turfType: form.turfType,
        turfLength: form.turfLength,
        turfWidth: form.turfWidth,
        turfSizeUnit: form.turfSizeUnit,
        playingAreas: form.playingAreas,
        sports: Array.isArray(form.sports) ? form.sports : [],
        facilities: Array.isArray(form.facilities) ? form.facilities : [],
        openingHours: form.openingHours,
        turfHouse: form.turfHouse.trim(),
        turfStreet: form.turfStreet.trim(),
        turfArea: form.turfArea.trim(),
        turfCity: form.turfCity.trim(),
        turfState: form.turfState.trim(),
        turfPincode: form.turfPincode,
        locationLabel: form.locationLabel.trim(),
        turfImages: Array.isArray(form.turfImages) ? form.turfImages : [],
        primaryImage: form.primaryImage || "",
        contactNumber: form.contactNumber.replace(/\s/g, ""),
        turfEmail: (form.turfEmail || form.ownerEmail).trim(),
        bookingInstructions: form.bookingInstructions.trim(),
        rules: form.rules.trim(),
      };

      const result = await authApi.registerTurfOwner(payload);
      setVerification({
        challengeId: result.challengeId,
        email: (payload.turfEmail || payload.ownerEmail).trim().toLowerCase(),
      });
    } catch (error) {
      setRegistrationError(
        error?.message || "Unable to register your turf. Please try again.",
      );
    } finally {
      submissionLock.current = false;
      setIsSubmitting(false);
    }
  };

  if (verification)
    return (
      <EmailVerificationStep
        {...verification}
        loginRole={ROLES.TURF_OWNER}
        successMessage="Turf Owner registration completed successfully. Your email is verified. Please sign in to continue."
      />
    );

  return (
    <div className="player-app registration-page">
      <GlobalHeader />
      <main className="registration-main container">
        <div className="registration-heading">
          <span className="section-kicker">TURF REGISTRATION</span>
          <h1>REGISTER YOUR TURF.</h1>
          <p>
            Share the owner details and turf information needed to list your
            venue on the platform.
          </p>
        </div>
        <form className="registration-form" onSubmit={submit}>
          {errors.duplicate && (
            <div className="form-alert">{errors.duplicate}</div>
          )}
          <section className="form-section">
            <FormSectionTitle number="01" title="Owner Information" />
            <div className="form-grid two">
              <Field
                label="Full Name"
                value={form.ownerName}
                onChange={(value) => setField("ownerName", value)}
                placeholder="Owner's full name"
                error={errors.ownerName}
                required
              />
              <Field
                label="Mobile Number"
                value={form.ownerMobile}
                onChange={(value) => setField("ownerMobile", value)}
                placeholder="98765 43210"
                error={errors.ownerMobile}
                required
              />
              <Field
                label="Email Address"
                type="email"
                value={form.ownerEmail}
                onChange={(value) => setField("ownerEmail", value)}
                placeholder="owner@domain.com"
                error={errors.ownerEmail}
                required
                password={form.password}
                onPasswordChange={(value) => setField("password", value)}
                passwordError={errors.password}
                confirmPassword={form.confirmPassword}
                onConfirmPasswordChange={(value) =>
                  setField("confirmPassword", value)
                }
                confirmPasswordError={errors.confirmPassword}
              />
              <Field
                label="Alternate Contact Number"
                value={form.alternateMobile}
                onChange={(value) => setField("alternateMobile", value)}
                placeholder="Optional"
                error={errors.alternateMobile}
              />
              <div
                className="form-field photo-field"
                style={{ gridColumn: "1 / -1" }}
              >
                <span>
                  Profile Photo <b>*</b>
                </span>
                <div className="photo-upload">
                  <div className="photo-preview">
                    {form.profilePhoto ? (
                      <img
                        src={form.profilePhoto}
                        alt="Owner profile preview"
                      />
                    ) : (
                      "OP"
                    )}
                  </div>
                  <label className="btn btn-secondary upload-button">
                    Upload Photo
                    <input
                      type="file"
                      accept="image/*"
                      onChange={handlePhoto}
                    />
                  </label>
                </div>
                {errors.profilePhoto && (
                  <small className="inline-error">{errors.profilePhoto}</small>
                )}
              </div>
            </div>
            <div className="form-grid two" style={{ marginTop: "18px" }}>
              <Field
                label="House / Building / Shop Number"
                value={form.ownerHouse}
                onChange={(value) => setField("ownerHouse", value)}
                placeholder="12 / B-14"
                error={errors.ownerHouse}
                required
              />
              <Field
                label="Street / Area"
                value={form.ownerStreet}
                onChange={(value) => setField("ownerStreet", value)}
                placeholder="Alkapuri, Vadodara"
                error={errors.ownerStreet}
                required
              />{" "}
              <Field
                label="City / District"
                value={form.ownerCity}
                readOnly
                placeholder="Detected from pincode"
                error={errors.ownerCity}
                required
              />
              <Field
                label="State"
                value={form.ownerState}
                readOnly
                placeholder="Detected from pincode"
                error={errors.ownerState}
                required
              />
              <PincodeField
                label="Owner Pincode"
                value={form.ownerPincode}
                onChange={(value) => setPincode("ownerPincode", value)}
                error={errors.ownerPincode}
                required
                onVerificationChange={(pincode, isVerified) =>
                  setVerifiedPincodes((current) => ({
                    ...current,
                    ownerPincode: isVerified ? pincode : "",
                  }))
                }
                onLocationResolved={({ area, city, state }) =>
                  setForm((current) => ({
                    ...current,
                    ownerStreet: area,
                    ownerCity: city,
                    ownerState: state,
                  }))
                }
              />
            </div>
            <div className="owner-bank-registration">
              <div className="owner-bank-registration-heading">
                <span className="section-kicker">PRIVATE PAYMENT INFORMATION</span>
                <h3>Bank Details</h3>
                <p>Only you can view and update these payment details.</p>
              </div>
              <div className="form-grid two">
                <Field
                  label="Bank Name"
                  value={form.bankDetails.bankName}
                  onChange={(value) => setBankField("bankName", value)}
                  placeholder="Enter bank name"
                  error={errors.bankName}
                  required
                  maxLength={100}
                />
                <Field
                  label="Account Holder Name"
                  value={form.bankDetails.accountHolderName}
                  onChange={(value) => setBankField("accountHolderName", value)}
                  placeholder="Name on bank account"
                  error={errors.accountHolderName}
                  required
                  maxLength={100}
                />
                <Field
                  label="Bank Account Number"
                  value={form.bankDetails.accountNumber}
                  onChange={(value) => setBankField("accountNumber", value.replace(/\D/g, "").slice(0, 18))}
                  placeholder="9-18 digits"
                  error={errors.accountNumber}
                  required
                  inputMode="numeric"
                  maxLength={18}
                />
                <Field
                  label="IFSC Code"
                  value={form.bankDetails.ifscCode}
                  onChange={(value) => setBankField("ifscCode", value.replace(/[^a-z\d]/gi, "").toUpperCase().slice(0, 11))}
                  placeholder="e.g. SBIN0001234"
                  error={errors.ifscCode}
                  required
                  maxLength={11}
                />
                <Field
                  label="Bank Mobile Number"
                  value={form.bankDetails.mobileNumber}
                  onChange={(value) => setBankField("mobileNumber", value.replace(/\D/g, "").slice(0, 10))}
                  placeholder="10-digit Indian mobile"
                  error={errors.mobileNumber}
                  required
                  inputMode="numeric"
                  maxLength={10}
                />
              </div>
            </div>
          </section>
          <section className="form-section">
            <FormSectionTitle number="02" title="Turf Details" />
            <div className="form-grid two">
              <Field
                label="Turf Name"
                value={form.turfName}
                onChange={(value) => setField("turfName", value)}
                placeholder="ABC Sports Arena"
                error={errors.turfName}
                required
              />
              <Field
                label="Turf Type"
                value={form.turfType}
                onChange={(value) => setField("turfType", value)}
                placeholder="Football / Cricket / Multi-sport"
              />
            </div>
            <Field
              label="Turf Description"
              value={form.turfDescription}
              onChange={(value) => setField("turfDescription", value)}
              placeholder="Describe your turf"
              error={errors.turfDescription}
              required
            />
            <div className="form-grid two" style={{ marginTop: "18px" }}>
              <Field
                label="Length"
                value={form.turfLength}
                onChange={(value) => setField("turfLength", value)}
                placeholder="120"
              />
              <Field
                label="Width"
                value={form.turfWidth}
                onChange={(value) => setField("turfWidth", value)}
                placeholder="80"
              />
              <Field
                label="Total Size / Area"
                value={form.playingAreas}
                onChange={(value) => setField("playingAreas", value)}
                placeholder="2 courts / 9600 sq ft"
              />
              <Field
                label="Unit"
                value={form.turfSizeUnit}
                onChange={(value) => setField("turfSizeUnit", value)}
                placeholder="ft"
              />
            </div>
            {errors.turfSize && (
              <small className="inline-error">{errors.turfSize}</small>
            )}
          </section>
          <section className="form-section">
            <FormSectionTitle number="03" title="Sports / Games Available" />
            <p className="form-section-note">
              Select all the sports that can be played on this turf.
            </p>
            <div className="sport-choice-grid">
              {["Cricket", "Football", "Pickleball", "Tennis", "Badminton"].map(
                (sport) => (
                  <button
                    type="button"
                    key={sport}
                    className={`sport-choice ${form.sports.includes(sport) ? "selected" : ""}`}
                    onClick={() => toggleSelection("sports", sport)}
                  >
                    <span>
                      {sport === "Cricket"
                        ? "\u{1F3CF}"
                        : sport === "Football"
                          ? "\u26BD"
                          : sport === "Pickleball"
                            ? "\u{1F3D3}"
                            : sport === "Tennis"
                              ? "\u{1F3BE}"
                              : "\u{1F3F8}"}
                    </span>
                    <strong>{sport}</strong>
                    <i>
                      {form.sports.includes(sport) ? "Selected" : "Available"}
                    </i>
                  </button>
                ),
              )}
            </div>
            {errors.sports && (
              <small className="inline-error">{errors.sports}</small>
            )}
          </section>
          <section className="form-section">
            <FormSectionTitle number="04" title="Facilities / Amenities" />
            <div className="sport-choice-grid">
              {[
                "Parking",
                "Washroom",
                "Changing Room",
                "Drinking Water",
                "Flood Lights",
                "Seating Area",
                "Equipment",
                "Cafe",
                "Other",
              ].map((facility) => (
                <button
                  type="button"
                  key={facility}
                  className={`sport-choice ${form.facilities.includes(facility) ? "selected" : ""}`}
                  onClick={() => toggleSelection("facilities", facility)}
                >
                  <span>
                    {facility === "Parking"
                      ? "\u{1F17F}\uFE0F"
                      : facility === "Washroom"
                        ? "\u{1F6BB}"
                        : facility === "Changing Room"
                          ? "\u{1F455}"
                          : facility === "Drinking Water"
                            ? "\u{1F4A7}"
                            : facility === "Flood Lights"
                              ? "\u{1F4A1}"
                              : facility === "Seating Area"
                                ? "\u{1FA91}"
                                : facility === "Equipment"
                                  ? "\u2699\uFE0F"
                                  : facility === "Cafe"
                                    ? "\u2615"
                                    : "\u2728"}
                  </span>
                  <strong>{facility}</strong>
                  <i>
                    {form.facilities.includes(facility)
                      ? "Included"
                      : "Optional"}
                  </i>
                </button>
              ))}
            </div>
          </section>
          <section className="form-section">
            <FormSectionTitle number="05" title="Opening Hours" />
            <div className="form-grid two">
              {openingDays.map((day) => (
                <div
                  key={day}
                  className="form-field"
                  style={{ display: "grid", gap: "12px" }}
                >
                  <span>{day}</span>
                  <div
                    style={{
                      display: "flex",
                      gap: "10px",
                      alignItems: "center",
                    }}
                  >
                    <button
                      type="button"
                      className={`btn ${form.openingHours[day].open ? "btn-primary" : "btn-secondary"}`}
                      onClick={() => handleOpeningToggle(day)}
                    >
                      {form.openingHours[day].open ? "Open" : "Closed"}
                    </button>
                    {form.openingHours[day].open && (
                      <>
                        <input
                          type="time"
                          value={form.openingHours[day].from}
                          onChange={(event) =>
                            updateOpeningTime(day, "from", event.target.value)
                          }
                        />
                        <input
                          type="time"
                          value={form.openingHours[day].to}
                          onChange={(event) =>
                            updateOpeningTime(day, "to", event.target.value)
                          }
                        />
                      </>
                    )}
                  </div>
                </div>
              ))}
            </div>
            {errors.openingHours && (
              <small className="inline-error">{errors.openingHours}</small>
            )}
          </section>
          <section className="form-section">
            <FormSectionTitle number="06" title="Turf Location & Address" />
            <div className="form-grid two">
              <Field
                label="House / Building / Plot"
                value={form.turfHouse}
                onChange={(value) => setField("turfHouse", value)}
                placeholder="Plot 12"
                error={errors.turfHouse}
                required
              />
              <Field
                label="Street / Road"
                value={form.turfStreet}
                onChange={(value) => setField("turfStreet", value)}
                placeholder="Near Ring Road"
                error={errors.turfStreet}
                required
              />{" "}
              <Field
                label="Area / Locality"
                value={form.turfArea}
                onChange={(value) => setField("turfArea", value)}
                placeholder="Detected from pincode"
              />
              <Field
                label="City / District"
                value={form.turfCity}
                readOnly
                placeholder="Detected from pincode"
                error={errors.turfCity}
                required
              />
              <Field
                label="State"
                value={form.turfState}
                readOnly
                placeholder="Detected from pincode"
                error={errors.turfState}
              />
              <PincodeField
                label="Turf Pincode"
                value={form.turfPincode}
                onChange={(value) => setPincode("turfPincode", value)}
                placeholder="390001"
                error={errors.turfPincode}
                required
                onVerificationChange={(pincode, isVerified) =>
                  setVerifiedPincodes((current) => ({
                    ...current,
                    turfPincode: isVerified ? pincode : "",
                  }))
                }
                onLocationResolved={({ area, city, state }) =>
                  setForm((current) => ({
                    ...current,
                    turfArea: area,
                    turfCity: city,
                    turfState: state,
                  }))
                }
              />
              <Field
                label="Location"
                value={form.locationLabel}
                onChange={(value) => setField("locationLabel", value)}
                placeholder="Near Alkapuri, Vadodara"
                style={{ gridColumn: "1 / -1" }}
              />
            </div>
          </section>
          <section className="form-section">
            <FormSectionTitle number="07" title="Turf Images" />
            <div className="photo-upload">
              <div
                className="photo-preview"
                style={{ borderRadius: "18px", width: "140px", height: "90px" }}
              >
                {form.primaryImage ? (
                  <img src={form.primaryImage} alt="Primary turf preview" />
                ) : (
                  "Turf"
                )}
              </div>
              <label className="btn btn-secondary upload-button">
                Upload Turf Images
                <input
                  type="file"
                  accept="image/*"
                  multiple
                  onChange={handleTurfImages}
                />
              </label>
            </div>
            {form.turfImages.length > 0 && (
              <div className="form-grid two" style={{ marginTop: "18px" }}>
                {form.turfImages.slice(0, 6).map((image, index) => (
                  <div
                    key={`${image}-${index}`}
                    className="photo-preview"
                    style={{
                      width: "100%",
                      height: "120px",
                      borderRadius: "12px",
                    }}
                  >
                    <img src={image} alt={`Turf image ${index + 1}`} />
                  </div>
                ))}
              </div>
            )}
            {errors.primaryImage && (
              <small className="inline-error">{errors.primaryImage}</small>
            )}
          </section>
          <section className="form-section">
            <FormSectionTitle number="08" title="Pricing & Payment Details" />
            <div className="form-grid two">
              <Field
                label="Price Per Hour (₹)"
                type="number"
                value={form.pricePerHour}
                onChange={(value) => setField("pricePerHour", value)}
                placeholder="1500"
                error={errors.pricePerHour}
                required
              />
              <Field
                label="WhatsApp Number"
                type="tel"
                value={form.whatsappNumber}
                onChange={(value) => setField("whatsappNumber", value)}
                placeholder="98765 43210"
                error={errors.whatsappNumber}
                required
              />
            </div>
            <div className="form-grid two">
              <div className="form-field">
                <span>Payment QR Code (optional)</span>
                {form.paymentQrCode && (
                  <img
                    className="registration-qr-preview"
                    src={form.paymentQrCode}
                    alt="Payment QR preview"
                  />
                )}
                <label className="btn btn-secondary upload-button">
                  {form.paymentQrCode ? "Change QR Code" : "Upload Payment QR"}
                  <input
                    type="file"
                    accept="image/*"
                    onChange={(event) => handleQrImage("paymentQrCode", event)}
                  />
                </label>
                {errors.paymentQrCode && (
                  <small className="inline-error">{errors.paymentQrCode}</small>
                )}
              </div>
              <div className="form-field">
                <span>WhatsApp QR Code (optional)</span>
                {form.whatsappQrCode && (
                  <img
                    className="registration-qr-preview"
                    src={form.whatsappQrCode}
                    alt="WhatsApp QR preview"
                  />
                )}
                <label className="btn btn-secondary upload-button">
                  {form.whatsappQrCode
                    ? "Change QR Code"
                    : "Upload WhatsApp QR"}
                  <input
                    type="file"
                    accept="image/*"
                    onChange={(event) => handleQrImage("whatsappQrCode", event)}
                  />
                </label>
                {errors.whatsappQrCode && (
                  <small className="inline-error">
                    {errors.whatsappQrCode}
                  </small>
                )}
              </div>
            </div>
            <p className="form-section-note">
              Online QR payments remain pending until you verify the payment
              with the player.
            </p>
          </section>
          <section className="form-section">
            <FormSectionTitle number="09" title="Additional Turf Information" />
            <div className="form-grid two">
              <Field
                label="Contact Number for Turf"
                value={form.contactNumber || form.ownerMobile}
                onChange={(value) => setField("contactNumber", value)}
                placeholder="98765 43210"
                error={errors.contactNumber}
              />
              <Field
                label="Turf Email"
                type="email"
                value={form.turfEmail || form.ownerEmail}
                onChange={(value) => setField("turfEmail", value)}
                error={errors.turfEmail}
                placeholder="hello@turf.com"
              />
              <Field
                label="Booking Instructions"
                value={form.bookingInstructions}
                onChange={(value) => setField("bookingInstructions", value)}
                placeholder="Optional booking guidance for customers"
                style={{ gridColumn: "1 / -1" }}
              />
              <Field
                label="Rules / Restrictions"
                value={form.rules}
                onChange={(value) => setField("rules", value)}
                placeholder="No outside food, shoes only, etc."
                style={{ gridColumn: "1 / -1" }}
              />
            </div>
          </section>
          <div className="registration-actions">
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => navigate("/signup")}
            >
              Back
            </button>
            <button type="submit" formNoValidate className="btn btn-primary">
              Review Registration
            </button>
          </div>
        </form>
        {review && (
          <TurfReviewModal
            form={form}
            onClose={() => setReview(false)}
            onConfirm={registerTurf}
            isSubmitting={isSubmitting}
            error={registrationError}
          />
        )}
      </main>
      <Footer />
    </div>
  );
}

function TurfReviewModal({ form, onClose, onConfirm, isSubmitting, error }) {
  const dimensions = [
    form.turfLength && `${form.turfLength} ${form.turfSizeUnit}`,
    form.turfWidth && `${form.turfWidth} ${form.turfSizeUnit}`,
  ]
    .filter(Boolean)
    .join(" × ");
  const loginEmail = form.turfEmail.trim() || form.ownerEmail.trim();

  return (
    <div className="review-modal-backdrop">
      <section
        className="review-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="turf-review-title"
      >
        <button
          type="button"
          className="popup-close-button modal-close"
          onClick={onClose}
          aria-label="Close"
          title="Close"
          disabled={isSubmitting}
        >
          ×
        </button>
        <span className="section-kicker">REVIEW TURF REGISTRATION</span>
        <h2 id="turf-review-title">FINAL CHECK</h2>
        {error && (
          <div className="form-alert" role="alert">
            {error}
          </div>
        )}
        <div className="review-grid">
          <ReviewItem label="Owner Name" value={form.ownerName} />
          <ReviewItem label="Mobile" value={form.ownerMobile} />
          <ReviewItem label="Alternate Mobile" value={form.alternateMobile} />
          <ReviewItem label="Owner Email" value={form.ownerEmail} />
          <ReviewItem label="Account Login Email" value={loginEmail} />
          <ReviewItem label="Account Holder" value={form.bankDetails.accountHolderName} />
          <ReviewItem label="Bank Name" value={form.bankDetails.bankName} />
          <ReviewItem
            label="Account Number"
            value={maskBankAccountNumber(form.bankDetails.accountNumber)}
          />
          <ReviewItem label="IFSC Code" value={form.bankDetails.ifscCode} />
          <ReviewItem label="Bank Mobile" value={form.bankDetails.mobileNumber} />
          <ReviewItem
            label="Owner Address"
            value={`${form.ownerHouse}, ${form.ownerStreet}, ${form.ownerCity}, ${form.ownerState} ${form.ownerPincode}`}
          />
          <ReviewItem label="Turf Name" value={form.turfName} />
          <ReviewItem
            label="Price per hour"
            value={`₹${Number(form.pricePerHour).toLocaleString("en-IN")}`}
          />
          <ReviewItem label="WhatsApp Number" value={form.whatsappNumber} />
          <ReviewItem
            label="Payment QR"
            value={form.paymentQrCode ? "Uploaded" : "Not uploaded"}
          />
          <ReviewItem
            label="WhatsApp QR"
            value={form.whatsappQrCode ? "Uploaded" : "Not uploaded"}
          />
          <ReviewItem label="Turf Type" value={form.turfType} />
          <ReviewItem label="Description" value={form.turfDescription} />
          <ReviewItem
            label="Dimensions"
            value={dimensions || form.playingAreas}
          />
          <ReviewItem label="Playing Areas" value={form.playingAreas} />
          <ReviewItem label="Sport(s)" value={form.sports.join(" · ")} />
          <ReviewItem label="Facilities" value={form.facilities.join(" · ")} />
          <ReviewItem
            label="Opening Hours"
            value={formatOpeningHours(form.openingHours)}
          />
          <ReviewItem
            label="Turf Address"
            value={`${form.turfHouse}, ${form.turfStreet}, ${form.turfArea ? `${form.turfArea}, ` : ""}${form.turfCity}, ${form.turfState} ${form.turfPincode}`}
          />
          <ReviewItem label="Location" value={form.locationLabel} />
          <ReviewItem
            label="Contact"
            value={form.contactNumber || form.ownerMobile}
          />
          <ReviewItem
            label="Turf Email"
            value={form.turfEmail || form.ownerEmail}
          />
          <ReviewItem
            label="Images"
            value={`${form.turfImages.length} uploaded`}
          />
          <ReviewItem
            label="Primary Image"
            value={form.primaryImage ? "Uploaded" : "Not uploaded"}
          />
          <ReviewItem
            label="Booking Instructions"
            value={form.bookingInstructions}
          />
          <ReviewItem label="Rules" value={form.rules} />
        </div>
        <div className="review-actions">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={onClose}
            disabled={isSubmitting}
          >
            Edit
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={onConfirm}
            disabled={isSubmitting}
          >
            {isSubmitting ? "SUBMITTING..." : "Register Turf"}
          </button>
        </div>
      </section>
    </div>
  );
}

function TurfRegistrationSuccess() {
  const turfId = new URLSearchParams(window.location.search).get('id');
  const [turf, setTurf] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!turfId) {
      setError('The registered turf could not be identified.');
      return undefined;
    }
    let active = true;
    turfApi.getManaged(turfId)
      .then((record) => { if (active) setTurf(adaptTurf(record)); })
      .catch((requestError) => { if (active) setError(requestError.message || 'Unable to load the registered turf.'); });
    return () => { active = false; };
  }, [turfId]);

  return <div className="player-app registration-page"><GlobalHeader /><main className="registration-main container"><div className="registration-heading"><span className="section-kicker">TURF REGISTRATION</span><h1>TURF REGISTERED SUCCESSFULLY</h1><p>Your turf has been successfully registered.</p></div><section className="form-section">{error && <p className="form-alert" role="alert">{error}</p>}{!turf && !error && <p role="status">Loading your registered turf…</p>}{turf && <><div className="review-grid"><ReviewItem label="Turf Name" value={turf.name} /><ReviewItem label="Owner" value={turf.owner?.fullName || 'Owner'} /><ReviewItem label="Turf Login Email" value={turf.turfEmail || 'Not available'} /><ReviewItem label="Location" value={turf.locationLabel || turf.city || 'Vadodara'} /><ReviewItem label="Sports" value={turf.sports?.join(' · ') || turf.sport || 'Cricket'} /><ReviewItem label="Status" value={turf.status || 'Registered'} /></div><p className="form-section-note">Use this Turf Login Email with your owner password to access the Turf Owner Dashboard.</p><div style={{ marginTop: '26px' }}><button type="button" className="btn btn-primary" onClick={() => navigate(`/turf-owner/dashboard?turfId=${turf.id}`)}>Open Owner Dashboard</button></div></>}</section></main><Footer /></div>;
}

function LoginPage({ onLogin, isModal = false }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const requestedRole = new URLSearchParams(window.location.search).get('role');
  const initialRole = LOGIN_ROLES.some((option) => option.value === requestedRole)
    ? requestedRole
    : ROLES.PLAYER;
  const [role, setRole] = useState(initialRole);
  const [error, setError] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isGoogleSubmitting, setIsGoogleSubmitting] = useState(false);
  const [googleError, setGoogleError] = useState('');
  const [showPasswordReset, setShowPasswordReset] = useState(false);
  const [showEmailVerification, setShowEmailVerification] = useState(false);

  const redirectAfterLogin = (nextSession) => {
    const pendingBooking = (() => {
      try {
        const value = JSON.parse(sessionStorage.getItem('cliftPendingBooking') || 'null');
        return value && Date.now() - Number(value.createdAt || 0) < 30 * 60 * 1000 ? value : null;
      } catch {
        return null;
      }
    })();
    const pendingTeamRegistration = (() => {
      try {
        const value = JSON.parse(sessionStorage.getItem('cliftPendingTournamentRegistration') || 'null');
        return Date.now() - Number(value?.createdAt || 0) < 30 * 60 * 1000 ? value : null;
      } catch {
        return null;
      }
    })();
    const pendingInterest = (() => {
      try {
        if (!('sessionStorage' in globalThis)) return null;
        return JSON.parse(sessionStorage.getItem('cliftPendingInterest') || 'null');
      } catch {
        return null;
      }
    })();

    if (pendingBooking?.returnPath?.startsWith('/book-your-turf/')) {
      navigate(pendingBooking.returnPath);
      return;
    }

    if (nextSession.role === ROLES.PLAYER && pendingTeamRegistration?.returnPath) {
      navigate(pendingTeamRegistration.returnPath);
      return;
    }

    if ([ROLES.PLAYER, ROLES.TURF_OWNER, ROLES.COACH, ROLES.SCORER].includes(nextSession.role) && pendingInterest?.returnPath) {
      navigate(pendingInterest.returnPath);
      return;
    }

    if ('sessionStorage' in globalThis) sessionStorage.removeItem('cliftPendingInterest');
    navigate(dashboardPathForRole(nextSession.role));
  };

  const continueWithGoogle = async (idToken) => {
    setIsGoogleSubmitting(true);
    setGoogleError('');
    try {
      const result = await authApi.googleLogin(idToken, role);
      const profile = sanitizeSessionProfile(result.user);
      if (!result.csrfToken || !profile) throw new Error('The backend returned an incomplete sign-in response.');
      const nextSession = {
        userId: profile.id,
        role: profile.role,
        email: profile.email,
        profile,
        turf: result.turf || null,
        turfId: result.turf?.id,
        issuedAt: new Date().toISOString(),
      };
      setAuthToken(true);
      onLogin(nextSession);
      redirectAfterLogin(nextSession);
    } catch (loginError) {
      setGoogleError(loginError?.message || 'Unable to sign in with Google. Please try again.');
    } finally {
      setIsGoogleSubmitting(false);
    }
  };

  if (showPasswordReset) {
    return <PasswordResetStep initialEmail={email} isModal={isModal} onBack={() => setShowPasswordReset(false)} />;
  }
  if (showEmailVerification) return <EmailVerificationStep email={email.trim().toLowerCase()} loginRole={role} />;

  const submit = async (event) => {
    event?.preventDefault();
    const normalizedEmail = email.trim().toLowerCase();

    if (!normalizedEmail) {
      setError('Email is required.');
      return;
    }

    if (!/^\S+@\S+\.\S+$/.test(normalizedEmail)) {
      setError('Please enter a valid email address.');
      return;
    }

    if (!password) {
      setError('Password is required.');
      return;
    }

    if (!role) {
      setError('Please select the account type you want to log in as.');
      return;
    }

    setIsSubmitting(true);
    setError('');

    try {
      const result = await authApi.login({ email: normalizedEmail, password, role });
      const profile = sanitizeSessionProfile(result.user);
      if (!result.csrfToken || !profile) throw new Error('The backend returned an incomplete sign-in response.');

      const nextSession = {
        userId: profile.id,
        role: profile.role,
        email: profile.email || normalizedEmail,
        profile,
        turf: result.turf || null,
        turfId: result.turf?.id,
        issuedAt: new Date().toISOString(),
      };

      setAuthToken(true);
      onLogin(nextSession);
      redirectAfterLogin(nextSession);
    } catch (error) {
      if (error.code === 'ACCOUNT_TYPE_MISMATCH') {
        setError('These credentials belong to a different account type. Choose that account type, or visit /admin for administrator sign-in.');
        return;
      }
      setError(error?.message || 'Unable to connect to the backend. Please try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <AuthFrame eyebrow="WELCOME BACK" title="LOGIN TO YOUR GAME." text="Sign in with your player, turf owner, coach or scorer account." isModal={isModal}>
      <form className="auth-form" onSubmit={submit}>
        <label className="form-field">
          <span>Login As<b>*</b></span>
          <ResponsiveSelect
            value={role}
            options={LOGIN_ROLES}
            onChange={setRole}
            ariaLabel="Login as account type"
          />
        </label>

        <Field
          label="Email Address"
          type="email"
          value={email}
          onChange={setEmail}
          placeholder="you@example.com"
          required
          autoComplete="email"
        />

        <label className="form-field">
          <span>Password<b>*</b></span>
          <div className="password-field">
            <input
              type={showPassword ? 'text' : 'password'}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              placeholder="Enter your password"
              required
              autoComplete="current-password"
              aria-label="Password"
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
          {error && <InlineError aria-live="polite">{error}</InlineError>}
        </label>
        {error.includes('Verify your email') && <button type="button" className="text-button" onClick={() => setShowEmailVerification(true)}>Resend verification code</button>}

        <button type="submit" className="btn btn-primary form-submit" disabled={isSubmitting}>
          {isSubmitting ? 'PLEASE WAIT...' : 'LOG IN'}
        </button>
      </form>

      <AuthProviderDivider />
      <GoogleIdentityButton
        onCredential={continueWithGoogle}
        disabled={isGoogleSubmitting}
      />
      {googleError && <InlineError aria-live="polite">{googleError}</InlineError>}
      <div className={isModal ? 'login-modal-footer-actions' : ''}>
        <p className="auth-footer-note">New here? <button type="button" onClick={() => navigate('/signup')}>Choose registration</button></p>
        <p className="auth-footer-note"><button type="button" onClick={() => setShowPasswordReset(true)}>Forgot password?</button></p>
      </div>
    </AuthFrame>
  );
}

function PlayerRegistration({ onCreated }) {
  const googleProfile = useGoogleSignupProfile();
  const [form, setForm] = useState(() => {
    const [firstName = '', ...surnameParts] = googleProfile.fullName?.split(/\s+/) || [];
    return {
      ...blankForm,
      firstName,
      surname: surnameParts.join(' '),
      email: googleProfile.email || '',
    };
  });
  const [errors, setErrors] = useState({});
  const [verifiedPincode, setVerifiedPincode] = useState('');
  const [availableTurfs, setAvailableTurfs] = useState([]);
  const [turfsLoading, setTurfsLoading] = useState(true);
  const [turfsError, setTurfsError] = useState('');
  const [verification, setVerification] = useState(null);
  const [step, setStep] = useState(1);
  const [review, setReview] = useState(false);
  const [photoError, setPhotoError] = useState('');
  const [turfSearch, setTurfSearch] = useState('');
  const submissionLock = useRef(false);

  useEffect(() => {
    let active = true;
    turfApi.listPage({ city: 'Vadodara', page: 1, limit: 100 })
      .then(({ turfs: records }) => {
        if (active) setAvailableTurfs((records || []).map(adaptTurf));
      })
      .catch((error) => { if (active) setTurfsError(error.message || 'Unable to load available turfs.'); })
      .finally(() => { if (active) setTurfsLoading(false); });
    return () => { active = false; };
  }, []);

  const compatibleTurfs = useMemo(() => availableTurfs.filter((turf) => (
    form.selectedTurfIds.includes(turf.id)
    || form.sports.some((sportName) => turfSupportsSport(turf, sportName))
  )), [availableTurfs, form.selectedTurfIds, form.sports]);
  const searchedTurfs = compatibleTurfs.filter((turf) => (
    String(turf.name || '').toLowerCase().includes(turfSearch.trim().toLowerCase())
  ));
  const age = calculateAge(form.dob);
  const redirectAfterPlayerRegistration = (nextSession) => {
    const pending = (() => {
      try {
        return JSON.parse(sessionStorage.getItem('cliftPendingInterest') || 'null');
      } catch {
        return null;
      }
    })();
    const pendingTeamRegistration = (() => {
      try {
        const value = JSON.parse(sessionStorage.getItem('cliftPendingTournamentRegistration') || 'null');
        return Date.now() - Number(value?.createdAt || 0) < 30 * 60 * 1000 ? value : null;
      } catch {
        return null;
      }
    })();

    if (pendingTeamRegistration?.returnPath && nextSession.role === ROLES.PLAYER) {
      navigate(pendingTeamRegistration.returnPath);
      return;
    }

    if (pending?.returnPath && nextSession.role === ROLES.PLAYER) {
      navigate(pending.returnPath);
      return;
    }

    sessionStorage.removeItem('cliftPendingInterest');
    navigate('/player/dashboard');
  };
  const update = (key, value) => setForm((current) => ({ ...current, [key]: value }));
  const toggleGame = (sportName) => setForm((current) => {
    const selected = current.sports.includes(sportName)
      ? current.sports.filter((name) => name !== sportName)
      : [...current.sports, sportName];
    return {
      ...current,
      sports: selected,
      sportIds: selected.map((name) => sports.find((sport) => sport.name === name)?.id).filter(Boolean),
      sportId: selected[0] || '',
    };
  });
  const toggleTurf = (turfId) => setForm((current) => {
    const selected = current.selectedTurfIds.includes(turfId)
      ? current.selectedTurfIds.filter((id) => id !== turfId)
      : [...current.selectedTurfIds, turfId];
    return { ...current, selectedTurfIds: selected, selectedTurfId: selected[0] || '' };
  });

  const handleReviewSubmit = async () => {
    setReview(false);
    await submit({ preventDefault: () => {} });
  };

  const validate = () => {
    const next = {};
    if (!form.firstName.trim()) next.firstName = 'First name is required.';
    if (!form.surname.trim()) next.surname = 'Surname is required.';
    if (!form.dob || !age) next.dob = 'Please enter a valid date of birth.';
    if (!/^\d{10}$/.test(form.mobile.replace(/\s/g, ''))) next.mobile = 'Enter a valid 10-digit Indian mobile number.';
    if (!/^\S+@\S+\.\S+$/.test(form.email)) next.email = 'Please enter a valid email address.';
    if (!isValidNewPassword(form.password)) next.password = PASSWORD_POLICY_MESSAGE;
    if (!form.house.trim()) next.house = 'House or flat is required.';
    if (!form.street.trim()) next.street = 'Street or area is required.';
    if (!/^\d{6}$/.test(form.pincode)) next.pincode = 'Enter a valid 6-digit Indian pincode.';
    else if (verifiedPincode !== form.pincode) next.pincode = 'Verify your pincode and select the correct post office area.';
    if (!form.sports.length) next.sportId = 'Please select at least one game.';
    const selectedTurfs = form.selectedTurfIds.map((turfId) => availableTurfs.find((turf) => String(turf.id) === String(turfId)));
    const selections = getGameTurfSelections(form.sports, form.selectedTurfIds, availableTurfs);
    if (form.sports.some((sportName) => !sports.some((sport) => sport.name === sportName))) {
      next.sportId = 'Select games from the available game list.';
    }
    if (form.selectedTurfIds.some((turfId, index) => !selectedTurfs[index])) {
      next.selectedTurfId = 'Select turfs from the available turf list.';
    } else if (form.sports.length && form.selectedTurfIds.length && (
      form.sports.some((sportName) => !selections.some((selection) => selection.sportName === sportName))
      || form.selectedTurfIds.some((turfId) => !selections.some((selection) => selection.turfId === turfId))
    )) {
      next.selectedTurfId = 'Each selected game and turf must have a supported combination.';
    }
    setErrors(next);
    return Object.keys(next).length === 0;
  };

  const submit = async (event) => {
    event.preventDefault();
    if (submissionLock.current) return;
    if (!validate()) {
      setReview(false);
      return;
    }

    submissionLock.current = true;
    try {
      const selectedGames = [...form.sports];
      const selectedTurfIds = [...form.selectedTurfIds];
      const gameTurfSelections = getGameTurfSelections(selectedGames, selectedTurfIds, availableTurfs);
      const result = await authApi.register({
        role: ROLES.PLAYER,
        fullName: `${form.firstName.trim()} ${form.surname.trim()}`.trim(),
        firstName: form.firstName.trim(),
        surname: form.surname.trim(),
        dob: form.dob,
        age,
        mobile: form.mobile.replace(/\s/g, ''),
        email: form.email.trim().toLowerCase(),
        password: form.password,
        house: form.house.trim(),
        street: form.street.trim(),
        landmark: form.landmark.trim(),
        city: form.city,
        state: form.state,
        pincode: form.pincode,
        sportId: selectedGames[0],
        sports: selectedGames,
        sportIds: selectedGames.map((name) => sports.find((sport) => sport.name === name)?.id).filter(Boolean),
        selectedTurfId: selectedTurfIds[0],
        selectedTurfIds,
        gameTurfSelections,
        profileImage: form.profileImage || '',
      });
      setVerification({ challengeId: result.challengeId, email: form.email.trim().toLowerCase() });
    } catch (error) {
      setErrors({ duplicate: error?.message || 'Unable to register the player. Please try again.' });
    } finally {
      submissionLock.current = false;
    }
  };

  if (verification) return <EmailVerificationStep {...verification} />;

  const handlePhoto = async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      update('profileImage', await compressImage(file));
      setPhotoError('');
    } catch {
      setPhotoError('This image could not be processed. Try another file.');
    }
  };

  return (
    <div className="player-app registration-page">
      <GlobalHeader />
      <main className="registration-main container">
        <div className="registration-heading"><span className="section-kicker">PLAYER REGISTRATION</span><h1>CREATE YOUR PLAYER PROFILE.</h1><p>Tell us a little about yourself and choose the sport you want to play.</p></div>
        <div className="registration-progress">{['Personal', 'Contact', 'Address', 'Sport & Turf', 'Review'].map((label, index) => <span className={step >= index + 1 ? 'active' : ''} key={label}><b>0{index + 1}</b>{label}</span>)}</div>
        <form className="registration-form" onSubmit={submit}>
          <section className="form-section"><FormSectionTitle number="01" title="Personal Information" /><div className="form-grid two"><Field label="First Name" value={form.firstName} onChange={(value) => update('firstName', value)} placeholder="Enter your first name" error={errors.firstName} required /><Field label="Surname" value={form.surname} onChange={(value) => update('surname', value)} placeholder="Enter your surname" error={errors.surname} required /><Field label="Date of Birth" type="date" value={form.dob} onChange={(value) => update('dob', value)} error={errors.dob} required /><Field label="Age" value={age ? `${age} years` : 'Calculated from date of birth'} readOnly /></div></section>
          <section className="form-section"><FormSectionTitle number="02" title="Contact & Address" /><div className="form-grid two"><Field label="Mobile Number" value={form.mobile} onChange={(value) => update('mobile', value)} placeholder="98765 43210" error={errors.mobile} required /><Field label="Email Address" type="email" value={form.email} onChange={(value) => update('email', value)} placeholder="you@example.com" error={errors.email} required /><Field label="Password" type="password" value={form.password} onChange={(value) => update('password', value)} placeholder="At least 12 characters" error={errors.password} required autoComplete="new-password" /><Field label="House / Flat / Building" value={form.house} onChange={(value) => update('house', value)} placeholder="House, flat or building" error={errors.house} required /><Field label="Street / Area" value={form.street} onChange={(value) => update('street', value)} placeholder="Street or area (auto-filled from pincode)" error={errors.street} required /><Field label="Landmark" value={form.landmark} onChange={(value) => update('landmark', value)} placeholder="Optional landmark" /><Field label="City / District" value={form.city} readOnly placeholder="Detected from pincode" /><Field label="State" value={form.state} readOnly placeholder="Detected from pincode" /><PincodeField value={form.pincode} onChange={(value) => { update('pincode', value.replace(/\D/g, '').slice(0, 6)); setVerifiedPincode(''); }} placeholder="390001" error={errors.pincode} required onVerificationChange={(pincode, isVerified) => setVerifiedPincode(isVerified ? pincode : '')} onLocationResolved={({ area, city, state }) => setForm((current) => ({ ...current, street: area, city, state }))} /></div></section>
          <section className="form-section">
            <FormSectionTitle number="03" title="Choose Your Sport" />
            <div className="sport-choice-grid">{sports.map((sport) => {
              const selected = form.sports.includes(sport.name);
              return <button type="button" className={`sport-choice ${selected ? 'selected' : ''}`} key={sport.id} aria-pressed={selected} onClick={() => toggleGame(sport.name)}><span>{sport.icon}</span><strong>{sport.name}</strong>{selected && <i>Selected</i>}</button>;
            })}</div>
            {errors.sportId && <InlineError>{errors.sportId}</InlineError>}
          </section>
          <div className="registration-turf-search" role="search">
            <span className="registration-turf-search-icon" aria-hidden="true" />
            <input
              type="text"
              value={turfSearch}
              onChange={(event) => setTurfSearch(event.target.value)}
              placeholder="Search turf..."
              aria-label="Search turfs by name"
            />
            {turfSearch && (
              <button type="button" className="registration-turf-search-clear" onClick={() => setTurfSearch('')} aria-label="Clear turf search" />
            )}
          </div>
          <section className="form-section">
            <FormSectionTitle number="04" title="Select Your Preferred Turfs" />
            <p className="form-section-note">Optional: choose a turf now or skip this step and select one later from your player dashboard. Turfs compatible with at least one selected game{form.sports.length ? `: ${form.sports.join(', ')}` : ''} are shown.</p>
            {turfsError && <p className="form-alert" role="alert">{turfsError} <button type="button" className="text-button" onClick={() => window.location.reload()}>Retry</button></p>}
            {turfsLoading ? <p role="status">Loading available turfs…</p> : form.sports.length ? searchedTurfs.length ? <div className="registration-turf-grid">{searchedTurfs.map((turf) => <TurfCard turf={turf} selected={form.selectedTurfIds.includes(turf.id)} onSelect={() => toggleTurf(turf.id)} key={turf.id} selectLabel="Select Turf" />)}</div> : <div className="form-empty">No active turfs are available for the selected games.</div> : <div className="form-empty">Choose one or more games to see compatible Vadodara turfs.</div>}
            {errors.selectedTurfId && <InlineError>{errors.selectedTurfId}</InlineError>}
          </section>
          <section className="form-section"><FormSectionTitle number="05" title="Profile Photo" /><div className="photo-upload"><div className="photo-preview">{form.profileImage ? <img src={form.profileImage} alt="Player preview" /> : <span>VS</span>}</div><div><label className="upload-button btn btn-secondary">{form.profileImage ? 'Change Photo' : 'Upload Profile Photo'}<input type="file" accept="image/*" onChange={handlePhoto} /></label>{form.profileImage && <button type="button" className="text-button danger" onClick={() => update('profileImage', '')}>Remove photo</button>}<p>JPG, PNG, WEBP or GIF. Optional.</p>{photoError && <InlineError>{photoError}</InlineError>}</div></div></section>
          {errors.duplicate && <div className="form-alert">{errors.duplicate}</div>}
          <div className="registration-actions"><button type="button" className="btn btn-secondary" onClick={() => navigate('/signup')}>Back</button><button type="button" className="btn btn-primary" onClick={() => { if (validate()) { setReview(true); setStep(5); } }}>Review Your Details</button></div>
        </form>
        {review && <ReviewModal form={form} age={age} availableTurfs={availableTurfs} onClose={() => setReview(false)} onSubmit={handleReviewSubmit} />}
      </main>
      <Footer />
    </div>
  );
}

function ReviewModal({ form, age, availableTurfs, onClose, onSubmit }) {
  const selectedGames = getPlayerGames(form);
  const selectedTurfs = getPlayerTurfIds(form).map((turfId) => availableTurfs.find((turf) => String(turf.id) === String(turfId))).filter(Boolean);
  return <div className="review-modal-backdrop"><section className="review-modal" role="dialog" aria-modal="true" aria-label="Player registration review"><button type="button" className="popup-close-button modal-close" onClick={onClose} aria-label="Close" title="Close">×</button><span className="section-kicker">FINAL CHECK</span><h2>REVIEW YOUR DETAILS.</h2><div className="review-grid"><ReviewItem label="Player" value={`${form.firstName} ${form.surname}`} /><ReviewItem label="Date of Birth" value={formatDate(form.dob)} /><ReviewItem label="Age" value={`${age} years`} /><ReviewItem label="Games" value={selectedGames.join(', ')} /><ReviewItem label="Mobile" value={form.mobile} /><ReviewItem label="Email" value={form.email} /><ReviewItem label="Address" value={`${form.house}, ${form.street}, Vadodara`} /><ReviewItem label="Selected Turfs" value={selectedTurfs.length ? selectedTurfs.map((turf) => turf.name).join(', ') : 'Not selected — choose one later from your player dashboard.'} /></div><div className="review-actions"><button type="button" className="btn btn-secondary" onClick={onClose}>Edit Details</button><button type="button" className="btn btn-primary" onClick={onSubmit}>Create Player Profile</button></div></section></div>;
}

async function loadAllPages(listPage, collectionKey, filters = {}) {
  const firstPage = await listPage({ ...filters, page: 1, limit: 100 });
  const remainingPages = firstPage.pagination?.pages || 1;
  if (remainingPages <= 1) return firstPage[collectionKey] || [];

  const pageResults = await Promise.all(Array.from(
    { length: remainingPages - 1 },
    (_, index) => listPage({ ...filters, page: index + 2, limit: 100 })
  ));
  return [
    ...(firstPage[collectionKey] || []),
    ...pageResults.flatMap((result) => result[collectionKey] || []),
  ];
}

function PlayerDashboard({ state, session, refresh, logout }) {
  const storedPlayer = resolvePlayerForSession(state, session);
  const [turfQuery, setTurfQuery] = useState('');
  const [showAllTurfs, setShowAllTurfs] = useState(false);
  const [dashboardRecords, setDashboardRecords] = useState({
    matches: [],
    tournaments: [],
    interestedTournamentIds: [],
    turfs: [],
    requests: [],
    teams: [],
  });
  const [dashboardLoading, setDashboardLoading] = useState(true);
  const [dashboardError, setDashboardError] = useState('');
  const [dashboardRetry, setDashboardRetry] = useState(0);
  const [requestSavingId, setRequestSavingId] = useState('');
  useEffect(() => {
    if (!storedPlayer) {
      setDashboardLoading(false);
      return undefined;
    }
    let active = true;
    setDashboardLoading(true);
    setDashboardError('');
    Promise.allSettled([
      matchApi.listMine(),
      loadAllPages(tournamentApi.listPage, 'tournaments'),
      tournamentApi.myInterests(),
      loadAllPages(turfApi.listPage, 'turfs', { city: 'Vadodara' }),
      turfPlayerRequestApi.listMine(),
    ]).then(([matchResult, tournamentResult, interestResult, turfResult, requestResult]) => {
      if (!active) return;
      const errors = [];
      const recordValue = (result, label, key) => {
        if (result.status === 'rejected') {
          errors.push(`${label}: ${result.reason?.message || 'Unable to load database records.'}`);
          return [];
        }
        return (Array.isArray(result.value) ? result.value : result.value[key]) || [];
      };
      setDashboardRecords({
        matches: recordValue(matchResult, 'Matches', 'matches').map(adaptMatch),
        tournaments: recordValue(tournamentResult, 'Tournaments', 'tournaments').map(adaptTournament),
        interestedTournamentIds: interestResult.status === 'fulfilled'
          ? interestResult.value.interestedTournamentIds || []
          : [],
        turfs: recordValue(turfResult, 'Turfs', 'turfs').map(adaptTurf),
        requests: recordValue(requestResult, 'Turf requests', 'requests'),
      });
      if (interestResult.status === 'rejected') {
        errors.push(`Saved tournaments: ${interestResult.reason?.message || 'Unable to load saved tournaments.'}`);
      }
      setDashboardError(errors.join(' '));
    }).finally(() => {
      if (active) setDashboardLoading(false);
    });
    return () => { active = false; };
  }, [storedPlayer?.id, dashboardRetry]);
  if (!storedPlayer) return <ProtectedMessage role="player" />;
  const selectedGames = getPlayerGames(storedPlayer);
  const selectedTurfIds = getPlayerTurfIds(storedPlayer);
  const player = { ...storedPlayer, sportId: selectedGames.join(', ') || storedPlayer.sportId };
  const interestedIds = new Set(dashboardRecords.interestedTournamentIds.map(String));
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const visibleTournament = (tournament) => selectedGames.some(
    (game) => game.toLowerCase() === String(tournament.sport).toLowerCase()
  ) && isTournamentCurrentlyVisible(tournament, today);
  const interestedTournaments = dashboardRecords.tournaments.filter((tournament) => (
    interestedIds.has(String(tournament.id)) && visibleTournament(tournament)
  ));
  const playerRequests = [...dashboardRecords.requests].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  const currentRequest = playerRequests[0];
  const selectedTurfs = selectedTurfIds.map((turfId) => dashboardRecords.turfs.find((turf) => turf.id === String(turfId))).filter(Boolean);
  const selectedTurf = selectedTurfs.length ? {
    name: selectedTurfs.map((turf) => turf.name).join(', '),
    area: [...new Set(selectedTurfs.map((turf) => turf.area).filter(Boolean))].join(', '),
  } : null;
  const matches = dashboardRecords.matches.filter((match) => selectedGames.some(
    (game) => game.toLowerCase() === String(match.sportId).toLowerCase()
  ));
  const playerTournaments = dashboardRecords.tournaments.filter(visibleTournament);
  const compatibleTurfs = dashboardRecords.turfs.filter((turf) => (
    (turf.sports || []).some((sportName) => selectedGames.some((game) => game.toLowerCase() === sportName.toLowerCase()))
    && [turf.name, turf.area].some((value) => String(value || '').toLowerCase().includes(turfQuery.toLowerCase()))
  ));

  const sendRequest = async (turf) => {
    if (requestSavingId) return;
    const existing = playerRequests.find((request) => request.turfId === turf.id);
    if (existing?.status === 'pending' || existing?.status === 'accepted') return;
    if (currentRequest?.status === 'accepted' && !window.confirm('You are already connected with a turf. Do you want to request a different turf?')) return;
    const sportIds = selectedGames.filter((sportName) => turfSupportsSport(turf, sportName));
    if (!sportIds.length) return;
    setRequestSavingId(turf.id);
    try {
      const request = await turfPlayerRequestApi.create({ turfId: turf.id, sportIds });
      setDashboardRecords((current) => ({
        ...current,
        requests: [request, ...current.requests.filter((item) => item.id !== request.id)],
      }));
      document.querySelector('#my-turf-request')?.scrollIntoView({ behavior: 'smooth' });
    } catch (error) {
      setDashboardError(error.message || 'Unable to send your turf request.');
    } finally {
      setRequestSavingId('');
    }
  };

  return (
    <PlayerShell player={player} active="Dashboard" logout={logout} refresh={refresh}>
      <div className="dashboard-body">
        <section className="dashboard-welcome">
          <div>
            <span className="section-kicker">PLAYER HOME / VADODARA</span>
            <h1>Welcome back, {player.firstName}.</h1>
            <p>Ready for your next game?</p>
          </div>
        </section>
        {dashboardError && <p className="form-alert" role="alert">{dashboardError} <button type="button" className="text-button" onClick={() => setDashboardRetry((value) => value + 1)}>Retry</button></p>}
        <section className="dashboard-summary-grid">
          <article className="player-summary-card">
            <div className="summary-profile">
              {player.profileImage ? <img className="large-avatar profile-avatar-image" src={player.profileImage} alt={`${player.firstName} ${player.surname} profile`} /> : <span className="large-avatar">{player.firstName.slice(0, 1)}{player.surname.slice(0, 1)}</span>}
              <div><h2>{player.firstName} {player.surname}</h2><p>{player.sportId} Player · {player.age} Years</p><span>Vadodara</span></div>
            </div>
            <div className="summary-turf"><span className="section-kicker">SELECTED TURF</span><strong>{selectedTurf?.name || 'Not Selected'}</strong><span>{selectedTurf?.area || 'Choose a turf'}{selectedTurf ? ', Vadodara' : ''}</span></div>
            <button type="button" className="link-button" onClick={() => navigatePlayer('/player/profile')}>View Profile</button>
          </article>
          <RequestCard request={currentRequest} />
        </section>
        <section className="dashboard-columns">
          <section className="dashboard-block">
            <SectionHeading kicker="UPCOMING MATCHES" title="YOUR NEXT GAMES." />
            <div className="match-list">
              {dashboardLoading ? <p role="status">Loading matches…</p> : matches.filter((match) => match.status === 'upcoming').length ? <PaginatedList items={matches.filter((match) => match.status === 'upcoming')} pageSize={6} label="Upcoming match pages">{(pageMatches) => pageMatches.map((match) => <MatchCard key={match.id} match={match} />)}</PaginatedList> : <EmptyState title="No upcoming matches" text="Your next match will appear here." />}
            </div>
          </section>
          <section className="dashboard-block">
            <SectionHeading kicker="LIVE NOW" title="YOUR SPORT, RIGHT NOW." />
            <div className="match-list">
              {dashboardLoading ? <p role="status">Loading matches…</p> : matches.filter((match) => match.status === 'live').length ? <PaginatedList items={matches.filter((match) => match.status === 'live')} pageSize={6} label="Live match pages">{(pageMatches) => pageMatches.map((match) => <MatchCard key={match.id} match={match} />)}</PaginatedList> : <EmptyState title="No live matches right now" text="Your next match will appear here when available." />}
            </div>
          </section>
        </section>
        <section className="dashboard-block" id="player-tournaments">
          <SectionHeading kicker={`${player.sportId.toUpperCase()} TOURNAMENTS`} title="OPPORTUNITIES TO COMPETE." />
          {dashboardLoading ? <p role="status">Loading tournaments…</p> : playerTournaments.length ? <PaginatedList items={playerTournaments} pageSize={6} label="Player tournament pages">{(pageTournaments) => <div className="mini-tournament-grid">{pageTournaments.map((tournament) => <article className="mini-tournament" key={tournament.id}><img src={tournament.image} alt={`${tournament.sport} tournament`} /><div><span className="section-kicker">{tournament.sport}</span><h3>{tournament.name}</h3><p>{tournament.dateLabel} · {tournament.venueName}</p><button type="button" className="link-button" onClick={() => navigate(`/tournaments/${tournament.id}`)}>View Tournament</button></div></article>)}</div>}</PaginatedList> : <EmptyState title="No upcoming tournaments for your selected sport." text="Choose another sport from your profile when your game changes." />}
        </section>
        <section className="dashboard-block">
          <SectionHeading kicker="SAVED FOR LATER" title="INTERESTED TOURNAMENTS." />
          {dashboardLoading ? <p role="status">Loading tournaments…</p> : interestedTournaments.length ? <PaginatedList items={interestedTournaments} pageSize={6} label="Interested tournament pages">{(pageTournaments) => <div className="mini-tournament-grid">{pageTournaments.map((tournament) => <article className="mini-tournament" key={tournament.id}><img src={tournament.image} alt={`${tournament.sport} tournament`} /><div><span className="section-kicker">{tournament.sport}</span><h3>{tournament.name}</h3><p>{tournament.dateLabel} · {tournament.venueName}</p><button type="button" className="link-button" onClick={() => navigate(`/tournaments/${tournament.id}`)}>View Tournament</button></div></article>)}</div>}</PaginatedList> : <EmptyState title="No interested tournaments yet" text="Select “I’m Interested” on a tournament to save it here." />}
        </section>
        <section className="dashboard-block" id="find-turf">
          <div className="find-turf-heading">
            <SectionHeading kicker="VADODARA TURFS" title="FIND YOUR TURF." />
            <input className="dashboard-search" value={turfQuery} onChange={(event) => { setTurfQuery(event.target.value); setShowAllTurfs(false); }} placeholder="Search turf or area..." aria-label="Search turf" />
          </div>
          <p className="dashboard-subtitle">Showing turfs compatible with {player.sportId}.</p>
          {dashboardLoading ? <p role="status">Loading turfs…</p> : compatibleTurfs.length ? (
            <>
              <div className="dashboard-turf-grid" id="compatible-turfs-list">
                {(showAllTurfs ? compatibleTurfs : compatibleTurfs.slice(0, 3)).map((turf) => (
                  <TurfCard
                    key={turf.id}
                    turf={turf}
                    selected={turf.id === player.selectedTurfId}
                    requestStatus={playerRequests.find((request) => request.turfId === turf.id)?.status}
                    onSelect={() => sendRequest(turf)}
                    selectLabel={turf.id === player.selectedTurfId ? 'Current Turf' : 'Send Joining Request'}
                  />
                ))}
              </div>
              {compatibleTurfs.length > 3 && (
                <div className="dashboard-turf-list-actions">
                  <button
                    type="button"
                    className="btn btn-secondary"
                    aria-expanded={showAllTurfs}
                    aria-controls="compatible-turfs-list"
                    onClick={() => setShowAllTurfs((expanded) => !expanded)}
                  >
                    {showAllTurfs ? 'View less' : 'View more turfs'}
                  </button>
                </div>
              )}
            </>
          ) : !dashboardLoading && <EmptyState title="No matching turfs found" text="Active turf listings compatible with your sport will appear here." />}
        </section>
        <section className="dashboard-block request-history">
          <SectionHeading kicker="TURF REQUESTS" title="REQUEST HISTORY." />
          {playerRequests.length ? <PaginatedList items={playerRequests} pageSize={10} label="Turf request history pages">{(pageRequests) => <div>{pageRequests.map((request) => <RequestHistoryItem key={request.id} request={request} />)}</div>}</PaginatedList> : <EmptyState title="Choose a turf to send your first joining request." text="Your request history will appear here." />}
        </section>
      </div>
    </PlayerShell>
  );
}

function ProfilePage({ state, session, refresh, logout, onProfileUpdated }) {
  const storedPlayer = resolvePlayerForSession(state, session);
  const player = storedPlayer ? { ...storedPlayer, sportId: getPlayerGames(storedPlayer).join(', ') || storedPlayer.sportId } : null;
  const [profileTurfs, setProfileTurfs] = useState([]);
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState(storedPlayer || {});
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [saveNotice, setSaveNotice] = useState('');
  const [profileImagePreview, setProfileImagePreview] = useState(player?.profileImage || '');
  const [profileImageFile, setProfileImageFile] = useState(null);
  const [imageRemoved, setImageRemoved] = useState(false);
  const [uploadError, setUploadError] = useState('');
  useEffect(() => {
    let active = true;
    turfApi.listPage({ city: 'Vadodara', page: 1, limit: 100 })
      .then(({ turfs: records }) => { if (active) setProfileTurfs((records || []).map(adaptTurf)); })
      .catch((error) => { if (active) setSaveError(error.message || 'Unable to load turf details.'); });
    return () => { active = false; };
  }, []);
  const getTurf = (turfId) => profileTurfs.find((turf) => String(turf.id) === String(turfId));
  if (!player) return <ProtectedMessage role="player" />;
  const update = (key, value) => setForm((current) => ({ ...current, [key]: value }));
  const closeEditor = () => {
    setEditing(false);
    setForm(storedPlayer || {});
    setProfileImagePreview(player.profileImage || '');
    setProfileImageFile(null);
    setImageRemoved(false);
    setUploadError('');
    setSaveError('');
  };

  const MAX_IMAGE_SIZE = 1024 * 1024; // 1 MB

  const handleImageChange = (event) => {
    const file = event.target.files?.[0] || null;
    setUploadError('');
    if (!file) {
      setProfileImageFile(null);
      return;
    }
    if (!file.type.startsWith('image/')) {
      setUploadError('Please select a valid image file (JPEG, PNG, WEBP).');
      return;
    }
    if (file.size > MAX_IMAGE_SIZE) {
      setUploadError('Image must be smaller than 1 MB.');
      return;
    }
    setProfileImageFile(file);
    setImageRemoved(false);
    setProfileImagePreview(URL.createObjectURL(file));
  };

  const handleRemoveImage = () => {
    setProfileImageFile(null);
    setImageRemoved(true);
    setProfileImagePreview('');
    setUploadError('');
  };

  const save = async () => {
    setIsSaving(true);
    setSaveError('');
    setSaveNotice('');
    setUploadError('');
    try {
      let profileImageValue = form.profileImage || player?.profileImage || '';
      if (profileImageFile) {
        profileImageValue = await compressImage(profileImageFile);
      } else if (imageRemoved) {
        profileImageValue = '';
      }
      const { user } = await authApi.updateProfile({
        phone: String(form.mobile || ''),
        profile: {
          firstName: String(form.firstName || '').trim(),
          surname: String(form.surname || '').trim(),
          dob: form.dob || '',
          age: calculateAge(form.dob),
          house: String(form.house || '').trim(),
          street: String(form.street || '').trim(),
          landmark: String(form.landmark || '').trim(),
          pincode: String(form.pincode || '').trim(),
          city: String(form.city || 'Vadodara').trim(),
          state: String(form.state || 'Gujarat').trim(),
          profileImage: profileImageValue,
        },
      });
      onProfileUpdated(user);
      setForm((current) => ({ ...current, profileImage: user.profile?.profileImage || '' }));
      setProfileImagePreview(user.profile?.profileImage || '');
      setProfileImageFile(null);
      setImageRemoved(false);
      setEditing(false);
      setSaveNotice('Profile updated successfully.');
    } catch (error) {
      setSaveError(error.message || 'Unable to save your profile. Please try again.');
    } finally {
      setIsSaving(false);
    }
  };
  return (
    <PlayerShell player={player} active="My Profile" logout={logout}>
      <div className="dashboard-body">
        <div className="page-title-row">
          <div><span className="section-kicker">PLAYER ACCOUNT</span><h1>MY PROFILE.</h1><p>Keep your player details current and connected to the same account.</p></div>
          <button type="button" className="btn btn-primary" onClick={() => { setSaveError(''); setUploadError(''); setEditing(true); }}>Edit Profile</button>
        </div>
        {saveNotice && <p className="form-alert form-alert-success" role="status">{saveNotice}</p>}
        {saveError && !editing && <p className="form-alert" role="alert">{saveError}</p>}
        <section className="profile-layout">
          <article className="profile-card">
            <div className="profile-avatar-wrap"><div className="profile-avatar-large">{player.profileImage ? <img src={player.profileImage} alt={`${player.firstName} profile`} /> : <span>{player.firstName.slice(0, 1)}{player.surname.slice(0, 1)}</span>}</div></div>
            <h2>{player.firstName} {player.surname}</h2>
            <p>{player.sportId} Player</p>
            <span className="profile-location">{player.city || 'Vadodara'}, {player.state || 'Gujarat'}</span>
          </article>
          <article className="profile-details">
            <DetailGroup title="Personal Information"><DetailLine label="Name" value={`${player.firstName} ${player.surname}`} /><DetailLine label="Date of Birth" value={formatDate(player.dob)} /><DetailLine label="Age" value={`${player.age} years`} /></DetailGroup>
            <DetailGroup title="Contact"><DetailLine label="Mobile" value={player.mobile} /><DetailLine label="Email" value={player.email} /></DetailGroup>
            <DetailGroup title="Address"><DetailLine label="Address" value={`${player.house}, ${player.street}${player.landmark ? `, ${player.landmark}` : ''}`} /><DetailLine label="City / State" value={`${player.city}, ${player.state}`} /><DetailLine label="Pincode" value={player.pincode} /></DetailGroup>
            <DetailGroup title="Sport & Turf"><DetailLine label="Selected Sport" value={player.sportId} /><DetailLine label="Selected Turf" value={getTurf(player.selectedTurfId)?.name || 'Not selected'} /></DetailGroup>
            <DetailGroup title="Account"><DetailLine label="Registered" value={new Date(player.createdAt).toLocaleDateString('en-IN')} /></DetailGroup>
          </article>
        </section>
      </div>
      {editing && (
        <div className="review-modal-backdrop">
          <section className="review-modal staff-profile-modal" role="dialog" aria-modal="true" aria-labelledby="player-profile-title">
            <button type="button" className="popup-close-button modal-close" onClick={closeEditor} aria-label="Close" title="Close" disabled={isSaving}>×</button>
            <span className="section-kicker">PLAYER PROFILE</span>
            <h2 id="player-profile-title">EDIT PLAYER PROFILE</h2>
            {saveError && <p className="form-alert" role="alert">{saveError}</p>}
            <form className="player-profile-edit-form" onSubmit={(event) => { event.preventDefault(); save(); }}>
              <div className="staff-photo-field">
                <span className="form-field-label">Profile Photo</span>
                <div className="staff-photo-control">
                  <div className="profile-image-preview">{profileImagePreview ? <img src={profileImagePreview} alt={`${player.firstName} profile preview`} /> : <span className="profile-image-placeholder">+ Photo</span>}</div>
                  <label className="btn btn-secondary profile-image-upload"><span>{profileImagePreview ? 'Change Photo' : 'Upload Photo'}</span><input type="file" accept="image/*" onChange={handleImageChange} /></label>
                  {(player.profileImage || profileImageFile) && <button type="button" className="profile-image-remove" onClick={handleRemoveImage}>Remove Photo</button>}
                </div>
                {uploadError && <p className="form-alert" role="alert">{uploadError}</p>}
              </div>
              <div className="profile-edit-grid">
                <Field label="First Name" value={form.firstName || ''} onChange={(value) => update('firstName', value)} />
                <Field label="Surname" value={form.surname || ''} onChange={(value) => update('surname', value)} />
                <Field label="Date of Birth" type="date" value={form.dob || ''} onChange={(value) => update('dob', value)} />
                <Field label="Mobile" value={form.mobile || ''} onChange={(value) => update('mobile', value)} />
                <Field label="Email" value={form.email || ''} readOnly />
                <Field label="House / Flat" value={form.house || ''} onChange={(value) => update('house', value)} />
                <Field label="Street / Area" value={form.street || ''} onChange={(value) => update('street', value)} />
                <Field label="Landmark" value={form.landmark || ''} onChange={(value) => update('landmark', value)} />
                <Field label="Pincode" value={form.pincode || ''} onChange={(value) => update('pincode', value)} />
              </div>
              <div className="staff-bank-form-actions">
                <button type="button" className="btn btn-secondary" onClick={closeEditor} disabled={isSaving}>Cancel</button>
                <button type="submit" className="btn btn-primary" disabled={isSaving}>{isSaving ? 'Saving…' : 'Save Profile'}</button>
              </div>
            </form>
          </section>
        </div>
      )}
    </PlayerShell>
  );
}

function PlayerBookingStatuses({ bookings }) {
  return <section className="dashboard-block player-bookings"><SectionHeading kicker="MY BOOKINGS" title="YOUR TURF RESERVATIONS." />{bookings.length ? <PaginatedList items={bookings} pageSize={10} label="Player booking pages">{(pageBookings) => <div className="owner-record-list">{pageBookings.map((booking) => <article className="owner-record" key={booking.bookingId}><div><h3>{booking.turfName}</h3><p>{booking.game} · {formatDate(booking.bookingDate)} · {booking.fromTime} to {booking.toTime}</p><small>{booking.bookingId}</small></div><StatusPill status={booking.bookingStatus} /></article>)}</div>}</PaginatedList> : <EmptyState title="No bookings yet" text="Your turf reservations will appear here." />}</section>;
}

const navIconFor = (label) => {
  switch (label) {
    case 'Dashboard': return 'grid';
    case 'My Teams': return 'shield';
    case 'My Profile': return 'user';
    case 'Find Turf': return 'turf';
    case 'Tournaments': return 'trophy';
    default: return 'grid';
  }
};

function PlayerShell({ player, active, logout, refresh, children }) {
  const [open, setOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const handleCollapse = () => setCollapsed((value) => !value);

  useEffect(() => {
    if (!open) return undefined;
    const closeOnEscape = (event) => {
      if (event.key === 'Escape') setOpen(false);
    };
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [open]);

  return (
    <div className={`player-app dashboard-app dashboard-shell dashboard-page ${collapsed ? 'sidebar-collapsed' : ''}`}>
      <AppTopbar
        onLogout={logout}
        onMenu={() => setOpen((value) => !value)}
        avatarUrl={player?.profileImage || ''}
        userName={player?.firstName || ''}
        menuOpen={open}
      />
      {open && <button type="button" className="dashboard-drawer-scrim" aria-label="Close dashboard navigation" onClick={() => setOpen(false)} />}
      <aside
        className={`dashboard-sidebar-wrap ${open ? 'open' : ''} ${collapsed ? 'is-collapsed' : ''}`}
        id="player-dashboard-navigation"
        aria-label="Dashboard navigation"
      >
        <div className="dashboard-sidebar">
          <div className="dashboard-sidebar-brand">
            <button
              type="button"
              className="dashboard-collapse-btn"
              onClick={handleCollapse}
              aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              aria-pressed={collapsed}
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M9 5l7 7-7 7" />
                <path d="M15 5l7 7-7 7" />
              </svg>
            </button>
            <img className="brand-logo-img" src={logo} alt="CLIFT" />
          </div>
          <nav className="dashboard-sidebar-nav">
            <ul className="nav-list">
              {appNav.map((item) => {
                const currentHash = window.location.hash.slice(1);
                const itemHash = item.href.split('#')[1];
                const isActive = item.label === 'My Profile'
                  ? active === item.label
                  : item.label === 'Dashboard'
                    ? active !== 'My Profile' && !currentHash
                    : itemHash
                      ? active !== 'My Profile' && currentHash === itemHash
                      : active === item.label;
                return (
                  <li key={item.label}>
                    <button
                      type="button"
                      className={`nav-item ${isActive ? 'active' : ''}`}
                      aria-current={isActive ? 'page' : undefined}
                      title={collapsed ? item.label : undefined}
                      onClick={() => {
                        setOpen(false);
                        navigatePlayer(item.href);
                      }}
                    >
                      <span className="nav-icon">
                        <AdminIcon name={navIconFor(item.label)} size={18} />
                      </span>
                      <span className="nav-label">{item.label}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </nav>
          <div className="dashboard-sidebar-footer">
            <div className="dashboard-sidebar-account">
              {player.profileImage
                ? <img className="dashboard-sidebar-avatar profile-avatar-image" src={player.profileImage} alt={`${player.firstName} ${player.surname} profile`} />
                : <span className="dashboard-sidebar-avatar">{player.firstName.slice(0, 1)}{player.surname.slice(0, 1)}</span>}
              <div className="account-meta">
                <strong>{player.firstName} {player.surname}</strong>
                <small>{player.sportId} Player</small>
              </div>
            </div>
          </div>
        </div>
      </aside>
      <main className={`dashboard-main with-sidebar ${collapsed ? 'has-collapsed-sidebar' : ''}`}>
        <div className="dashboard-container">
          <div className="content-padding">
            {children}
            {active === 'Dashboard' && (
              <>
                <AccountNotifications />
                <PlayerTeams player={player} refresh={refresh} />
                <TournamentRegistrationHistory playerId={player.id} />
              </>
            )}
          </div>
        </div>
      </main>
    </div>
  );
}

function TournamentRegistrationHistory({ playerId }) {
  const [registrations, setRegistrations] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [paymentNotice, setPaymentNotice] = useState('');
  const [paymentError, setPaymentError] = useState('');
  const [processingId, setProcessingId] = useState('');
  const paymentActionLock = useRef(false);
  const [registrationsWithPendingPayment, setRegistrationsWithPendingPayment] = useState(new Set());
  const [retry, setRetry] = useState(0);

  const syncPendingPaymentReferences = (items) => {
    const pendingIds = new Set();
    items.forEach((registration) => {
      if (registration.status !== 'pending_payment') return;
      const registrationId = String(registration._id || registration.id || '');
      try {
        if (getPendingTournamentPaymentId(registrationId)) pendingIds.add(registrationId);
      } catch (storageError) {
        setPaymentError(storageError.message || 'Unable to read the saved payment reference.');
      }
    });
    setRegistrationsWithPendingPayment(pendingIds);
  };

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    const load = async () => {
      try {
        const items = await registrationApi.list();
        if (!active) return;
        setRegistrations(items || []);
        syncPendingPaymentReferences(items || []);

        const returnUrl = new URL(window.location.href);
        if (returnUrl.searchParams.get('paymentReturn') !== '1') return;
        const registrationId = returnUrl.searchParams.get('registrationId');
        returnUrl.searchParams.delete('paymentReturn');
        returnUrl.searchParams.delete('registrationId');
        window.history.replaceState(
          window.history.state,
          '',
          `${returnUrl.pathname}${returnUrl.search}${returnUrl.hash}`,
        );
        if (!registrationId) throw new Error('The payment return did not include a registration reference.');

        paymentActionLock.current = true;
        setProcessingId(registrationId);
        setPaymentError('');
        setPaymentNotice('');
        try {
          const { result, clearError } = await verifyPendingTournamentPayment({
            registrationId,
            verifyPayment: paymentApi.verify,
          });
          if (!active) return;
          if (result.status === 'paid') {
            setRegistrationsWithPendingPayment((current) => {
              const next = new Set(current);
              next.delete(registrationId);
              return next;
            });
          }
          if (clearError) setPaymentError(clearError.message || 'Payment was verified, but its saved reference could not be cleared.');
          setPaymentNotice(result.verified
            ? 'Tournament payment confirmed.'
            : `Payment status is ${result.status || 'pending'}. You can retry from this registration.`);
          try {
            const refreshed = (await registrationApi.list()) || [];
            setRegistrations(refreshed);
            syncPendingPaymentReferences(refreshed);
          } catch (refreshError) {
            setPaymentError(`Payment status was checked, but registrations could not be refreshed: ${refreshError.message}`);
          }
        } catch (verificationError) {
          if (active) setPaymentError(verificationError.message || 'Unable to verify the returned payment.');
        } finally {
          paymentActionLock.current = false;
          if (active) setProcessingId('');
        }
      } catch (loadError) {
        if (active) setError(loadError.message || 'Unable to load tournament registrations.');
      } finally {
        if (active) setLoading(false);
      }
    };
    load();
    return () => { active = false; };
  }, [playerId, retry]);

  const payForRegistration = async (registration) => {
    if (paymentActionLock.current) return;
    const registrationId = String(registration._id || registration.id || '');
    if (!registrationId) {
      setPaymentError('This registration is missing its payment reference.');
      return;
    }
    paymentActionLock.current = true;
    setProcessingId(registrationId);
    setPaymentError('');
    setPaymentNotice('');
    try {
      const returnUrl = buildPaymentReturnUrl(
        registrationId,
        window.location.origin,
        route('/player/dashboard'),
      );
      await startTournamentCheckout({
        registrationId,
        returnUrl,
        initiatePayment: (id, url) => paymentApi.initiate({ registrationId: id, returnUrl: url }),
      });
    } catch (checkoutError) {
      setPaymentError(checkoutError.message || 'Unable to start tournament payment.');
    } finally {
      syncPendingPaymentReferences(registrations);
      paymentActionLock.current = false;
      setProcessingId('');
    }
  };

  const verifyRegistrationPayment = async (registration) => {
    if (paymentActionLock.current) return;
    const registrationId = String(registration._id || registration.id || '');
    paymentActionLock.current = true;
    setProcessingId(registrationId);
    setPaymentError('');
    setPaymentNotice('');
    try {
      const { result, clearError } = await verifyPendingTournamentPayment({
        registrationId,
        verifyPayment: paymentApi.verify,
      });
      if (result.status === 'paid') {
        setRegistrationsWithPendingPayment((current) => {
          const next = new Set(current);
          next.delete(registrationId);
          return next;
        });
      }
      if (clearError) setPaymentError(clearError.message || 'Payment was verified, but its saved reference could not be cleared.');
      setPaymentNotice(result.verified
        ? 'Tournament payment confirmed.'
        : `Payment status is ${result.status || 'pending'}.`);
      try {
        const refreshed = (await registrationApi.list()) || [];
        setRegistrations(refreshed);
        syncPendingPaymentReferences(refreshed);
      } catch (refreshError) {
        setPaymentError(`Payment status was checked, but registrations could not be refreshed: ${refreshError.message}`);
      }
    } catch (verificationError) {
      setPaymentError(verificationError.message || 'Unable to verify tournament payment.');
    } finally {
      paymentActionLock.current = false;
      setProcessingId('');
    }
  };

  return (
    <section className="dashboard-block container">
      <SectionHeading kicker="TOURNAMENT REGISTRATIONS" title="YOUR TOURNAMENTS." />
      {error && <p className="form-alert" role="alert">{error} <button type="button" className="text-button" onClick={() => setRetry((value) => value + 1)}>Retry</button></p>}
      {paymentError && <p className="form-alert" role="alert">{paymentError}</p>}
      {paymentNotice && <p className="form-alert" role="status">{paymentNotice}</p>}
      {loading ? <p role="status">Loading registrations…</p> : registrations.length ? (
        <PaginatedList items={registrations} pageSize={10} label="Tournament registration pages">
          {(pageRegistrations) => (
            <div className="request-history-list">
              {pageRegistrations.map((registration) => {
                const registrationId = String(registration._id || registration.id || '');
                const canPay = registration.status === 'pending_payment'
                  && Number(registration.feeAmountMinor) > 0
                  && registration.paymentStatus !== 'paid';
                const hasPendingPayment = canPay && registrationsWithPendingPayment.has(registrationId);
                return (
                  <article className="request-history-item" key={registrationId}>
                    <div>
                      <strong>{registration.tournament?.name || 'Tournament'}</strong>
                      <span>{registration.registrationType || 'Individual'} · {registration.team?.name || registration.player?.fullName || ''} · ₹{new Intl.NumberFormat('en-IN').format((Number(registration.feeAmountMinor) || 0) / 100)}</span>
                    </div>
                    <div>
                      <small>Payment: {registration.paymentStatus || 'pending'}</small>
                      <StatusPill status={registration.status} />
                      {canPay && (
                        <div className="request-history-actions">
                          <button
                            type="button"
                            className="btn btn-primary"
                            disabled={processingId === registrationId}
                            onClick={() => payForRegistration(registration)}
                          >{processingId === registrationId ? 'Opening checkout…' : 'Pay now'}</button>
                          {hasPendingPayment && <button
                            type="button"
                            className="btn btn-secondary"
                            disabled={processingId === registrationId}
                            onClick={() => verifyRegistrationPayment(registration)}
                          >Check payment</button>}
                        </div>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </PaginatedList>
      ) : <EmptyState title="No tournament registrations" text="Register for a tournament from the detail page to see it here." />}
    </section>
  );
}

function AppTopbar({ label = 'PLAYER DASHBOARD', onLogout, onMenu, avatarUrl = '', userName = '', menuOpen = false }) {
  return (
    <header className="app-topbar dashboard-topbar">
      <div className="topbar-inner">
        <div className="app-brand">
          <span className="app-brand-label">{label}</span>
        </div>
        <button type="button" className="mobile-dashboard-menu" onClick={onMenu} aria-label="Toggle dashboard navigation" aria-expanded={menuOpen} aria-controls="player-dashboard-navigation">
          <AdminIcon name="menu" size={20} />
        </button>
        <div className="topbar-account">
          {avatarUrl ? (
            <img className="topbar-avatar" src={avatarUrl} alt={`${userName} profile`} />
          ) : (
            <span className="topbar-avatar-initials">{String(userName).slice(0, 1).toUpperCase()}</span>
          )}
          <span className="topbar-account-name">{userName}</span>
        </div>
        <button type="button" className="dashboard-logout-btn" onClick={onLogout}>
          <AdminIcon name="logout" size={18} />
          <span>Logout</span>
        </button>
      </div>
    </header>
  );
}

function RequestCard({ request }) {
  const [bookings, setBookings] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [savingId, setSavingId] = useState('');
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    bookingApi.list().then((items) => {
      if (active) setBookings(items);
    }).catch((loadError) => {
      if (active) setError(loadError.message || 'Unable to load your bookings.');
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [retry]);
  const cancelBooking = async (bookingId) => {
    setSavingId(bookingId);
    setError('');
    try {
      const updated = await bookingApi.updateStatus(bookingId, 'cancelled');
      setBookings((current) => current.map((booking) => String(booking._id || booking.id) === String(bookingId) ? updated : booking));
    } catch (cancelError) {
      setError(cancelError.message || 'Unable to cancel this booking.');
    } finally {
      setSavingId('');
    }
  };
  return <article className="request-card" id="my-turf-request"><span className="section-kicker">CURRENT TURF CONNECTION</span><h2>{request ? 'Request status' : 'No request yet'}</h2><p>{request ? 'Track your turf connection here.' : 'Choose a compatible turf to send your first request.'}</p>{request ? <><div className="request-card-row"><span>{request.sportId}</span><StatusPill status={request.status} /></div><small>Request sent {new Date(request.createdAt).toLocaleDateString('en-IN')}</small></> : <small>Select a turf below to get started.</small>}{error && <p className="inline-error" role="alert">{error} <button type="button" className="text-button" onClick={() => setRetry((value) => value + 1)}>Retry</button></p>}{loading ? <p role="status">Loading bookings…</p> : bookings.length > 0 && <div className="player-booking-statuses"><span className="section-kicker">BOOKING STATUS</span>{bookings.slice(0, 2).map((booking) => {
    const bookingId = String(booking._id || booking.id);
    const date = String(booking.date || '').slice(0, 10);
    const start = new Date(`${date}T${booking.fromTime}:00`);
    const canCancel = ['pending', 'approved'].includes(booking.status) && start > new Date();
    return <div className="request-card-row" key={bookingId}><span>{booking.sport} · {formatDate(date)}</span><StatusPill status={booking.status} />{canCancel && <button type="button" className="btn btn-secondary" disabled={savingId === bookingId} onClick={() => cancelBooking(bookingId)}>{savingId === bookingId ? 'Cancelling…' : 'Cancel'}</button>}</div>;
  })}</div>}{!loading && !error && bookings.length === 0 && <small>No bookings yet.</small>}</article>;
}

function MatchCard({ match }) {
  const hasScore = match.scoreA !== null && match.scoreA !== undefined
    && match.scoreB !== null && match.scoreB !== undefined;
  return <article className={`match-card ${match.status === 'live' ? 'live' : ''}`}><div className="match-card-top"><span className="sport-chip">{match.sportId}</span>{match.status === 'live' ? <StatusPill status="live" /> : <span>{match.date}</span>}</div><h3>{match.tournamentName}</h3><div className="match-teams"><strong>{match.teams[0]}</strong><span>VS</span><strong>{match.teams[1]}</strong></div><p>{match.status === 'live' ? `${hasScore ? `${match.scoreA} - ${match.scoreB} · ` : ''}${match.phase}` : `${match.time} · ${match.venue || 'Venue to be announced'}`}</p></article>;
}

function TurfCard({ turf, selected, requestStatus, onSelect, selectLabel }) {
  const isSelected = selected || ['pending', 'accepted', 'rejected'].includes(requestStatus);
  const disabled = ['pending', 'accepted'].includes(requestStatus);
  const selectedLabel = requestStatus === 'accepted' ? 'Approved' : requestStatus === 'rejected' ? 'Request Rejected' : requestStatus === 'pending' ? 'Request Pending' : 'Selected';
  const facilities = turf.facilities?.slice(0, 2).join(' · ');
  return <article className={`dashboard-turf-card ${isSelected ? 'selected' : ''}`}>
    <img src={turf.image} alt={turf.name} loading="lazy" />
    <div className="dashboard-turf-copy">
      <h3>{turf.name}</h3>
      <div className="dashboard-turf-facts">
        <span><small>Location</small><strong>{turf.area}, Vadodara</strong></span>
        <span><small>Sports</small><strong>{turf.sports.join(' · ')}</strong></span>
        {facilities && <span className="dashboard-turf-fact-wide"><small>Facilities</small><strong>{facilities}</strong></span>}
        {turf.openingHours && <span className="dashboard-turf-fact-wide dashboard-turf-hours"><small>Opening hours</small><strong>{turf.openingHours}</strong></span>}
      </div>
      <button type="button" className={`btn ${isSelected ? 'btn-secondary' : 'btn-primary'}`} onClick={onSelect} disabled={disabled}>{isSelected ? selectedLabel : selectLabel}</button>
    </div>
  </article>;
}

function RequestHistoryItem({ request }) {
  const turf = request.turf;
  return <article className="request-history-item"><div><strong>{turf?.name}</strong><span>{request.sportId} · {turf?.area}, Vadodara</span></div><div><small>{new Date(request.createdAt).toLocaleDateString('en-IN')}</small><StatusPill status={request.status} /></div></article>;
}

function SectionHeading({ kicker, title }) { return <div className="dashboard-section-heading"><span className="section-kicker">{kicker}</span><h2>{title}</h2></div>; }
function FormSectionTitle({ number, title }) { return <div className="form-section-title"><span>{number}</span><h2>{title}</h2></div>; }
function ReviewItem({ label, value }) { return <div><span>{label}</span><strong>{value || 'Not provided'}</strong></div>; }
function DetailGroup({ title, children }) { return <section className="detail-group"><h3>{title}</h3>{children}</section>; }
function DetailLine({ label, value }) { return <div className="detail-line"><span>{label}</span><strong>{value}</strong></div>; }
function StatusPill({ status }) { return <span className={`status-pill status-${String(status).replaceAll(' ', '-')}`}>{status}</span>; }
function EmptyState({ title, text }) { return <div className="dashboard-empty"><strong>{title}</strong><span>{text}</span></div>; }
function InlineError({ children, ...rest }) { return <span className="inline-error" role="alert" {...rest}>{children}</span>; }
function ProtectedMessage({ role }) {
  const loginPath = LOGIN_ROLES.some((option) => option.value === role)
    ? `/login?role=${encodeURIComponent(role)}`
    : '/login';
  return <AuthFrame eyebrow="ACCOUNT ACCESS" title="PLEASE LOGIN TO CONTINUE." text={`This area is available to your ${role} account.`}><button type="button" className="btn btn-primary form-submit" onClick={() => navigate(loginPath)}>Go to Login</button></AuthFrame>;
}
function Field({
  label,
  type = 'text',
  value = '',
  onChange = () => {},
  placeholder = '',
  error,
  required = false,
  readOnly = false,
  inputMode,
  minLength,
  maxLength,
  autoComplete,
  password = '',
  onPasswordChange,
  passwordError,
  confirmPassword = '',
  onConfirmPasswordChange,
  confirmPasswordError,
}) {
  const fieldPlaceholder = readOnly || ['date', 'time'].includes(type)
    ? ''
    : placeholder || ({
      '6-digit verification code': 'Enter the 6-digit code',
      'Email Address': 'you@example.com',
      'Reset code': 'Enter the 6-digit code',
      'New password': '4-12 chars; use a letter or number. Symbols allowed.',
      'Full Name': 'Enter your full name',
      Mobile: '10-digit mobile number',
      'Mobile Number': '10-digit mobile number',
      Address: 'Enter your address',
      'Experience (years)': 'e.g. 3',
      'Sports (comma separated)': 'e.g. Cricket, Football',
      'Bank Name': 'Enter bank name',
      'Account Holder Name': 'Name on bank account',
      'Bank Account Number': '9-18 digits',
      'IFSC Code': 'e.g. SBIN0001234',
      'Bank Mobile Number': '10-digit Indian mobile',
    }[label] || `Enter ${label.toLowerCase()}`);

  return (
    <>
      <label className="form-field">
        <span>{label}{required && <b>*</b>}</span>
        <input
          type={type}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder={type === 'password' ? '4-12 chars; use a letter or number. Symbols allowed.' : fieldPlaceholder}
          readOnly={readOnly}
          required={required}
          inputMode={inputMode}
          minLength={minLength ?? (type === 'password' ? 4 : undefined)}
          maxLength={maxLength ?? (type === 'password' ? 12 : undefined)}
          autoComplete={autoComplete}
        />
        {error && <InlineError>{error}</InlineError>}
      </label>
      {onPasswordChange && (
        <>
          <label className="form-field">
            <span>Password<b>*</b></span>
            <input
              type="password"
              value={password}
              onChange={(event) => onPasswordChange(event.target.value)}
              placeholder="4-12 chars; use a letter or number. Symbols allowed."
              required
              minLength={4}
              maxLength={12}
              autoComplete="new-password"
              aria-invalid={Boolean(passwordError)}
            />
            {passwordError && <InlineError>{passwordError}</InlineError>}
          </label>
          <label className="form-field">
            <span>Confirm Password<b>*</b></span>
            <input
              type="password"
              value={confirmPassword}
              onChange={(event) => onConfirmPasswordChange(event.target.value)}
              placeholder="Re-enter your password"
              required
              minLength={4}
              maxLength={12}
              autoComplete="new-password"
              aria-invalid={Boolean(confirmPasswordError)}
            />
            {confirmPasswordError && <InlineError>{confirmPasswordError}</InlineError>}
          </label>
        </>
      )}
    </>
  );
}

function PincodeField({
  label = 'Pincode',
  value = '',
  onChange,
  onVerificationChange,
  onLocationResolved,
  error,
  placeholder = '6-digit Indian pincode',
  required = false,
}) {
  const [postOffices, setPostOffices] = useState([]);
  const [selectedOffice, setSelectedOffice] = useState('');
  const [lookupStatus, setLookupStatus] = useState('idle');
  const [retryCount, setRetryCount] = useState(0);
  const callbacks = useRef({});
  callbacks.current = { onVerificationChange, onLocationResolved };

  useEffect(() => {
    let active = true;
    let controller;
    let timeout;
    let timedOut = false;
    const pincode = String(value || '');
    setPostOffices([]);
    setSelectedOffice('');
    callbacks.current.onVerificationChange?.(pincode, false);

    if (!/^\d{6}$/.test(pincode)) {
      setLookupStatus('idle');
      return undefined;
    }

    setLookupStatus('checking');
    timeout = window.setTimeout(async () => {
      controller = new AbortController();
      const requestTimeout = window.setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, 15000);
      try {
        const response = await fetch(`https://api.postalpincode.in/pincode/${pincode}`, {
          signal: controller.signal,
        });
        if (!response.ok) throw new Error('Postal lookup service returned an error.');
        const [result] = await response.json();
        const offices = Array.isArray(result?.PostOffice) ? result.PostOffice : [];
        if (!active) return;
        if (result?.Status !== 'Success' || offices.length === 0) {
          setLookupStatus('invalid');
          return;
        }

        setPostOffices(offices);
        if (offices.length === 1) {
          const office = offices[0];
          setSelectedOffice(office.Name);
          setLookupStatus('verified');
          callbacks.current.onVerificationChange?.(pincode, true);
          callbacks.current.onLocationResolved?.({
            area: office.Name,
            city: office.District || office.Region || '',
            state: office.State || '',
          });
        } else {
          setLookupStatus('choose');
        }
      } catch (lookupError) {
        if (!active) return;
        if (lookupError.name === 'AbortError' && !timedOut) return;
        setLookupStatus('error');
      } finally {
        window.clearTimeout(requestTimeout);
      }
    }, 350);

    return () => {
      active = false;
      window.clearTimeout(timeout);
      controller?.abort();
    };
  }, [value, retryCount]);

  const selectOffice = (officeName) => {
    setSelectedOffice(officeName);
    const office = postOffices.find((item) => item.Name === officeName);
    const pincode = String(value || '');
    if (!office) return;
    setLookupStatus('verified');
    callbacks.current.onVerificationChange?.(pincode, true);
    callbacks.current.onLocationResolved?.({
      area: office.Name,
      city: office.District || office.Region || '',
      state: office.State || '',
    });
  };

  const statusMessage = {
    idle: '',
    checking: 'Checking pincode and finding your area…',
    choose: 'Pincode found. Select your post office area below.',
    verified: `Area verified: ${selectedOffice}`,
    invalid: 'This pincode was not found. Check the 6 digits and try again.',
    error: 'Could not verify this pincode right now. Check your connection and retry.',
  }[lookupStatus];

  return (
    <div className="form-field pincode-field">
      <label className="pincode-control">
        <span>{label}{required && <b>*</b>}</span>
        <input
          type="text"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder={placeholder}
          inputMode="numeric"
          maxLength={6}
          autoComplete="postal-code"
          required={required}
          aria-invalid={Boolean(error) || lookupStatus === 'invalid' || lookupStatus === 'error'}
        />
      </label>
      {postOffices.length > 1 && lookupStatus !== 'error' && (
        <label className="pincode-control">
          <span>Area / Post Office<b>*</b></span>
          <select
            value={selectedOffice}
            onChange={(event) => selectOffice(event.target.value)}
            required
            aria-label="Select the area matching your address"
          >
            <option value="">Select your area</option>
            {postOffices.map((office) => <option key={`${office.Name}-${office.BranchType}`} value={office.Name}>{office.Name}</option>)}
          </select>
        </label>
      )}
      {error && <InlineError className="pincode-wide-message">{error}</InlineError>}
      {statusMessage && <small className={`pincode-lookup-message is-${lookupStatus} pincode-wide-message`} role="status" aria-live="polite">{statusMessage}</small>}
      {lookupStatus === 'error' && <button type="button" className="text-button pincode-retry pincode-wide-message" onClick={() => setRetryCount((count) => count + 1)}>Retry pincode lookup</button>}
    </div>
  );
}

export default PlayerApp;
