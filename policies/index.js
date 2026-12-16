// policies/index.js — policies territory (L2, C05 + C65 + ActionSpec)
const { ActionSpec, denied } = require('../frame/action-spec');
const { VersionedEntityLedger } = require('../components/C05');
const { NAMESPACE, NODE_TYPES, ACTIONS, RISK_CLASSES } = require('./vocabulary');
const { PolicyRule } = require('./rule');
const { RuleSchemaPolicy, createDefaultDecisionTable, ToolCallGuardPolicy } = require('./policies');

const DEFAULT_RULES = Object.freeze([
  {
    id: 'rule-shell-deny',
    toolPattern: 'exec_shell*',
    action: 'deny',
    riskClass: 'destructive',
    approvalTimeoutMs: 0,
    priority: 1,
    state: 'active',
    description: 'Deny direct shell execution from AI agents',
  },
  {
    id: 'rule-prod-drop-hitl',
    toolPattern: 'drop_*',
    action: 'require_approval',
    riskClass: 'destructive',
    approvalTimeoutMs: 30000,
    priority: 5,
    state: 'active',
    description: 'Destructive table drops require manual 4-eyes HITL approval (C09)',
  },
  {
    id: 'rule-safe-read',
    toolPattern: 'search_*',
    action: 'allow',
    riskClass: 'low',
    approvalTimeoutMs: 0,
    priority: 10,
    state: 'active',
    description: 'Allow safe documentation read access',
  },
  {
    id: 'rule-analytics-read',
    toolPattern: 'query_*',
    action: 'allow',
    riskClass: 'low',
    approvalTimeoutMs: 0,
    priority: 15,
    state: 'active',
    description: 'Allow read-only analytics queries',
  },
  {
    id: 'rule-export-pii',
    toolPattern: 'export_*',
    action: 'allow',
    riskClass: 'medium',
    approvalTimeoutMs: 0,
    priority: 20,
    state: 'active',
    description: 'Allow export only with mandatory PII response redaction',
  },
]);

