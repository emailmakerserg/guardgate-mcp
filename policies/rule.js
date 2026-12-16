// policies/rule.js — PolicyRule entity with declarative ARCS table (L1, P49)
const { ELSE, arc, derive, choose } = require('../frame/arcs');

const ARCS = Object.freeze([
  arc('activate', 'activate', ['draft'], ELSE, 'active', 'RuleActivated', (_, facts) => ({
    updatedAt: facts.nowIso || null,
  })),
  arc('pause', 'pause', ['active'], ELSE, 'paused', 'RulePaused', (_, facts) => ({
    pauseReason: facts.reason || null,
    updatedAt: facts.nowIso || null,
  })),
  arc('resume', 'resume', ['paused'], ELSE, 'active', 'RuleResumed', (_, facts) => ({
    pauseReason: null,
    updatedAt: facts.nowIso || null,
  })),
  arc('retire', 'retire', ['draft', 'active', 'paused'], ELSE, 'retired', 'RuleRetired', (_, facts) => ({
    retiredReason: facts.reason || null,
    updatedAt: facts.nowIso || null,
  })),
]);

const AUTOMATON = derive(ARCS);

class PolicyRule {
  constructor(id, spec = {}) {
    this.id = String(id);
    this.state = spec.state || 'draft';
    this.version = Number.isInteger(spec.version) ? spec.version : 1;
    this.toolPattern = String(spec.toolPattern || '');
    this.action = String(spec.action || 'deny');
    this.riskClass = String(spec.riskClass || 'medium');
    this.approvalTimeoutMs = Number.isFinite(spec.approvalTimeoutMs) ? spec.approvalTimeoutMs : 30000;
    this.priority = Number.isInteger(spec.priority) ? spec.priority : 100;
    this.description = String(spec.description || '');
    this.pauseReason = spec.pauseReason || null;
    this.retiredReason = spec.retiredReason || null;
    this.createdAt = spec.createdAt || null;
    this.updatedAt = spec.updatedAt || null;
  }

  isClosed() {
    return AUTOMATON.terminal.includes(this.state);
  }

  apply(input, facts = {}) {
    const chosen = choose(AUTOMATON, this.state, input, this, facts);
    if (!chosen) {
      throw new Error(`PolicyRule(${this.id}): transition "${input}" is forbidden from state "${this.state}"`);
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
      toolPattern: this.toolPattern,
      action: this.action,
      riskClass: this.riskClass,
      approvalTimeoutMs: this.approvalTimeoutMs,
      priority: this.priority,
      description: this.description,
      pauseReason: this.pauseReason,
      retiredReason: this.retiredReason,
      createdAt: this.createdAt,
      updatedAt: this.updatedAt,
    };
  }

  static fromSnapshot(snap) {
    return new PolicyRule(snap.id, snap);
  }
}

module.exports = { ARCS, AUTOMATON, PolicyRule };
