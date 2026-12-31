const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const User = require('../models/User');
const PhoneOtp = require('../models/PhoneOtp');
const { signAuthToken, generateReferralCode } = require('../utils/token');
const { DEACTIVATED_MESSAGE, DELETED_MESSAGE, canSignIn, closeAgentInvite, generateSuperAgentCode, generateUniqueReferralCode, inactiveMessage, releaseSubAgents, takenEmailMessage } = require('../utils/superAgent');
const { sendPasswordResetEmail, sendEmailVerification } = require('../utils/email');
const coins = require('../services/coins.service');
const { resolveUaepassFields, resolveVerifiedUaepass } = require('../utils/uaepassPrefill');
const { uaepassTaken, emiratesIdOwner, sameEmiratesId } = require('../utils/uaepassAccount');
const { isValidUAEPhone, normalizePhone } = require('../utils/uaePhone');
const { WITHOUT_SECRETS } = require('../utils/secretFields');
const { sendWhatsAppOtp } = require('../services/whatsappOtp.service');
const { sendPartnerWelcome } = require('../services/partnerWelcome.service');
const { deleteFromS3, getFilename } = require('../middleware/upload.middleware');

const OTP_RESEND_COOLDOWN_MS = 60 * 1000;
const OTP_EXPIRY_MS = 10 * 60 * 1000;
const PHONE_VERIFY_TOKEN_EXPIRES_IN = '15m';

const generateOtp = () => Math.floor(100000 + Math.random() * 900000).toString();

/**
 * Public-safe user shape returned to clients.
 * @typedef {{
 *   id: string, name: string, email: string, phone: string,
 *   role: 'admin'|'agency'|'agent',
 *   referralCode?: string
 * }} SafeUser
 */
const sanitize = (user) => ({
  id: user._id,
  name: user.name,
  email: user.email,
  phone: user.phone,
  role: user.role,
  avatar: user.avatar,
  referralCode: user.referralCode,
  isSuperAgent: !!user.isSuperAgent,
  superAgentCode: user.superAgentCode,
  isSmallAgency: !!user.isSmallAgency,
  canSetAgentRates: !!user.canSetAgentRates,
  companyName: user.companyName,
  employeeType: user.employeeType,
  canViewPayouts: user.canViewPayouts,
  adminScope: user.adminScope,
  // Employee-only: the parent agency's name, so a Coordinator/Account
  // Access (or CPV/Sales) sidebar can show which agency they belong to.
  agencyName: user.agency?.name || undefined,
});

const sanitizeFull = (user) => ({
  id: user._id,
  name: user.name,
  email: user.email,
  phone: user.phone,
  role: user.role,
  avatar: user.avatar,
  referralCode: user.referralCode,
  isSuperAgent: !!user.isSuperAgent,
  superAgentCode: user.superAgentCode,
  isSmallAgency: !!user.isSmallAgency,
  canSetAgentRates: !!user.canSetAgentRates,
  companyName: user.companyName,
  superAgent: user.superAgent,
  leadCount: user.leadCount,
  isActive: user.isActive,
  createdAt: user.createdAt,
  agency: user.agency,
  referredBy: user.referredBy,
  bankDetails: user.bankDetails,
  emiratesId: user.emiratesId,
  uaepassSub: user.uaepassSub,
  // UAE PASS titleEN (Mr, Ms…); null when the account never signed in with UAE PASS or UAE PASS sent none.
  uaepassTitle: user.uaepassTitle || null,
  hasPassword: !!user.password,
  canViewPayouts: user.canViewPayouts,
});

const safeUser = async (id) =>
  User.findById(id).select(WITHOUT_SECRETS).populate('agency', 'name email');

// Shared with the UAE PASS code exchange so it returns the exact login shape.
exports.sanitize = sanitize;
exports.safeUser = safeUser;

/**
 * POST /api/auth/register-agent  (public)
 */
