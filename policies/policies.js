// policies/policies.js — pure L0 policy predicates + C65 VersionedDecisionTable (MSI-1, P14, P44)
const { VersionedDecisionTable } = require('../components/C65');
const { ACTIONS, RISK_CLASSES } = require('./vocabulary');

const DESTRUCTIVE_TOOL_RE = /(?:^|_)(drop|delete|destroy|truncate|wipe|purge|rm|kill|exec_shell|shutdown|format)(?:_|$)/i;
const DESTRUCTIVE_ARG_RE = /\b(DROP\s+TABLE|DROP\s+DATABASE|TRUNCATE\s+TABLE|DELETE\s+FROM|rm\s+-rf)\b/i;

function matchesToolPattern(pattern, toolName) {
  if (!pattern || !toolName) return false;
  if (pattern === '*') return true;
  const escaped = String(pattern).replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(`^${escaped}$`, 'i').test(String(toolName));
}

function isDestructiveCall(toolName, args) {
  if (DESTRUCTIVE_TOOL_RE.test(String(toolName || ''))) return true;
  if (args && typeof args === 'object') {
    const text = JSON.stringify(args);
    if (DESTRUCTIVE_ARG_RE.test(text)) return true;
  }
  return false;
}

const RuleSchemaPolicy = Object.freeze({
  check(spec) {
    if (!spec || typeof spec !== 'object') {
      return Object.freeze({ ok: false, reason: 'RuleSchemaPolicy: rule specification is required' });
    }
    const pattern = typeof spec.toolPattern === 'string' ? spec.toolPattern.trim() : '';
    if (!pattern) {
      return Object.freeze({ ok: false, reason: 'RuleSchemaPolicy: toolPattern cannot be empty' });
    }
    if (!ACTIONS.includes(spec.action)) {
      return Object.freeze({ ok: false, reason: `RuleSchemaPolicy: unknown action "${spec.action}"` });
    }
    const riskClass = spec.riskClass || 'medium';
    if (!RISK_CLASSES.includes(riskClass)) {
      return Object.freeze({ ok: false, reason: `RuleSchemaPolicy: unknown riskClass "${riskClass}"` });
    }
    if (spec.approvalTimeoutMs !== undefined && (!Number.isFinite(spec.approvalTimeoutMs) || spec.approvalTimeoutMs < 0)) {
      return Object.freeze({ ok: false, reason: 'RuleSchemaPolicy: approvalTimeoutMs cannot be negative' });
    }
    if (spec.priority !== undefined && (!Number.isInteger(spec.priority) || spec.priority < 0)) {
      return Object.freeze({ ok: false, reason: 'RuleSchemaPolicy: priority must be an integer >= 0' });
    }
    return Object.freeze({ ok: true, reason: null });
  },
});

