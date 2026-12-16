// test/shutdown-liveness.test.js — Lock #11: clean shutdown with active C09 and C03, refund, and fakeClock.pending() === 0
const test = require('node:test');
const assert = require('node:assert/strict');
const { shutdown } = require('../assembly');
const { buildReadySystem, turn } = require('./fakes');

test('Lock #11: shutdown() with active awaiting_human (C09) and occupied C03 slot cancels waits, refunds reserves, and leaves 0 timers', async () => {
  let releaseUpstream;
  const slowUpstream = {
    listTools: () => [],
    callTool({ toolName, signal }) {
      return new Promise(resolve => {
        const onAbort = () => resolve({ ok: false, error: 'aborted_by_signal' });
        if (signal) signal.onFire(onAbort);
        releaseUpstream = () => resolve({ ok: true, output: { toolName } });
      });
    },
  };

  const { system, clock, ctx, agentCtx } = await buildReadySystem({
    upstream: slowUpstream,
    declaration: { poolSize: 1, approvalTimeoutMs: 60000, stageBudgetMs: 60000 },
  });

  // 1. Submit a call that enters C09 awaiting_human (arms a fakeClock timer!)
  const hitlRes = await system.actions['Gateway.submitToolCall'].call({
    callId: 'shut-hitl-1',
    agentId: 'agent-alpha',
    serverId: 'prod-db',
    toolName: 'drop_prod_table',
    estimatedCostUsd: 0.20,
  }, agentCtx);
  assert.equal(hitlRes.receipt.kind, 'AwaitingApproval');
  assert.ok(clock.pending() >= 1, 'C09 must hold a wait timer until shutdown');

  // 2. Submit a call that occupies the sole C03 slot and hangs in upstream
  const inFlightPromise = system.actions['Gateway.submitToolCall'].call({
    callId: 'shut-exec-1',
    agentId: 'agent-alpha',
    serverId: 'slow-mcp',
    toolName: 'search_docs',
    estimatedCostUsd: 0.10,
  }, agentCtx);
  await turn();
  assert.equal(system.gateway.pool.explain().active, 1, 'C03 slot must be occupied');

  // 3. Shut down the entire system mid-flight!
  await shutdown(system);
  await inFlightPromise;

  // 4. Clean shutdown invariants (MSI-3, P20, P39):
  assert.equal(clock.pending(), 0, 'no dangling timers may remain in fakeClock after shutdown');
  assert.equal(system.gateway.approvalDesk.explain().waitingCount, 0);
  assert.equal(system.gateway.pool.explain().active, 0);
  assert.equal(system.gateway.pool.explain().waiting, 0);

  // Reserves for both calls refunded (reservedUsd === 0)
  const bAfter = await system.actions['Budgets.inspect'].call({ agentId: 'agent-alpha' }, ctx);
  assert.equal(bAfter.receipt.budget.reservedUsd, 0, 'all reserves must be refunded on shutdown');
  assert.equal(bAfter.receipt.budget.spentUsd, 0);

  // All ToolInvocation nodes in ProcessTree reached terminal state
  const snap = system.tree.getSnapshot();
  for (const node of Object.values(snap.nodesById)) {
    if (node.nodeType === 'ToolInvocation') {
      assert.equal(system.tree.isTerminal(node.status, node.namespace), true, `node ${node.nodeId} remained non-terminal (${node.status})`);
    }
  }
  assert.equal(typeof releaseUpstream, 'function');
});