exports.registerAgent = async (req, res) => {
  try {
    const { name, email, password, phone, referralCode, superAgentCode, phoneVerifyToken } = req.body;
    const resolved = resolveUaepassFields(req.body, process.env.JWT_SECRET);
    if (resolved.error) return res.status(400).json({ message: resolved.error });
    const { emiratesId, uaepassSub, uaepassUuid, uaepassTitle } = resolved;
    if (!email || !password || !name) {
      return res.status(400).json({ message: 'Name, email, and password are required' });
    }
    if (!phone || !phoneVerifyToken) {
      return res.status(400).json({ message: 'Phone verification is required' });
    }

    let decodedPhone;
    try {
      const decoded = jwt.verify(phoneVerifyToken, process.env.JWT_SECRET);
      if (decoded.purpose !== 'phone-verify') throw new Error('wrong token purpose');
      decodedPhone = decoded.phone;
    } catch (_) {
      return res.status(400).json({ message: 'Phone verification expired, please verify your number again' });
    }
    if (decodedPhone !== phone) {
      return res.status(400).json({ message: 'Phone verification does not match' });
    }

    const exists = await User.findOne({ email: email.toLowerCase() });
    if (exists) return res.status(409).json({ message: takenEmailMessage(exists) });

    if (emiratesId) {
      const idExists = await emiratesIdOwner(User, emiratesId);
      if (idExists) return res.status(409).json({ message: 'A user is already registered with this Emirates ID' });
    }
    if (await uaepassTaken(User, { uaepassSub, uaepassUuid })) {
      return res.status(409).json({ message: 'This UAE Pass account is already linked to another account' });
    }

    let referredBy;
    if (referralCode) {
      const refUser = await User.findOne({ referralCode: referralCode.toUpperCase(), role: 'agent' });
      if (!refUser) return res.status(400).json({ message: 'Invalid referral code' });
      referredBy = refUser._id;
    }

    let superAgent;
    if (superAgentCode && String(superAgentCode).trim()) {
      const sa = await User.findOne({ superAgentCode: String(superAgentCode).trim().toUpperCase(), isSuperAgent: true, isActive: true });
      if (!sa) return res.status(400).json({ message: 'Invalid super agent or small agency code' });
      superAgent = sa._id;
    }

    const code = await generateUniqueReferralCode();

    const verifyToken = crypto.randomBytes(32).toString('hex');

    const agent = await User.create({
      name,
      email: email.toLowerCase(),
      password,
      phone,
      role: 'agent',
      referralCode: code,
      referredBy,
      ...(superAgent ? { superAgent } : {}),
      isActive: false,
      emailVerifyToken: verifyToken,
      emailVerifyExpires: new Date(Date.now() + 24 * 60 * 60 * 1000),
      ...(emiratesId   ? { emiratesId }   : {}),
      ...(uaepassSub   ? { uaepassSub }   : {}),
      ...(uaepassUuid  ? { uaepassUuid }  : {}),
      ...(uaepassTitle ? { uaepassTitle } : {}),
    });

    const verifyUrl = `${process.env.CLIENT_URL || 'http://localhost:5173'}/verify-email?token=${verifyToken}`;
    await sendEmailVerification({ to: agent.email, verifyUrl, name: agent.name });

    res.status(201).json({ message: 'Registration successful. Please check your email to verify your account.' });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * POST /api/auth/send-otp  (public)
 */
exports.sendOtp = async (req, res) => {
  try {
    const { phone } = req.body;
    if (!phone) return res.status(400).json({ message: 'Phone number is required' });

    const existing = await PhoneOtp.findOne({ phone });
    if (existing && Date.now() - existing.lastSentAt.getTime() < OTP_RESEND_COOLDOWN_MS) {
      return res.status(429).json({ message: 'Please wait before requesting another OTP' });
    }

    const otp = generateOtp();
    const now = new Date();
    const otpExpiresAt = new Date(now.getTime() + OTP_EXPIRY_MS);

    const sendResult = await sendWhatsAppOtp({ phone, otp });
    if (sendResult.error || (sendResult.status && sendResult.status >= 400)) {
      return res.status(502).json({ message: 'Failed to send OTP, please try again' });
    }

    await PhoneOtp.findOneAndUpdate(
      { phone },
      { otp, otpExpiresAt, lastSentAt: now },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );

    res.status(200).json({ status: 'pending' });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * POST /api/auth/verify-otp  (public)
 */
exports.verifyOtp = async (req, res) => {
  try {
    const { phone, otp } = req.body;
    if (!phone || !otp) return res.status(400).json({ message: 'Phone and OTP are required' });

    const record = await PhoneOtp.findOne({ phone });
    if (!record) return res.status(400).json({ message: 'No OTP requested for this number' });
    if (record.otp !== otp) return res.status(400).json({ message: 'Invalid OTP' });
    if (record.otpExpiresAt < new Date()) {
      return res.status(400).json({ message: 'OTP expired, please resend' });
    }

    await PhoneOtp.deleteOne({ _id: record._id });

    const phoneVerifyToken = jwt.sign({ phone, purpose: 'phone-verify' }, process.env.JWT_SECRET, {
      expiresIn: PHONE_VERIFY_TOKEN_EXPIRES_IN,
    });

    res.status(200).json({ status: 'verified', phoneVerifyToken });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * GET /api/auth/verify-email/:token  (public)
 */
exports.verifyEmail = async (req, res) => {
  try {
    const { token } = req.params;
    const user = await User.findOne({
      emailVerifyToken: token,
      emailVerifyExpires: { $gt: new Date() },
      role: 'agent',
    });
    if (!user) return res.status(400).json({ message: 'Verification link is invalid or has expired.' });

    user.isActive = true;
    user.emailVerifyToken = undefined;
    user.emailVerifyExpires = undefined;
    await user.save();

    coins.awardInvite(user).catch(() => {});
    sendPartnerWelcome(user).catch(() => {});

    const authToken = signAuthToken(user);
    res.json({ token: authToken, user: sanitize(user) });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * POST /api/auth/register-agency  (public — self-registration, requires admin approval)
 */
exports.registerAgency = async (req, res) => {
  try {
    const { name, companyName, tradeLicense, email, phone, password, city, phoneVerifyToken, accountType } = req.body;
    // The app in the stores sends no accountType for an agency. One we don't know is refused, never guessed.
    if (accountType && !['agency', 'super_agent', 'small_agency'].includes(accountType)) {
      return res.status(400).json({ message: 'Unknown account type' });
    }
    // A small agency is stored as a super agent that is a company (see User.isSmallAgency).
    const isSmallAgency = accountType === 'small_agency';
    const isSuperAgent = accountType === 'super_agent' || isSmallAgency;
    // Signed up with UAE PASS (the app's Super Referral Partner page): the verified prefill token gives the
    // UAE PASS id and Emirates ID.
    const resolved = resolveVerifiedUaepass(req.body, process.env.JWT_SECRET);
    if (resolved.error) return res.status(400).json({ message: resolved.error });
    const { emiratesId, uaepassSub, uaepassUuid, uaepassTitle } = resolved;
    if (!email || !password || (!isSuperAgent && !companyName)) {
      return res.status(400).json({ message: isSuperAgent ? 'Name, email, and password are required' : 'Company name, email, and password are required' });
    }
    if (isSuperAgent && !name) return res.status(400).json({ message: 'Name, email, and password are required' });
    if (isSmallAgency && !String(companyName || '').trim()) return res.status(400).json({ message: 'Company name is required' });
    if (!phone || !phoneVerifyToken) {
      return res.status(400).json({ message: 'Phone verification is required' });
    }
    try {
      const decoded = jwt.verify(phoneVerifyToken, process.env.JWT_SECRET);
      if (decoded.purpose !== 'phone-verify') throw new Error('wrong token purpose');
      if (decoded.phone !== phone) {
        return res.status(400).json({ message: 'Phone verification does not match' });
      }
    } catch (_) {
      return res.status(400).json({ message: 'Phone verification expired, please verify your number again' });
    }

    const exists = await User.findOne({ email: email.toLowerCase() });
    if (exists) return res.status(409).json({ message: takenEmailMessage(exists) });

    if (emiratesId) {
      const idExists = await emiratesIdOwner(User, emiratesId);
      if (idExists) return res.status(409).json({ message: 'A user is already registered with this Emirates ID' });
    }
    if (await uaepassTaken(User, { uaepassSub, uaepassUuid })) {
      return res.status(409).json({ message: 'This UAE Pass account is already linked to another account' });
    }

    // 'super_agent' => agent-type account that can have sub-agents (no company / trade
    // license); 'small_agency' => the same with a company; otherwise a regular Agency.
    const isCompany = !isSuperAgent || isSmallAgency;
    const license = isCompany ? String(tradeLicense || '').trim() : '';

    await User.create({
      name: name || companyName,
      ...(isCompany ? { companyName: isSmallAgency ? String(companyName).trim() : companyName } : {}),
      ...(license ? { tradeLicense: license } : {}),
      email: email.toLowerCase(),
      password,
      phone,
      emiratesId: emiratesId || undefined,
      location: city,
      ...(uaepassSub ? { uaepassSub } : {}),
      ...(uaepassUuid ? { uaepassUuid } : {}),
      ...(uaepassTitle ? { uaepassTitle } : {}),
      role: isSuperAgent ? 'agent' : 'agency',
      ...(isSuperAgent
        ? { isSuperAgent: true, ...(isSmallAgency ? { isSmallAgency: true } : {}), superAgentCode: await generateSuperAgentCode(), referralCode: await generateUniqueReferralCode() }
        : {}),
      isActive: false,
      registrationStatus: 'pending',
    });

    res.status(201).json({
      message: 'Registration submitted. Awaiting admin approval.',
      accountType: isSmallAgency ? 'small_agency' : isSuperAgent ? 'super_agent' : 'agency',
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * POST /api/auth/login  (public — all roles)
 */
exports.login = async (req, res) => {
  try {
    const { email, password } = req.body;
    if (!email || !password) return res.status(400).json({ message: 'Email and password are required' });

    const user = await User.findOne({ email: email.toLowerCase() });
    if (!user || !user.password) return res.status(401).json({ message: 'Incorrect email or password.' });

    // Check the password first so account status is only revealed to the real owner.
    const ok = await user.comparePassword(password);
    if (!ok) return res.status(401).json({ message: 'Incorrect email or password.' });

    if (!canSignIn(user)) return res.status(403).json({ message: inactiveMessage(user) });

    const token = signAuthToken(user);
    const full = await safeUser(user._id);
    res.json({ token, user: sanitize(full) });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// A token sent as anything but text would work as a database operator and match
// somebody else's link.
const isToken = (token) => typeof token === 'string' && token.length > 0;

// An agent's account is active from the start (see agencyAgents.service createAgent), so
// its link sets the password only: it never opens an account that was switched off since.
const inviteBlocked = (user) => {
  if (user.role !== 'agent' || canSignIn(user)) return null;
  return user.isDeleted ? DELETED_MESSAGE : DEACTIVATED_MESSAGE;
};

/**
 * GET /api/auth/invite/:token  (public)
 */
exports.verifyInvite = async (req, res) => {
  try {
    const { token } = req.params;
    const user = await User.findOne({
      inviteToken: token,
      inviteTokenExpires: { $gt: new Date() },
    });
    if (!user) return res.status(400).json({ message: 'Invalid or expired invite' });
    if (inviteBlocked(user)) return res.status(403).json({ message: inviteBlocked(user) });
    // An agent was created with a name and a mobile number (small agency): shown to check them.
    res.json({ email: user.email, role: user.role, ...(user.role === 'agent' ? { name: user.name, phone: user.phone } : {}) });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * POST /api/auth/set-password  (public — completes invitation)
 */
exports.setPassword = async (req, res) => {
  try {
    const { token, password, name, phone } = req.body;
    if (!isToken(token) || !password) return res.status(400).json({ message: 'Token and password are required' });
    if (typeof password !== 'string' || password.length < 6) return res.status(400).json({ message: 'Password must be at least 6 characters' });

    const user = await User.findOne({
      inviteToken: token,
      inviteTokenExpires: { $gt: new Date() },
    });
    if (!user) return res.status(400).json({ message: 'Invalid or expired invite' });
    if (inviteBlocked(user)) return res.status(403).json({ message: inviteBlocked(user) });
    const isAgent = user.role === 'agent';
    if (isAgent && phone && !isValidUAEPhone(phone)) return res.status(400).json({ message: 'Please enter a valid UAE mobile number (05X XXX XXXX)' });

    user.password = password;
    if (name) user.name = name;
    if (phone) user.phone = isAgent ? normalizePhone(phone) : phone;
    if (!isAgent) user.isActive = true;
    user.inviteToken = undefined;
    user.inviteTokenExpires = undefined;
    await user.save();
    if (isAgent) sendPartnerWelcome(user).catch(() => {});

    const authToken = signAuthToken(user);
    const full = await safeUser(user._id);
    res.json({ token: authToken, user: sanitize(full) });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * GET /api/auth/me  (any authenticated user)
 */
exports.me = async (req, res) => {
  try {
    const full = await safeUser(req.user._id);
    res.json({ user: sanitize(full) });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * GET /api/auth/profile  (any authenticated user) — full profile with populated refs
 */
exports.getProfile = async (req, res) => {
  try {
    const user = await User.findById(req.user._id)
      .select(WITHOUT_SECRETS)
      .populate('agency', 'name email phone')
      .populate('referredBy', 'name email referralCode')
      .populate('superAgent', 'name companyName superAgentCode isSmallAgency')
      .populate('bankDetails.verifiedBy', 'name email');
    if (!user) return res.status(404).json({ message: 'User not found' });
    res.json({ user: sanitizeFull(user) });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * PATCH /api/auth/profile  (any authenticated user) — update name, phone, password
 */
exports.updateProfile = async (req, res) => {
  try {
    const { name, phone, emiratesId, currentPassword, newPassword } = req.body;
    const user = await User.findById(req.user._id);
    if (!user) return res.status(404).json({ message: 'User not found' });

    // UAE PASS opens the agent account with the same Emirates ID and mobile number (findLinkedAccount). An agent knows
    // both of a customer, so an agent never types them here: MySilah or UAE PASS changes them.
    const typedPhone = String(phone ?? '').trim();
    const newPhone = phone !== undefined && typedPhone !== (user.phone || '');
    const newEmiratesId = emiratesId !== undefined && !sameEmiratesId(emiratesId, user.emiratesId);
    if (user.role === 'agent' && (newPhone || newEmiratesId)) {
      return res.status(400).json({ message: 'Your mobile number and Emirates ID cannot be changed here. For help, contact support@mysilah.ae' });
    }

    if (name !== undefined && name.trim()) user.name = name.trim();
    if (newPhone) user.phone = typedPhone;
    if (newEmiratesId) {
      if (user.emiratesId && (user.uaepassSub || user.uaepassUuid)) {
        return res.status(400).json({ message: 'Your Emirates ID comes from UAE PASS and cannot be changed here' });
      }
      if (await emiratesIdOwner(User, emiratesId, user._id)) {
        return res.status(409).json({ message: 'Another account already has this Emirates ID' });
      }
      user.emiratesId = String(emiratesId ?? '').trim() || null;
    }

    if (req.file) {
      if (user.avatar) deleteFromS3('avatars', user.avatar);
      user.avatar = getFilename(req.file);
    } else if (req.body.removeAvatar === 'true') {
      if (user.avatar) deleteFromS3('avatars', user.avatar);
      user.avatar = null;
    }

    if (newPassword) {
      if (newPassword.length < 6) return res.status(400).json({ message: 'New password must be at least 6 characters' });
      user.password = newPassword;
      closeAgentInvite(user);
    }

    await user.save();
    const updated = await User.findById(user._id)
      .select(WITHOUT_SECRETS)
      .populate('agency', 'name email phone')
      .populate('referredBy', 'name email referralCode');
    res.json({ user: sanitizeFull(updated) });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * PATCH /api/auth/bank-details  (agent) — multipart
 * Fields: accountHolderName, bankName, accountNumber, iban, swiftCode,
 *         confirmedCorrect ('true'), files: chequeCopy, bankLetter.
 * Any change puts the documents back to 'pending' for manual verification by
 * admin / admin coordinator.
 */
exports.updateBankDetails = async (req, res) => {
  try {
    const user = await User.findById(req.user._id);
    if (!user) return res.status(404).json({ message: 'User not found' });
    if (user.role !== 'agent') return res.status(403).json({ message: 'Only agents have bank details' });

    const b = req.body;
    if (String(b.confirmedCorrect) !== 'true') {
      return res.status(400).json({ message: 'Please confirm the information given by you is correct' });
    }

    const bd = user.bankDetails || {};
    const cheque = req.files?.chequeCopy?.[0];
    const letter = req.files?.bankLetter?.[0];

    const next = {
      accountHolderName: b.accountHolderName !== undefined ? String(b.accountHolderName).trim() : bd.accountHolderName || '',
      bankName:          b.bankName          !== undefined ? String(b.bankName).trim()          : bd.bankName          || '',
      accountNumber:     b.accountNumber     !== undefined ? String(b.accountNumber).trim()     : bd.accountNumber     || '',
      iban:              b.iban              !== undefined ? String(b.iban).trim()              : bd.iban              || '',
      swiftCode:         b.swiftCode         !== undefined ? String(b.swiftCode).trim()         : bd.swiftCode         || '',
      chequeCopy:        cheque ? getFilename(cheque) : bd.chequeCopy || null,
      bankLetter:        letter ? getFilename(letter) : bd.bankLetter || null,
    };

    if (cheque && bd.chequeCopy) deleteFromS3('bank-docs', bd.chequeCopy);
    if (letter && bd.bankLetter) deleteFromS3('bank-docs', bd.bankLetter);

    // One document is enough: the cheque copy OR the bank letter (mobile app, 2026-11-18)
    const hasAnyDoc = !!(next.chequeCopy || next.bankLetter);
    user.bankDetails = {
      ...next,
      confirmedCorrect: true,
      // Submitted for manual review once a document is present
      verificationStatus: hasAnyDoc ? 'pending' : 'none',
      verifiedBy: null,
      verifiedAt: null,
      rejectReason: '',
    };
    await user.save();

    const updated = await User.findById(user._id)
      .select(WITHOUT_SECRETS)
      .populate('bankDetails.verifiedBy', 'name email');
    res.json({ bankDetails: updated.bankDetails });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * POST /api/auth/forgot-password  (public)
 */
exports.forgotPassword = async (req, res) => {
  try {
    const { email } = req.body;
    if (!email) return res.status(400).json({ message: 'Email is required' });

    const user = await User.findOne({ email: email.toLowerCase() });
    // Always respond success to prevent email enumeration. A deleted account gets no reset link.
    if (!user || user.isDeleted) return res.json({ message: 'If that email exists, a reset link has been sent.' });

    const token = crypto.randomBytes(32).toString('hex');
    user.resetPasswordToken = token;
    user.resetPasswordExpires = new Date(Date.now() + 60 * 60 * 1000); // 1 hour
    await user.save();

    const resetUrl = `${process.env.CLIENT_URL || 'http://localhost:5173'}/reset-password?token=${token}`;
    await sendPasswordResetEmail({ to: user.email, resetUrl, name: user.name });

    res.json({ message: 'If that email exists, a reset link has been sent.' });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * DELETE /api/auth/account  (authenticated agent only)
 * Soft-deletes: flags the account deleted and deactivates it. Nothing is removed and the email is kept, so
 * the email can never sign in or sign up again (isDeleted). Lead history is preserved.
 * Requires password confirmation.
 */
exports.deleteAccount = async (req, res) => {
  try {
    const { password } = req.body;
    if (!password) return res.status(400).json({ message: 'Password is required to delete your account' });

    const user = await User.findById(req.user._id);
    if (!user) return res.status(404).json({ message: 'User not found' });
    if (user.role !== 'agent') return res.status(403).json({ message: 'Only agent accounts can be self-deleted' });

    const ok = await user.comparePassword(password);
    if (!ok) return res.status(401).json({ message: 'Incorrect password' });

    const now = new Date();
    user.isActive = false;
    user.isDeleted = true;
    user.deactivatedAt = now;
    user.deletedAt = now;
    await user.save();
    // After the save and for every agent: an admin can have made this one a super agent just now.
    await releaseSubAgents(user._id);

    res.json({ message: 'Account deleted successfully' });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * POST /api/auth/reset-password  (public)
 */
exports.resetPassword = async (req, res) => {
  try {
    const { token, password } = req.body;
    if (!isToken(token) || !password) return res.status(400).json({ message: 'Token and password are required' });
    if (typeof password !== 'string' || password.length < 6) return res.status(400).json({ message: 'Password must be at least 6 characters' });

    const user = await User.findOne({
      resetPasswordToken: token,
      resetPasswordExpires: { $gt: new Date() },
    });
    if (!user) return res.status(400).json({ message: 'Reset link is invalid or has expired' });

    user.password = password;
    user.resetPasswordToken = undefined;
    user.resetPasswordExpires = undefined;
    // The first password of an agent a small agency created: the welcome was waiting for it.
    const firstPassword = closeAgentInvite(user);
    await user.save();
    if (firstPassword && canSignIn(user)) sendPartnerWelcome(user).catch(() => {});

    res.json({ message: 'Password reset successful. You can now log in.' });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};
