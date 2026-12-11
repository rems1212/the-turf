import express from 'express';
import { rateLimit } from 'express-rate-limit';
import {
  completeMfaLogin,
  beginMfaEnrollment,
  finishMfaEnrollment,
  getGoogleProfile,
  getMe,
  getMyPrivateProfile,
  updateMyProfile,
  loginUser,
  loginWithGoogle,
  logout,
  registerTurfOwner,
  registerUser,
  resendMfaLogin,
  requestPasswordReset,
  resendVerification,
  resetPassword,
  verifyEmail,
} from '../controllers/authController.js';
import { protect } from '../middleware/authMiddleware.js';

export const createAuthRouter = () => {
  const router = express.Router();
  const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { message: 'Too many authentication attempts. Please try again later.' },
  });
  const registrationLimiter = rateLimit({
    windowMs: 60 * 60 * 1000,
    limit: 5,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { message: 'Too many registration attempts. Please try again later.' },
  });
  const mfaEnrollmentLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler(req, res) {
      const resetTime = req.rateLimit?.resetTime?.getTime();
      const retryAfterSeconds = Math.max(1, Math.ceil(
        ((resetTime && Number.isFinite(resetTime)) ? resetTime : Date.now() + 15 * 60 * 1000) - Date.now()
      ) / 1000);
      res.setHeader('Retry-After', String(retryAfterSeconds));
      return res.status(429).json({
        message: 'Too many MFA enrollment attempts. Please wait before trying again.',
        code: 'MFA_ENROLLMENT_RATE_LIMITED',
        retryAfterSeconds,
        requestId: req.requestId,
      });
    },
  });

  router.post('/register', registrationLimiter, registerUser);
  router.post('/register/turf-owner', registrationLimiter, registerTurfOwner);
  router.post('/google/profile', authLimiter, getGoogleProfile);
  router.post('/google/login', authLimiter, loginWithGoogle);
  router.post('/login', authLimiter, loginUser);
  router.post('/verify-email', authLimiter, verifyEmail);
  router.post('/resend-verification', authLimiter, resendVerification);
  router.post('/mfa/verify', authLimiter, completeMfaLogin);
  router.post('/mfa/resend', authLimiter, resendMfaLogin);
  router.post('/password/forgot', authLimiter, requestPasswordReset);
  router.post('/password/reset', authLimiter, resetPassword);
  router.get('/me', protect, getMe);
  router.get('/me/private-profile', protect, getMyPrivateProfile);
  router.patch('/me', protect, updateMyProfile);
  router.post('/logout', protect, logout);
  router.post('/mfa/enrollment/setup', mfaEnrollmentLimiter, beginMfaEnrollment);
  router.post('/mfa/enrollment/complete', mfaEnrollmentLimiter, finishMfaEnrollment);

  return router;
};

export default createAuthRouter();
