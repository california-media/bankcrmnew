const router = require('express').Router();
const ctrl = require('../controllers/clawback.controller');
const { protect, allowEmployeeTypes } = require('../middleware/auth.middleware');

// Clawback list: admin sees every clawback; an agency owner (or its Account Access
// employee, like agency payouts) only its own, refund only. Coordinators are refused.
const adminOrAgencyAccount = (req, res, next) =>
  (req.user?.role === 'admin' ? next() : allowEmployeeTypes('account')(req, res, next));

router.get('/', protect, adminOrAgencyAccount, ctrl.list);

module.exports = router;
