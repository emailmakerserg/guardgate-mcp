// assembly.js — pure composition root of GuardGate MCP (L3, wiring and constants only, P3, P6, P20)
const path = require('node:path');
const { ProcessTree } = require('./frame/process-tree');
const { UiMirroring } = require('./frame/ui-mirroring');
const { loggerBridge, retentionBridge } = require('./frame/bridge');
const { routesFrom } = require('./frame/action-spec');
const { scopeStore } = require('./chassis/store-scope');
const { WebServer } = require('./transport/web-server');
const { McpStdioServer } = require('./transport/mcp-stdio');

const { Policies } = require('./policies');
const POLICIES = require('./policies/vocabulary');
const { FourEyesApprovalPolicy } = require('./policies/policies');

const { Budgets } = require('./budgets');
const BUDGETS = require('./budgets/vocabulary');

const { Gateway } = require('./gateway');
const GATEWAY = require('./gateway/vocabulary');

const { SafetyComplianceHangar } = require('./hangars/safety-hangar');
const { BudgetRunawayHangar } = require('./hangars/budget-hangar');
const { HangarLattice } = require('./hangars/lattice-diagnosis');

const { ALL_RIGHTS, ROLE_RIGHTS, makeRoleActor } = require('./world/auth');
const { createSandboxUpstream } = require('./world/sandbox-upstream');
const { createClickTelemetry } = require('./world/click-telemetry');

const INTERNAL_CTX = Object.freeze({
  actor: Object.freeze({
    id: 'gateway-bridge',
    name: 'gateway-bridge',
    role: 'system',
    rights: Object.freeze(['policies.internal', 'budgets.internal']),
  }),
});

const DECLARATION = Object.freeze({
  port: 4410,
  host: '127.0.0.1',
  publicDir: path.join(__dirname, 'public'),
  actor: makeRoleActor('operator'),
  keep: 40,
  poolSize: 4,
  approvalTimeoutMs: 30000,
  stageBudgetMs: 10000,
  hangarWindowMs: 60000,
  upstreamSilenceMs: 120000,
  sandboxMode: true,
});

function forgetChildrenOf(tree, parentNodeId) {
  if (!parentNodeId) return;
  const snap = tree.getSnapshot();
  for (const node of Object.values(snap.nodesById)) {
    if (node.parentNodeId === parentNodeId) {
      tree.forget(node.nodeId);
    }
  }
}

