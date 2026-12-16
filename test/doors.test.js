// test/doors.test.js — Lock #3: automated contract suite for ALL ActionSpec doors (P48, P36, P38)
const test = require('node:test');
const assert = require('node:assert/strict');
const { routesFrom } = require('../frame/action-spec');
const { shutdown } = require('../assembly');
const { buildReadySystem } = require('./fakes');

test('auto-contract of doors: every door checks rights (forbidden), raw input, extra field, oneOf, and internal hiding (P48)', async () => {
  const { system } = await buildReadySystem();
  try {
    assert.ok(system.allActions.length >= 15, 'expected doors across all 3 territories');
    const allRights = [...new Set(system.allActions.map(s => s.permission))];
    const allCtx = { actor: { id: 'contract-tester', name: 'contract_tester', role: 'admin', rights: allRights } };

    for (const spec of system.allActions) {
      // 1. Missing right → forbidden
      const noRight = await spec.call({}, { actor: { id: 'guest', name: 'guest', role: 'guest', rights: [] } });
      assert.equal(noRight.ok, false, `${spec.name}: empty rights must be denied`);
      assert.equal(noRight.code, 'forbidden', `${spec.name}: expected code forbidden`);

      // 2. Non-object → bad_input
      const rawBad = await spec.call('not-an-object', allCtx);
      assert.equal(rawBad.ok, false);
      assert.equal(rawBad.code, 'bad_input', `${spec.name}: non-object must yield bad_input`);

      // 3. Unexpected field → bad_input
      const extra = await spec.call({ __unexpectedField__: 123 }, allCtx);
      assert.equal(extra.ok, false);
      assert.equal(extra.code, 'bad_input', `${spec.name}: unexpected field must yield bad_input`);

      // 4. Invalid oneOf → bad_input
      for (const [field, rule] of Object.entries(spec.input || {})) {
        if (!Array.isArray(rule.oneOf)) continue;
        const badOneOf = await spec.call({ [field]: '__invalid_enum_value__' }, allCtx);
        assert.equal(badOneOf.ok, false);
        assert.equal(badOneOf.code, 'bad_input', `${spec.name}.${field}: invalid oneOf must yield bad_input`);
      }
    }

    // 5. Internal doors (internal: true) are excluded from public HTTP routes (P48)
    const internalSpecs = system.allActions.filter(s => s.internal);
    assert.deepEqual(
      internalSpecs.map(s => s.name).sort(),
      ['Budgets.checkAndReserve', 'Budgets.commitReserve', 'Budgets.refund', 'Policies.evaluateCall'],
    );
    const publicRoutes = routesFrom(system.allActions);
    for (const spec of internalSpecs) {
      assert.ok(
        !publicRoutes.some(r => r.passport.name === spec.name),
        `internal door ${spec.name} must not be exposed over HTTP`,
      );
    }
  } finally {
    await shutdown(system);
  }
});

test('Policies: CAS version protection (C05 / P36) and rule lifecycle', async () => {
  const { system, ctx } = await buildReadySystem();
  try {
    const saved = await system.actions['Policies.upsertRule'].call({
      id: 'rule-custom-1',
      toolPattern: 'deploy_*',
      action: 'require_approval',
      riskClass: 'high',
      priority: 30,
    }, ctx);
    assert.equal(saved.ok, true);
    assert.equal(saved.receipt.rule.state, 'draft');
    assert.equal(saved.receipt.version, 1);

    const activated = await system.actions['Policies.activate'].call({ id: 'rule-custom-1', version: 1 }, ctx);
    assert.equal(activated.ok, true);
    assert.equal(activated.receipt.rule.state, 'active');
    assert.equal(activated.receipt.version, 2);

    // Retry with stale version 1 → denied (VersionConflict)
    const stale = await system.actions['Policies.pause'].call({ id: 'rule-custom-1', version: 1 }, ctx);
    assert.equal(stale.ok, false);
    assert.equal(stale.code, 'denied');

    const paused = await system.actions['Policies.pause'].call({ id: 'rule-custom-1', version: 2, reason: 'window' }, ctx);
    assert.equal(paused.ok, true);
    assert.equal(paused.receipt.rule.state, 'paused');

    const resumed = await system.actions['Policies.resume'].call({ id: 'rule-custom-1', version: 3 }, ctx);
    assert.equal(resumed.ok, true);
    assert.equal(resumed.receipt.rule.state, 'active');

    const retired = await system.actions['Policies.retire'].call({ id: 'rule-custom-1', version: 4 }, ctx);
    assert.equal(retired.ok, true);
    assert.equal(retired.receipt.rule.state, 'retired');
  } finally {
    await shutdown(system);
  }
});
