import bcrypt from 'bcryptjs';
import { randomBytes } from 'node:crypto';
import mongoose from 'mongoose';
import User from '../models/User.js';
import Turf from '../models/Turf.js';
import AuthChallenge from '../models/AuthChallenge.js';
import AuthSession from '../models/AuthSession.js';
import { assertEmailConfigured, sendAuthEmail } from '../utils/email.js';
import { verifyGoogleCredential } from '../utils/googleAuth.js';
import { isValidPassword } from '../utils/passwordPolicy.js';
import { createWelcomeEmail } from '../utils/welcomeEmail.js';
import {
  createEmailCode,
  createOpaqueToken,
  createTotpSecret,
  decryptMfaSecret,
  encryptMfaSecret,
  hashChallengeCode,
  hashValue,
  safeEqual,
  verifyTotp,
} from '../utils/authSecurity.js';

const SESSION_COOKIE = 'turf_session';
const ENROLLMENT_COOKIE = 'turf_mfa_enrollment';
const SESSION_MS = 12 * 60 * 60 * 1000;
const CHALLENGE_MS = 10 * 60 * 1000;
const RESEND_MS = 60 * 1000;
const MAX_ATTEMPTS = 5;
const allowedRoles = new Set(['player', 'turf-owner', 'scorer', 'coach']);
const validateBankDetails = (value) => {
  const bankFields = ['bankName', 'accountHolderName', 'accountNumber', 'ifscCode', 'mobileNumber'];
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).some((field) => !bankFields.includes(field))
    || bankFields.some((field) => typeof value[field] !== 'string' || value[field].length > 100)) {
    throw httpError(400, 'Bank details are invalid');
  }
  const bankDetails = {
    bankName: value.bankName.trim(),
    accountHolderName: value.accountHolderName.trim(),
    accountNumber: value.accountNumber.trim(),
    ifscCode: value.ifscCode.trim().toUpperCase(),
    mobileNumber: value.mobileNumber.trim(),
  };
  if (!bankDetails.bankName
    || !/^[\p{L}][\p{L}\s.'-]*$/u.test(bankDetails.accountHolderName)
    || !/^\d{9,18}$/.test(bankDetails.accountNumber)
    || !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(bankDetails.ifscCode)
    || !/^[6-9]\d{9}$/.test(bankDetails.mobileNumber)) {
    throw httpError(400, 'Bank details are invalid');
  }
  return bankDetails;
};

const profileFieldsByRole = {
  player: [
    'firstName', 'surname', 'dob', 'age', 'house', 'street', 'landmark', 'city', 'state',
    'pincode', 'sports', 'sportIds', 'sportId', 'position', 'visibility', 'selectedTurfIds',
    'selectedTurfId', 'gameTurfSelections', 'profileImage',
  ],
  'turf-owner': ['alternateMobile', 'profilePhoto', 'ownerAddress', 'bankDetails'],
  scorer: ['address', 'experience', 'sport', 'sports', 'profilePhoto', 'bankDetails'],
  coach: ['address', 'experience', 'sport', 'sports', 'profilePhoto', 'bankDetails'],
};

const publicUser = (user, { includePrivateProfile = false } = {}) => {
  const profile = { ...(user.profile || {}) };
  if (!includePrivateProfile) delete profile.bankDetails;
  return {
    id: user._id,
    fullName: user.fullName,
    email: user.email,
    role: user.role,
    phone: user.phone,
    active: user.active,
    profile,
    emailVerified: Boolean(user.emailVerifiedAt),
    mfaEnabled: Boolean(user.mfa?.enabled),
  };
};

export const validateProfileUpdates = async (profile, role) => {
  if (!profile || typeof profile !== 'object' || Array.isArray(profile)) {
    throw httpError(400, 'Profile updates must be an object');
  }
  const allowed = new Set(profileFieldsByRole[role] || []);
  const referencedTurfIds = new Set();
  for (const [key, value] of Object.entries(profile)) {
    if (!allowed.has(key)) throw httpError(400, `Profile field "${key}" cannot be updated`);
    if (key === 'profilePhoto') {
      if (!['coach', 'scorer'].includes(role) || typeof value !== 'string'
        || (value !== '' && (!/^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(value)
          || value.length > 400_000))) {
        throw httpError(400, 'Staff profile photo is invalid or too large');
      }
      continue;
    }
    if (key === 'bankDetails') {
      if (!['coach', 'scorer', 'turf-owner'].includes(role)) {
        throw httpError(400, 'Bank details are invalid');
      }
      profile.bankDetails = validateBankDetails(value);
      continue;
    }
    if (key === 'gameTurfSelections') {
      if (!Array.isArray(value) || value.length > 20 || value.some((item) => (
        !item || typeof item !== 'object' || Array.isArray(item)
        || typeof item.turfId !== 'string'
        || typeof item.sportId !== 'string'
        || typeof item.sportName !== 'string'
        || !mongoose.isValidObjectId(item.turfId)
      ))) {
        throw httpError(400, 'Turf and sport selections are invalid');
      }
      value.forEach((item) => referencedTurfIds.add(item.turfId));
      continue;
    }
    if (key === 'selectedTurfId' && value) {
      if (typeof value !== 'string' || !mongoose.isValidObjectId(value)) {
        throw httpError(400, 'Selected turf is invalid');
      }
      referencedTurfIds.add(value);
    }
    if (key === 'selectedTurfIds') {
      if (!Array.isArray(value) || value.length > 20
        || value.some((id) => typeof id !== 'string' || !mongoose.isValidObjectId(id))) {
        throw httpError(400, 'Selected turfs are invalid');
      }
      value.forEach((id) => referencedTurfIds.add(id));
    }
    if (Array.isArray(value)) {
      if (value.length > 20 || value.some((item) => typeof item !== 'string' || item.length > 100)) {
        throw httpError(400, `Profile field "${key}" is invalid`);
      }
    } else if (typeof value === 'string') {
      if (value.length > 500) throw httpError(400, `Profile field "${key}" is too long`);
    } else if (typeof value !== 'number' && typeof value !== 'boolean' && value !== null) {
      throw httpError(400, `Profile field "${key}" is invalid`);
    }
    if (key === 'visibility' && !['public', 'private'].includes(value)) {
      throw httpError(400, 'Profile visibility must be public or private');
    }
    if (key === 'age' && (!Number.isInteger(value) || value < 0 || value > 120)) {
      throw httpError(400, 'Profile age is invalid');
    }
    if (key === 'experience' && (!Number.isInteger(value) || value < 0 || value > 80)) {
      throw httpError(400, 'Experience must be a whole number from 0 to 80');
    }
    if (key === 'dob' && value && (typeof value !== 'string' || Number.isNaN(new Date(value).getTime()))) {
      throw httpError(400, 'Date of birth is invalid');
    }
  }
  if (referencedTurfIds.size) {
    const activeTurfs = await Turf.find({
      _id: { $in: [...referencedTurfIds] },
      status: 'active',
    }).select('_id');
    if (activeTurfs.length !== referencedTurfIds.size) {
      throw httpError(400, 'One or more selected turfs are unavailable');
    }
  }
};

