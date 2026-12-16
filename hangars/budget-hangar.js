// hangars/budget-hangar.js — L4 read-only Budget, Rate-Limit & Upstream Silence Hangar (MSI-8, P38, P40)

class BudgetRunawayHangar {
  constructor(tree, { clock, windowMs = 60000, upstreamSilenceMs = 120000, maxAgentsTracked = 50 } = {}) {
    if (!tree || typeof tree.subscribe !== 'function') {
      throw new Error('BudgetRunawayHangar: tree capability with subscribe() is required');
    }
    if (!clock || typeof clock.nowMs !== 'function') {
      throw new Error('BudgetRunawayHangar: clock capability with nowMs() is required');
    }
    this.tree = tree;
    this.clock = clock;
    this.windowMs = windowMs;
    this.upstreamSilenceMs = upstreamSilenceMs;
    this.maxAgentsTracked = maxAgentsTracked;
    this.lossDeclaration = Object.freeze({
      hangar: 'BudgetRunawayHangar',
      windowMs,
      upstreamSilenceMs,
      maxAgentsTracked,
      droppedFields: Object.freeze(['args', 'result', 'perCallHistory']),
      summary: `Sliding window ${Math.round(windowMs / 1000)}s, upstream silence SLA ${Math.round(upstreamSilenceMs / 1000)}s; retains per-agentId aggregates only (P40)`,
    });
    this.off = null;
    this._resetState();
  }

  _resetState() {
    this.agents = new Map(); // agentId -> summary
    this.prevThrottleCount = new Map(); // agentId -> number
    this.throttleEvents = []; // number[] (timestamps ms)
    this.inFlightUpstream = new Map(); // callId -> startedAtMs
    this.lastUpstreamResponseMs = null;
  }

  reset() {
    this._resetState();
  }

  attach() {
    if (this.off) return this;
    this.off = this.tree.subscribe(evt => this._onEvent(evt));
    return this;
  }

  detach() {
    if (this.off) this.off();
    this.off = null;
    return this;
  }

  _onEvent(event) {
    try {
      const { action, node } = event;
      if (!node) return;
      const nowMs = this.clock.nowMs();
      const p = node.payload || {};

      // 1. Budgets territory events
      if (node.namespace === 'budgets' && node.nodeType === 'AgentBudget') {
        const agentId = p.agentId || p.id || node.nodeId;
        if (action === 'forgotten') {
          this.agents.delete(agentId);
          return;
        }
        const prevCount = this.prevThrottleCount.get(agentId) || 0;
        const currCount = Number.isInteger(p.throttleCount) ? p.throttleCount : 0;
        if (currCount > prevCount) {
          for (let i = 0; i < currCount - prevCount; i += 1) {
            this.throttleEvents.push(nowMs);
          }
          this.prevThrottleCount.set(agentId, currCount);
        } else if (currCount < prevCount) {
          // Counter reset after resetBreaker
          this.prevThrottleCount.set(agentId, currCount);
        }

        if (this.agents.size >= this.maxAgentsTracked && !this.agents.has(agentId)) {
          const oldestKey = this.agents.keys().next().value;
          if (oldestKey) this.agents.delete(oldestKey);
        }
        this.agents.set(agentId, Object.freeze({
          agentId,
          state: node.status,
          capUsd: Number(p.capUsd) || 0,
          spentUsd: Number(p.spentUsd) || 0,
          reservedUsd: Number(p.reservedUsd) || 0,
          utilizationPct: Number(p.utilizationPct) || 0,
          throttleCount: currCount,
          tripReason: p.tripReason || null,
        }));
        return;
      }

      // 2. Track upstream activity and silence via gateway ToolInvocation
      if (node.namespace === 'gateway' && node.nodeType === 'ToolInvocation') {
        const callId = p.callId || node.nodeId;
        if (action === 'forgotten') {
          this.inFlightUpstream.delete(callId);
          return;
        }
        if (node.status === 'executing') {
          this.inFlightUpstream.set(callId, nowMs);
          if (this.lastUpstreamResponseMs === null) {
            this.lastUpstreamResponseMs = nowMs;
          }
        } else if (['succeeded', 'failed', 'aborted'].includes(node.status)) {
          this.inFlightUpstream.delete(callId);
          if (node.status === 'succeeded' || node.status === 'failed') {
            this.lastUpstreamResponseMs = nowMs;
          }
        }
      }
    } catch (_) {
      // read-only observer must never crash ProcessTree
    }
  }

  _prune(nowMs) {
    const cutoff = nowMs - this.windowMs;
    this.throttleEvents = this.throttleEvents.filter(t => t > cutoff);
  }

  evaluate() {
    const nowMs = this.clock.nowMs();
    this._prune(nowMs);

    const agentList = [...this.agents.values()];
    const trippedAgents = agentList.filter(a => a.state === 'tripped' || a.state === 'revoked');
    const throttledAgents = agentList.filter(a => a.state === 'throttled');
    const highUtilAgents = agentList.filter(a => a.utilizationPct >= 70);
    const maxUtilizationPct = agentList.reduce((m, a) => Math.max(m, a.utilizationPct), 0);
    const throttledInWindow = this.throttleEvents.length;

    let silenceMs = 0;
    let upstreamSilent = false;
    if (this.lastUpstreamResponseMs !== null) {
      silenceMs = Math.max(0, nowMs - this.lastUpstreamResponseMs);
      if (silenceMs > this.upstreamSilenceMs) upstreamSilent = true;
    }
    for (const startedAt of this.inFlightUpstream.values()) {
      const waitMs = Math.max(0, nowMs - startedAt);
      if (waitMs > this.upstreamSilenceMs) {
        upstreamSilent = true;
        silenceMs = Math.max(silenceMs, waitMs);
      }
    }

    let level = 'Quiet';
    const reasons = [];

    if (trippedAgents.length > 0) {
      level = 'Breach';
      reasons.push(`circuit breaker tripped/revoked for agents: ${trippedAgents.map(a => `${a.agentId}(${a.state})`).join(', ')}`);
    }
    if (throttledInWindow >= 3) {
      level = 'Breach';
      reasons.push(`burst of C17a rate-limit rejections in window: ${throttledInWindow}`);
    }
    if (upstreamSilent) {
      level = 'Breach';
      reasons.push(`upstream silent for ${Math.round(silenceMs / 1000)}s > SLA ${Math.round(this.upstreamSilenceMs / 1000)}s`);
    }

    if (level === 'Quiet') {
      if (throttledAgents.length > 0 || throttledInWindow >= 1) {
        level = 'Notice';
        reasons.push(`single C17a rate-limit hit (${throttledInWindow})`);
      }
      if (highUtilAgents.length > 0) {
        level = 'Notice';
        reasons.push(`budget utilization >= 70% (${maxUtilizationPct}%)`);
      }
    }

    return Object.freeze({
      hangar: 'BudgetRunawayHangar',
      level,
      reasons: Object.freeze(reasons),
      lossDeclaration: this.lossDeclaration,
      counters: Object.freeze({
        trackedAgents: agentList.length,
        trippedCount: trippedAgents.length,
        throttledCount: throttledAgents.length,
        throttledInWindow,
        maxUtilizationPct,
        inFlightUpstream: this.inFlightUpstream.size,
        upstreamSilent,
        upstreamSilenceMs: silenceMs,
      }),
      agents: Object.freeze(agentList),
      evaluatedAt: this.clock.iso(),
    });
  }
}

module.exports = { BudgetRunawayHangar };
