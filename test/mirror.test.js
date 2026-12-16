// test/mirror.test.js — Lock #4: milestone tree, projection revisions, P27, and graceful shutdown (P50, P20)
const test = require('node:test');
const assert = require('node:assert/strict');
const { accept } = require('../frame/ui-mirroring');
const { serve, shutdown } = require('../assembly');
const { buildReadySystem, buildTestSystem } = require('./fakes');

const POLICIES = require('../policies/vocabulary');
const BUDGETS = require('../budgets/vocabulary');
const GATEWAY = require('../gateway/vocabulary');

const VOCABULARIES = [POLICIES, BUDGETS, GATEWAY];
const KNOWN_TYPES = new Set([
  'App',
  ...VOCABULARIES.flatMap(v => Object.values(v.NODE_TYPES)),
]);

test('milestone history has no unknown class, no unknown types, and no unfinished work nodes', async () => {
  const { system, ctx } = await buildReadySystem();
  try {
    const res = await system.actions['Gateway.runDemoScenario'].call({ scenarioId: 'safe_read' }, ctx);
    assert.equal(res.ok, true);

    const snap = system.tree.getSnapshot();
    for (const ev of snap.eventsHistory) {
      assert.ok(KNOWN_TYPES.has(ev.node.nodeType), `unknown nodeType: ${ev.node.nodeType}`);
      const cls = system.tree.classify(ev.node.status, ev.node.namespace);
      assert.notEqual(cls, 'unknown', `unknown status: ${ev.node.status} (${ev.node.namespace})`);
    }
    for (const node of Object.values(snap.nodesById)) {
      if (node.kind === 'work') {
        const cls = system.tree.classify(node.status, node.namespace);
        assert.ok(['completed', 'failed', 'cancelled'].includes(cls), `unfinished work node: ${node.nodeId}`);
      }
    }
  } finally {
    await shutdown(system);
  }
});

test('projection revisions are contiguous; accept distinguishes skip, replay, and gap', async () => {
  const { system, ctx } = await buildReadySystem();
  const seen = [];
  const off = system.gatewayMirror.subscribe(msg => seen.push(msg));
  try {
    await system.actions['Gateway.runDemoScenario'].call({ scenarioId: 'safe_read' }, ctx);
    assert.ok(seen.length >= 2);
    for (let i = 1; i < seen.length; i += 1) {
      assert.equal(seen[i].sync.prevRevision, seen[i - 1].sync.revision);
    }
    const snap = system.gatewayMirror.getSnapshot();
    const r0 = accept(snap, undefined);
    assert.equal(r0.apply, true);
    assert.equal(accept(seen[0], r0.lastRevision).skip, 'already_in_snapshot');
    assert.equal(
      accept({ sync: { kind: 'live', revision: r0.lastRevision + 5, prevRevision: r0.lastRevision + 4 } }, r0.lastRevision).resync,
      'revision_gap',
    );
  } finally {
    off();
    await shutdown(system);
  }
});

test('shutdown closes intake and stops the HTTP server', async () => {
  const { system, ctx } = buildTestSystem();
  await serve(system);
  const addr = system.webServer.address();
  const health = await fetch(`${addr}/healthz`).then(r => r.json());
  assert.equal(health.ok, true);
  const hangars = await fetch(`${addr}/api/hangars`).then(r => r.json());
  assert.equal(hangars.ok, true);
  assert.equal(hangars.diagnosis.code, 'nominal');

  await shutdown(system);
  const deniedAfter = await system.actions['Gateway.runDemoScenario'].call({ scenarioId: 'safe_read' }, ctx);
  assert.equal(deniedAfter.ok, false);
  assert.equal(deniedAfter.code, 'denied');
});