const pickProfile = (source, role) => Object.fromEntries(
  (profileFieldsByRole[role] || [])
    .filter((key) => source[key] !== undefined)
    .map((key) => [key, source[key]])
);

const httpError = (status, message) => Object.assign(new Error(message), {
  status,
  ...(status === 503 ? { publicMessage: message } : {}),
});

const logAuthStage = (requestId, stage, startedAt, details = {}) => {
  console.info('Authentication request stage:', {
    requestId,
    stage,
    elapsedMs: Date.now() - startedAt,
    ...details,
  });
};

const validateRegistration = ({ fullName, email, password, role }) => {
  const normalizedEmail = String(email || '').trim().toLowerCase();
  if (typeof fullName !== 'string' || !fullName.trim()
    || !normalizedEmail || typeof password !== 'string' || !password) {
    throw httpError(400, 'Full name, email and password are required');
  }
  if (!/^\S+@\S+\.\S+$/.test(normalizedEmail) || normalizedEmail.length > 254) {
    throw httpError(400, 'A valid email address is required');
  }
  if (!allowedRoles.has(role)) throw httpError(400, 'Unsupported account type');
  if (!isValidPassword(password)) {
    throw httpError(400, 'Password must be 4 to 12 characters and include at least one letter or number');
  }
  return normalizedEmail;
};

const validateTurfOwnerRegistration = (input) => {
  const requiredTextFields = [
    ['Owner name', input.ownerName, 120],
    ['Owner email', input.ownerEmail, 254],
    ['Owner house or shop number', input.ownerHouse, 120],
    ['Owner street or area', input.ownerStreet, 200],
    ['Owner city', input.ownerCity, 120],
    ['Owner state', input.ownerState, 120],
    ['Owner pincode', input.ownerPincode, 6],
    ['Turf name', input.turfName, 120],
    ['Turf description', input.turfDescription, 3000],
    ['Turf house or plot number', input.turfHouse, 120],
    ['Turf street or locality', input.turfStreet, 200],
    ['Turf city', input.turfCity, 120],
    ['Turf state', input.turfState, 120],
    ['Turf pincode', input.turfPincode, 6],
  ];
  for (const [label, value, maxLength] of requiredTextFields) {
    if (typeof value !== 'string' || !value.trim() || value.trim().length > maxLength) {
      throw httpError(400, `${label} is required and must be no longer than ${maxLength} characters`);
    }
  }

  const validEmail = (value) => typeof value === 'string'
    && value.trim().length <= 254
    && /^\S+@\S+\.\S+$/.test(value.trim());
  const validMobile = (value) => typeof value === 'string'
    && /^\d{10}$/.test(value.replace(/\s/g, ''));
  if (!validEmail(input.ownerEmail) || (input.turfEmail && !validEmail(input.turfEmail))) {
    throw httpError(400, 'A valid owner and turf email address are required');
  }
  if (!validMobile(input.ownerMobile)
    || (input.alternateMobile && !validMobile(input.alternateMobile))
    || (input.contactNumber && !validMobile(input.contactNumber))) {
    throw httpError(400, 'Enter valid 10-digit mobile numbers');
  }
  if (typeof input.pricePerHour !== 'number' || !Number.isFinite(input.pricePerHour)
    || input.pricePerHour < 0 || input.pricePerHour > 1_000_000) {
    throw httpError(400, 'Enter a valid hourly turf price');
  }
  if (!validMobile(input.whatsappNumber)) {
    throw httpError(400, 'Enter a valid 10-digit WhatsApp number');
  }
  for (const [label, value] of [
    ['Payment QR code', input.paymentQrCode],
    ['WhatsApp QR code', input.whatsappQrCode],
  ]) {
    if (value !== undefined && value !== ''
      && (typeof value !== 'string' || !value.startsWith('data:image/') || value.length > 1_500_000)) {
      throw httpError(400, `${label} is invalid or too large`);
    }
  }
  if (!/^\d{6}$/.test(input.ownerPincode) || !/^\d{6}$/.test(input.turfPincode)) {
    throw httpError(400, 'Enter valid 6-digit owner and turf pincodes');
  }
  if (typeof input.profilePhoto !== 'string' || !input.profilePhoto.startsWith('data:image/')
    || input.profilePhoto.length > 4_000_000) {
    throw httpError(400, 'Owner profile photo is invalid or too large');
  }
  if (!Array.isArray(input.sports) || input.sports.length === 0 || input.sports.length > 20
    || input.sports.some((sport) => typeof sport !== 'string' || !sport.trim() || sport.length > 60)) {
    throw httpError(400, 'Select at least one valid sport');
  }
  if (input.facilities !== undefined && (!Array.isArray(input.facilities) || input.facilities.length > 50
    || input.facilities.some((facility) => typeof facility !== 'string' || facility.length > 100))) {
    throw httpError(400, 'Turf facilities are invalid');
  }
  if (![input.turfType, input.turfLength, input.turfWidth].some((value) => String(value || '').trim())) {
    throw httpError(400, 'Turf type or dimensions are required');
  }

  const openingHours = input.openingHours;
  const openDays = openingHours && typeof openingHours === 'object' && !Array.isArray(openingHours)
    ? Object.values(openingHours)
    : [];
  if (!openDays.some((day) => day?.open === true)
    || openDays.some((day) => day?.open === true
      && (!/^([01]\d|2[0-3]):[0-5]\d$/.test(day.from || '')
        || !/^([01]\d|2[0-3]):[0-5]\d$/.test(day.to || '')
        || day.to <= day.from))) {
    throw httpError(400, 'Provide valid opening hours for at least one day');
  }
  if (!Array.isArray(input.turfImages) || input.turfImages.length === 0
    || input.turfImages.length > 20
    || input.turfImages.some((image) => typeof image !== 'string'
      || !image.startsWith('data:image/')
      || image.length > 4_000_000)
    || typeof input.primaryImage !== 'string'
    || !input.turfImages.includes(input.primaryImage)) {
    throw httpError(400, 'Upload at least one valid turf image and select a primary image');
  }

  for (const [label, value, maxLength] of [
    ['Turf type', input.turfType, 120],
    ['Turf length', input.turfLength, 50],
    ['Turf width', input.turfWidth, 50],
    ['Size unit', input.turfSizeUnit, 20],
    ['Playing area', input.playingAreas, 300],
    ['Turf area', input.turfArea, 120],
    ['Location', input.locationLabel, 200],
    ['Booking instructions', input.bookingInstructions, 1000],
    ['Turf rules', input.rules, 2000],
  ]) {
    if (value !== undefined && (typeof value !== 'string' || value.length > maxLength)) {
      throw httpError(400, `${label} is invalid or too long`);
    }
  }
};

