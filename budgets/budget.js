// budgets/budget.js — AgentBudget entity with declarative ARCS table (L1, P49)
const { ELSE, arc, derive, choose } = require('../frame/arcs');

const ARCS = Object.freeze([
  arc('hitRateLimit', 'hitRateLimit', ['healthy'], ELSE, 'throttled', 'BudgetThrottled', (b, facts) => ({
    throttleCount: b.throttleCount + 1,
    lastThrottleReason: facts.reason || 'rate limit exceeded',
    updatedAt: facts.nowIso || null,
  })),
  arc('recoverWindow', 'recoverWindow', ['throttled'], ELSE, 'healthy', 'BudgetRecovered', (_, facts) => ({
    lastThrottleReason: null,
    updatedAt: facts.nowIso || null,
  })),
  arc('tripBreaker', 'tripBreaker', ['healthy', 'throttled'], ELSE, 'tripped', 'BreakerTripped', (_, facts) => ({
    tripReason: facts.reason || 'budget cap exceeded',
    trippedAt: facts.nowIso || null,
    updatedAt: facts.nowIso || null,
  })),
  arc('resetBreaker', 'resetBreaker', ['tripped'], ELSE, 'healthy', 'BreakerReset', (_, facts) => ({
    tripReason: null,
    consecutiveDenials: 0,
    resetBy: facts.actorId || null,
    updatedAt: facts.nowIso || null,
  })),
  arc('revoke', 'revoke', ['healthy', 'throttled', 'tripped'], ELSE, 'revoked', 'BudgetRevoked', (_, facts) => ({
    revokeReason: facts.reason || 'revoked by operator',
    revokedBy: facts.actorId || null,
    updatedAt: facts.nowIso || null,
  })),
]);

const AUTOMATON = derive(ARCS);

const roundUsd = n => Math.round((Number(n) || 0) * 1_000_000) / 1_000_000;

class AgentBudget {
  constructor(id, spec = {}) {
    this.id = String(id);
    this.state = spec.state || 'healthy';
    this.version = Number.isInteger(spec.version) ? spec.version : 1;
    this.capUsd = roundUsd(spec.capUsd ?? 1.0);
    this.spentUsd = roundUsd(spec.spentUsd ?? 0);
    this.reservedUsd = roundUsd(spec.reservedUsd ?? 0);
    this.windowMs = Number.isFinite(spec.windowMs) ? spec.windowMs : 15000;
    this.maxRequestsPerWindow = Number.isInteger(spec.maxRequestsPerWindow) ? spec.maxRequestsPerWindow : 6;
    this.maxConsecutiveDenials = Number.isInteger(spec.maxConsecutiveDenials) ? spec.maxConsecutiveDenials : 5;
    this.consecutiveDenials = Number.isInteger(spec.consecutiveDenials) ? spec.consecutiveDenials : 0;
    this.throttleCount = Number.isInteger(spec.throttleCount) ? spec.throttleCount : 0;
    this.lastThrottleReason = spec.lastThrottleReason || null;
    this.tripReason = spec.tripReason || null;
    this.trippedAt = spec.trippedAt || null;
    this.resetBy = spec.resetBy || null;
    this.revokeReason = spec.revokeReason || null;
    this.revokedBy = spec.revokedBy || null;
    this.updatedAt = spec.updatedAt || null;
  }

  isClosed() {
    return AUTOMATON.terminal.includes(this.state);
  }

  utilizationPct() {
    if (this.capUsd <= 0) return 100;
    return Math.min(100, Math.round(((this.spentUsd + this.reservedUsd) / this.capUsd) * 100));
  }

  apply(input, facts = {}) {
    const chosen = choose(AUTOMATON, this.state, input, this, facts);
    if (!chosen) {
      throw new Error(`AgentBudget(${this.id}): transition "${input}" is forbidden from state "${this.state}"`);
    }
    const from = this.state;
    const patch = chosen.body(this, facts) || {};
    Object.assign(this, patch);
    this.state = chosen.to;
    this.version += 1;
    return {
      arc: chosen.name,
      event: chosen.event,
      from,
      to: chosen.to,
      version: this.version,
    };
  }

  toSnapshot() {
    return {
      id: this.id,
      state: this.state,
      version: this.version,
      capUsd: this.capUsd,
      spentUsd: this.spentUsd,
      reservedUsd: this.reservedUsd,
      utilizationPct: this.utilizationPct(),
      windowMs: this.windowMs,
      maxRequestsPerWindow: this.maxRequestsPerWindow,
      maxConsecutiveDenials: this.maxConsecutiveDenials,
      consecutiveDenials: this.consecutiveDenials,
      throttleCount: this.throttleCount,
      lastThrottleReason: this.lastThrottleReason,
      tripReason: this.tripReason,
      trippedAt: this.trippedAt,
      resetBy: this.resetBy,
      revokeReason: this.revokeReason,
      revokedBy: this.revokedBy,
      updatedAt: this.updatedAt,
    };
  }

  static fromSnapshot(snap) {
    return new AgentBudget(snap.id, snap);
  }
}

module.exports = { ARCS, AUTOMATON, AgentBudget, roundUsd };