function assemble(world, declaration = DECLARATION) {
  const {
    clock,
    store = null,
    log = null,
    resolveActor = null,
    upstream = createSandboxUpstream({ clock }),
    telemetry = createClickTelemetry({ logPath: null, clock }),
  } = world;
  const cfg = { ...DECLARATION, ...declaration };

  const tree = new ProcessTree({ now: clock.iso });
  tree.declareStatuses({ up: 'idle', down: 'completed' });
  tree.declareStatuses(POLICIES.STATUSES, POLICIES.NAMESPACE);
  tree.declareStatuses(BUDGETS.STATUSES, BUDGETS.NAMESPACE);
  tree.declareStatuses(GATEWAY.STATUSES, GATEWAY.NAMESPACE);

  const mirroring = new UiMirroring(tree);
  const gatewayMirror = new UiMirroring(tree, { namespace: GATEWAY.NAMESPACE });
  const policiesMirror = new UiMirroring(tree, { namespace: POLICIES.NAMESPACE });
  const budgetsMirror = new UiMirroring(tree, { namespace: BUDGETS.NAMESPACE });

  const safetyHangar = new SafetyComplianceHangar(tree, { clock, windowMs: cfg.hangarWindowMs });
  const budgetHangar = new BudgetRunawayHangar(tree, {
    clock,
    windowMs: cfg.hangarWindowMs,
    upstreamSilenceMs: cfg.upstreamSilenceMs,
  });
  const hangars = new HangarLattice({ safetyHangar, budgetHangar });

  const bridges = [
    ...(log ? [loggerBridge(tree, log)] : []),
    retentionBridge(tree, { nodeType: GATEWAY.NODE_TYPES.INVOCATION, namespace: GATEWAY.NAMESPACE, keep: cfg.keep }),
  ];

  const policies = new Policies({ clock, store: scopeStore(store, 'policies') });
  const budgets = new Budgets({ clock, store: scopeStore(store, 'budgets') });

  const policyActionMap = Object.fromEntries(policies.actions().map(spec => [spec.name, spec]));
  const budgetActionMap = Object.fromEntries(budgets.actions().map(spec => [spec.name, spec]));

  const scopeHandles = { policiesScope: null, budgetsScope: null, gatewayScope: null };

  const gateway = new Gateway({
    clock,
    store: scopeStore(store, 'gateway'),
    upstream,
    checkFourEyes: FourEyesApprovalPolicy.check,
    sandboxMode: cfg.sandboxMode,
    poolSize: cfg.poolSize,
    approvalTimeoutMs: cfg.approvalTimeoutMs,
    stageBudgetMs: cfg.stageBudgetMs,
    // MSI-4 directional internal bridges via internal: true doors
    evaluateCall: input => policyActionMap['Policies.evaluateCall'].call(input, INTERNAL_CTX),
    checkAndReserve: input => budgetActionMap['Budgets.checkAndReserve'].call(input, INTERNAL_CTX),
    commitReserve: input => budgetActionMap['Budgets.commitReserve'].call(input, INTERNAL_CTX),
    refund: input => budgetActionMap['Budgets.refund'].call(input, INTERNAL_CTX),
    resetTerritories: async () => {
      forgetChildrenOf(tree, scopeHandles.gatewayScope?.nodeId);
      forgetChildrenOf(tree, scopeHandles.policiesScope?.nodeId);
      forgetChildrenOf(tree, scopeHandles.budgetsScope?.nodeId);
      hangars.reset();
      await policies.resetDefaults();
      await budgets.resetDefaults();
    },
  });

  const allActions = [
    ...policies.actions(),
    ...budgets.actions(),
    ...gateway.actions(),
  ];
  const actionsByName = Object.fromEntries(allActions.map(spec => [spec.name, spec]));

  const handlers = {
    'GET /api/hangars': async () => ({
      status: 200,
      body: { ok: true, ...hangars.snapshot() },
    }),

    'GET /api/demo/role': async (_, req) => {
      const actor = resolveActor ? resolveActor(req) : cfg.actor;
      return {
        status: 200,
        body: { ok: true, actor: { id: actor.id || actor.name, name: actor.name, role: actor.role || 'operator', rights: actor.rights } },
      };
    },

    'POST /api/demo/role': async (raw) => {
      if (!raw || typeof raw !== 'object') {
        return { status: 400, body: { ok: false, code: 'bad_input', detail: { errors: ['expected JSON object'] } } };
      }
      const role = String(raw.role || '').trim();
      if (!Object.hasOwn(ROLE_RIGHTS, role)) {
        return {
          status: 400,
          body: { ok: false, code: 'bad_input', detail: { errors: [`allowed roles: ${Object.keys(ROLE_RIGHTS).join(', ')}`] } },
        };
      }
      const actor = makeRoleActor(role, raw.actorId || null);
      return {
        status: 200,
        headers: {
          'Set-Cookie': [
            `gg_role=${encodeURIComponent(actor.role)}; Path=/; SameSite=Lax`,
            `gg_actor=${encodeURIComponent(actor.id)}; Path=/; SameSite=Lax`,
          ],
        },
        body: { ok: true, actor: { id: actor.id, name: actor.name, role: actor.role, rights: actor.rights } },
      };
    },

    'POST /api/telemetry': async (raw, req) => {
      await telemetry.record(raw || {}, req);
      return { status: 200, body: { ok: true } };
    },

    // Convenient kebab-case alias for smoke tests and external calls
    'POST /api/gateway/run-demo-scenario': async (raw, req) => {
      const actor = resolveActor ? resolveActor(req) : cfg.actor;
      const envelope = await actionsByName['Gateway.runDemoScenario'].call(raw, { actor });
      const status = envelope.ok ? 200 : ({ bad_input: 400, forbidden: 403, denied: 409 }[envelope.code] || 500);
      return { status, body: envelope };
    },
  };

  const webServer = new WebServer({
    port: cfg.port,
    host: cfg.host,
    publicDir: cfg.publicDir,
    actor: cfg.actor,
    resolveActor,
    handlers,
    streams: {
      'ui-mirroring': mirroring,
      'mirror-gateway': gatewayMirror,
      'mirror-policies': policiesMirror,
      'mirror-budgets': budgetsMirror,
    },
    routes: routesFrom(allActions),
  });

  const createMcpStdio = ({ input = process.stdin, output = process.stdout, actor = makeRoleActor('agent') } = {}) =>
    new McpStdioServer({
      input,
      output,
      listTools: () => (typeof upstream.listTools === 'function' ? upstream.listTools() : []),
      submitToolCall: callInput => actionsByName['Gateway.submitToolCall'].call(callInput, { actor }),
      serverInfo: { name: 'guardgate-mcp', version: '1.0.0' },
    });

  return {
    tree,
    mirroring,
    gatewayMirror,
    policiesMirror,
    budgetsMirror,
    safetyHangar,
    budgetHangar,
    hangars,
    bridges,
    policies,
    budgets,
    gateway,
    upstream,
    telemetry,
    store,
    actions: actionsByName,
    allActions,
    webServer,
    createMcpStdio,
    _scopeHandles: scopeHandles,
  };
}

