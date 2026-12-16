// policies/vocabulary.js — canonical vocabulary for the policies territory (L0, P10)
const NAMESPACE = 'policies';

const NODE_TYPES = Object.freeze({
  SCOPE: 'PoliciesScope',
  RULE: 'PolicyRule',
});

const STATUSES = Object.freeze({
  accepting: 'idle',
  closed: 'completed',
  draft: 'idle',
  active: 'idle',
  paused: 'idle',
  retired: 'cancelled',
});

const ACTIONS = Object.freeze(['allow', 'require_approval', 'deny']);
const RISK_CLASSES = Object.freeze(['low', 'medium', 'high', 'destructive']);

module.exports = {
  NAMESPACE,
  NODE_TYPES,
  STATUSES,
  ACTIONS,
  RISK_CLASSES,
};
