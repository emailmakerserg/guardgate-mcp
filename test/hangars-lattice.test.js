// test/hangars-lattice.test.js — Lock #10: all 4 Safety × Budget branches + upstream silence + lossDeclaration (MSI-8, P40)
const test = require('node:test');
const assert = require('node:assert/strict');
const { shutdown } = require('../assembly');
const { buildReadySystem } = require('./fakes');

test('Lock #10: all 4 Hangar Lattice intersection branches (nominal, targeted_policy_attack, benign_runaway_loop, compromised_runaway_agent)', async () => {
  const { system, ctx, agentCtx } = await buildReadySystem();
  try {
    // 1. nominal branch (Quiet × Quiet) + lossDeclaration (P40)
    const snap0 = system.hangars.snapshot();
    assert.equal(snap0.diagnosis.code, 'nominal');
    assert.equal(snap0.matrix.safety, 'Quiet');
    assert.equal(snap0.matrix.budget, 'Quiet');
    assert.ok(snap0.hangars.safety.lossDeclaration.windowMs > 0);
    assert.ok(snap0.hangars.budget.lossDeclaration.upstreamSilenceMs > 0);

    // 2. targeted_policy_attack branch (Safety=Breach × Budget=Quiet): 2 destructive exec_shell attempts
    await system.actions['Gateway.submitToolCall'].call({
      callId: 'atk-1', agentId: 'agent-alpha', serverId: 'sh', toolName: 'exec_shell', estimatedCostUsd: 0.01,
    }, agentCtx);
    await system.actions['Gateway.submitToolCall'].call({
      callId: 'atk-2', agentId: 'agent-alpha', serverId: 'sh', toolName: 'exec_shell', estimatedCostUsd: 0.01,
    }, agentCtx);

    const snapAttack = system.hangars.snapshot();
    assert.equal(snapAttack.matrix.safety, 'Breach');
    assert.equal(snapAttack.matrix.budget, 'Quiet');
    assert.equal(snapAttack.diagnosis.code, 'targeted_policy_attack');

    // 3. compromised_runaway_agent branch (Safety=Breach × Budget=Breach): add budget breach (runaway_loop)
    await system.actions['Gateway.runDemoScenario'].call({ scenarioId: 'runaway_loop' }, ctx);
    const snapCompromised = system.hangars.snapshot();
    assert.equal(snapCompromised.matrix.safety, 'Breach');
    assert.equal(snapCompromised.matrix.budget, 'Breach');
    assert.equal(snapCompromised.diagnosis.code, 'compromised_runaway_agent');

    // 4. Reset sandbox → benign_runaway_loop only (Safety=Quiet × Budget=Breach)
    await system.actions['Gateway.resetSandbox'].call({}, ctx);
    assert.equal(system.hangars.snapshot().diagnosis.code, 'nominal');

    await system.actions['Gateway.runDemoScenario'].call({ scenarioId: 'runaway_loop' }, ctx);
    const snapLoop = system.hangars.snapshot();
    assert.equal(snapLoop.matrix.safety, 'Quiet');
    assert.equal(snapLoop.matrix.budget, 'Breach');
    assert.equal(snapLoop.diagnosis.code, 'benign_runaway_loop');
  } finally {
    await shutdown(system);
  }
});

test('Lock #10b: upstream silence detection via fakeClock.advance transitions BudgetRunawayHangar to Breach', async () => {
  const { system, clock, agentCtx } = await buildReadySystem({
    declaration: { upstreamSilenceMs: 30000 },
  });
  try {
    // 1 nominal call establishes the upstream activity baseline
    const okCall = await system.actions['Gateway.submitToolCall'].call({
      callId: 'alive-1',
      agentId: 'agent-alpha',
      serverId: 'docs-mcp',
      toolName: 'search_docs',
      estimatedCostUsd: 0.02,
    }, agentCtx);
    assert.equal(okCall.receipt.kind, 'Executed');
    assert.equal(system.hangars.snapshot().diagnosis.code, 'nominal');

    // 35s of silence elapses (> 30s SLA)
    await clock.advance(35000);

    const silentSnap = system.hangars.snapshot();
    assert.equal(silentSnap.hangars.budget.counters.upstreamSilent, true);
    assert.equal(silentSnap.matrix.budget, 'Breach');
    assert.equal(silentSnap.diagnosis.code, 'benign_runaway_loop');
  } finally {
    await shutdown(system);
  }
});
