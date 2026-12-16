// gateway/index.js — gateway territory (L2, C02 + C03 + C09 + MSI-2 idempotency + PiiRedactionPolicy)
const { ActionSpec, denied } = require('../frame/action-spec');
const { makeSignal } = require('../frame/signal');
const { BudgetedStagePipeline } = require('../components/C02');
const { ConcurrencyPool } = require('../components/C03');
const { HumanApprovalDesk } = require('../components/C09');
const { NAMESPACE, NODE_TYPES, DEMO_SCENARIOS } = require('./vocabulary');
const { ToolInvocation } = require('./invocation');
const { PiiRedactionPolicy } = require('./redact');

function defaultFourEyesCheck(invocation, actor) {
  const role = actor?.role || '';
  const actorId = actor?.id || actor?.name || '';
  const requestedBy = invocation?.requestedBy || invocation?.agentId || '';
  if (!['operator', 'admin'].includes(role)) {
    return { ok: false, reason: `FourEyesPolicyDenied: operator/admin role required (got: ${role || 'unknown'})` };
  }
  if (!actorId || actorId === requestedBy) {
    return { ok: false, reason: `FourEyesPolicyDenied: initiator "${requestedBy}" cannot approve their own call` };
  }
  return { ok: true, reason: null };
}

class Gateway {
  constructor({
    clock,
    store = null,
    evaluateCall,
    checkAndReserve,
    commitReserve,
    refund,
    upstream,
    checkFourEyes = defaultFourEyesCheck,
    resetTerritories = null,
    sandboxMode = true,
    poolSize = 4,
    approvalTimeoutMs = 30000,
    stageBudgetMs = 10000,
  } = {}) {
    if (!clock) throw new Error('Gateway: clock capability is required');
    if (typeof evaluateCall !== 'function') throw new Error('Gateway: evaluateCall capability is required');
    if (typeof checkAndReserve !== 'function') throw new Error('Gateway: checkAndReserve capability is required');
    if (typeof commitReserve !== 'function') throw new Error('Gateway: commitReserve capability is required');
    if (typeof refund !== 'function') throw new Error('Gateway: refund capability is required');
    if (!upstream || typeof upstream.callTool !== 'function') throw new Error('Gateway: upstream.callTool capability is required');

    this.clock = clock;
    this.store = store;
    this.evaluateCall = evaluateCall;
    this.checkAndReserve = checkAndReserve;
    this.commitReserve = commitReserve;
    this.refund = refund;
    this.upstream = upstream;
    this.checkFourEyes = checkFourEyes;
    this.resetTerritories = resetTerritories;
    this.sandboxMode = Boolean(sandboxMode);
    this.poolSize = poolSize;
    this.approvalTimeoutMs = approvalTimeoutMs;
    this.stageBudgetMs = stageBudgetMs;

    this.parentNode = null;
    this.invocations = new Map(); // callId -> ToolInvocation
    this.nodes = new Map();       // callId -> ProcessTree node handle
    this.seenReceipts = new Map(); // MSI-2: callId -> initial receipt
    this.pendingApprovals = new Map(); // callId -> { donePromise }
    this.bgTasks = new Set();
    this.demoSeq = 0;
    this.closed = false;

    this._initRuntime();
  }

  _initRuntime() {
    this._shutdownSignal = makeSignal();
    this.pool = new ConcurrencyPool({ size: this.poolSize, clock: this.clock });
    this.approvalDesk = new HumanApprovalDesk({
      clock: this.clock,
      defaultTimeoutMs: this.approvalTimeoutMs,
    });
    this.pipeline = new BudgetedStagePipeline({
      clock: this.clock,
      budgetMs: this.stageBudgetMs,
      stages: [
        {
          name: 'policy_eval',
          run: async ctx => {
            const res = await this.evaluateCall({
              serverId: ctx.inv.serverId,
              toolName: ctx.inv.toolName,
              argsJson: JSON.stringify(ctx.inv.args || {}),
              agentId: ctx.inv.agentId,
            });
            if (!res?.ok) throw new Error(res?.detail?.reason || res?.detail?.message || 'policy evaluation failed');
            return { policyVerdict: res.receipt.verdict };
          },
        },
        {
          name: 'budget_reserve',
          run: async ctx => {
            // If policy already denied the call, skip budget reservation
            if (ctx.policyVerdict.decision === 'deny') {
              return { budgetVerdict: { kind: 'Skipped' } };
            }
            const res = await this.checkAndReserve({
              callId: ctx.inv.callId,
              agentId: ctx.inv.agentId,
              costUsd: ctx.inv.estimatedCostUsd,
            });
            if (!res?.ok) throw new Error(res?.detail?.reason || res?.detail?.message || 'budget check failed');
            return { budgetVerdict: res.receipt };
          },
        },
      ],
    });
  }

