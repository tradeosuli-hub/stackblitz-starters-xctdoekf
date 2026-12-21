/**
 * In-process agent hub. Agents are isolated; context agents cannot emit signals.
 */

import { runIsolated } from './isolate.js';
import { dominanceAgent } from './dominanceAgent.js';
import { newsAgent } from './newsAgent.js';
import { macroAgent } from './macroAgent.js';
import { universeAgent } from './universeAgent.js';
import { bigMoneyAgent } from './bigMoneyAgent.js';
import { qualitySummary, markSource } from '../runtime/sourceHealth.js';
import { assertNoOrderEnv, secretPresence } from '../runtime/secrets.js';

const AGENTS = [dominanceAgent, universeAgent, bigMoneyAgent, newsAgent, macroAgent];

const state = {
  startedAt: null,
  lastRunAt: null,
  running: false,
  agents: {},
  context: {
    news: null,
    macro: null,
    universe: null,
    bigmoney: null
  },
  dominance: null
};

let timer = null;
let inflight = null;

export function agentCatalog() {
  return AGENTS.map((a) => ({
    id: a.id,
    group: a.group,
    role: a.role,
    contextOnly: Boolean(a.contextOnly),
    canSignal: a.id === 'dominance' ? false : false
  }));
}

export function hubSnapshot() {
  return {
    startedAt: state.startedAt,
    lastRunAt: state.lastRunAt,
    running: state.running,
    analysisOnly: true,
    orderPlacement: false,
    agents: state.agents,
    context: state.context,
    dominance: state.dominance,
    sources: qualitySummary(),
    secrets: secretPresence(),
    security: assertNoOrderEnv(),
    catalog: agentCatalog()
  };
}

async function runAll() {
  if (inflight) return inflight;
  state.running = true;
  inflight = (async () => {
    const results = [];
    for (const agent of AGENTS) {
      const timeoutMs = agent.id === 'bigmoney' || agent.id === 'universe' ? 20_000 : 12_000;
      const row = await runIsolated(agent, { timeoutMs });
      results.push(row);
      state.agents[agent.id] = {
        id: agent.id,
        group: agent.group,
        role: agent.role,
        contextOnly: Boolean(agent.contextOnly),
        ok: row.ok,
        status: row.status,
        ms: row.ms,
        error: row.error,
        lastRunAt: new Date().toISOString()
      };
      if (agent.id === 'dominance' && row.data?.snapshot) state.dominance = row.data.snapshot;
      if (agent.id === 'news') state.context.news = row.data;
      if (agent.id === 'macro') state.context.macro = row.data;
      if (agent.id === 'universe') state.context.universe = row.data;
      if (agent.id === 'bigmoney') state.context.bigmoney = row.data;
    }
    state.lastRunAt = new Date().toISOString();
    markSource('agent_hub', {
      mode: results.every((r) => r.ok || r.contextOnly) ? 'live' : 'live_proxy',
      label: results.some((r) => !r.ok && r.id === 'dominance') ? 'DEGRADED' : 'LIVE',
      ok: true,
      detail: `${results.filter((r) => r.ok).length}/${results.length} agents ok`
    });
    return hubSnapshot();
  })();
  try {
    return await inflight;
  } finally {
    inflight = null;
    state.running = false;
  }
}

export async function refreshAgents() {
  return runAll();
}

export function startAgentHub({ intervalMs } = {}) {
  if (state.startedAt) return;
  state.startedAt = new Date().toISOString();
  markSource('cryptocap', {
    mode: 'blocked',
    label: 'BLOCKED',
    ok: false,
    detail: 'TradingView CRYPTOCAP needs private/session feed — not invented'
  });
  runAll().catch(() => {});
  const ms = Number(intervalMs || process.env.AGENT_REFRESH_MS || 90_000);
  timer = setInterval(() => {
    runAll().catch(() => {});
  }, Math.max(30_000, ms));
  if (typeof timer.unref === 'function') timer.unref();
}

export function stopAgentHub() {
  if (timer) clearInterval(timer);
  timer = null;
}

export function latestDominance() {
  return state.dominance;
}

export function latestContext() {
  return state.context;
}
