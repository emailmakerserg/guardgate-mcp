#!/usr/bin/env node
// cli.js — local CLI proxy `npx guardgate-mcp` (DualTransportSameCore: stdio MCP + local HTTP/SSE console)
const { realClock, seededChance } = require('./world/real');
const { memoryStore } = require('./world/store-memory');
const { makeActorResolver, makeRoleActor } = require('./world/auth');
const { createSandboxUpstream } = require('./world/sandbox-upstream');
const { createClickTelemetry } = require('./world/click-telemetry');
const { DECLARATION, assemble, boot, serve, shutdown } = require('./assembly');

async function startCli() {
  const clock = realClock();
  const seed = Number(process.env.SEED) || Date.now();
  const uiPort = Number(process.env.GUARDGATE_UI_PORT || process.env.PORT || 4415);
  const noUi = process.argv.includes('--no-ui') || process.env.GUARDGATE_NO_UI === '1';

  const system = boot(assemble(
    {
      clock,
      chance: seededChance(seed),
      store: memoryStore(),
      log: null, // stdout belongs exclusively to JSON-RPC 2.0 MCP!
      upstream: createSandboxUpstream({ clock }),
      telemetry: createClickTelemetry({ logPath: null, clock }),
      resolveActor: makeActorResolver({ defaultActor: makeRoleActor('operator') }),
    },
    {
      ...DECLARATION,
      port: uiPort,
      host: process.env.HOST || '127.0.0.1',
    },
  ));

  if (system.store?.init) await system.store.init();
  await system.policies.restore();
  await system.budgets.restore();
  await system.gateway.restore();
  if (!noUi) {
    await system.webServer.start();
    process.stderr.write(`[guardgate-mcp] Local HITL Console: ${system.webServer.address()}\n`);
  }

  const mcp = system.createMcpStdio({
    input: process.stdin,
    output: process.stdout,
    actor: makeRoleActor('agent', process.env.GUARDGATE_AGENT_ID || 'mcp-stdio-agent'),
  });
  mcp.start();
  process.stderr.write('[guardgate-mcp] MCP JSON-RPC 2.0 stdio transport ready\n');

  const stop = async () => {
    mcp.stop();
    await shutdown(system);
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  process.stdin.on('end', stop);
}

if (require.main === module) {
  startCli().catch(err => {
    process.stderr.write(`[guardgate-mcp] Fatal: ${err.message}\n`);
    process.exit(1);
  });
}

module.exports = { startCli };