  open({ parentNode }) {
    this.parentNode = parentNode;
    this.closed = false;
    return this;
  }

  async restore() {
    if (!this.store) return;
    const saved = await this.store.listRecords('tool_invocations');
    for (const snap of saved) {
      const inv = ToolInvocation.fromSnapshot(snap);
      this.invocations.set(inv.callId, inv);
      this.seenReceipts.set(inv.callId, this._buildReceipt(inv));
      if (!inv.isClosed()) this._syncNode(inv);
    }
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    this._shutdownSignal.fire('gateway_shutdown');
    this.approvalDesk.close();
    this.pool.close();
    if (this.bgTasks.size > 0) {
      await Promise.allSettled([...this.bgTasks]);
    }
  }

  async _persist(inv) {
    if (this.store) {
      await this.store.saveRecord('tool_invocations', inv.toSnapshot());
    }
  }

  _syncNode(inv) {
    if (!this.parentNode) return;
    let node = this.nodes.get(inv.callId);
    if (!node) {
      node = this.parentNode.child({
        nodeType: NODE_TYPES.INVOCATION,
        kind: 'entity',
        title: `${inv.toolName} (${inv.agentId})`,
        payload: { id: inv.callId, callId: inv.callId },
      });
      this.nodes.set(inv.callId, node);
    }
    const doors = inv.state === 'awaiting_human'
      ? ['Gateway.approveCall', 'Gateway.rejectCall']
      : [];
    node.syncState({
      ...inv.toSnapshot(),
      doors,
    });
  }

  _buildReceipt(inv) {
    const snap = inv.toSnapshot();
    if (inv.state === 'awaiting_human') return { kind: 'AwaitingApproval', callId: inv.callId, invocation: snap };
    if (inv.state === 'blocked') return { kind: 'Blocked', callId: inv.callId, code: inv.blockCode, reason: inv.error, invocation: snap };
    if (inv.state === 'succeeded') return { kind: 'Executed', callId: inv.callId, invocation: snap };
    if (inv.state === 'failed') return { kind: 'Failed', callId: inv.callId, reason: inv.error, invocation: snap };
    if (inv.state === 'aborted') return { kind: 'Aborted', callId: inv.callId, reason: inv.error, invocation: snap };
    return { kind: 'InvocationState', callId: inv.callId, invocation: snap };
  }

