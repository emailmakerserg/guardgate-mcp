// test/budget-breaker-refund.test.js — Lock #8: C17a rate-limit, $ cap breaker, P39 refund on expire, and BreakerResetPolicy
const test = require('node:test');
const assert = require('node:assert/strict');
const { shutdown } = require('../assembly');
const { buildReadySystem } = require('./fakes');

test('Lock #8: C17a transitions to throttled, window recovery → healthy, exceeding capUsd → tripped, operator-only reset', async () => {
  const { system, clock, ctx, agentCtx } = await buildReadySystem();
  try {
    await system.actions['Budgets.configure'].call({
      agentId: 'agent-spam',
      capUsd: 0.25,
      windowMs: 10000,
      maxRequestsPerWindow: 2,
    }, ctx);

    // First 2 requests succeed (total $0.10)
    for (let i = 1; i <= 2; i += 1) {
      const r = await system.actions['Gateway.submitToolCall'].call({
        callId: `spam-${i}`,
        agentId: 'agent-spam',
        serverId: 'docs',
        toolName: 'search_docs',
        estimatedCostUsd: 0.05,
      }, agentCtx);
      assert.equal(r.ok, true);
      assert.equal(r.receipt.kind, 'Executed');
    }

    // 3rd request hits C17a → throttled
    const r3 = await system.actions['Gateway.submitToolCall'].call({
      callId: 'spam-3',
      agentId: 'agent-spam',
      serverId: 'docs',
      toolName: 'search_docs',
      estimatedCostUsd: 0.05,
    }, agentCtx);
    assert.equal(r3.ok, true);
    assert.equal(r3.receipt.kind, 'Blocked');
    assert.equal(r3.receipt.code, 'RateLimited');

    const bThrottled = await system.actions['Budgets.inspect'].call({ agentId: 'agent-spam' }, ctx);
    assert.equal(bThrottled.receipt.budget.state, 'throttled');

    // Advance fakeClock past the 10s window → C17a clears, agent returns to healthy
    await clock.advance(11000);
    const r4 = await system.actions['Gateway.submitToolCall'].call({
      callId: 'spam-4',
      agentId: 'agent-spam',
      serverId: 'docs',
      toolName: 'search_docs',
      estimatedCostUsd: 0.05,
    }, agentCtx);
    assert.equal(r4.receipt.kind, 'Executed');
    const bRecovered = await system.actions['Budgets.inspect'].call({ agentId: 'agent-spam' }, ctx);
    assert.equal(bRecovered.receipt.budget.state, 'healthy');
    assert.equal(bRecovered.receipt.budget.spentUsd, 0.15);

    // Exceeding $0.25 cap → tripped!
    const r5 = await system.actions['Gateway.submitToolCall'].call({
      callId: 'spam-5',
      agentId: 'agent-spam',
      serverId: 'docs',
      toolName: 'search_docs',
      estimatedCostUsd: 0.20,
    }, agentCtx);
    assert.equal(r5.receipt.kind, 'Blocked');
    assert.equal(r5.receipt.code, 'CapExceeded');
    const bTripped = await system.actions['Budgets.inspect'].call({ agentId: 'agent-spam' }, ctx);
    assert.equal(bTripped.receipt.budget.state, 'tripped');

    // Agent CANNOT reset its own breaker (BreakerResetPolicy)
    const agentReset = await system.actions['Budgets.resetBreaker'].call({ agentId: 'agent-spam' }, agentCtx);
    assert.equal(agentReset.ok, false);
    assert.equal(agentReset.code, 'denied');
    assert.match(agentReset.detail.reason, /BreakerResetPolicyDenied/);

    // Operator successfully resets the breaker → healthy
    const opReset = await system.actions['Budgets.resetBreaker'].call({ agentId: 'agent-spam' }, ctx);
    assert.equal(opReset.ok, true);
    assert.equal(opReset.receipt.budget.state, 'healthy');
    assert.equal(opReset.receipt.budget.spentUsd, 0);
  } finally {
    await shutdown(system);
  }
});

test('Lock #8b (P39): C09 wait timeout via fakeClock.advance transitions to timed_out and refunds reservedUsd', async () => {
  const { system, clock, ctx, agentCtx } = await buildReadySystem({
    declaration: { approvalTimeoutMs: 5000 },
  });
  try {
    // Configure a rule with a 5000 ms timeout
    await system.actions['Policies.upsertRule'].call({
      id: 'rule-prod-drop-hitl',
      toolPattern: 'drop_*',
      action: 'require_approval',
      riskClass: 'destructive',
      approvalTimeoutMs: 5000,
      priority: 5,
    }, ctx);

    const submit = await system.actions['Gateway.submitToolCall'].call({
      callId: 'timeout-refund-1',
      agentId: 'agent-alpha',
      serverId: 'prod-db',
      toolName: 'drop_prod_table',
      estimatedCostUsd: 0.40,
    }, agentCtx);
    assert.equal(submit.receipt.kind, 'AwaitingApproval');

    const bDuring = await system.actions['Budgets.inspect'].call({ agentId: 'agent-alpha' }, ctx);
    assert.equal(bDuring.receipt.budget.reservedUsd, 0.40);

    // Advance fakeClock past 5000 ms → C09 TimedOut → expire → budgets.refund
    await clock.advance(6000);

    const invAfter = await system.actions['Gateway.inspectCall'].call({ callId: 'timeout-refund-1' }, ctx);
    assert.equal(invAfter.receipt.invocation.state, 'timed_out');
    assert.equal(invAfter.receipt.invocation.refunded, true);

    const bAfter = await system.actions['Budgets.inspect'].call({ agentId: 'agent-alpha' }, ctx);
    assert.equal(bAfter.receipt.budget.reservedUsd, 0, 'reserve must be returned via Budgets.refund on expire');
    assert.equal(bAfter.receipt.budget.spentUsd, 0);
  } finally {
    await shutdown(system);
  }
});
