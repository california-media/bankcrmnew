// The agents of a small agency: whom the super admin can pick to add. The server
// checks the same (services/agencyAgents.service) and has the last word.
import { partnerName } from './smallAgencyRates.js';

/** An active agent without a processing agency who is not in this small agency yet. */
export const canBeAdded = (agent, agencyId) =>
  !!agent.isActive && !agent.isDeleted && !agent.isSuperAgent && !agent.agency
  && String(agent.superAgent?._id || agent.superAgent || '') !== String(agencyId);

/** The agents to pick from, by name. `partner`: who the agent leaves when added, '' for nobody. */
export const agentOptions = (agents, agencyId) => agents
  .filter((agent) => canBeAdded(agent, agencyId))
  .map((agent) => ({
    value: agent._id,
    name: agent.name || agent.email,
    label: agent.name ? `${agent.name} · ${agent.email}` : agent.email,
    search: [agent.name, agent.email, agent.phone].filter(Boolean).join(' '),
    partner: agent.superAgent ? partnerName(agent.superAgent) : '',
  }))
  .sort((a, b) => a.name.localeCompare(b.name));