function createDefaultDecisionTable() {
  return new VersionedDecisionTable({
    editions: [
      {
        id: 'gg-guard-2026-v1',
        title: 'GuardGate Default Guard Policy v1',
        effectiveFromMs: 0,
        effectiveToMs: 9_999_999_999_999,
        okReason: 'call complies with active GuardGate policies',
        rules: [
          {
            id: 'explicit_deny',
            article: 'GG-01',
            check: facts => {
              const blocked = facts.matchedRule && facts.matchedRule.action === 'deny';
              return {
                passed: !blocked,
                detail: blocked
                  ? `rule ${facts.matchedRule.id} denies tool ${facts.toolName}`
                  : 'no explicit deny rule matched',
                value: blocked ? 'deny' : 'pass',
              };
            },
          },
          {
            id: 'default_deny_unmatched_destructive',
            article: 'GG-02',
            check: facts => {
              const blocked = !facts.matchedRule && facts.destructiveHeuristic;
              return {
                passed: !blocked,
                detail: blocked
                  ? `default-deny: undeclared destructive call ${facts.toolName}`
                  : 'destructive heuristic not triggered',
                value: blocked ? 'deny' : 'pass',
              };
            },
          },
          {
            id: 'hitl_required',
            article: 'GG-03',
            check: facts => {
              const needsHitl = facts.matchedRule && facts.matchedRule.action === 'require_approval';
              return {
                passed: true,
                detail: needsHitl
                  ? `rule ${facts.matchedRule.id} requires 4-eyes HITL approval`
                  : 'manual approval not required',
                value: needsHitl ? 'require_approval' : 'allow',
              };
            },
          },
        ],
        compose(facts, trace) {
          if (facts.matchedRule) {
            return {
              decision: facts.matchedRule.action,
              riskClass: facts.matchedRule.riskClass,
              approvalTimeoutMs: facts.matchedRule.approvalTimeoutMs,
              ruleId: facts.matchedRule.id,
              ruleVersion: facts.matchedRule.version,
              reason: facts.matchedRule.description || trace.map(t => t.detail).join('; '),
            };
          }
          if (facts.destructiveHeuristic) {
            return {
              decision: 'deny',
              riskClass: 'destructive',
              approvalTimeoutMs: 0,
              ruleId: 'default-deny-destructive',
              ruleVersion: 1,
              reason: `Default-deny: destructive call "${facts.toolName}" is not permitted by any active rule`,
            };
          }
          return {
            decision: 'allow',
            riskClass: 'low',
            approvalTimeoutMs: 0,
            ruleId: 'default-allow-safe',
            ruleVersion: 1,
            reason: `Safe call "${facts.toolName}" allowed`,
          };
        },
      },
    ],
  });
}

const ToolCallGuardPolicy = Object.freeze({
  check(call, activeRules = [], decisionTable = createDefaultDecisionTable(), atMs = 1) {
    const toolName = String(call?.toolName || '');
    const args = call?.args && typeof call.args === 'object' ? call.args : {};
    const sorted = [...activeRules]
      .filter(r => r && r.state === 'active')
      .sort((a, b) => (a.priority - b.priority) || a.id.localeCompare(b.id));
    const matchedRule = sorted.find(r => matchesToolPattern(r.toolPattern, toolName)) || null;
    const destructiveHeuristic = isDestructiveCall(toolName, args);

    const evalRes = decisionTable.evaluateAt(atMs, {
      toolName,
      args,
      matchedRule,
      destructiveHeuristic,
    });

    if (!evalRes.ok) {
      return Object.freeze({
        decision: 'deny',
        riskClass: 'destructive',
        reason: `PolicyTableError: ${evalRes.reason}`,
        ruleId: 'policy-table-error',
        ruleVersion: 0,
        approvalTimeoutMs: 0,
        editionId: null,
        trace: Object.freeze([]),
      });
    }

    const out = evalRes.outcome;
    return Object.freeze({
      decision: out.decision,
      riskClass: out.riskClass,
      reason: out.reason,
      ruleId: out.ruleId,
      ruleVersion: out.ruleVersion,
      approvalTimeoutMs: out.approvalTimeoutMs,
      editionId: evalRes.editionId,
      trace: evalRes.trace,
    });
  },
});

const FourEyesApprovalPolicy = Object.freeze({
  check(invocation, actor) {
    const role = actor?.role || '';
    const actorId = actor?.id || actor?.name || '';
    const requestedBy = invocation?.requestedBy || invocation?.agentId || '';

    if (!['operator', 'admin'].includes(role)) {
      return Object.freeze({
        ok: false,
        code: 'FourEyesRoleDenied',
        reason: `FourEyesPolicyDenied: approval is restricted to operator/admin roles (current role: ${role || 'unknown'})`,
      });
    }
    if (!actorId || actorId === requestedBy) {
      return Object.freeze({
        ok: false,
        code: 'FourEyesSelfApprovalDenied',
        reason: `FourEyesPolicyDenied: initiator "${requestedBy}" cannot approve their own request (4-eyes principle)`,
      });
    }
    return Object.freeze({ ok: true, code: 'Allowed', reason: null });
  },
});

module.exports = {
  matchesToolPattern,
  isDestructiveCall,
  RuleSchemaPolicy,
  createDefaultDecisionTable,
  ToolCallGuardPolicy,
  FourEyesApprovalPolicy,
};
