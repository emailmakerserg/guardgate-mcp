// gateway/invocation.js — ToolInvocation entity with 9-state ARCS automaton (L1, P49)
const { ELSE, arc, derive, choose } = require('../frame/arcs');

const ARCS = Object.freeze([
  arc('deny', 'deny', ['received'], ELSE, 'blocked', 'CallBlocked', (_, facts) => ({
    blockCode: facts.code || 'PolicyDenied',
    error: facts.reason || 'blocked',
    updatedAt: facts.nowIso || null,
  })),
  arc('requestApproval', 'requestApproval', ['received'], ELSE, 'awaiting_human', 'ApprovalRequested', (_, facts) => ({
    approvalTimeoutMs: facts.approvalTimeoutMs ?? 30000,
    approvalRequestedAt: facts.nowIso || null,
    updatedAt: facts.nowIso || null,
  })),
  arc('dispatch', 'dispatch', ['received'], ELSE, 'executing', 'CallDispatched', (_, facts) => ({
    updatedAt: facts.nowIso || null,
  })),
  arc('approve', 'approve', ['awaiting_human'], ELSE, 'executing', 'CallApproved', (_, facts) => ({
    approvedBy: facts.approvedBy || null,
    approvalNote: facts.note || null,
    updatedAt: facts.nowIso || null,
  })),
  arc('reject', 'reject', ['awaiting_human'], ELSE, 'rejected_by_human', 'CallRejected', (_, facts) => ({
    rejectedBy: facts.rejectedBy || null,
    error: facts.reason || 'rejected_by_human',
    refunded: Boolean(facts.refunded),
    updatedAt: facts.nowIso || null,
  })),
  arc('expire', 'expire', ['awaiting_human'], ELSE, 'timed_out', 'ApprovalTimedOut', (_, facts) => ({
    error: facts.reason || 'approval_timed_out',
    refunded: Boolean(facts.refunded),
    updatedAt: facts.nowIso || null,
  })),
  arc('complete', 'complete', ['executing'], ELSE, 'succeeded', 'CallSucceeded', (_, facts) => ({
    result: facts.result ?? null,
    redactedCount: facts.redactedCount ?? 0,
    redactedTypes: facts.redactedTypes ?? [],
    upstreamLatencyMs: facts.upstreamLatencyMs ?? 0,
    committed: Boolean(facts.committed),
    updatedAt: facts.nowIso || null,
  })),
  arc('fail', 'fail', ['executing'], ELSE, 'failed', 'CallFailed', (_, facts) => ({
    error: facts.reason || 'upstream_failed',
    refunded: Boolean(facts.refunded),
    updatedAt: facts.nowIso || null,
  })),
  arc('abort', 'abort', ['received', 'awaiting_human', 'executing'], ELSE, 'aborted', 'CallAborted', (_, facts) => ({
    error: facts.reason || 'aborted',
    refunded: Boolean(facts.refunded),
    updatedAt: facts.nowIso || null,
  })),
]);

const AUTOMATON = derive(ARCS);

class ToolInvocation {
  constructor(id, spec = {}) {
    this.id = String(id);
    this.callId = this.id;
    this.state = spec.state || 'received';
    this.version = Number.isInteger(spec.version) ? spec.version : 1;
    this.agentId = String(spec.agentId || 'agent-alpha');
    this.serverId = String(spec.serverId || 'sandbox-mcp');
    this.toolName = String(spec.toolName || '');
    this.args = spec.args && typeof spec.args === 'object' ? spec.args : {};
    this.requestedBy = String(spec.requestedBy || this.agentId);
    this.estimatedCostUsd = Number.isFinite(spec.estimatedCostUsd) ? spec.estimatedCostUsd : 0;
    this.riskClass = spec.riskClass || 'low';
    this.policyDecision = spec.policyDecision || null;
    this.policyReason = spec.policyReason || null;
    this.ruleId = spec.ruleId || null;
    this.approvalTimeoutMs = spec.approvalTimeoutMs || 0;
    this.approvalRequestedAt = spec.approvalRequestedAt || null;
    this.approvedBy = spec.approvedBy || null;
    this.approvalNote = spec.approvalNote || null;
    this.rejectedBy = spec.rejectedBy || null;
    this.blockCode = spec.blockCode || null;
    this.result = spec.result ?? null;
    this.error = spec.error || null;
    this.redactedCount = spec.redactedCount || 0;
    this.redactedTypes = Array.isArray(spec.redactedTypes) ? spec.redactedTypes : [];
    this.upstreamLatencyMs = spec.upstreamLatencyMs || 0;
    this.committed = Boolean(spec.committed);
    this.refunded = Boolean(spec.refunded);
    this.fourEyesViolations = Number.isInteger(spec.fourEyesViolations) ? spec.fourEyesViolations : 0;
    this.lastFourEyesViolation = spec.lastFourEyesViolation || null;
    this.createdAt = spec.createdAt || null;
    this.updatedAt = spec.updatedAt || null;
  }

  isClosed() {
    return AUTOMATON.terminal.includes(this.state);
  }

  apply(input, facts = {}) {
    const chosen = choose(AUTOMATON, this.state, input, this, facts);
    if (!chosen) {
      throw new Error(`ToolInvocation(${this.id}): transition "${input}" is forbidden from state "${this.state}"`);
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
      callId: this.callId,
      state: this.state,
      version: this.version,
      agentId: this.agentId,
      serverId: this.serverId,
      toolName: this.toolName,
      args: this.args,
      requestedBy: this.requestedBy,
      estimatedCostUsd: this.estimatedCostUsd,
      riskClass: this.riskClass,
      policyDecision: this.policyDecision,
      policyReason: this.policyReason,
      ruleId: this.ruleId,
      approvalTimeoutMs: this.approvalTimeoutMs,
      approvalRequestedAt: this.approvalRequestedAt,
      approvedBy: this.approvedBy,
      approvalNote: this.approvalNote,
      rejectedBy: this.rejectedBy,
      blockCode: this.blockCode,
      result: this.result,
      error: this.error,
      redactedCount: this.redactedCount,
      redactedTypes: [...this.redactedTypes],
      upstreamLatencyMs: this.upstreamLatencyMs,
      committed: this.committed,
      refunded: this.refunded,
      fourEyesViolations: this.fourEyesViolations,
      lastFourEyesViolation: this.lastFourEyesViolation,
      createdAt: this.createdAt,
      updatedAt: this.updatedAt,
    };
  }

  static fromSnapshot(snap) {
    return new ToolInvocation(snap.id, snap);
  }
}

module.exports = { ARCS, AUTOMATON, ToolInvocation };
