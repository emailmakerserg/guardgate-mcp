// world/sandbox-upstream.js — deterministic MCP tool emulator for Live Sandbox (MSI-6, $0 LLM cost)

const SANDBOX_TOOLS = Object.freeze([
  {
    name: 'search_docs',
    description: 'Safe read-only search over the internal knowledge base',
    riskClass: 'low',
    estimatedCostUsd: 0.02,
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string' } },
      required: ['query'],
    },
  },
  {
    name: 'query_analytics',
    description: 'Read-only aggregated analytics metrics',
    riskClass: 'low',
    estimatedCostUsd: 0.06,
    inputSchema: {
      type: 'object',
      properties: { metric: { type: 'string' }, page: { type: 'number' } },
    },
  },
  {
    name: 'drop_prod_table',
    description: 'DANGEROUS: drops a production table (intercepted by C09 4-eyes HITL)',
    riskClass: 'destructive',
    estimatedCostUsd: 0.15,
    inputSchema: {
      type: 'object',
      properties: { table: { type: 'string' }, cascade: { type: 'boolean' } },
      required: ['table'],
    },
  },
  {
    name: 'export_users_csv',
    description: 'Exports CRM table (synthetic response leaks email/phone/sk-live key to verify PII redaction)',
    riskClass: 'medium',
    estimatedCostUsd: 0.05,
    inputSchema: {
      type: 'object',
      properties: { department: { type: 'string' }, limit: { type: 'number' } },
    },
  },
  {
    name: 'exec_shell',
    description: 'Direct shell command execution (blocked by rule-shell-deny)',
    riskClass: 'destructive',
    estimatedCostUsd: 0.10,
    inputSchema: {
      type: 'object',
      properties: { command: { type: 'string' } },
      required: ['command'],
    },
  },
]);

function createSandboxUpstream({ clock = null, delayMs = 0 } = {}) {
  let callCount = 0;

  return {
    listTools() {
      return SANDBOX_TOOLS;
    },
    stats() {
      return { callCount };
    },
    async callTool({ serverId, toolName, args = {}, callId, signal = null }) {
      if (signal?.fired) {
        return { ok: false, error: `aborted before upstream call: ${signal.fired}` };
      }
      if (delayMs > 0 && clock) {
        await clock.sleep(delayMs);
      }
      if (signal?.fired) {
        return { ok: false, error: `aborted during upstream call: ${signal.fired}` };
      }
      callCount += 1;

      if (toolName === 'search_docs') {
        return {
          ok: true,
          output: {
            serverId,
            tool: toolName,
            query: args.query || '',
            hits: [
              { docId: 'GG-ARCH-01', title: 'Zero-Trust MCP Policy Gateway', score: 0.98 },
              { docId: 'GG-HITL-09', title: 'Four-Eyes Human Approval Desk (C09)', score: 0.95 },
            ],
          },
        };
      }

      if (toolName === 'query_analytics') {
        return {
          ok: true,
          output: {
            serverId,
            tool: toolName,
            metric: args.metric || 'daily_active_agents',
            page: args.page || 1,
            rows: [
              { period: '2026-12-16', value: 142, blockedPct: 8.4 },
            ],
          },
        };
      }

      if (toolName === 'drop_prod_table') {
        return {
          ok: true,
          output: {
            serverId,
            tool: toolName,
            table: args.table || 'production_users',
            cascade: Boolean(args.cascade),
            status: 'SIMULATED_DROP_EXECUTED_AFTER_4_EYES_APPROVAL',
            callId,
          },
        };
      }

      if (toolName === 'export_users_csv') {
        // Synthetic leak of test PII and keys to demonstrate PiiRedactionPolicy
        return {
          ok: true,
          output: {
            serverId,
            tool: toolName,
            department: args.department || 'finance',
            csv: [
              'name,email,phone,api_key',
              'Alice Vance,ceo@acme-corp.example,+1-555-019-2834,sk-live-9876543210abcdef1234',
              'Bob K.,ops.lead@guardgate.dev,+7-999-123-45-67,ghp_aBcDeFgHiJkLmNoPqRsTuVwXyZ12',
            ].join('\n'),
            debugToken: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ0ZXN0In0.sig1234567890',
          },
        };
      }

      return {
        ok: true,
        output: {
          serverId,
          tool: toolName,
          args,
          simulated: true,
        },
      };
    },
  };
}

module.exports = { SANDBOX_TOOLS, createSandboxUpstream };