const createRegisteredUser = async ({ fullName, email, password, phone, role, profile, session }) => {
  const normalizedEmail = validateRegistration({ fullName, email, password, role });
  const userData = {
    fullName: String(fullName).trim(),
    email: normalizedEmail,
    password: await bcrypt.hash(password, 12),
    phone: phone ? String(phone).trim() : undefined,
    role,
    profile: profile || {},
  };
  const user = session
    ? (await User.create([userData], { session }))[0]
    : await User.create(userData);
  return user;
};

const createChallenge = async (user, purpose, requestId) => {
  const now = new Date();
  const startedAt = Date.now();
  const previous = await AuthChallenge.findOne({ user: user._id, purpose, consumedAt: null })
    .sort({ createdAt: -1 });
  let reservedEmailVerification = false;
  if (purpose === 'email-verification') {
    const reservedUser = await User.findOneAndUpdate(
      {
        _id: user._id,
        active: true,
        emailVerifiedAt: null,
        $or: [
          { emailVerificationLastSentAt: null },
          { emailVerificationLastSentAt: { $lte: new Date(now.getTime() - RESEND_MS) } },
        ],
      },
      { $set: { emailVerificationLastSentAt: now } },
      { new: true }
    );
    if (!reservedUser) throw httpError(429, 'Please wait before requesting another code');
    reservedEmailVerification = true;
  } else if (previous && now - previous.createdAt < RESEND_MS) {
    throw Object.assign(httpError(429, 'Please wait before requesting another code'), {
      retryAfterSeconds: Math.max(1, Math.ceil((RESEND_MS - (now - previous.createdAt)) / 1000)),
    });
  }

  const code = createEmailCode();
  const releaseEmailVerificationReservation = async () => {
    if (!reservedEmailVerification) return;
    try {
      await User.updateOne(
        { _id: user._id, emailVerificationLastSentAt: now },
        { $unset: { emailVerificationLastSentAt: 1 } }
      );
    } catch (releaseError) {
      console.error('Could not release email verification delivery reservation:', {
        name: releaseError?.name || 'Error',
      });
    }
  };
  const isReset = purpose === 'password-reset';
  const isLoginMfa = purpose === 'email-mfa-login';
  let challenge;
  try {
    challenge = await AuthChallenge.create({
      user: user._id,
      purpose,
      codeHash: hashChallengeCode(code),
      expiresAt: new Date(now.getTime() + CHALLENGE_MS),
      lastSentAt: now,
    });
    logAuthStage(requestId, 'verification_challenge_created', startedAt);
  } catch (error) {
    await releaseEmailVerificationReservation();
    throw error;
  }

  try {
    logAuthStage(requestId, 'email_delivery_started', startedAt);
    await sendAuthEmail({
      to: user.email,
      subject: isReset
        ? 'Your password reset code'
        : isLoginMfa ? 'Your Turf sign-in code' : 'Verify your Turf account',
      text: `Your ${isReset ? 'password reset' : isLoginMfa ? 'sign-in verification' : 'email verification'} code is ${code}. It expires in 10 minutes. If you did not request this, ignore this email.`,
    });
    logAuthStage(requestId, 'email_delivery_accepted', startedAt);
  } catch (error) {
    if (challenge) {
      try {
        await AuthChallenge.deleteOne({ _id: challenge._id });
      } catch (cleanupError) {
        console.error('Could not remove undelivered authentication email challenge:', {
          name: cleanupError?.name || 'Error',
        });
      }
    }
    await releaseEmailVerificationReservation();
    console.error('Authentication email delivery failed:', {
      requestId,
      elapsedMs: Date.now() - startedAt,
      code: error?.emailFailureCode || 'SMTP_PROVIDER',
      providerCode: error?.providerCode,
      providerCommand: error?.providerCommand,
      providerMessage: error?.providerMessage,
      responseCode: error?.responseCode,
    });
    throw Object.assign(
      httpError(503, error?.publicMessage || 'Email delivery is temporarily unavailable. Please try again later.'),
      { emailFailureCode: error?.emailFailureCode || 'SMTP_PROVIDER' }
    );
  }
  await AuthChallenge.updateMany(
    { user: user._id, purpose, _id: { $ne: challenge._id }, consumedAt: null },
    { $set: { consumedAt: now } }
  );
  return challenge;
};

