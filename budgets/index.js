// budgets/index.js — budgets territory (L2, C05 + C17a + ActionSpec + P39 refund)
const { ActionSpec, denied } = require('../frame/action-spec');
const { VersionedEntityLedger } = require('../components/C05');
const { SlidingWindowRateLimiter } = require('../components/C17a');
const { NAMESPACE, NODE_TYPES } = require('./vocabulary');
const { AgentBudget, roundUsd } = require('./budget');
const { BudgetReservePolicy, BreakerResetPolicy } = require('./policies');

const DEFAULT_AGENTS = Object.freeze([
  {
    id: 'agent-alpha',
    capUsd: 1.0,
    windowMs: 15000,
    maxRequestsPerWindow: 6,
    maxConsecutiveDenials: 5,
  },
  {
    id: 'agent-loop',
    capUsd: 0.30,
    windowMs: 15000,
    maxRequestsPerWindow: 4,
    maxConsecutiveDenials: 4,
  },
]);

class Budgets {
  constructor({ clock, store = null, defaultAgents = DEFAULT_AGENTS } = {}) {
    if (!clock) throw new Error('Budgets: clock capability is required');
    this.clock = clock;
    this.store = store;
    this.defaultAgents = defaultAgents;
    this.ledger = new VersionedEntityLedger({
      persist: store ? rec => store.saveRecord('agent_budgets', rec) : null,
    });
    this.limiters = new Map(); // agentId -> SlidingWindowRateLimiter
    this.reservations = new Map(); // callId -> { agentId, amountUsd, status }
    this.parentNode = null;
    this.nodes = new Map();
    this.closed = false;
  }

  open({ parentNode }) {
    this.parentNode = parentNode;
    this.closed = false;
    return this;
  }

  async restore() {
    if (this.store) {
      const saved = await this.store.listRecords('agent_budgets');
      if (saved && saved.length > 0) {
        this.ledger.restore({ records: saved });
        for (const rec of this.ledger.list()) {
          const budget = AgentBudget.fromSnapshot(rec.data);
          this._ensureLimiter(budget);
          if (!budget.isClosed()) this._syncNode(budget);
        }
        return;
      }
    }
    await this.seedDefaults();
  }

  async seedDefaults() {
    for (const def of this.defaultAgents) {
      if (this.ledger.has(def.id)) continue;
      const budget = new AgentBudget(def.id, { ...def, updatedAt: this.clock.iso() });
      const created = await this.ledger.create(budget.id, budget.toSnapshot());
      if (created.ok) {
        this._ensureLimiter(budget);
        this._syncNode(budget);
      }
    }
  }

  async resetDefaults() {
    this.ledger.restore({ records: [] });
    this.limiters.clear();
    this.reservations.clear();
    this.nodes.clear();
    await this.seedDefaults();
  }

  async close() {
    this.closed = true;
  }

  _ensureLimiter(budget) {
    const existing = this.limiters.get(budget.id);
    if (
      existing &&
      existing.windowMs === budget.windowMs &&
      existing.maxRequests === budget.maxRequestsPerWindow
    ) {
      return existing;
    }
    const limiter = new SlidingWindowRateLimiter({
      clock: this.clock,
      windowMs: budget.windowMs,
      maxRequests: budget.maxRequestsPerWindow,
    });
    this.limiters.set(budget.id, limiter);
    return limiter;
  }

  _syncNode(budget) {
    if (!this.parentNode) return;
    let node = this.nodes.get(budget.id);
    if (!node) {
      node = this.parentNode.child({
        nodeType: NODE_TYPES.BUDGET,
        kind: 'entity',
        title: `Budget: ${budget.id}`,
        payload: { id: budget.id, agentId: budget.id },
      });
      this.nodes.set(budget.id, node);
    }
    const doors = budget.state === 'tripped'
      ? ['Budgets.resetBreaker', 'Budgets.revoke']
      : budget.state === 'revoked'
        ? []
        : ['Budgets.revoke'];
    node.syncState({
      ...budget.toSnapshot(),
      agentId: budget.id,
      progress: budget.utilizationPct(),
      progress_fields: ['progress'],
      doors,
    });
  }

  async _ensureAgent(agentId) {
    const existing = this.ledger.get(agentId);
    if (existing) {
      const budget = AgentBudget.fromSnapshot(existing.data);
      this._ensureLimiter(budget);
      return budget;
    }
    const budget = new AgentBudget(agentId, {
      capUsd: 1.0,
      windowMs: 15000,
      maxRequestsPerWindow: 6,
      maxConsecutiveDenials: 5,
      updatedAt: this.clock.iso(),
    });
    await this.ledger.create(budget.id, budget.toSnapshot());
    this._ensureLimiter(budget);
    this._syncNode(budget);
    return budget;
  }

