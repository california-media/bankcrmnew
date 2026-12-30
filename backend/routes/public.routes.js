const router = require('express').Router();
const ctrl = require('../controllers/public.controller');
const blogCtrl = require('../controllers/blog.controller');
const catCtrl  = require('../controllers/blogCategory.controller');

router.get('/card-categories', require('../controllers/cardCategory.controller').list);
router.get('/card-types', require('../controllers/cardType.controller').listPublic);
router.get('/ref/:code', ctrl.getRefInfo);
// Agent invite links (app.mysilah.ae/join/<code>): tap record + the app's first-launch match.
const inviteCtrl = require('../controllers/inviteClick.controller');
router.post('/invite-clicks', inviteCtrl.click);
router.post('/invite-clicks/match', inviteCtrl.match);
router.post('/ref/:code/draft', ctrl.draftReferral);
router.post('/ref/:code/submit', ctrl.submitReferral);
// A prefilled application an agent sent to one customer (the token in the link is the only way in).
const customerLinkCtrl = require('../controllers/customerLink.controller');
router.get('/customer-links/:token', customerLinkCtrl.open);
router.post('/customer-links/:token/submit', customerLinkCtrl.submit);
router.get('/track-status', ctrl.trackStatus);
router.post('/apply', ctrl.submitWebApply);
router.post('/loan-apply', ctrl.submitWebLoanApply);
router.post('/account-apply', ctrl.submitWebAccountApply);
router.get('/banks', ctrl.getPublicBanks);
router.get('/card-products', ctrl.getPublicCardProducts);
router.get('/loan-products', ctrl.getPublicLoanProducts);
router.get('/account-products', ctrl.getPublicAccountProducts);
router.get('/featured-products', ctrl.getPublicFeaturedProducts);
router.get('/blogs', blogCtrl.listPublic);
router.get('/blogs/:slug', blogCtrl.getBySlug);
router.get('/blog-categories', catCtrl.list);
// Sara's guide videos for the mobile app's sign-in screen (no sign-in needed).
router.get('/guide-videos', require('../controllers/saraVideo.controller').listPublic);

module.exports = router;