const resendVerificationForPendingAccount = async (user, role, requestId) => {
  if (!user || user.role !== role || !user.active || user.emailVerifiedAt) return;
  try {
    await createChallenge(user, 'email-verification', requestId);
  } catch (error) {
    if (error.status !== 429) throw error;
  }
};

const setSessionCookie = (res, rawToken) => {
  const sameSite = process.env.COOKIE_SAME_SITE || (process.env.NODE_ENV === 'production' ? 'none' : 'lax');
  if (!['lax', 'strict', 'none'].includes(sameSite.toLowerCase())) {
    throw new Error('COOKIE_SAME_SITE must be lax, strict, or none.');
  }
  res.cookie(SESSION_COOKIE, rawToken, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production' || sameSite.toLowerCase() === 'none',
    sameSite: sameSite.toLowerCase(),
    path: '/api',
    maxAge: SESSION_MS,
  });
};

const setEnrollmentCookie = (res, token) => {
  const sameSite = (process.env.COOKIE_SAME_SITE || (process.env.NODE_ENV === 'production' ? 'none' : 'lax')).toLowerCase();
  res.cookie(ENROLLMENT_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production' || sameSite === 'none',
    sameSite,
    path: '/api/auth/mfa/enrollment',
    maxAge: 5 * 60 * 1000,
  });
};

const clearSessionCookie = (res) => {
  const sameSite = (process.env.COOKIE_SAME_SITE || (process.env.NODE_ENV === 'production' ? 'none' : 'lax')).toLowerCase();
  res.clearCookie(SESSION_COOKIE, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production' || sameSite === 'none',
    sameSite,
    path: '/api',
  });
};

const createSession = async (user, res, mfaVerified) => {
  const token = createOpaqueToken();
  const csrfToken = createOpaqueToken();
  const expiresAt = new Date(Date.now() + SESSION_MS);
  await AuthSession.create({
    user: user._id,
    tokenHash: hashValue(token),
    csrfToken,
    expiresAt,
    lastSeenAt: new Date(),
    mfaVerified,
  });
  setSessionCookie(res, token);
  return { user: publicUser(user), csrfToken, expiresAt };
};

const getCookieValue = (req, name) => {
  const entry = (req.headers.cookie || '').split(';').map((part) => part.trim())
    .find((part) => part.startsWith(`${name}=`));
  if (!entry) return null;
  try {
    return decodeURIComponent(entry.slice(name.length + 1));
  } catch {
    return null;
  }
};

const consumeChallenge = async (challenge, suppliedCode) => {
  if (!challenge || challenge.expiresAt <= new Date() || challenge.attempts >= MAX_ATTEMPTS) {
    throw httpError(400, 'Code is invalid or expired');
  }
  if (!safeEqual(challenge.codeHash, hashChallengeCode(suppliedCode))) {
    const failedAttempt = await AuthChallenge.findOneAndUpdate(
      { _id: challenge._id, consumedAt: null, attempts: { $lt: MAX_ATTEMPTS } },
      { $inc: { attempts: 1 } },
      { new: true }
    ).select('attempts');
    if (failedAttempt?.attempts >= MAX_ATTEMPTS) {
      await AuthChallenge.updateOne(
        { _id: challenge._id, attempts: { $gte: MAX_ATTEMPTS }, consumedAt: null },
        { $set: { consumedAt: new Date() } }
      );
    }
    throw httpError(400, 'Code is invalid or expired');
  }
  const consumed = await AuthChallenge.findOneAndUpdate(
    {
      _id: challenge._id,
      consumedAt: null,
      expiresAt: { $gt: new Date() },
      attempts: { $lt: MAX_ATTEMPTS },
    },
    { $set: { consumedAt: new Date() } },
    { new: true }
  );
  if (!consumed) throw httpError(400, 'Code is invalid or expired');
};

