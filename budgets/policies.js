// budgets/policies.js — pure L0 policy predicates for the budgets territory (L0, MSI-1, P14)
const { roundUsd } = require('./budget');

const BudgetReservePolicy = Object.freeze({
  check(budget, rateVerdict, costUsd) {
    if (!budget) {
      return Object.freeze({ action: 'deny', code: 'BudgetMissing', reason: 'Agent budget not found' });
    }
    const cost = roundUsd(costUsd);
    if (!Number.isFinite(cost) || cost < 0) {
      return Object.freeze({ action: 'deny', code: 'InvalidCost', reason: 'Invalid call cost' });
    }
    if (budget.state === 'revoked') {
      return Object.freeze({
        action: 'deny',
        code: 'BudgetRevoked',
        reason: `Agent "${budget.id}" is revoked: ${budget.revokeReason || 'access closed by operator'}`,
      });
    }
    if (budget.state === 'tripped') {
      return Object.freeze({
        action: 'deny',
        code: 'BreakerTripped',
        reason: `Circuit breaker for agent "${budget.id}" is tripped: ${budget.tripReason || 'manual operator reset required'}`,
      });
    }
    const projected = roundUsd(budget.spentUsd + budget.reservedUsd + cost);
    if (projected > roundUsd(budget.capUsd)) {
      return Object.freeze({
        action: 'trip',
        code: 'CapExceeded',
        reason: `Budget cap exceeded for agent "${budget.id}": \$${projected.toFixed(2)} > \$${budget.capUsd.toFixed(2)}`,
      });
    }
    if (rateVerdict && rateVerdict.allowed === false) {
      return Object.freeze({
        action: 'throttle',
        code: 'RateLimited',
        reason: rateVerdict.reason || `Rate limit exceeded for agent "${budget.id}"`,
        retryAfterMs: rateVerdict.retryAfterMs || 0,
      });
    }
    return Object.freeze({ action: 'reserve', code: 'Reserved', reason: null });
  },
});

const BreakerResetPolicy = Object.freeze({
  check(budget, actor) {
    const role = actor?.role || '';
    if (!['operator', 'admin'].includes(role)) {
      return Object.freeze({
        ok: false,
        code: 'BreakerResetRoleDenied',
        reason: `BreakerResetPolicyDenied: breaker reset is restricted to operator/admin roles (current role: ${role || 'unknown'})`,
      });
    }
    if (!budget) {
      return Object.freeze({ ok: false, code: 'NotFound', reason: 'Agent budget not found' });
    }
    if (budget.state !== 'tripped') {
      return Object.freeze({
        ok: false,
        code: 'NotTripped',
        reason: `Budget for agent "${budget.id}" is in state "${budget.state}"; reset is not required`,
      });
    }
    return Object.freeze({ ok: true, code: 'Allowed', reason: null });
  },
});

module.exports = {
  BudgetReservePolicy,
  BreakerResetPolicy,
};
