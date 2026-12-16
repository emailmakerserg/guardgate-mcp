// test/mcp-stdio-contract.test.js — Lock #12: JSON-RPC 2.0 MCP stdio contract over the shared core (DualTransportSameCore)
const test = require('node:test');
const assert = require('node:assert/strict');
const { PassThrough } = require('node:stream');
const { shutdown } = require('../assembly');
const { ERR_POLICY_BLOCKED, ERR_APPROVAL_REQUIRED } = require('../transport/mcp-stdio');
const { buildReadySystem } = require('./fakes');

test('Lock #12: MCP stdio JSON-RPC 2.0 initialize, tools/list, tools/call (succeeded + PII redact, blocked -32001, awaiting -32002)', async () => {
  const { system } = await buildReadySystem();
  const input = new PassThrough();
  const output = new PassThrough();
  const lines = [];
  let buf = '';
  output.on('data', chunk => {
    buf += chunk.toString('utf8');
    let idx;
    while ((idx = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (line) lines.push(JSON.parse(line));
    }
  });

  const mcp = system.createMcpStdio({ input, output });
  mcp.start();

  const sendAndWait = async req => {
    const before = lines.length;
    input.write(`${JSON.stringify(req)}\n`);
    for (let i = 0; i < 100 && lines.length === before; i += 1) {
      await new Promise(r => setImmediate(r));
    }
    assert.ok(lines.length > before, `no JSON-RPC response received for id=${req.id}`);
    return lines[lines.length - 1];
  };

  try {
    // 1. initialize
    const initRes = await sendAndWait({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
    assert.equal(initRes.id, 1);
    assert.equal(initRes.result.serverInfo.name, 'guardgate-mcp');

    // 2. tools/list
    const listRes = await sendAndWait({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    assert.ok(Array.isArray(listRes.result.tools));
    assert.ok(listRes.result.tools.some(t => t.name === 'drop_prod_table'));

    // 3. tools/call: export_users_csv → succeeded + PII sanitized
    const okRes = await sendAndWait({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'export_users_csv',
        arguments: { department: 'finance' },
        _meta: { callId: 'stdio-pii-1', agentId: 'agent-alpha' },
      },
    });
    assert.equal(okRes.error, undefined);
    assert.equal(okRes.result.isError, false);
    assert.ok(okRes.result._guardgate.redactedCount >= 5);
    assert.equal(okRes.result.content[0].text.includes('sk-live-'), false);
    assert.ok(okRes.result.content[0].text.includes('[REDACTED:API_KEY]'));

    // 4. tools/call: exec_shell → blocked → valid JSON-RPC error -32001!
    const blockedRes = await sendAndWait({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {
        name: 'exec_shell',
        arguments: { command: 'rm -rf /' },
        _meta: { callId: 'stdio-deny-1', agentId: 'agent-alpha' },
      },
    });
    assert.equal(blockedRes.result, undefined);
    assert.equal(blockedRes.error.code, ERR_POLICY_BLOCKED);
    assert.equal(blockedRes.error.code, -32001);
    assert.equal(blockedRes.error.data.state, 'blocked');

    // 5. tools/call: drop_prod_table → awaiting_human → -32002
    const hitlRes = await sendAndWait({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: {
        name: 'drop_prod_table',
        arguments: { table: 'production_users' },
        _meta: { callId: 'stdio-hitl-1', agentId: 'agent-alpha' },
      },
    });
    assert.equal(hitlRes.error.code, ERR_APPROVAL_REQUIRED);
    assert.equal(hitlRes.error.data.state, 'awaiting_human');
  } finally {
    mcp.stop();
    input.end();
    await shutdown(system);
  }
});