export const registerUser = async (req, res, next) => {
  const startedAt = Date.now();
  try {
    const role = req.body.role || 'player';
    if (role === 'turf-owner') {
      throw httpError(400, 'Use the turf-owner registration endpoint to create an owner and turf together');
    }
    const fullName = req.body.fullName || [req.body.firstName, req.body.surname].filter(Boolean).join(' ');
    const email = String(req.body.email || '').trim().toLowerCase();
    validateRegistration({ fullName, email, password: req.body.password, role });
    if (['coach', 'scorer'].includes(role) && req.body.profilePhoto !== undefined
      && (typeof req.body.profilePhoto !== 'string'
        || !/^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(req.body.profilePhoto)
        || req.body.profilePhoto.length > 400_000)) {
      throw httpError(400, 'Staff profile photo is invalid or too large');
    }
    logAuthStage(req.requestId, 'registration_validated', startedAt);
    assertEmailConfigured();
    logAuthStage(req.requestId, 'smtp_configuration_validated', startedAt);
    const existingUser = await User.findOne({ email });
    logAuthStage(req.requestId, 'account_lookup_completed', startedAt, {
      result: existingUser ? 'existing' : 'new',
    });
    if (existingUser) {
      await resendVerificationForPendingAccount(existingUser, role, req.requestId);
      return res.status(202).json({ message: 'If this address is eligible, a verification code will be sent.' });
    }
    const user = await createRegisteredUser({
      fullName,
      email,
      password: req.body.password,
      phone: req.body.phone || req.body.mobile,
      role,
      profile: pickProfile(req.body, role),
    });
    logAuthStage(req.requestId, 'pending_account_created', startedAt);
    await createChallenge(user, 'email-verification', req.requestId);
    return res.status(202).json({ message: 'If this address is eligible, a verification code will be sent.' });
  } catch (error) {
    if (error.code === 11000) {
      logAuthStage(req.requestId, 'duplicate_account_race', startedAt);
      return res.status(202).json({ message: 'If this address is eligible, a verification code will be sent.' });
    }
    return next(error);
  }
};

export const registerTurfOwner = async (req, res, next) => {
  const startedAt = Date.now();
  let session;
  let createdUser;
  let turf;
  try {
    const {
      ownerName, ownerMobile, ownerEmail, password, alternateMobile, profilePhoto,
      ownerHouse, ownerStreet, ownerCity, ownerState, ownerPincode,
      turfName, turfDescription, turfType, turfLength, turfWidth, turfSizeUnit,
      playingAreas, sports, facilities, openingHours, turfHouse, turfStreet,
      turfArea, turfCity, turfState, turfPincode, locationLabel, turfImages,
      primaryImage, contactNumber, turfEmail, bookingInstructions, rules,
      pricePerHour, paymentQrCode, whatsappQrCode, whatsappNumber, bankDetails,
    } = req.body;
    validateTurfOwnerRegistration({
      ownerName, ownerMobile, ownerEmail, password, alternateMobile, profilePhoto,
      ownerHouse, ownerStreet, ownerCity, ownerState, ownerPincode,
      turfName, turfDescription, turfType, turfLength, turfWidth, playingAreas,
      sports, facilities, openingHours, turfHouse, turfStreet, turfArea, turfCity,
      turfState, turfPincode, locationLabel, turfImages, primaryImage, contactNumber,
      turfEmail, bookingInstructions, rules,
      pricePerHour, paymentQrCode, whatsappQrCode, whatsappNumber, bankDetails,
    });
    const normalizedBankDetails = validateBankDetails(bankDetails);
    const email = String(turfEmail || ownerEmail || '').trim().toLowerCase();
    validateRegistration({ fullName: ownerName, email, password, role: 'turf-owner' });
    logAuthStage(req.requestId, 'registration_validated', startedAt);
    assertEmailConfigured();
    logAuthStage(req.requestId, 'smtp_configuration_validated', startedAt);
    const existingUser = await User.findOne({ email });
    logAuthStage(req.requestId, 'account_lookup_completed', startedAt, {
      result: existingUser ? 'existing' : 'new',
    });
    if (existingUser) {
      await resendVerificationForPendingAccount(existingUser, 'turf-owner', req.requestId);
      return res.status(202).json({ message: 'If this address is eligible, a verification code will be sent.' });
    }
    session = await User.startSession();
    const ownerAddress = [ownerHouse, ownerStreet, ownerCity, ownerState, ownerPincode]
      .filter(Boolean).join(', ');
    await session.withTransaction(async () => {
      createdUser = await createRegisteredUser({
        fullName: ownerName,
        email,
        password,
        phone: ownerMobile,
        role: 'turf-owner',
        profile: pickProfile({ alternateMobile, profilePhoto, ownerAddress, bankDetails: normalizedBankDetails }, 'turf-owner'),
        session,
      });
      [turf] = await Turf.create([{
        name: String(turfName).trim(),
        city: String(turfCity).trim(),
        sport: String(sports[0]).trim(),
        sports: sports.map((sport) => String(sport).trim()).filter(Boolean),
        area: String(turfArea || '').trim(),
        address: [turfHouse, turfStreet, turfArea, turfCity, turfState, turfPincode].filter(Boolean).join(', '),
        description: turfDescription,
        turfType,
        dimensions: { length: turfLength, width: turfWidth, unit: turfSizeUnit, playingAreas },
        openingHours,
        locationLabel,
        turfAddress: { house: turfHouse, street: turfStreet, area: turfArea, city: turfCity, state: turfState, pincode: turfPincode },
        contactNumber: contactNumber || ownerMobile,
        pricePerHour,
        paymentQrCode: paymentQrCode || '',
        whatsappQrCode: whatsappQrCode || '',
        whatsappNumber: String(whatsappNumber).replace(/\s/g, ''),
        turfEmail: turfEmail || ownerEmail,
        bookingInstructions,
        rules,
        images: Array.isArray(turfImages) ? turfImages : [],
        primaryImage,
        features: Array.isArray(facilities) ? facilities : [],
        owner: createdUser._id,
        status: 'inactive',
      }], { session });
    });
    logAuthStage(req.requestId, 'pending_account_and_turf_created', startedAt);
    await createChallenge(createdUser, 'email-verification', req.requestId);
    return res.status(202).json({ message: 'If this address is eligible, a verification code will be sent.' });
  } catch (error) {
    if (error.code === 11000) {
      logAuthStage(req.requestId, 'duplicate_account_race', startedAt);
      return res.status(202).json({ message: 'If this address is eligible, a verification code will be sent.' });
    }
    return next(error);
  } finally {
    if (session) await session.endSession();
  }
};