  actions() {
    return [
      new ActionSpec({
        name: 'Budgets.configure',
        title: 'Configure agent budget and rate limit',
        permission: 'budgets.write',
        input: {
          agentId: { required: true, maxLength: 80 },
          capUsd: { required: true, type: 'number', min: 0.01, max: 100000 },
          windowMs: { type: 'number', integer: true, min: 1000, max: 3600000 },
          maxRequestsPerWindow: { type: 'number', integer: true, min: 1, max: 10000 },
          maxConsecutiveDenials: { type: 'number', integer: true, min: 1, max: 1000 },
        },
        output: ['BudgetConfigured', 'Denied'],
        run: async input => {
          if (this.closed) return denied('budgets territory is closed');
          const existing = this.ledger.get(input.agentId);
          const nowIso = this.clock.iso();
          if (!existing) {
            const budget = new AgentBudget(input.agentId, {
              capUsd: input.capUsd,
              windowMs: input.windowMs ?? 15000,
              maxRequestsPerWindow: input.maxRequestsPerWindow ?? 6,
              maxConsecutiveDenials: input.maxConsecutiveDenials ?? 5,
              updatedAt: nowIso,
            });
            const created = await this.ledger.create(budget.id, budget.toSnapshot());
            if (!created.ok) return denied(created.reason);
            this._ensureLimiter(budget);
            this._syncNode(budget);
            return { kind: 'BudgetConfigured', budget: budget.toSnapshot() };
          }
          const current = AgentBudget.fromSnapshot(existing.data);
          if (current.isClosed()) {
            return denied(`budget for agent "${input.agentId}" is already revoked`);
          }
          const res = await this.ledger.mutate(input.agentId, draft => ({
            ...draft,
            version: draft.version + 1,
            capUsd: roundUsd(input.capUsd),
            windowMs: input.windowMs ?? draft.windowMs,
            maxRequestsPerWindow: input.maxRequestsPerWindow ?? draft.maxRequestsPerWindow,
            maxConsecutiveDenials: input.maxConsecutiveDenials ?? draft.maxConsecutiveDenials,
            updatedAt: nowIso,
          }));
          if (!res.ok) return denied(res.reason);
          const updated = AgentBudget.fromSnapshot(res.record.data);
          this._ensureLimiter(updated);
          this._syncNode(updated);
          return { kind: 'BudgetConfigured', budget: updated.toSnapshot() };
        },
      }),

      new ActionSpec({
        name: 'Budgets.resetBreaker',
        title: 'Reset budget circuit breaker',
        permission: 'budgets.write',
        input: {
          agentId: { required: true, fromNode: true, maxLength: 80 },
          newCapUsd: { type: 'number', min: 0.01, max: 100000 },
        },
        output: ['BreakerReset', 'Denied'],
        run: async (input, ctx) => {
          if (this.closed) return denied('budgets territory is closed');
          const existing = this.ledger.get(input.agentId);
          if (!existing) return denied(`budget for agent "${input.agentId}" not found`);
          const current = AgentBudget.fromSnapshot(existing.data);
          const policy = BreakerResetPolicy.check(current, ctx?.actor);
          if (!policy.ok) return denied(policy.reason);

          const nowIso = this.clock.iso();
          const res = await this.ledger.mutate(input.agentId, draft => {
            const entity = AgentBudget.fromSnapshot(draft);
            entity.apply('resetBreaker', {
              actorId: ctx?.actor?.id || ctx?.actor?.name || 'operator',
              nowIso,
            });
            entity.spentUsd = 0;
            entity.throttleCount = 0;
            if (input.newCapUsd !== undefined) entity.capUsd = roundUsd(input.newCapUsd);
            return entity.toSnapshot();
          });
          if (!res.ok) return denied(res.reason);
          const updated = AgentBudget.fromSnapshot(res.record.data);
          const limiter = this._ensureLimiter(updated);
          limiter.reset(updated.id);
          this._syncNode(updated);
          return { kind: 'BreakerReset', budget: updated.toSnapshot() };
        },
      }),

      new ActionSpec({
        name: 'Budgets.revoke',
        title: 'Revoke agent budget',
        permission: 'budgets.write',
        input: {
          agentId: { required: true, fromNode: true, maxLength: 80 },
          reason: { maxLength: 200 },
        },
        output: ['BudgetRevoked', 'Denied'],
        run: async (input, ctx) => {
          if (this.closed) return denied('budgets territory is closed');
          if (!['operator', 'admin'].includes(ctx?.actor?.role || '')) {
            return denied('RevokeDenied: budget revocation is restricted to operator/admin roles');
          }
          const existing = this.ledger.get(input.agentId);
          if (!existing) return denied(`budget for agent "${input.agentId}" not found`);
          const nowIso = this.clock.iso();
          const res = await this.ledger.mutate(input.agentId, draft => {
            const entity = AgentBudget.fromSnapshot(draft);
            entity.apply('revoke', {
              reason: input.reason || 'revoked by operator',
              actorId: ctx?.actor?.id || ctx?.actor?.name || 'operator',
              nowIso,
            });
            return entity.toSnapshot();
          });
          if (!res.ok) return denied(res.reason);
          const updated = AgentBudget.fromSnapshot(res.record.data);
          this._syncNode(updated);
          return { kind: 'BudgetRevoked', budget: updated.toSnapshot() };
        },
      }),

      new ActionSpec({
        name: 'Budgets.inspect',
        kind: 'query',
        title: 'Inspect agent budget',
        permission: 'budgets.read',
        input: {
          agentId: { required: true, maxLength: 80 },
        },
        output: ['Budget', 'NotFound'],
        run: async input => {
          const rec = this.ledger.get(input.agentId);
          if (!rec) return { kind: 'NotFound', agentId: input.agentId };
          const budget = AgentBudget.fromSnapshot(rec.data);
          const limiter = this._ensureLimiter(budget);
          return {
            kind: 'Budget',
            budget: budget.toSnapshot(),
            rateWindow: limiter.peek(budget.id),
          };
        },
      }),

      new ActionSpec({
        name: 'Budgets.listBudgets',
        kind: 'query',
        title: 'List agent budgets',
        permission: 'budgets.read',
        input: {},
        output: ['BudgetList'],
        run: async () => ({
          kind: 'BudgetList',
          budgets: this.ledger.list().map(rec => {
            const budget = AgentBudget.fromSnapshot(rec.data);
            const limiter = this._ensureLimiter(budget);
            return { ...budget.toSnapshot(), rateWindow: limiter.peek(budget.id) };
          }),
        }),
      }),

      new ActionSpec({
        name: 'Budgets.checkAndReserve',
        title: 'Internal rate-limit check and budget reservation',
        permission: 'budgets.internal',
        internal: true,
        input: {
          callId: { required: true, maxLength: 120 },
          agentId: { required: true, maxLength: 80 },
          costUsd: { required: true, type: 'number', min: 0, max: 10000 },
        },
        output: ['Reserved', 'Blocked', 'Denied'],
        run: async input => {
          if (this.closed) return denied('budgets territory is closed');
          const existingRes = this.reservations.get(input.callId);
          if (existingRes && existingRes.status === 'reserved') {
            const rec = this.ledger.get(input.agentId);
            return {
              kind: 'Reserved',
              callId: input.callId,
              amountUsd: existingRes.amountUsd,
              budget: rec ? rec.data : null,
              idempotent: true,
            };
          }

          let budget = await this._ensureAgent(input.agentId);
          const limiter = this._ensureLimiter(budget);
          const nowIso = this.clock.iso();

          // Check C17a only if agent is not tripped/revoked
          const peekVerdict = limiter.peek(budget.id);
          if (budget.state === 'throttled' && peekVerdict.allowed) {
            const recov = await this.ledger.mutate(budget.id, draft => {
              const entity = AgentBudget.fromSnapshot(draft);
              entity.apply('recoverWindow', { nowIso });
              return entity.toSnapshot();
            });
            if (recov.ok) {
              budget = AgentBudget.fromSnapshot(recov.record.data);
              this._syncNode(budget);
            }
          }

          // Evaluate policy before consuming a window slot if already tripped/revoked or cap exceeded
          const preCheck = BudgetReservePolicy.check(budget, peekVerdict, input.costUsd);
          if (preCheck.action === 'deny') {
            return {
              kind: 'Blocked',
              code: preCheck.code,
              reason: preCheck.reason,
              budget: budget.toSnapshot(),
            };
          }

          if (preCheck.action === 'trip') {
            const tripped = await this.ledger.mutate(budget.id, draft => {
              const entity = AgentBudget.fromSnapshot(draft);
              entity.apply('tripBreaker', { reason: preCheck.reason, nowIso });
              return entity.toSnapshot();
            });
            const nextBudget = tripped.ok ? AgentBudget.fromSnapshot(tripped.record.data) : budget;
            this._syncNode(nextBudget);
            return {
              kind: 'Blocked',
              code: preCheck.code,
              reason: preCheck.reason,
              budget: nextBudget.toSnapshot(),
            };
          }

          // Record request in C17a sliding window
          const rateVerdict = limiter.checkAndConsume(budget.id);
          const verdict = BudgetReservePolicy.check(budget, rateVerdict, input.costUsd);

          if (verdict.action === 'throttle') {
            const mutated = await this.ledger.mutate(budget.id, draft => {
              const entity = AgentBudget.fromSnapshot(draft);
              if (entity.state === 'healthy') {
                entity.apply('hitRateLimit', { reason: verdict.reason, nowIso });
              } else {
                entity.throttleCount += 1;
                entity.lastThrottleReason = verdict.reason;
                entity.updatedAt = nowIso;
                entity.version += 1;
              }
              return entity.toSnapshot();
            });
            const nextBudget = mutated.ok ? AgentBudget.fromSnapshot(mutated.record.data) : budget;
            this._syncNode(nextBudget);
            return {
              kind: 'Blocked',
              code: verdict.code,
              reason: verdict.reason,
              retryAfterMs: verdict.retryAfterMs,
              budget: nextBudget.toSnapshot(),
            };
          }

          // Reserve amount atomically
          const amount = roundUsd(input.costUsd);
          const reserved = await this.ledger.mutate(budget.id, draft => {
            const entity = AgentBudget.fromSnapshot(draft);
            entity.reservedUsd = roundUsd(entity.reservedUsd + amount);
            entity.updatedAt = nowIso;
            entity.version += 1;
            return entity.toSnapshot();
          });
          if (!reserved.ok) return denied(reserved.reason);
          this.reservations.set(input.callId, { agentId: budget.id, amountUsd: amount, status: 'reserved' });
          const nextBudget = AgentBudget.fromSnapshot(reserved.record.data);
          this._syncNode(nextBudget);
          return {
            kind: 'Reserved',
            callId: input.callId,
            amountUsd: amount,
            budget: nextBudget.toSnapshot(),
          };
        },
      }),

      new ActionSpec({
        name: 'Budgets.commitReserve',
        title: 'Internal commit of reserved budget',
        permission: 'budgets.internal',
        internal: true,
        input: {
          callId: { required: true, maxLength: 120 },
          agentId: { required: true, maxLength: 80 },
        },
        output: ['Committed', 'Noop', 'Denied'],
        run: async input => {
          const entry = this.reservations.get(input.callId);
          if (!entry || entry.status !== 'reserved') {
            return { kind: 'Noop', callId: input.callId };
          }
          const nowIso = this.clock.iso();
          const res = await this.ledger.mutate(entry.agentId, draft => {
            const entity = AgentBudget.fromSnapshot(draft);
            entity.reservedUsd = roundUsd(Math.max(0, entity.reservedUsd - entry.amountUsd));
            entity.spentUsd = roundUsd(entity.spentUsd + entry.amountUsd);
            entity.updatedAt = nowIso;
            entity.version += 1;
            return entity.toSnapshot();
          });
          if (!res.ok) return denied(res.reason);
          entry.status = 'committed';
          const updated = AgentBudget.fromSnapshot(res.record.data);
          this._syncNode(updated);
          return { kind: 'Committed', callId: input.callId, amountUsd: entry.amountUsd, budget: updated.toSnapshot() };
        },
      }),

      new ActionSpec({
        name: 'Budgets.refund',
        title: 'Internal refund of reserved budget (P39)',
        permission: 'budgets.internal',
        internal: true,
        input: {
          callId: { required: true, maxLength: 120 },
          agentId: { required: true, maxLength: 80 },
          reason: { maxLength: 200 },
        },
        output: ['Refunded', 'Noop', 'Denied'],
        run: async input => {
          const entry = this.reservations.get(input.callId);
          if (!entry || entry.status !== 'reserved') {
            return { kind: 'Noop', callId: input.callId };
          }
          const nowIso = this.clock.iso();
          const res = await this.ledger.mutate(entry.agentId, draft => {
            const entity = AgentBudget.fromSnapshot(draft);
            entity.reservedUsd = roundUsd(Math.max(0, entity.reservedUsd - entry.amountUsd));
            entity.updatedAt = nowIso;
            entity.version += 1;
            return entity.toSnapshot();
          });
          if (!res.ok) return denied(res.reason);
          entry.status = 'refunded';
          const updated = AgentBudget.fromSnapshot(res.record.data);
          this._syncNode(updated);
          return {
            kind: 'Refunded',
            callId: input.callId,
            amountUsd: entry.amountUsd,
            reason: input.reason || 'compensation',
            budget: updated.toSnapshot(),
          };
        },
      }),
    ];
  }
}

module.exports = { Budgets, DEFAULT_AGENTS, NAMESPACE };
