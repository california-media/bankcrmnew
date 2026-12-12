const router = require('express').Router();
const ctrl = require('../controllers/broadcast.controller');
const { protect, requireSuperAdmin } = require('../middleware/auth.middleware');

// Notification Center: super admin only.
router.use(protect, requireSuperAdmin);

router.get('/options', ctrl.options);
router.get('/people', ctrl.people);
router.post('/preview', ctrl.preview);
router.get('/', ctrl.list);
router.post('/', ctrl.send);

module.exports = router;
