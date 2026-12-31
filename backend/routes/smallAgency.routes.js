const router = require('express').Router();
const ctrl = require('../controllers/smallAgency.controller');
const slabs = require('../controllers/slabBonus.controller');
const agents = require('../controllers/agencyAgents.controller');
const { protect, requireRole, requireSuperAdmin, requireRatesAdmin } = require('../middleware/auth.middleware');
const { createAgentLimit } = require('../middleware/attemptLimit');

router.use(protect);

// The small agency itself, when it may set its agents' amounts
router.get('/mine/rates', requireRole('agent'), ctrl.myRates);
router.put('/mine/rates', requireRole('agent'), ctrl.setMyAgentAmounts);
router.get('/mine/slab-bonus', requireRole('agent'), slabs.myBonus);
router.post('/mine/agents', requireRole('agent'), createAgentLimit, agents.createMine);
router.delete('/mine/agents/:agentId', requireRole('agent'), agents.removeMine);

// Before /:id: the common slabs and the monthly bonus of all small agencies
router.get('/slabs', requireRatesAdmin, slabs.commonSlabs);
router.put('/slabs', requireSuperAdmin, slabs.setCommonSlabs);
router.get('/slab-bonuses', requireRatesAdmin, slabs.listBonuses);
router.post('/slab-bonuses/pay', requireRatesAdmin, slabs.payBonus);

router.get('/:id/rates', requireRatesAdmin, ctrl.listRates);
router.get('/:id/history', requireRatesAdmin, ctrl.history);
router.put('/:id/rates', requireSuperAdmin, ctrl.setRates);
router.get('/:id/slabs', requireRatesAdmin, slabs.agencySlabs);
router.put('/:id/slabs', requireSuperAdmin, slabs.setAgencySlabs);
router.patch('/:id/permission', requireSuperAdmin, ctrl.setPermission);
router.post('/:id/agents', requireSuperAdmin, agents.add);
router.delete('/:id/agents/:agentId', requireSuperAdmin, agents.remove);

module.exports = router;