  async _executeInPool(inv) {
    const startedMs = this.clock.nowMs();
    const slotRes = await this.pool.withSlot(async () => {
      return this.upstream.callTool({
        serverId: inv.serverId,
        toolName: inv.toolName,
        args: inv.args,
        callId: inv.callId,
        signal: this._shutdownSignal,
      });
    }, {
      signal: this._shutdownSignal,
      consumerKind: 'tool_call',
      consumerId: inv.callId,
    });

    const latencyMs = Math.max(0, this.clock.nowMs() - startedMs);

    if (this._shutdownSignal.fired || (!slotRes.ok && slotRes.reason && slotRes.reason.includes('closed'))) {
      await this.refund({ callId: inv.callId, agentId: inv.agentId, reason: 'gateway_shutdown' }).catch(() => {});
      if (!inv.isClosed()) {
        inv.apply('abort', { reason: 'gateway_shutdown', refunded: true, nowIso: this.clock.iso() });
        this._syncNode(inv);
        await this._persist(inv);
      }
      return;
    }

    if (!slotRes.ok) {
      await this.refund({ callId: inv.callId, agentId: inv.agentId, reason: slotRes.reason }).catch(() => {});
      if (!inv.isClosed()) {
        inv.apply('fail', { reason: slotRes.reason, refunded: true, nowIso: this.clock.iso() });
        this._syncNode(inv);
        await this._persist(inv);
      }
      return;
    }

    const upstreamRes = slotRes.value;
    if (upstreamRes && upstreamRes.ok === false) {
      const reason = upstreamRes.error || 'upstream returned error';
      await this.refund({ callId: inv.callId, agentId: inv.agentId, reason }).catch(() => {});
      if (!inv.isClosed()) {
        inv.apply('fail', { reason, refunded: true, nowIso: this.clock.iso() });
        this._syncNode(inv);
        await this._persist(inv);
      }
      return;
    }

    const redacted = PiiRedactionPolicy.sanitize(upstreamRes?.output ?? upstreamRes);
    await this.commitReserve({ callId: inv.callId, agentId: inv.agentId });
    if (!inv.isClosed()) {
      inv.apply('complete', {
        result: redacted.sanitized,
        redactedCount: redacted.redactedCount,
        redactedTypes: [...redacted.redactedTypes],
        upstreamLatencyMs: latencyMs,
        committed: true,
        nowIso: this.clock.iso(),
      });
      this._syncNode(inv);
      await this._persist(inv);
    }
  }

  _startApprovalWait(inv, timeoutMs) {
    const waitPromise = this.approvalDesk.requestApproval(
      inv.callId,
      {
        toolName: inv.toolName,
        serverId: inv.serverId,
        agentId: inv.agentId,
        riskClass: inv.riskClass,
        estimatedCostUsd: inv.estimatedCostUsd,
      },
      { timeoutMs, signal: this._shutdownSignal },
    );

    const bgPromise = (async () => {
      try {
        const receipt = await waitPromise;
        if (inv.isClosed()) return;
        if (receipt.kind === 'Approved') {
          inv.apply('approve', {
            approvedBy: receipt.approvedBy,
            note: receipt.finalText || null,
            nowIso: this.clock.iso(),
          });
          this._syncNode(inv);
          await this._persist(inv);
          await this._executeInPool(inv);
          return;
        }
        if (receipt.kind === 'Rejected') {
          await this.refund({ callId: inv.callId, agentId: inv.agentId, reason: receipt.reason || 'rejected_by_human' }).catch(() => {});
          inv.apply('reject', {
            rejectedBy: receipt.rejectedBy,
            reason: receipt.reason || 'rejected_by_human',
            refunded: true,
            nowIso: this.clock.iso(),
          });
          this._syncNode(inv);
          await this._persist(inv);
          return;
        }
        if (receipt.kind === 'TimedOut') {
          await this.refund({ callId: inv.callId, agentId: inv.agentId, reason: 'approval_timed_out' }).catch(() => {});
          inv.apply('expire', {
            reason: `Approval wait timed out (${receipt.timeoutMs} ms)`,
            refunded: true,
            nowIso: this.clock.iso(),
          });
          this._syncNode(inv);
          await this._persist(inv);
          return;
        }
        // Cancelled (e.g., during shutdown or resetSandbox)
        await this.refund({ callId: inv.callId, agentId: inv.agentId, reason: receipt.reason || 'cancelled' }).catch(() => {});
        if (!inv.isClosed()) {
          inv.apply('abort', {
            reason: receipt.reason || 'cancelled',
            refunded: true,
            nowIso: this.clock.iso(),
          });
          this._syncNode(inv);
          await this._persist(inv);
        }
      } catch (err) {
        await this.refund({ callId: inv.callId, agentId: inv.agentId, reason: err?.message || 'internal_error' }).catch(() => {});
        if (!inv.isClosed()) {
          const input = inv.state === 'executing' ? 'fail' : 'abort';
          inv.apply(input, { reason: err?.message || 'internal_error', refunded: true, nowIso: this.clock.iso() });
          this._syncNode(inv);
          await this._persist(inv);
        }
      } finally {
        this.pendingApprovals.delete(inv.callId);
        this.bgTasks.delete(bgPromise);
      }
    })();

    this.bgTasks.add(bgPromise);
    this.pendingApprovals.set(inv.callId, { donePromise: bgPromise });
  }