export const getGoogleProfile = async (req, res, next) => {
  try {
    const profile = await verifyGoogleCredential(req.body.idToken);
    return res.json(profile);
  } catch (error) {
    return next(error);
  }
};

export const verifyEmail = async (req, res, next) => {
  const startedAt = Date.now();
  try {
    let userId;
    if (req.body.email) {
      const email = String(req.body.email).trim().toLowerCase();
      userId = (await User.findOne({ email }))?._id;
    }
    const challenge = await AuthChallenge.findOne({
      ...(req.body.challengeId && mongoose.isValidObjectId(req.body.challengeId)
        ? { _id: req.body.challengeId }
        : userId ? { user: userId } : { _id: null }),
      purpose: 'email-verification',
      consumedAt: null,
      expiresAt: { $gt: new Date() },
    }).select('+codeHash').sort({ createdAt: -1 });
    await consumeChallenge(challenge, req.body.code);
    const user = await User.findOneAndUpdate(
      { _id: challenge.user, active: true, emailVerifiedAt: null },
      { $set: { emailVerifiedAt: new Date() } },
      { new: true, runValidators: true }
    );
    if (!user) throw httpError(400, 'Code is invalid or expired');
    if (user.role === 'turf-owner') await Turf.updateMany({ owner: user._id }, { $set: { status: 'active' } });

    let welcomeEmailSent = false;
    const welcomeEmail = createWelcomeEmail(user);
    if (welcomeEmail) {
      try {
        logAuthStage(req.requestId, 'welcome_email_delivery_started', startedAt);
        await sendAuthEmail({ to: user.email, ...welcomeEmail });
        welcomeEmailSent = true;
        logAuthStage(req.requestId, 'welcome_email_delivery_accepted', startedAt);
      } catch (error) {
        console.error('Welcome email delivery failed:', {
          requestId: req.requestId,
          code: error?.emailFailureCode || 'SMTP_PROVIDER',
        });
      }
    }

    return res.json({
      message: welcomeEmailSent
        ? 'Email verified. You can now sign in.'
        : 'Email verified. You can now sign in, but we could not send your welcome email.',
      welcomeEmailSent,
    });
  } catch (error) {
    return next(error);
  }
};

export const resendVerification = async (req, res, next) => {
  try {
    assertEmailConfigured();
    const email = String(req.body.email || '').trim().toLowerCase();
    const user = await User.findOne({ email, emailVerifiedAt: null, active: true });
    if (user) {
      try {
        await createChallenge(user, 'email-verification', req.requestId);
      } catch (error) {
        if (error.status !== 429) throw error;
      }
    }
    return res.status(202).json({ message: 'If verification is pending, a code will be sent.' });
  } catch (error) {
    return next(error);
  }
};

export const loginUser = async (req, res, next) => {
  const startedAt = Date.now();
  const requestId = req.requestId;
  try {
    const email = String(req.body.email || '').trim().toLowerCase();
    const { password, role } = req.body;
    if (!email || typeof password !== 'string' || password.length > 128) {
      throw httpError(400, 'Email and password are required');
    }
    logAuthStage(requestId, 'login_validated', startedAt);
    const user = await User.findOne({ email })
      .select('fullName email password phone role profile active emailVerifiedAt');
    if (!user) {
      logAuthStage(requestId, 'login_rejected', startedAt, { reason: 'account_not_found' });
      return res.status(401).json({ message: 'Invalid email or password' });
    }
    if (!user.active) {
      logAuthStage(requestId, 'login_rejected', startedAt, { reason: 'account_disabled' });
      return res.status(401).json({ message: 'Invalid email or password' });
    }
    if (!(await bcrypt.compare(password, user.password))) {
      logAuthStage(requestId, 'login_rejected', startedAt, { reason: 'password_mismatch' });
      return res.status(401).json({ message: 'Invalid email or password' });
    }
    logAuthStage(requestId, 'login_credentials_accepted', startedAt);
    if (!user.emailVerifiedAt) {
      logAuthStage(requestId, 'login_rejected', startedAt, { reason: 'email_unverified' });
      return res.status(403).json({ message: 'Verify your email before signing in.' });
    }
    if (role !== undefined && role !== user.role) {
      logAuthStage(requestId, 'login_rejected', startedAt, { reason: 'account_type_mismatch' });
      return res.status(401).json({
        message: 'Select the account type used when this account was created and try again.',
        code: 'ACCOUNT_TYPE_MISMATCH',
      });
    }
    logAuthStage(requestId, 'login_authorized', startedAt, { role: user.role });
    const previousToken = getCookieValue(req, SESSION_COOKIE);
    if (previousToken) {
      await AuthSession.deleteOne({ tokenHash: hashValue(previousToken) });
      clearSessionCookie(res);
    }
    const session = await createSession(user, res, false);
    logAuthStage(requestId, 'login_session_created', startedAt, { role: user.role });
    return res.json(session);
  } catch (error) {
    logAuthStage(requestId, 'login_failed', startedAt, { reason: 'internal_error' });
    return next(error);
  }
};

export const loginWithGoogle = async (req, res, next) => {
  try {
    const { email } = await verifyGoogleCredential(req.body.idToken);
    const { role } = req.body;
    if (!allowedRoles.has(role)) throw httpError(400, 'Select a supported account type');

    const user = await User.findOne({ email })
      .select('fullName email phone role profile active emailVerifiedAt mfa.enabled');
    if (!user || !user.active) throw httpError(401, 'No active account matches this Google account');
    if (user.role !== role) throw Object.assign(
      httpError(401, 'Choose the account type used when this account was created'),
      { code: 'ACCOUNT_TYPE_MISMATCH' }
    );
    if (user.mfa?.enabled) {
      throw httpError(403, 'Google sign-in is unavailable for this MFA-protected account. Sign in with your password.');
    }

    if (!user.emailVerifiedAt) {
      user.emailVerifiedAt = new Date();
      await user.save();
      if (user.role === 'turf-owner') await Turf.updateMany({ owner: user._id }, { $set: { status: 'active' } });
    }

    const previousToken = getCookieValue(req, SESSION_COOKIE);
    if (previousToken) {
      await AuthSession.deleteOne({ tokenHash: hashValue(previousToken) });
      clearSessionCookie(res);
    }
    return res.json(await createSession(user, res, false));
  } catch (error) {
    return next(error);
  }
};

