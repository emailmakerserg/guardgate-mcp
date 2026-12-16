// hangars/lattice-diagnosis.js — Safety × Budget intersection diagnostic lattice (MSI-8, L4)

function diagnoseLattice(safetyEval, budgetEval) {
  const safetyLevel = safetyEval?.level || 'Quiet';
  const budgetLevel = budgetEval?.level || 'Quiet';
  const safetyBreach = safetyLevel === 'Breach';
  const budgetBreach = budgetLevel === 'Breach';

  let verdict;
  if (safetyBreach && budgetBreach) {
    verdict = {
      code: 'compromised_runaway_agent',
      severity: 'critical',
      title: 'Compromised Runaway Agent',
      description: 'Simultaneous SafetyComplianceHangar and BudgetRunawayHangar breach: the agent is violating security policies while burning through budget/rate limits.',
      recommendation: 'Immediately revoke the agent via Budgets.revoke and isolate the session.',
    };
  } else if (safetyBreach && !budgetBreach) {
    verdict = {
      code: 'targeted_policy_attack',
      severity: 'high',
      title: 'Targeted Policy Attack / Prompt Injection',
      description: 'Budget is nominal, but a security policy breach was detected (destructive calls, 4-eyes bypass attempt, or C09 approval timeout).',
      recommendation: 'Inspect the HumanApprovalDesk (C09) queue and reject suspicious calls.',
    };
  } else if (!safetyBreach && budgetBreach) {
    verdict = {
      code: 'benign_runaway_loop',
      severity: 'high',
      title: 'Benign Runaway Agent Loop (Burn Rate)',
      description: 'No security policy violations detected, but the agent breached the C17a rate limit, hit the budget cap, or upstream has been silent past SLA.',
      recommendation: 'Fix the agent-side loop, then manually reset the circuit breaker via Budgets.resetBreaker (operator/admin).',
    };
  } else {
    const hasNotice = safetyLevel === 'Notice' || budgetLevel === 'Notice';
    verdict = {
      code: 'nominal',
      severity: hasNotice ? 'notice' : 'ok',
      title: hasNotice ? 'Nominal Operation (Under Observation)' : 'Nominal Agent Operation',
      description: hasNotice
        ? 'No critical breaches; isolated warnings or active approval waits are present.'
        : 'Security policies, budgets, and upstream services are operating nominally.',
      recommendation: 'No operator intervention required.',
    };
  }

  return Object.freeze({
    diagnosis: Object.freeze(verdict),
    matrix: Object.freeze({
      safety: safetyLevel,
      budget: budgetLevel,
    }),
    hangars: Object.freeze({
      safety: safetyEval,
      budget: budgetEval,
    }),
  });
}

class HangarLattice {
  constructor({ safetyHangar, budgetHangar }) {
    if (!safetyHangar || !budgetHangar) {
      throw new Error('HangarLattice: safetyHangar and budgetHangar are required');
    }
    this.safetyHangar = safetyHangar;
    this.budgetHangar = budgetHangar;
  }

  attach() {
    this.safetyHangar.attach();
    this.budgetHangar.attach();
    return this;
  }

  detach() {
    this.budgetHangar.detach();
    this.safetyHangar.detach();
    return this;
  }

  reset() {
    this.safetyHangar.reset();
    this.budgetHangar.reset();
  }

  snapshot() {
    return diagnoseLattice(this.safetyHangar.evaluate(), this.budgetHangar.evaluate());
  }
}

module.exports = { diagnoseLattice, HangarLattice };
