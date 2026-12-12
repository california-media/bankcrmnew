const router = require('express').Router();
const ctrl = require('../controllers/files.controller');
const { protect } = require('../middleware/auth.middleware');

// Short-lived links to customer documents, for logged-in users only.
router.post('/signed-urls', protect, ctrl.signedUrls);

module.exports = router;
