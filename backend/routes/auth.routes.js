const router = require('express').Router();
const ctrl = require('../controllers/auth.controller');
const uaepass = require('../controllers/uaepass.controller');
const { protect } = require('../middleware/auth.middleware');
const upload = require('../middleware/upload.middleware');
const { authLimits } = require('../middleware/attemptLimit');

router.get('/uaepass/init', uaepass.init);
router.get('/uaepass/callback', uaepass.callback);
router.get('/uaepass/link-init', protect, uaepass.linkInit);
router.post('/uaepass/unlink', protect, uaepass.unlink);
router.post('/uaepass/exchange', uaepass.exchange);
router.get('/uaepass/link-url', protect, uaepass.linkUrl);

router.post('/register-agent', ctrl.registerAgent);
router.post('/send-otp', authLimits.sendOtp, ctrl.sendOtp);
router.post('/verify-otp', authLimits.verifyOtp, ctrl.verifyOtp);
router.get('/verify-email/:token', ctrl.verifyEmail);
router.post('/register-agency', ctrl.registerAgency);
router.post('/login', authLimits.login, ctrl.login);
router.get('/invite/:token', ctrl.verifyInvite);
router.post('/set-password', ctrl.setPassword);
router.get('/me', protect, ctrl.me);
router.get('/profile', protect, ctrl.getProfile);
router.patch('/profile', protect, upload.avatars.single('avatar'), ctrl.updateProfile);
router.patch(
  '/bank-details',
  protect,
  upload.bankDocs.fields([{ name: 'chequeCopy', maxCount: 1 }, { name: 'bankLetter', maxCount: 1 }]),
  ctrl.updateBankDetails
);
router.post('/forgot-password', authLimits.forgotPassword, ctrl.forgotPassword);
router.post('/reset-password', authLimits.resetPassword, ctrl.resetPassword);
router.delete('/account', protect, ctrl.deleteAccount);

module.exports = router;
