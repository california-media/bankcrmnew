const express = require('express');
const router  = express.Router();
const { protect } = require('../middleware/auth.middleware');
const ctrl = require('../controllers/notification.controller');

router.get('/',      protect, ctrl.list);
router.patch('/read', protect, ctrl.markRead);
// The mobile app's push token (one per phone)
router.put('/device', protect, ctrl.registerDevice);
router.post('/device/unregister', protect, ctrl.unregisterDevice);

module.exports = router;