export const completeMfaLogin = async (req, res, next) => {
  try {
    const challenge = await AuthChallenge.findOne({
      _id: req.body.challengeId,
      purpose: 'email-mfa-login',
      consumedAt: null,
      expiresAt: { $gt: new Date() },
      attempts: { $lt: MAX_ATTEMPTS },
    }).select('+codeHash');
    if (!challenge) throw Object.assign(
      httpError(410, 'Sign-in code expired. Return to sign in and request a new code.'),
      { publicMessage: 'Sign-in code expired. Return to sign in and request a new code.' }
    );
    await consumeChallenge(challenge, req.body.code);
    const user = await User.findById(challenge.user);
    if (!user || !user.active || !user.emailVerifiedAt) throw httpError(400, 'Code is invalid or expired');
    return res.json(await createSession(user, res, true));
  } catch (error) {
    return next(error);
  }
};

export const resendMfaLogin = async (req, res, next) => {
  try {
    const challenge = await AuthChallenge.findOne({
      _id: req.body.challengeId,
      purpose: 'email-mfa-login',
      consumedAt: null,
      expiresAt: { $gt: new Date() },
      attempts: { $lt: MAX_ATTEMPTS },
    });
    if (!challenge) throw httpError(410, 'Sign-in code expired. Return to sign in and request a new code.');
    const user = await User.findById(challenge.user);
    if (!user || !user.active || !user.emailVerifiedAt) {
      throw httpError(410, 'Sign-in code expired. Return to sign in and request a new code.');
    }
    const renewed = await createChallenge(user, 'email-mfa-login', req.requestId);
    return res.json({ message: 'A new sign-in code was sent.', challengeId: renewed._id });
  } catch (error) {
    return next(error);
  }
};

export const requestPasswordReset = async (req, res, next) => {
  try {
    assertEmailConfigured();
    const email = String(req.body.email || '').trim().toLowerCase();
    const user = await User.findOne({ email, active: true });
    if (user) await createChallenge(user, 'password-reset', req.requestId);
    return res.status(202).json({ message: 'If an active account matches, a reset code will be sent.' });
  } catch (error) {
    return next(error);
  }
};

export const resetPassword = async (req, res, next) => {
  try {
    const { challengeId, email, code, password } = req.body;
    if (!isValidPassword(password)) {
      throw httpError(400, 'Password must be 4 to 12 characters and include at least one letter or number');
    }
    let challengeUserId;
    if (email) {
      challengeUserId = (await User.findOne({
        email: String(email).trim().toLowerCase(),
      }))?._id;
    }
    const challenge = await AuthChallenge.findOne({
      ...(challengeId && mongoose.isValidObjectId(challengeId)
        ? { _id: challengeId }
        : challengeUserId ? { user: challengeUserId } : { _id: null }),
      purpose: 'password-reset',
      consumedAt: null,
      expiresAt: { $gt: new Date() },
    }).select('+codeHash').sort({ createdAt: -1 });
    await consumeChallenge(challenge, code);
    const user = await User.findById(challenge.user);
    if (!user || !user.active) throw httpError(400, 'Code is invalid or expired');
    user.password = await bcrypt.hash(password, 12);
    await user.save();
    await AuthSession.deleteMany({ user: user._id });
    await AuthChallenge.updateMany({ user: user._id, consumedAt: null }, { $set: { consumedAt: new Date() } });
    return res.json({ message: 'Password updated. Please sign in.' });
  } catch (error) {
    return next(error);
  }
};

const getEnrollmentChallenge = async (req) => {
  const token = getCookieValue(req, ENROLLMENT_COOKIE);
  if (!token) throw httpError(401, 'MFA enrollment has expired. Sign in again.');
  const challenge = await AuthChallenge.findOne({
    purpose: 'mfa-enrollment',
    codeHash: hashValue(token),
    consumedAt: null,
    attempts: { $lt: MAX_ATTEMPTS },
    expiresAt: { $gt: new Date() },
  }).select('+codeHash +csrfToken +setupSecretCiphertext');
  if (!challenge) throw httpError(401, 'MFA enrollment has expired. Sign in again.');
  if (!req.get('x-csrf-token') || !safeEqual(challenge.csrfToken, req.get('x-csrf-token'))) {
    throw httpError(403, 'Invalid CSRF token');
  }
  return challenge;
};

export const beginMfaEnrollment = async (req, res, next) => {
  try {
    const challenge = await getEnrollmentChallenge(req);
    const user = await User.findById(challenge.user);
    if (!user || !user.active || !user.emailVerifiedAt || user.mfa?.enabled) {
      throw httpError(400, 'MFA enrollment is not available');
    }
    const secret = challenge.setupSecretCiphertext
      ? decryptMfaSecret(challenge.setupSecretCiphertext)
      : createTotpSecret();
    if (!challenge.setupSecretCiphertext) {
      challenge.setupSecretCiphertext = encryptMfaSecret(secret);
      await challenge.save();
    }
    const label = encodeURIComponent(`Turf:${user.email}`);
    const uri = `otpauth://totp/${label}?secret=${secret}&issuer=Turf&algorithm=SHA1&digits=6&period=30`;
    return res.json({ secret, otpauthUrl: uri });
  } catch (error) {
    return next(error);
  }
};

