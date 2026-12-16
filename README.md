# GuardGate MCP & Live Sandbox

> Deterministic Policy, Budget & 4-Eyes HITL gateway in front of AI agent tools (Model Context Protocol), built on `canon-starter v0.3.0` with **zero-deps Node.js 20+ (CommonJS)**.

## Two Modes Over a Single Core (`assembly.js`)

1. **Live Web Sandbox (`npm start`):** interactive showcase at `http://127.0.0.1:4410` with no login — 4 one-click scenarios, `agent / operator / admin` role switcher (`MSI-7`), 4-eyes manual approval queue (`C09`), budget circuit breakers (`C17a` + `$ cap`), Hangars Lattice (`Safety × Budget`, `MSI-8`), and a live `ProcessTree` over SSE.
2. **Local CLI Proxy (`npx guardgate-mcp` / `npm run cli`):** JSON-RPC 2.0 `stdio` adapter (`initialize`, `tools/list`, `tools/call`) for Claude Desktop / Cursor / Antigravity with a concurrent local HITL console at `http://127.0.0.1:4415`.

## Architecture (3 Isolated Territories + L4 Hangars)

- `policies/` — `PolicyRule` (`ARCS`: `draft → active ↔ paused → retired`), `C05` + `C65 VersionedDecisionTable`, pure policies `RuleSchemaPolicy`, `ToolCallGuardPolicy`, `FourEyesApprovalPolicy`.
- `budgets/` — `AgentBudget` (`ARCS`: `healthy ↔ throttled → tripped ↔ healthy`, `revoked`), `C05` + `C17a SlidingWindowRateLimiter`, compensating `Budgets.refund` (P39) and `BreakerResetPolicy`.
- `gateway/` — `ToolInvocation` (9-state `ARCS`), `C02 BudgetedStagePipeline`, `C03 ConcurrencyPool`, `C09 HumanApprovalDesk`, `MSI-2` idempotency by `callId`, `PiiRedactionPolicy` (masks emails, phones, `sk-...`, `ghp_...`, JWT).
- `hangars/` — read-only observers `SafetyComplianceHangar × BudgetRunawayHangar` with explicit `lossDeclaration` (P40) and 4-branch localization (`nominal`, `targeted_policy_attack`, `benign_runaway_loop`, `compromised_runaway_agent`).

## Quick Start

```bash
# Start Live Sandbox (default http://127.0.0.1:4410)
node main.js

# Run all 12 mechanical locks (44 tests, < 1s)
npm test

# Local MCP stdio proxy (+ local UI at 4415)
node cli.js
```

## Configuration for Claude Desktop / Cursor

```json
{
  "mcpServers": {
    "guardgate": {
      "command": "npx",
      "args": ["guardgate-mcp"],
      "env": {
        "GUARDGATE_UI_PORT": "4415"
      }
    }
  }
}
```

Detailed circuit schematic, chip datasheets, and fault map (*Modus tollens*, P45) are in [BLUEPRINT.md](./BLUEPRINT.md).
