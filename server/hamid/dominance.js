/**
 * Dominance gate re-exports. Live collection lives in the isolated dominance agent.
 */

export {
  engineClockOk,
  sendWindowOk,
  getDominanceSnapshot,
  decideRelayPolicy,
  collectDominance
} from '../agents/dominanceAgent.js';
