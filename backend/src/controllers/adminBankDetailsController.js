import User from '../models/User.js';
import { recordAudit } from '../utils/adminActivity.js';

const BANK_DETAIL_ROLES = new Set(['player', 'turf-owner', 'coach', 'scorer']);

export const getUserBankDetails = async (req, res, next) => {
  try {
    const { role, email } = req.body || {};
    const normalizedEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
    if (!BANK_DETAIL_ROLES.has(role)
      || !/^\S+@\S+\.\S+$/.test(normalizedEmail)
      || normalizedEmail.length > 254) {
      return res.status(400).json({ message: 'Select a user type and enter a valid email address.' });
    }

    const user = await User.findOne({ role, email: normalizedEmail })
      .select('fullName email profile.bankDetails');
    if (!user) {
      return res.status(404).json({
        code: 'USER_NOT_FOUND',
        message: 'No registered account matches this user type and email. Use the account login email and check the selected user type.',
      });
    }

    const bankDetails = user?.profile?.bankDetails;
    if (!bankDetails || typeof bankDetails !== 'object'
      || !bankDetails.accountNumber || !bankDetails.ifscCode) {
      return res.status(404).json({
        code: 'BANK_DETAILS_NOT_FOUND',
        message: 'This account has no bank details saved yet. The user must add bank details to their account first.',
      });
    }

    await recordAudit({
      actor: req.user._id,
      action: 'admin.bank_details.viewed',
      resourceType: 'User',
      resource: user._id,
      metadata: { role: user.role },
    });

    return res.json({
      user: {
        fullName: user.fullName,
        email: user.email,
        role: user.role,
      },
      bankDetails: {
        bankName: bankDetails.bankName || '',
        accountHolderName: bankDetails.accountHolderName || '',
        accountNumber: bankDetails.accountNumber,
        ifscCode: bankDetails.ifscCode,
        mobileNumber: bankDetails.mobileNumber || '',
      },
    });
  } catch (error) {
    return next(error);
  }
};
