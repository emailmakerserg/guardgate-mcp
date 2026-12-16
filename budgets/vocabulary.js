// budgets/vocabulary.js — canonical vocabulary for the budgets territory (L0, P10)
const NAMESPACE = 'budgets';

const NODE_TYPES = Object.freeze({
  SCOPE: 'BudgetsScope',
  BUDGET: 'AgentBudget',
});

const STATUSES = Object.freeze({
  accepting: 'idle',
  closed: 'completed',
  healthy: 'idle',
  throttled: 'warning',
  tripped: 'warning',
  revoked: 'cancelled',
});

module.exports = {
  NAMESPACE,
  NODE_TYPES,
  STATUSES,
};
