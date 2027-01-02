/**
 * Run one agent in isolation: timeout, no throw to the hub, last-good optional.
 */

import { redact } from '../runtime/secrets.js';

export async function runIsolated(agent, { timeoutMs = 12_000 } = {}) {
  const started = Date.now();
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const result = await Promise.race([
      agent.run({ signal: ac.signal }),
      new Promise((_, reject) => {
        ac.signal.addEventListener('abort', () => reject(new Error(`agent_timeout:${agent.id}`)), { once: true });
      })
    ]);
    return {
      id: agent.id,
      role: agent.role,
      group: agent.group,
      contextOnly: Boolean(agent.contextOnly),
      ok: result?.ok !== false,
      status: result?.ok === false ? 'degraded' : 'ok',
      ms: Date.now() - started,
      error: result?.error || null,
      data: result
    };
  } catch (err) {
    return {
      id: agent.id,
      role: agent.role,
      group: agent.group,
      contextOnly: Boolean(agent.contextOnly),
      ok: false,
      status: 'failed',
      ms: Date.now() - started,
      error: redact(err.message),
      data: null
    };
  } finally {
    clearTimeout(timer);
  }
}
