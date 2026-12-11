import AuthSession from '../models/AuthSession.js';
import User from '../models/User.js';
import { hashValue, safeEqual } from '../utils/authSecurity.js';

const SESSION_COOKIE = 'turf_session';
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

const cookieValue = (req, name) => {
  const entry = (req.headers.cookie || '').split(';').map((part) => part.trim())
    .find((part) => part.startsWith(`${name}=`));
  if (!entry) return null;
  try {
    return decodeURIComponent(entry.slice(name.length + 1));
  } catch {
    return null;
  }
};

const authenticate = (optional) => async (req, res, next) => {
  try {
    const rawToken = cookieValue(req, SESSION_COOKIE);
    if (!rawToken) return optional ? next() : res.status(401).json({ message: 'Authentication required' });
    const session = await AuthSession.findOne({
      tokenHash: hashValue(rawToken),
      expiresAt: { $gt: new Date() },
    }).select('+tokenHash +csrfToken');
    if (!session) return optional ? next() : res.status(401).json({ message: 'Authentication required' });

    const user = await User.findById(session.user)
      .select('-password -mfa.secretCiphertext -mfa.pendingSecretCiphertext -mfa.recoveryCodeHashes');
    if (!user || !user.active || !user.emailVerifiedAt) {
      await AuthSession.deleteOne({ _id: session._id });
      return optional ? next() : res.status(401).json({ message: 'Authentication required' });
    }

    if (!SAFE_METHODS.has(req.method)) {
      const csrfToken = req.get('x-csrf-token');
      if (!csrfToken || !safeEqual(session.csrfToken, csrfToken)) {
        return res.status(403).json({ message: 'Invalid CSRF token' });
      }
    }

    if (Date.now() - new Date(session.lastSeenAt).getTime() >= 5 * 60 * 1000) {
      session.lastSeenAt = new Date();
      await session.save();
    }
    req.user = user;
    req.authSession = session;
    return next();
  } catch (error) {
    return next(error);
  }
};

export const protect = authenticate(false);
export const optionalProtect = authenticate(true);

export const authorize = (...roles) => (req, res, next) => {
  if (!req.user) return res.status(401).json({ message: 'Authentication required' });
  if (!roles.includes(req.user.role)) return res.status(403).json({ message: 'Access denied for this role' });
  return next();
};