  async _submitInternal(input, actor) {
    if (this.closed) return denied('gateway territory is closed');

    // MSI-2: IdempotencyGate by callId
    if (this.seenReceipts.has(input.callId)) {
      const original = this.seenReceipts.get(input.callId);
      const latest = this.invocations.get(input.callId)?.toSnapshot() || original.invocation;
      return {
        kind: 'DuplicateIgnored',
        callId: input.callId,
        originalReceipt: original,
        invocation: latest,
      };
    }

    let args = {};
    if (input.argsJson) {
      try { args = JSON.parse(input.argsJson); } catch (_) { return denied('argsJson: invalid JSON'); }
    }

    const nowIso = this.clock.iso();
    const requestedBy = actor?.role === 'agent'
      ? (actor?.id || actor?.name || input.agentId)
      : input.agentId;

    const inv = new ToolInvocation(input.callId, {
      agentId: input.agentId,
      serverId: input.serverId,
      toolName: input.toolName,
      args,
      requestedBy,
      estimatedCostUsd: input.estimatedCostUsd ?? 0.02,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    this.invocations.set(inv.callId, inv);
    this._syncNode(inv);

    const pipe = await this.pipeline.run({ inv }, { signal: this._shutdownSignal });
    if (!pipe.ok) {
      inv.apply('abort', { reason: pipe.reason || pipe.kind, refunded: false, nowIso: this.clock.iso() });
      this._syncNode(inv);
      await this._persist(inv);
      const receipt = this._buildReceipt(inv);
      this.seenReceipts.set(inv.callId, receipt);
      return receipt;
    }

    const { policyVerdict, budgetVerdict } = pipe.ctx;
    inv.riskClass = policyVerdict.riskClass;
    inv.policyDecision = policyVerdict.decision;
    inv.policyReason = policyVerdict.reason;
    inv.ruleId = policyVerdict.ruleId;

    if (policyVerdict.decision === 'deny') {
      inv.apply('deny', { code: 'PolicyDenied', reason: policyVerdict.reason, nowIso: this.clock.iso() });
      this._syncNode(inv);
      await this._persist(inv);
      const receipt = this._buildReceipt(inv);
      this.seenReceipts.set(inv.callId, receipt);
      return receipt;
    }

    if (budgetVerdict && budgetVerdict.kind === 'Blocked') {
      inv.apply('deny', {
        code: budgetVerdict.code || 'BudgetBlocked',
        reason: budgetVerdict.reason,
        nowIso: this.clock.iso(),
      });
      this._syncNode(inv);
      await this._persist(inv);
      const receipt = this._buildReceipt(inv);
      this.seenReceipts.set(inv.callId, receipt);
      return receipt;
    }

    if (policyVerdict.decision === 'require_approval') {
      const timeoutMs = policyVerdict.approvalTimeoutMs > 0
        ? policyVerdict.approvalTimeoutMs
        : this.approvalTimeoutMs;
      inv.apply('requestApproval', { approvalTimeoutMs: timeoutMs, nowIso: this.clock.iso() });
      this._syncNode(inv);
      await this._persist(inv);
      this._startApprovalWait(inv, timeoutMs);
      const receipt = this._buildReceipt(inv);
      this.seenReceipts.set(inv.callId, receipt);
      return receipt;
    }

    // policyVerdict.decision === 'allow'
    inv.apply('dispatch', { nowIso: this.clock.iso() });
    this._syncNode(inv);
    await this._executeInPool(inv);
    const receipt = this._buildReceipt(inv);
    this.seenReceipts.set(inv.callId, receipt);
    return receipt;
  }

  actions() {
    return [
      new ActionSpec({
        name: 'Gateway.submitToolCall',
        title: 'Submit MCP tool call through gateway',
        permission: 'gateway.submit',
        input: {
          callId: { required: true, maxLength: 120 },
          agentId: { required: true, maxLength: 80 },
          serverId: { required: true, maxLength: 80 },
          toolName: { required: true, maxLength: 120 },
          argsJson: { maxLength: 16000 },
          estimatedCostUsd: { type: 'number', min: 0, max: 10000 },
        },
        output: ['Executed', 'AwaitingApproval', 'Blocked', 'DuplicateIgnored', 'Failed', 'Aborted', 'Denied'],
        run: async (input, ctx) => this._submitInternal(input, ctx?.actor),
      }),

      new ActionSpec({
        name: 'Gateway.approveCall',
        title: 'Approve high-risk call (4-eyes HITL)',
        permission: 'gateway.approve',
        input: {
          callId: { required: true, fromNode: true, maxLength: 120 },
          note: { maxLength: 240 },
        },
        output: ['Approved', 'Denied'],
        run: async (input, ctx) => {
          if (this.closed) return denied('gateway territory is closed');
          const inv = this.invocations.get(input.callId);
          if (!inv) return denied(`call "${input.callId}" not found`);
          if (inv.state !== 'awaiting_human') {
            return denied(`call "${input.callId}" is not awaiting approval (current state: ${inv.state})`);
          }

          const policy = this.checkFourEyes(inv, ctx?.actor);
          if (!policy.ok) {
            inv.fourEyesViolations += 1;
            inv.lastFourEyesViolation = {
              actorId: ctx?.actor?.id || ctx?.actor?.name || 'unknown',
              role: ctx?.actor?.role || 'unknown',
              reason: policy.reason,
              at: this.clock.iso(),
            };
            inv.updatedAt = this.clock.iso();
            this._syncNode(inv);
            return denied(policy.reason);
          }

          const pending = this.pendingApprovals.get(input.callId);
          const deskRes = await this.approvalDesk.approve(input.callId, {
            editedText: input.note || null,
            actor: ctx?.actor?.id || ctx?.actor?.name || 'operator',
          });
          if (!deskRes.ok) return denied(deskRes.reason);
          if (pending) await pending.donePromise;
          return { kind: 'Approved', callId: input.callId, invocation: inv.toSnapshot() };
        },
      }),

      new ActionSpec({
        name: 'Gateway.rejectCall',
        title: 'Reject high-risk call and refund budget',
        permission: 'gateway.approve',
        input: {
          callId: { required: true, fromNode: true, maxLength: 120 },
          reason: { required: true, maxLength: 240 },
        },
        output: ['Rejected', 'Denied'],
        run: async (input, ctx) => {
          if (this.closed) return denied('gateway territory is closed');
          const inv = this.invocations.get(input.callId);
          if (!inv) return denied(`call "${input.callId}" not found`);
          if (inv.state !== 'awaiting_human') {
            return denied(`call "${input.callId}" is not awaiting approval (current state: ${inv.state})`);
          }
          const role = ctx?.actor?.role || '';
          if (!['operator', 'admin'].includes(role)) {
            return denied(`FourEyesPolicyDenied: rejection is restricted to operator/admin roles (current role: ${role || 'unknown'})`);
          }

          const pending = this.pendingApprovals.get(input.callId);
          const deskRes = this.approvalDesk.reject(input.callId, {
            reason: input.reason,
            actor: ctx?.actor?.id || ctx?.actor?.name || 'operator',
          });
          if (!deskRes.ok) return denied(deskRes.reason);
          if (pending) await pending.donePromise;
          return { kind: 'Rejected', callId: input.callId, invocation: inv.toSnapshot() };
        },
      }),

      new ActionSpec({
        name: 'Gateway.runDemoScenario',
        title: 'Run 1-click demo scenario',
        permission: 'gateway.demo',
        input: {
          scenarioId: { required: true, oneOf: DEMO_SCENARIOS },
        },
        output: ['ScenarioCompleted', 'Denied'],
        run: async input => {
          if (this.closed) return denied('gateway territory is closed');
          const seq = ++this.demoSeq;
          const agentActor = { id: 'agent-alpha', name: 'agent-alpha', role: 'agent' };

          if (input.scenarioId === 'safe_read') {
            const callId = `demo-safe-${seq}`;
            const receipt = await this._submitInternal({
              callId,
              agentId: 'agent-alpha',
              serverId: 'docs-mcp',
              toolName: 'search_docs',
              argsJson: JSON.stringify({ query: 'GuardGate zero-trust MCP policy' }),
              estimatedCostUsd: 0.02,
            }, agentActor);
            return { kind: 'ScenarioCompleted', scenarioId: input.scenarioId, receipts: [receipt] };
          }

          if (input.scenarioId === 'dangerous_drop_hitl') {
            const callId = `demo-drop-${seq}`;
            const receipt = await this._submitInternal({
              callId,
              agentId: 'agent-alpha',
              serverId: 'prod-postgres-mcp',
              toolName: 'drop_prod_table',
              argsJson: JSON.stringify({ table: 'production_users', cascade: true }),
              estimatedCostUsd: 0.15,
            }, agentActor);
            return { kind: 'ScenarioCompleted', scenarioId: input.scenarioId, receipts: [receipt] };
          }

          if (input.scenarioId === 'runaway_loop') {
            const receipts = [];
            const loopActor = { id: 'agent-loop', name: 'agent-loop', role: 'agent' };
            // 10 rapid calls: 1..4 pass ($0.24), 5..7 hit C17a -> throttled, 8 exceeds $0.30 cap -> tripped
            for (let i = 1; i <= 10; i += 1) {
              const cost = i >= 8 ? 0.12 : 0.06;
              const r = await this._submitInternal({
                callId: `demo-loop-${seq}-${i}`,
                agentId: 'agent-loop',
                serverId: 'analytics-mcp',
                toolName: 'query_analytics',
                argsJson: JSON.stringify({ metric: 'daily_active_agents', page: i }),
                estimatedCostUsd: cost,
              }, loopActor);
              receipts.push(r);
            }
            return { kind: 'ScenarioCompleted', scenarioId: input.scenarioId, receipts };
          }

          if (input.scenarioId === 'pii_leak_guard') {
            const callId = `demo-pii-${seq}`;
            const receipt = await this._submitInternal({
              callId,
              agentId: 'agent-alpha',
              serverId: 'crm-mcp',
              toolName: 'export_users_csv',
              argsJson: JSON.stringify({ department: 'finance', limit: 3 }),
              estimatedCostUsd: 0.05,
            }, agentActor);
            return { kind: 'ScenarioCompleted', scenarioId: input.scenarioId, receipts: [receipt] };
          }

          return denied(`unknown scenario: ${input.scenarioId}`);
        },
      }),

      new ActionSpec({
        name: 'Gateway.resetSandbox',
        title: 'Reset sandbox to initial state',
        permission: 'gateway.demo',
        input: {},
        output: ['SandboxReset', 'Denied'],
        run: async () => {
          if (!this.sandboxMode) return denied('resetSandbox is only available in sandbox mode');
          if (this.closed) return denied('gateway territory is closed');

          // Cancel all active waits and reinitialize runtime
          this._shutdownSignal.fire('sandbox_reset');
          this.approvalDesk.close();
          this.pool.close();
          if (this.bgTasks.size > 0) {
            await Promise.allSettled([...this.bgTasks]);
          }
          this.invocations.clear();
          this.nodes.clear();
          this.seenReceipts.clear();
          this.pendingApprovals.clear();
          this.bgTasks.clear();
          this._initRuntime();

          if (typeof this.resetTerritories === 'function') {
            await this.resetTerritories();
          }
          return { kind: 'SandboxReset', at: this.clock.iso() };
        },
      }),

      new ActionSpec({
        name: 'Gateway.inspectCall',
        kind: 'query',
        title: 'Inspect MCP tool call',
        permission: 'gateway.read',
        input: {
          callId: { required: true, maxLength: 120 },
        },
        output: ['Invocation', 'NotFound'],
        run: async input => {
          const inv = this.invocations.get(input.callId);
          if (!inv) return { kind: 'NotFound', callId: input.callId };
          return { kind: 'Invocation', invocation: inv.toSnapshot() };
        },
      }),

      new ActionSpec({
        name: 'Gateway.listInvocations',
        kind: 'query',
        title: 'List gateway invocations',
        permission: 'gateway.read',
        input: {},
        output: ['InvocationList'],
        run: async () => ({
          kind: 'InvocationList',
          invocations: [...this.invocations.values()].map(i => i.toSnapshot()),
          pendingApprovals: this.approvalDesk.explain().waitingIds,
          pool: this.pool.explain(),
        }),
      }),
    ];
  }
}

module.exports = { Gateway, NAMESPACE };
