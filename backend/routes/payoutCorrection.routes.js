const router = require('express').Router();
const ctrl = require('../controllers/payoutCorrection.controller');
const { protect, requireRole } = require('../middleware/auth.middleware');

router.use(protect, requireRole('admin'));
router.get('/', ctrl.list);
router.post('/:id/pay', ctrl.pay);

module.exports = router;
