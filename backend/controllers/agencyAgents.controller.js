const { addAgent, removeAgent, createAgent } = require('../services/agencyAgents.service');
const { Refused, answer, findAgency } = require('../utils/smallAgencyRequest');

// The agents of a small agency (see services/agencyAgents.service).

/** POST /api/small-agencies/:id/agents  (super admin). Body: { agentId } */
exports.add = answer(async (req) => {
  const agency = await findAgency(req.params.id);
  return { agent: await addAgent({ agency, agentId: req.body?.agentId, by: req.user._id }) };
});

/** DELETE /api/small-agencies/:id/agents/:agentId  (super admin) */
exports.remove = answer(async (req) => {
  const agency = await findAgency(req.params.id);
  return { agent: await removeAgent({ agency, agentId: req.params.agentId, by: req.user._id }) };
});

// ---- the owner ----

const checkOwner = (user) => {
  if (!user.isSmallAgency) throw new Refused(403, 'Only a small agency can do this');
};

/** POST /api/small-agencies/mine/agents  (small agency). Body: { name, email, phone } */
exports.createMine = answer(async (req) => {
  checkOwner(req.user);
  return createAgent({ agency: req.user, body: req.body });
});

/** DELETE /api/small-agencies/mine/agents/:agentId  (small agency) */
exports.removeMine = answer(async (req) => {
  checkOwner(req.user);
  return { agent: await removeAgent({ agency: req.user, agentId: req.params.agentId, by: req.user._id }) };
});
