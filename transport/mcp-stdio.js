// transport/mcp-stdio.js — thin JSON-RPC 2.0 MCP stdio adapter over gateway doors (P9, DualTransportSameCore)
const readline = require('node:readline');

const ERR_PARSE = -32700;
const ERR_INVALID_REQUEST = -32600;
const ERR_METHOD_NOT_FOUND = -32601;
const ERR_INVALID_PARAMS = -32602;
const ERR_POLICY_BLOCKED = -32001;
const ERR_APPROVAL_REQUIRED = -32002;

class McpStdioServer {
  constructor({
    submitToolCall,
    listTools = () => [],
    serverInfo = { name: 'guardgate-mcp', version: '1.0.0' },
    input = process.stdin,
    output = process.stdout,
    defaultAgentId = 'mcp-stdio-agent',
    defaultServerId = 'local-mcp',
  } = {}) {
    if (typeof submitToolCall !== 'function') {
      throw new Error('McpStdioServer: submitToolCall capability is required');
    }
    this.submitToolCall = submitToolCall;
    this.listTools = listTools;
    this.serverInfo = serverInfo;
    this.input = input;
    this.output = output;
    this.defaultAgentId = defaultAgentId;
    this.defaultServerId = defaultServerId;
    this.seq = 0;
    this.rl = null;
  }

  start() {
    if (this.rl) return this;
    this.rl = readline.createInterface({ input: this.input, crlfDelay: Infinity });
    this.rl.on('line', async line => {
      const trimmed = line.trim();
      if (!trimmed) return;
      let msg;
      try {
        msg = JSON.parse(trimmed);
      } catch (_) {
        this._write({
          jsonrpc: '2.0',
          id: null,
          error: { code: ERR_PARSE, message: 'Parse error: invalid JSON' },
        });
        return;
      }
      const response = await this.handleMessage(msg);
      if (response) this._write(response);
    });
    return this;
  }

  stop() {
    if (this.rl) {
      this.rl.close();
      this.rl = null;
    }
  }

  _write(obj) {
    if (this.output && typeof this.output.write === 'function') {
      this.output.write(`${JSON.stringify(obj)}\n`);
    }
  }

  async handleMessage(msg) {
    if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
      return {
        jsonrpc: '2.0',
        id: msg?.id ?? null,
        error: { code: ERR_INVALID_REQUEST, message: 'Invalid JSON-RPC 2.0 request' },
      };
    }

    const { id, method, params = {} } = msg;
    const isNotification = id === undefined;

    if (method === 'notifications/initialized') {
      return null;
    }

    if (method === 'initialize') {
      if (isNotification) return null;
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: this.serverInfo,
        },
      };
    }

    if (method === 'ping') {
      return isNotification ? null : { jsonrpc: '2.0', id, result: {} };
    }

    if (method === 'tools/list') {
      if (isNotification) return null;
      const tools = await Promise.resolve(this.listTools());
      return {
        jsonrpc: '2.0',
        id,
        result: { tools },
      };
    }

    if (method === 'tools/call') {
      if (!params || typeof params.name !== 'string' || !params.name.trim()) {
        return isNotification ? null : {
          jsonrpc: '2.0',
          id,
          error: { code: ERR_INVALID_PARAMS, message: 'tools/call requires params.name' },
        };
      }

      const meta = params._meta && typeof params._meta === 'object' ? params._meta : {};
      const callId = String(meta.callId || `mcp-${++this.seq}`);
      const agentId = String(meta.agentId || this.defaultAgentId);
      const serverId = String(meta.serverId || this.defaultServerId);
      const estimatedCostUsd = Number.isFinite(meta.estimatedCostUsd) ? meta.estimatedCostUsd : 0.02;
      const argsJson = JSON.stringify(params.arguments && typeof params.arguments === 'object' ? params.arguments : {});

      const envelope = await this.submitToolCall({
        callId,
        agentId,
        serverId,
        toolName: params.name,
        argsJson,
        estimatedCostUsd,
      });

      if (isNotification) return null;

      if (!envelope.ok) {
        return {
          jsonrpc: '2.0',
          id,
          error: {
            code: ERR_POLICY_BLOCKED,
            message: envelope.detail?.reason || envelope.detail?.message || envelope.code,
            data: { code: envelope.code, detail: envelope.detail },
          },
        };
      }

      const receipt = envelope.receipt;
      const inv = receipt.invocation || {};

      if (receipt.kind === 'Blocked' || ['blocked', 'rejected_by_human', 'timed_out', 'failed', 'aborted'].includes(inv.state)) {
        return {
          jsonrpc: '2.0',
          id,
          error: {
            code: ERR_POLICY_BLOCKED,
            message: receipt.reason || inv.error || `GuardGate blocked call (${inv.state})`,
            data: {
              callId: inv.callId || callId,
              state: inv.state || 'blocked',
              blockCode: inv.blockCode || receipt.code || 'PolicyDenied',
              riskClass: inv.riskClass || null,
            },
          },
        };
      }

      if (receipt.kind === 'AwaitingApproval' || inv.state === 'awaiting_human') {
        return {
          jsonrpc: '2.0',
          id,
          error: {
            code: ERR_APPROVAL_REQUIRED,
            message: `GuardGate HITL approval required for ${params.name} (callId=${inv.callId || callId})`,
            data: {
              callId: inv.callId || callId,
              state: 'awaiting_human',
              approvalTimeoutMs: inv.approvalTimeoutMs || 30000,
              riskClass: inv.riskClass || 'destructive',
            },
          },
        };
      }

      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [
            {
              type: 'text',
              text: typeof inv.result === 'string' ? inv.result : JSON.stringify(inv.result ?? null),
            },
          ],
          isError: false,
          _guardgate: {
            callId: inv.callId || callId,
            state: inv.state || 'succeeded',
            duplicate: receipt.kind === 'DuplicateIgnored',
            redactedCount: inv.redactedCount || 0,
            redactedTypes: inv.redactedTypes || [],
          },
        },
      };
    }

    if (isNotification) return null;
    return {
      jsonrpc: '2.0',
      id,
      error: { code: ERR_METHOD_NOT_FOUND, message: `Method not found: ${method}` },
    };
  }
}

module.exports = {
  McpStdioServer,
  ERR_PARSE,
  ERR_INVALID_REQUEST,
  ERR_METHOD_NOT_FOUND,
  ERR_INVALID_PARAMS,
  ERR_POLICY_BLOCKED,
  ERR_APPROVAL_REQUIRED,
};