export const finishMfaEnrollment = async (req, res, next) => {
  try {
    const challenge = await getEnrollmentChallenge(req);
    if (!challenge.setupSecretCiphertext) throw httpError(400, 'Start MFA enrollment before confirming a code');
    const secret = decryptMfaSecret(challenge.setupSecretCiphertext);
    if (!verifyTotp(secret, req.body.code)) {
      const failedAttempt = await AuthChallenge.findOneAndUpdate(
        { _id: challenge._id, consumedAt: null, attempts: { $lt: MAX_ATTEMPTS } },
        { $inc: { attempts: 1 } },
        { new: true }
      ).select('attempts');
      if (failedAttempt?.attempts >= MAX_ATTEMPTS) {
        await AuthChallenge.updateOne(
          { _id: challenge._id, attempts: { $gte: MAX_ATTEMPTS }, consumedAt: null },
          { $set: { consumedAt: new Date() } }
        );
      }
      throw httpError(400, 'MFA code is invalid');
    }
    const consumed = await AuthChallenge.findOneAndUpdate(
      {
        _id: challenge._id,
        purpose: 'mfa-enrollment',
        codeHash: challenge.codeHash,
        consumedAt: null,
        expiresAt: { $gt: new Date() },
        attempts: { $lt: MAX_ATTEMPTS },
      },
      { $set: { consumedAt: new Date() } },
      { new: true }
    );
    if (!consumed) throw httpError(400, 'MFA enrollment has expired');
    const user = await User.findById(challenge.user)
      .select('+mfa.secretCiphertext +mfa.recoveryCodeHashes');
    if (!user || !user.active || !user.emailVerifiedAt || user.mfa?.enabled) {
      throw httpError(400, 'MFA enrollment is not available');
    }
    const recoveryCodes = Array.from({ length: 10 }, () => randomBytes(8).toString('hex'));
    user.mfa.enabled = true;
    user.mfa.secretCiphertext = challenge.setupSecretCiphertext;
    user.mfa.recoveryCodeHashes = recoveryCodes.map(hashValue);
    await user.save();
    const sessionInfo = await createSession(user, res, true);
    const sameSite = (process.env.COOKIE_SAME_SITE || (process.env.NODE_ENV === 'production' ? 'none' : 'lax')).toLowerCase();
    res.clearCookie(ENROLLMENT_COOKIE, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production' || sameSite === 'none',
      sameSite,
      path: '/api/auth/mfa/enrollment',
    });
    return res.json({ ...sessionInfo, message: 'MFA enabled', recoveryCodes });
  } catch (error) {
    return next(error);
  }
};

export const logout = async (req, res, next) => {
  try {
    const rawToken = getCookieValue(req, SESSION_COOKIE);
    if (rawToken) await AuthSession.deleteOne({ tokenHash: hashValue(rawToken) });
    clearSessionCookie(res);
    return res.status(204).end();
  } catch (error) {
    return next(error);
  }
};

export const getMe = async (req, res, next) => {
  try {
    const response = { user: publicUser(req.user), csrfToken: req.authSession.csrfToken };
    if (req.user.role === 'turf-owner') {
      const turf = await Turf.findOne({ owner: req.user._id })
        .select('name city sport locationLabel images turfEmail');
      if (turf) response.turf = {
        id: turf._id, name: turf.name, city: turf.city, sport: turf.sport,
        locationLabel: turf.locationLabel, images: turf.images, turfEmail: turf.turfEmail,
      };
    }
    return res.json(response);
  } catch (error) {
    return next(error);
  }
};

export const getMyPrivateProfile = async (req, res, next) => {
  try {
    const privateFields = ['coach', 'scorer', 'turf-owner'].includes(req.user.role)
      ? { bankDetails: req.user.profile?.bankDetails }
      : {};
    return res.json({ profile: privateFields });
  } catch (error) {
    return next(error);
  }
};

export const updateMyProfile = async (req, res, next) => {
  try {
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      throw httpError(400, 'Profile update must be an object');
    }
    const { fullName, phone, profile } = req.body;
    const allowedBodyFields = new Set(['fullName', 'phone', 'profile']);
    if (Object.keys(req.body).some((key) => !allowedBodyFields.has(key))) {
      throw httpError(400, 'Unsupported profile update field');
    }
    if (fullName !== undefined) {
      if (typeof fullName !== 'string' || !fullName.trim() || fullName.trim().length > 120) {
        throw httpError(400, 'Full name must be between 1 and 120 characters');
      }
      req.user.fullName = fullName.trim();
    }
    if (phone !== undefined) {
      if (typeof phone !== 'string' || phone.length > 32) {
        throw httpError(400, 'Phone number is invalid');
      }
      req.user.phone = phone.trim();
    }
    if (profile !== undefined) {
      await validateProfileUpdates(profile, req.user.role);
      req.user.profile = { ...(req.user.profile || {}), ...profile };
      if (req.user.role === 'player' && (profile.firstName !== undefined || profile.surname !== undefined)
        && fullName === undefined) {
        const firstName = profile.firstName ?? req.user.profile.firstName ?? '';
        const surname = profile.surname ?? req.user.profile.surname ?? '';
        const combinedName = `${firstName} ${surname}`.trim();
        if (!combinedName || combinedName.length > 120) {
          throw httpError(400, 'Player name must be between 1 and 120 characters');
        }
        req.user.fullName = combinedName;
      }
    }
    await req.user.save();
    return res.json({ user: publicUser(req.user, { includePrivateProfile: true }) });
  } catch (error) {
    return next(error);
  }
};
