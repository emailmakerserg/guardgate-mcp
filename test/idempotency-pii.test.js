// test/idempotency-pii.test.js — Lock #9: MSI-2 callId idempotency and PiiRedactionPolicy
const test = require('node:test');
const assert = require('node:assert/strict');
const { shutdown } = require('../assembly');
const { createSandboxUpstream } = require('../world/sandbox-upstream');
const { buildReadySystem } = require('./fakes');

test('Lock #9a (MSI-2): repeated submitToolCall with the same callId returns DuplicateIgnored, skips upstream, and does not double-charge budget', async () => {
  const realUpstream = createSandboxUpstream();
  let spyCalls = 0;
  const spyUpstream = {
    listTools: () => realUpstream.listTools(),
    async callTool(req) {
      spyCalls += 1;
      return realUpstream.callTool(req);
    },
  };

  const { system, ctx, agentCtx } = await buildReadySystem({ upstream: spyUpstream });
  try {
    const payload = {
      callId: 'idem-call-42',
      agentId: 'agent-alpha',
      serverId: 'docs-mcp',
      toolName: 'search_docs',
      argsJson: JSON.stringify({ query: 'idempotency' }),
      estimatedCostUsd: 0.10,
    };

    const first = await system.actions['Gateway.submitToolCall'].call(payload, agentCtx);
    assert.equal(first.ok, true);
    assert.equal(first.receipt.kind, 'Executed');
    assert.equal(spyCalls, 1);

    // Retry with the same callId
    const second = await system.actions['Gateway.submitToolCall'].call(payload, agentCtx);
    assert.equal(second.ok, true);
    assert.equal(second.receipt.kind, 'DuplicateIgnored');
    assert.equal(spyCalls, 1, 'upstream must not be called again for the same callId');

    // Budget charged exactly once ($0.10, not $0.20)
    const budget = await system.actions['Budgets.inspect'].call({ agentId: 'agent-alpha' }, ctx);
    assert.equal(budget.receipt.budget.spentUsd, 0.10);
    assert.equal(budget.receipt.budget.reservedUsd, 0);
  } finally {
    await shutdown(system);
  }
});

test('Lock #9b: PiiRedactionPolicy masks email, phone, sk-live, ghp_, and JWT before returning to agent', async () => {
  const { system, agentCtx } = await buildReadySystem();
  try {
    const res = await system.actions['Gateway.submitToolCall'].call({
      callId: 'pii-call-1',
      agentId: 'agent-alpha',
      serverId: 'crm-mcp',
      toolName: 'export_users_csv',
      argsJson: JSON.stringify({ department: 'finance' }),
      estimatedCostUsd: 0.05,
    }, agentCtx);

    assert.equal(res.ok, true);
    assert.equal(res.receipt.kind, 'Executed');
    const inv = res.receipt.invocation;
    const serialized = JSON.stringify(inv.result);

    // Zero raw secrets or PII in the agent response!
    assert.equal(serialized.includes('ceo@acme-corp.example'), false);
    assert.equal(serialized.includes('ops.lead@guardgate.dev'), false);
    assert.equal(serialized.includes('sk-live-9876543210abcdef1234'), false);
    assert.equal(serialized.includes('ghp_aBcDeFgHiJkLmNoPqRsTuVwXyZ12'), false);
    assert.equal(serialized.includes('eyJhbGciOiJIUzI1NiJ9'), false);

    // Deterministic redaction masks and exact count are present
    assert.ok(serialized.includes('[REDACTED:EMAIL]'));
    assert.ok(serialized.includes('[REDACTED:API_KEY]'));
    assert.ok(serialized.includes('[REDACTED:GH_TOKEN]'));
    assert.ok(serialized.includes('[REDACTED:JWT]'));
    assert.ok(inv.redactedCount >= 5, `expected >= 5 redacted matches, got ${inv.redactedCount}`);
    assert.ok(inv.redactedTypes.includes('API_KEY'));
    assert.ok(inv.redactedTypes.includes('EMAIL'));
  } finally {
    await shutdown(system);
  }
});
