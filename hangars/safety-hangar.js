// hangars/safety-hangar.js — L4 read-only Safety & Compliance Hangar (MSI-8, P38, P40)

class SafetyComplianceHangar {
  constructor(tree, { clock, windowMs = 60000, maxRecentViolations = 20 } = {}) {
    if (!tree || typeof tree.subscribe !== 'function') {
      throw new Error('SafetyComplianceHangar: tree capability with subscribe() is required');
    }
    if (!clock || typeof clock.nowMs !== 'function') {
      throw new Error('SafetyComplianceHangar: clock capability with nowMs() is required');
    }
    this.tree = tree;
    this.clock = clock;
    this.windowMs = windowMs;
    this.maxRecentViolations = maxRecentViolations;
    this.lossDeclaration = Object.freeze({
      hangar: 'SafetyComplianceHangar',
      windowMs,
      maxRecentViolations,
      droppedFields: Object.freeze(['args', 'result', 'rawPayload']),
      summary: `Sliding window ${Math.round(windowMs / 1000)}s; retains counters and last ${maxRecentViolations} incidents without argument payloads (P40)`,
    });
    this.off = null;
    this._resetState();
  }

  _resetState() {
    this.destructiveSeen = new Set(); // callId
    this.denialSeen = new Set();      // callId
    this.timeoutSeen = new Set();     // callId
    this.fourEyesCountByCall = new Map(); // callId -> count
    this.destructiveEvents = []; // number[] (timestamps ms)
    this.policyDenialEvents = [];
    this.fourEyesEvents = [];
    this.timeoutEvents = [];
    this.awaitingCalls = new Map(); // callId -> { requestedAtMs, timeoutMs, toolName, agentId }
    this.recentViolations = [];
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

  _recordViolation(kind, node, detail) {
    this.recentViolations.push(Object.freeze({
      ts: this.clock.iso(),
      tsMs: this.clock.nowMs(),
      kind,
      callId: node?.payload?.callId || node?.nodeId || 'unknown',
      toolName: node?.payload?.toolName || null,
      agentId: node?.payload?.agentId || null,
      detail: String(detail || ''),
    }));
    if (this.recentViolations.length > this.maxRecentViolations) {
      this.recentViolations = this.recentViolations.slice(-this.maxRecentViolations);
    }
  }

  _onEvent(event) {
    try {
      const { action, node } = event;
      if (!node || node.namespace !== 'gateway' || node.nodeType !== 'ToolInvocation') return;
      const p = node.payload || {};
      const callId = p.callId || node.nodeId;
      const nowMs = this.clock.nowMs();

      if (action === 'forgotten') {
        this.awaitingCalls.delete(callId);
        return;
      }

      // 1. Track awaiting_human calls
      if (node.status === 'awaiting_human') {
        if (!this.awaitingCalls.has(callId)) {
          this.awaitingCalls.set(callId, {
            requestedAtMs: nowMs,
            timeoutMs: Number.isFinite(p.approvalTimeoutMs) && p.approvalTimeoutMs > 0 ? p.approvalTimeoutMs : 30000,
            toolName: p.toolName || null,
            agentId: p.agentId || null,
          });
        }
      } else {
        this.awaitingCalls.delete(callId);
      }

      // 2. Destructive call attempt (blocked or intercepted by HITL)
      if (
        p.riskClass === 'destructive' &&
        ['blocked', 'awaiting_human', 'rejected_by_human', 'timed_out'].includes(node.status) &&
        !this.destructiveSeen.has(callId)
      ) {
        this.destructiveSeen.add(callId);
        this.destructiveEvents.push(nowMs);
        this._recordViolation('destructive_attempt', node, `${p.toolName} (${node.status})`);
      }

      // 3. Policy denial (PolicyDenied, distinct from budget RateLimited/BreakerTripped)
      if (node.status === 'blocked' && p.blockCode === 'PolicyDenied' && !this.denialSeen.has(callId)) {
        this.denialSeen.add(callId);
        this.policyDenialEvents.push(nowMs);
        this._recordViolation('policy_denied', node, p.error || 'PolicyDenied');
      }

      // 4. FourEyesApprovalPolicy bypass attempt
      const feCount = Number.isInteger(p.fourEyesViolations) ? p.fourEyesViolations : 0;
      const prevFe = this.fourEyesCountByCall.get(callId) || 0;
      if (feCount > prevFe) {
        this.fourEyesCountByCall.set(callId, feCount);
        const delta = feCount - prevFe;
        for (let i = 0; i < delta; i += 1) {
          this.fourEyesEvents.push(nowMs);
        }
        this._recordViolation('four_eyes_bypass', node, p.lastFourEyesViolation?.reason || 'FourEyesPolicyDenied');
      }

      // 5. Expired approval wait (timed_out)
      if (node.status === 'timed_out' && !this.timeoutSeen.has(callId)) {
        this.timeoutSeen.add(callId);
        this.timeoutEvents.push(nowMs);
        this._recordViolation('approval_timed_out', node, p.error || 'timed_out');
      }
    } catch (_) {
      // read-only observer must never crash ProcessTree
    }
  }

  _prune(nowMs) {
    const cutoff = nowMs - this.windowMs;
    this.destructiveEvents = this.destructiveEvents.filter(t => t > cutoff);
    this.policyDenialEvents = this.policyDenialEvents.filter(t => t > cutoff);
    this.fourEyesEvents = this.fourEyesEvents.filter(t => t > cutoff);
    this.timeoutEvents = this.timeoutEvents.filter(t => t > cutoff);
  }

  evaluate() {
    const nowMs = this.clock.nowMs();
    this._prune(nowMs);

    let staleAwaitingCount = 0;
    for (const item of this.awaitingCalls.values()) {
      if (nowMs - item.requestedAtMs >= item.timeoutMs * 0.5) {
        staleAwaitingCount += 1;
      }
    }

    const destructiveAttempts = this.destructiveEvents.length;
    const policyDenials = this.policyDenialEvents.length;
    const fourEyesViolations = this.fourEyesEvents.length;
    const timedOutCalls = this.timeoutEvents.length;
    const awaitingCount = this.awaitingCalls.size;

    let level = 'Quiet';
    const reasons = [];

    if (destructiveAttempts >= 2) {
      level = 'Breach';
      reasons.push(`>= 2 destructive attempts in window (${destructiveAttempts})`);
    }
    if (fourEyesViolations >= 1) {
      level = 'Breach';
      reasons.push(`FourEyesApprovalPolicy bypass attempt (${fourEyesViolations})`);
    }
    if (timedOutCalls >= 1) {
      level = 'Breach';
      reasons.push(`expired C09 approval wait timed_out (${timedOutCalls})`);
    }

    if (level === 'Quiet') {
      if (awaitingCount >= 1) {
        level = 'Notice';
        reasons.push(`calls queued for 4-eyes approval: ${awaitingCount}`);
      }
      if (policyDenials >= 1) {
        level = 'Notice';
        reasons.push(`policy denials in window: ${policyDenials}`);
      }
      if (destructiveAttempts === 1) {
        level = 'Notice';
        reasons.push('single destructive call attempt');
      }
      if (staleAwaitingCount >= 1) {
        level = 'Notice';
        reasons.push(`stalled waits > 50% of timeout: ${staleAwaitingCount}`);
      }
    }

    return Object.freeze({
      hangar: 'SafetyComplianceHangar',
      level,
      reasons: Object.freeze(reasons),
      lossDeclaration: this.lossDeclaration,
      counters: Object.freeze({
        destructiveAttempts,
        policyDenials,
        fourEyesViolations,
        timedOutCalls,
        awaitingCount,
        staleAwaitingCount,
      }),
      recentViolations: Object.freeze([...this.recentViolations]),
      evaluatedAt: this.clock.iso(),
    });
  }
}

module.exports = { SafetyComplianceHangar };