function boot(system) {
  system.mirroring.attach();
  system.gatewayMirror.attach();
  system.policiesMirror.attach();
  system.budgetsMirror.attach();
  system.hangars.attach();
  system.bridges.forEach(bridge => bridge.attach());

  const app = system.tree.root({ nodeType: 'App', kind: 'entity', title: 'GuardGate MCP' });
  app.syncState({ state: 'up' });

  const policiesScope = system.tree.scope(POLICIES.NAMESPACE).root({
    nodeType: POLICIES.NODE_TYPES.SCOPE,
    kind: 'entity',
    title: 'Policies',
  });
  policiesScope.syncState({ state: 'accepting' });
  system.policies.open({ parentNode: policiesScope });

  const budgetsScope = system.tree.scope(BUDGETS.NAMESPACE).root({
    nodeType: BUDGETS.NODE_TYPES.SCOPE,
    kind: 'entity',
    title: 'Budgets',
  });
  budgetsScope.syncState({ state: 'accepting' });
  system.budgets.open({ parentNode: budgetsScope });

  const gatewayScope = system.tree.scope(GATEWAY.NAMESPACE).root({
    nodeType: GATEWAY.NODE_TYPES.SCOPE,
    kind: 'entity',
    title: 'Gateway',
  });
  gatewayScope.syncState({ state: 'accepting' });
  system.gateway.open({ parentNode: gatewayScope });

  system._scopeHandles.policiesScope = policiesScope;
  system._scopeHandles.budgetsScope = budgetsScope;
  system._scopeHandles.gatewayScope = gatewayScope;

  return {
    ...system,
    app,
    scopes: { policiesScope, budgetsScope, gatewayScope },
  };
}

async function serve(system) {
  if (system.store?.init) await system.store.init();
  if (system.policies?.restore) await system.policies.restore();
  if (system.budgets?.restore) await system.budgets.restore();
  if (system.gateway?.restore) await system.gateway.restore();
  await system.webServer.start();
  return system;
}

async function shutdown(system) {
  try {
    await system.webServer.stop();
    await system.gateway.close();
    await Promise.all([system.policies.close(), system.budgets.close()]);
    system.scopes.gatewayScope.syncState({ state: 'closed' });
    system.scopes.budgetsScope.syncState({ state: 'closed' });
    system.scopes.policiesScope.syncState({ state: 'closed' });
    system.app.syncState({ state: 'down' });
  } finally {
    await system.webServer.stop();
    [...system.bridges].reverse().forEach(bridge => bridge.detach());
    system.hangars.detach();
    system.budgetsMirror.detach();
    system.policiesMirror.detach();
    system.gatewayMirror.detach();
    system.mirroring.detach();
    if (system.store?.close) await system.store.close();
  }
}

module.exports = { DECLARATION, ALL_RIGHTS, assemble, boot, serve, shutdown };