class Policies {
  constructor({ clock, store = null, defaultRules = DEFAULT_RULES } = {}) {
    if (!clock) throw new Error('Policies: clock capability is required');
    this.clock = clock;
    this.store = store;
    this.defaultRules = defaultRules;
    this.decisionTable = createDefaultDecisionTable();
    this.ledger = new VersionedEntityLedger({
      persist: store ? rec => store.saveRecord('policy_rules', rec) : null,
    });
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
      const saved = await this.store.listRecords('policy_rules');
      if (saved && saved.length > 0) {
        this.ledger.restore({ records: saved });
        for (const rec of this.ledger.list()) {
          const rule = PolicyRule.fromSnapshot(rec.data);
          if (!rule.isClosed()) this._syncNode(rule);
        }
        return;
      }
    }
    await this.seedDefaults();
  }

  async seedDefaults() {
    for (const def of this.defaultRules) {
      if (this.ledger.has(def.id)) continue;
      const nowIso = this.clock.iso();
      const rule = new PolicyRule(def.id, { ...def, createdAt: nowIso, updatedAt: nowIso });
      const created = await this.ledger.create(rule.id, rule.toSnapshot());
      if (created.ok) this._syncNode(rule);
    }
  }

  async resetDefaults() {
    this.ledger.restore({ records: [] });
    this.nodes.clear();
    await this.seedDefaults();
  }

  async close() {
    this.closed = true;
  }

  _syncNode(rule) {
    if (!this.parentNode) return;
    let node = this.nodes.get(rule.id);
    if (!node) {
      node = this.parentNode.child({
        nodeType: NODE_TYPES.RULE,
        kind: 'entity',
        title: `${rule.toolPattern} → ${rule.action}`,
        payload: { id: rule.id },
      });
      this.nodes.set(rule.id, node);
    }
    const doors = rule.state === 'draft'
      ? ['Policies.activate', 'Policies.retire']
      : rule.state === 'active'
        ? ['Policies.pause', 'Policies.retire']
        : rule.state === 'paused'
          ? ['Policies.resume', 'Policies.retire']
          : [];
    node.syncState({
      ...rule.toSnapshot(),
      doors,
    });
  }

  _activeRules() {
    return this.ledger.list()
      .map(rec => PolicyRule.fromSnapshot(rec.data))
      .filter(r => r.state === 'active');
  }

  _getRule(id) {
    const rec = this.ledger.get(id);
    return rec ? { rec, rule: PolicyRule.fromSnapshot(rec.data) } : null;
  }

  async _transition(id, input, { expectedVersion = null, reason = null } = {}) {
    if (this.closed) return denied('policies territory is closed');
    const found = this._getRule(id);
    if (!found) return denied(`rule "${id}" not found`);
    const nowIso = this.clock.iso();
    let step;
    const res = await this.ledger.mutate(id, draft => {
      const entity = PolicyRule.fromSnapshot(draft);
      step = entity.apply(input, { reason, nowIso });
      return entity.toSnapshot();
    }, { expectedVersion });
    if (!res.ok) return denied(res.reason);
    const updated = PolicyRule.fromSnapshot(res.record.data);
    this._syncNode(updated);
    return { kind: 'RuleUpdated', rule: updated.toSnapshot(), version: res.record.version, step };
  }

  actions() {
    return [
      new ActionSpec({
        name: 'Policies.upsertRule',
        title: 'Create or update policy rule',
        permission: 'policies.write',
        input: {
          id: { required: true, maxLength: 80 },
          toolPattern: { required: true, maxLength: 120 },
          action: { required: true, oneOf: ACTIONS },
          riskClass: { oneOf: RISK_CLASSES },
          approvalTimeoutMs: { type: 'number', integer: true, min: 0, max: 300000 },
          priority: { type: 'number', integer: true, min: 0, max: 10000 },
          description: { maxLength: 240 },
          activateNow: { type: 'boolean' },
        },
        output: ['RuleSaved', 'Denied'],
        run: async input => {
          if (this.closed) return denied('policies territory is closed');
          const check = RuleSchemaPolicy.check(input);
          if (!check.ok) return denied(check.reason);

          const nowIso = this.clock.iso();
          const existing = this._getRule(input.id);
          if (!existing) {
            const rule = new PolicyRule(input.id, {
              toolPattern: input.toolPattern,
              action: input.action,
              riskClass: input.riskClass || 'medium',
              approvalTimeoutMs: input.approvalTimeoutMs ?? 30000,
              priority: input.priority ?? 50,
              description: input.description || '',
              state: input.activateNow ? 'active' : 'draft',
              createdAt: nowIso,
              updatedAt: nowIso,
            });
            const created = await this.ledger.create(rule.id, rule.toSnapshot());
            if (!created.ok) return denied(created.reason);
            this._syncNode(rule);
            return { kind: 'RuleSaved', rule: rule.toSnapshot(), version: created.record.version };
          }

          if (existing.rule.isClosed()) {
            return denied(`rule "${input.id}" is already retired and cannot be modified`);
          }
          const mutated = await this.ledger.mutate(input.id, draft => ({
            ...draft,
            version: draft.version + 1,
            toolPattern: input.toolPattern,
            action: input.action,
            riskClass: input.riskClass || draft.riskClass,
            approvalTimeoutMs: input.approvalTimeoutMs ?? draft.approvalTimeoutMs,
            priority: input.priority ?? draft.priority,
            description: input.description ?? draft.description,
            updatedAt: nowIso,
          }));
          if (!mutated.ok) return denied(mutated.reason);
          const updated = PolicyRule.fromSnapshot(mutated.record.data);
          this._syncNode(updated);
          return { kind: 'RuleSaved', rule: updated.toSnapshot(), version: mutated.record.version };
        },
      }),

      new ActionSpec({
        name: 'Policies.activate',
        title: 'Activate rule',
        permission: 'policies.write',
        input: {
          id: { required: true, fromNode: true, maxLength: 80 },
          version: { type: 'number', integer: true, min: 1, fromNode: true },
        },
        output: ['RuleUpdated', 'Denied'],
        run: async input => this._transition(input.id, 'activate', { expectedVersion: input.version ?? null }),
      }),

      new ActionSpec({
        name: 'Policies.pause',
        title: 'Pause rule',
        permission: 'policies.write',
        input: {
          id: { required: true, fromNode: true, maxLength: 80 },
          version: { type: 'number', integer: true, min: 1, fromNode: true },
          reason: { maxLength: 200 },
        },
        output: ['RuleUpdated', 'Denied'],
        run: async input => this._transition(input.id, 'pause', { expectedVersion: input.version ?? null, reason: input.reason }),
      }),

      new ActionSpec({
        name: 'Policies.resume',
        title: 'Resume rule',
        permission: 'policies.write',
        input: {
          id: { required: true, fromNode: true, maxLength: 80 },
          version: { type: 'number', integer: true, min: 1, fromNode: true },
        },
        output: ['RuleUpdated', 'Denied'],
        run: async input => this._transition(input.id, 'resume', { expectedVersion: input.version ?? null }),
      }),

      new ActionSpec({
        name: 'Policies.retire',
        title: 'Retire rule',
        permission: 'policies.write',
        input: {
          id: { required: true, fromNode: true, maxLength: 80 },
          version: { type: 'number', integer: true, min: 1, fromNode: true },
          reason: { maxLength: 200 },
        },
        output: ['RuleUpdated', 'Denied'],
        run: async input => this._transition(input.id, 'retire', { expectedVersion: input.version ?? null, reason: input.reason }),
      }),

      new ActionSpec({
        name: 'Policies.listRules',
        kind: 'query',
        title: 'List policy rules',
        permission: 'policies.read',
        input: {},
        output: ['RuleList'],
        run: async () => ({
          kind: 'RuleList',
          rules: this.ledger.list().map(r => ({ ...r.data, version: r.version })),
          editions: this.decisionTable.listEditions(),
        }),
      }),

      new ActionSpec({
        name: 'Policies.evaluateCall',
        title: 'Internal MCP tool call evaluation',
        permission: 'policies.internal',
        internal: true,
        input: {
          serverId: { required: true, maxLength: 80 },
          toolName: { required: true, maxLength: 120 },
          argsJson: { maxLength: 16000 },
          agentId: { maxLength: 80 },
        },
        output: ['Evaluated', 'Denied'],
        run: async input => {
          if (this.closed) return denied('policies territory is closed');
          let args = {};
          if (input.argsJson) {
            try { args = JSON.parse(input.argsJson); } catch (_) { return denied('argsJson: invalid JSON'); }
          }
          const verdict = ToolCallGuardPolicy.check(
            { serverId: input.serverId, toolName: input.toolName, args, agentId: input.agentId },
            this._activeRules(),
            this.decisionTable,
            this.clock.nowMs(),
          );
          return { kind: 'Evaluated', verdict };
        },
      }),
    ];
  }
}

module.exports = { Policies, DEFAULT_RULES, NAMESPACE };
