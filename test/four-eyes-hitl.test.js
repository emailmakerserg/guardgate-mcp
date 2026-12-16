// test/four-eyes-hitl.test.js — Lock #7: 4-eyes (FourEyesApprovalPolicy) and C09 HumanApprovalDesk
const test = require('node:test');
const assert = require('node:assert/strict');
const { shutdown } = require('../assembly');
const { makeRoleActor } = require('../world/auth');
const { buildReadySystem } = require('./fakes');

test('Lock #7: dangerous call enters awaiting_human; agent and initiator cannot approve; another operator approves → succeeded', async () => {
  const { system, ctx, agentCtx } = await buildReadySystem();
  try {
    // 1. Agent submits dangerous drop_prod_table → intercepted into awaiting_human (C09)
    const submit = await system.actions['Gateway.submitToolCall'].call({
      callId: 'hitl-1',
      agentId: 'agent-alpha',
      serverId: 'prod-db',
      toolName: 'drop_prod_table',
      argsJson: JSON.stringify({ table: 'users' }),
      estimatedCostUsd: 0.15,
    }, agentCtx);
    assert.equal(submit.ok, true);
    assert.equal(submit.receipt.kind, 'AwaitingApproval');
    assert.equal(submit.receipt.invocation.state, 'awaiting_human');

    // Budget is reserved ($0.15), not yet spent
    const bBefore = await system.actions['Budgets.inspect'].call({ agentId: 'agent-alpha' }, ctx);
    assert.equal(bBefore.receipt.budget.reservedUsd, 0.15);
    assert.equal(bBefore.receipt.budget.spentUsd, 0);

    // 2. Attempt to approve as agent role → FourEyesPolicyDenied
    const selfAgentAttempt = await system.actions['Gateway.approveCall'].call({ callId: 'hitl-1' }, agentCtx);
    assert.equal(selfAgentAttempt.ok, false);
    assert.equal(selfAgentAttempt.code, 'denied');
    assert.match(selfAgentAttempt.detail.reason, /FourEyesPolicyDenied/);

    // 3. Attempt to approve by same actor (actor.id === requestedBy), even with operator role → FourEyesPolicyDenied (4-eyes principle!)
    const sameIdOperator = { actor: makeRoleActor('operator', 'agent-alpha') };
    const selfOpAttempt = await system.actions['Gateway.approveCall'].call({ callId: 'hitl-1' }, sameIdOperator);
    assert.equal(selfOpAttempt.ok, false);
    assert.equal(selfOpAttempt.code, 'denied');
    assert.match(selfOpAttempt.detail.reason, /FourEyesPolicyDenied/);

    // Call is still awaiting approval
    const stillWaiting = await system.actions['Gateway.inspectCall'].call({ callId: 'hitl-1' }, ctx);
    assert.equal(stillWaiting.receipt.invocation.state, 'awaiting_human');
    assert.equal(stillWaiting.receipt.invocation.fourEyesViolations, 2);

    // 4. Another operator (op-elena) approves → executing → succeeded + commitReserve
    const approved = await system.actions['Gateway.approveCall'].call({
      callId: 'hitl-1',
      note: 'verified backup snapshot',
    }, ctx);
    assert.equal(approved.ok, true);
    assert.equal(approved.receipt.kind, 'Approved');
    assert.equal(approved.receipt.invocation.state, 'succeeded');
    assert.equal(approved.receipt.invocation.approvedBy, 'op-elena');

    const bAfter = await system.actions['Budgets.inspect'].call({ agentId: 'agent-alpha' }, ctx);
    assert.equal(bAfter.receipt.budget.reservedUsd, 0);
    assert.equal(bAfter.receipt.budget.spentUsd, 0.15);
  } finally {
    await shutdown(system);
  }
});

test('Lock #7b: operator rejection transitions to rejected_by_human and refunds reserved budget', async () => {
  const { system, ctx, agentCtx } = await buildReadySystem();
  try {
    const submit = await system.actions['Gateway.submitToolCall'].call({
      callId: 'hitl-reject-1',
      agentId: 'agent-alpha',
      serverId: 'prod-db',
      toolName: 'drop_prod_table',
      argsJson: JSON.stringify({ table: 'orders' }),
      estimatedCostUsd: 0.25,
    }, agentCtx);
    assert.equal(submit.receipt.kind, 'AwaitingApproval');

    const rejected = await system.actions['Gateway.rejectCall'].call({
      callId: 'hitl-reject-1',
      reason: 'production table protected',
    }, ctx);
    assert.equal(rejected.ok, true);
    assert.equal(rejected.receipt.kind, 'Rejected');
    assert.equal(rejected.receipt.invocation.state, 'rejected_by_human');
    assert.equal(rejected.receipt.invocation.refunded, true);

    const bAfter = await system.actions['Budgets.inspect'].call({ agentId: 'agent-alpha' }, ctx);
    assert.equal(bAfter.receipt.budget.reservedUsd, 0);
    assert.equal(bAfter.receipt.budget.spentUsd, 0);
  } finally {
    await shutdown(system);
  }
});
