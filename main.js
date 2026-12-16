// main.js — single place reading process.env; GuardGate MCP Live Sandbox entry point
const path = require('node:path');
const { realClock, seededChance } = require('./world/real');
const { memoryStore } = require('./world/store-memory');
const { makeActorResolver, makeRoleActor, ALL_RIGHTS } = require('./world/auth');
const { createSandboxUpstream } = require('./world/sandbox-upstream');
const { createClickTelemetry } = require('./world/click-telemetry');
const { DECLARATION, assemble, boot, serve, shutdown } = require('./assembly');

function buildWorldFromEnv(seed) {
  const clock = realClock();
  let store = memoryStore();
  if (process.env.DATABASE_URL) {
    const { pgStore } = require('./world/store-pg');
    store = pgStore({ connectionString: process.env.DATABASE_URL });
  }
  const tokens = process.env.OPERATOR_TOKEN
    ? { [process.env.OPERATOR_TOKEN]: { id: 'op-token', name: 'op-token', role: 'operator', rights: ALL_RIGHTS } }
    : {};
  const telemetryLog = process.env.TELEMETRY_LOG || path.join(__dirname, '..', 'telemetry.ndjson');

  return {
    clock,
    chance: seededChance(seed),
    store,
    log: process.env.SILENT_LOGS === '1' ? null : console,
    upstream: createSandboxUpstream({ clock }),
    telemetry: createClickTelemetry({ logPath: telemetryLog, app: 'guardgate-mcp-en', clock }),
    resolveActor: makeActorResolver({ defaultActor: makeRoleActor('operator'), tokens }),
  };
}

async function main() {
  const seed = Number(process.env.SEED) || Date.now();
  const declaration = {
    ...DECLARATION,
    port: Number(process.env.PORT || 4410),
    host: process.env.HOST || '127.0.0.1',
  };
  const system = await serve(boot(assemble(buildWorldFromEnv(seed), declaration)));
  console.log(`GuardGate MCP Live Sandbox listening at: ${system.webServer.address()} (seed ${seed})`);

  const stop = async () => {
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
    process.on('SIGINT', () => process.exit(130));
    await shutdown(system);
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

if (require.main === module) main().catch(err => { console.error(err); process.exit(1); });
module.exports = { main, buildWorldFromEnv };
