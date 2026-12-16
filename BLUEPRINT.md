# BLUEPRINT: `GuardGate MCP & Live Sandbox` (Portfolio Project #1 / #88 A15 + #72 R15)

> **Created:** 2026-12-17 · **Meta-cycle Phase:** Phase 2 (1st derivative — schematic before code)  
> **Core Frame:** `canon-starter` **v0.3.0** (Node.js 20+ CommonJS, zero-deps) + `logical_components_js` **v0.5.0** (`C02`, `C03`, `C05`, `C09`, `C17a`, `C65`)  
> **VDS Footprint:** ~25–35 MB RAM, 0 external databases in sandbox mode (session-scoped `store-memory` + append-only NDJSON click telemetry), optional `store-pg` for Team mode.

---

## 1. Purpose and System Boundaries

**`GuardGate`** is a deterministic Policy & Budget gateway sitting in front of AI agent tools (MCP — Model Context Protocol), delivered in **two modes over a single domain core (P9)**:

1. **Live Web Sandbox (public showcase on a lightweight VDS for hiring managers, CTOs, and tech leads):**  
   Boots in 3 seconds **with zero signup or login**. Visitors trigger realistic 1-click AI agent scenarios (safe read, dangerous `drop_prod_table` intercepted into 4-eyes human approval, runaway loop tripping the budget circuit breaker, PII leak), switch roles (`agent` / `operator` / `auditor` via `MSI-7`), and watch the live `ProcessTree` over SSE, `ARCS` automata, and anomaly localization in the `MSI-8` Hangars Lattice (`Safety × Budget`).
2. **Local CLI Proxy (`npx guardgate-mcp`):**  
   A working `stdio` JSON-RPC 2.0 proxy in front of any MCP server (for Cursor / Claude Code / Antigravity) that enforces `guardgate.policy.json`, blocks dangerous calls, opens a local `mountMirror` approval console at `http://127.0.0.1:4415`, and requires zero cloud infrastructure (`$0` infra).

### Explicitly OUT of Scope for v1 (P34 — measure and focus)
- **No** custom registration, OAuth, billing, or multi-tenant SaaS (the sandbox uses isolated ephemeral TTL sessions + the `MSI-7` demo role switcher).
- **No** paid live LLM calls on the VDS (both agent and upstream MCP tools are deterministically emulated via `world/sandbox-upstream.js` — zero risk of burning API keys and 100% reproducible demos).
- **No** heavy database required for v1 sandbox (`store-pg` support is preserved via the `canon-starter` contract, while the VDS runs lightweight `store-memory` + append-only NDJSON click/referrer logging in `world/click-telemetry.js`).
- **No** ML prompt-injection detectors — the architecture bets strictly on **deterministic policies, `ActionSpec` contracts, `C17a` rate limits, circuit breakers, and `C09` HITL**.

---

## 2. Four Integration Layers (L0 / L1 / L2 / L3 + L4 Observation)

| Layer | Components & Role | Project Files | Guiding Principles & Blocks |
|---|---|---|---|
| **L0. Passive Elements** | Unified vocabulary of statuses, risk classes, and verdicts; pure predicate policies (`ToolCallGuardPolicy`, `FourEyesApprovalPolicy`, `PiiRedactionPolicy`); `C65` decision table | `policies/vocabulary.js`<br>`policies/policies.js`<br>`budgets/vocabulary.js`<br>`gateway/vocabulary.js`<br>`gateway/redact.js` | P10, P13, P14, P41, P44, `MSI-1`, `C65` |
| **L1. Active Components** | `frame/` kernel (unmodified from `canon-starter`); automaton entities `PolicyRule`, `AgentBudget`, `ToolInvocation` with declarative `ARCS` and `deadEnds`; drop-in chips `C02`, `C03`, `C05`, `C09`, `C17a` | `frame/*` (from starter)<br>`components/{C02,C03,C05,C09,C17a,C65}.js`<br>`{policies,budgets,gateway}/*.js` | P1, P21, P25, P27, P38, P39, P48, P49 |
| **L2. Chips (DDD Territories)** | 3 autonomous territories with zero direct cross-imports:<br>1. `policies` — rules and risk evaluation<br>2. `budgets` — rate-limit, dollar cap, and breaker<br>3. `gateway` — MCP call intake, `C09` HITL, and execution | `policies/index.js`<br>`budgets/index.js`<br>`gateway/index.js` | P28, P30, P36, P46, `MSI-2`, `MSI-4`, `MSI-5` |
| **L3. Circuit Board & Rig** | Pure composition root `assembly.js` (wiring and constants only, P6); world adapters `world/` (clock, chance, auth `MSI-7`, store, sandbox-upstream, click-telemetry); two thin transports (`web-server.js` + `mcp-stdio.js`); showcase `public/` (`mirror.js` + product skin); mechanical locks and fault tests `test/` | `assembly.js`, `main.js`, `cli.js`<br>`world/{real,auth,store-memory,sandbox-upstream,click-telemetry}.js`<br>`transport/{web-server,mcp-stdio}.js`<br>`public/{index.html,mirror.js,skins.js}`<br>`test/*.test.js` | P3, P6, P9, P42, P45, P50, `MSI-3`, `MSI-6`, `MSI-7` |
| **L4. Observation Dome** | Lattice of two intersecting read-only Hangars over `ProcessTree`: `SafetyComplianceHangar × BudgetRunawayHangar` with explicit `lossDeclaration` (P40) and intersection diagnosis | `hangars/safety-hangar.js`<br>`hangars/budget-hangar.js`<br>`hangars/lattice-diagnosis.js` | P38, P40, `MSI-8` |

---

## 3. Circuit Board Schematic (`assembly.js`)

```text
  [Hiring Manager / CTO Browser]            [Cursor / Claude Code / Antigravity]
     (HTTP + SSE + Cookie MSI-7)                 (JSON-RPC 2.0 stdin/stdout)
                 │                                              │
                 ▼                                              ▼
   ┌───────────────────────────┐                  ┌───────────────────────────┐
   │ transport/web-server.js   │                  │ transport/mcp-stdio.js    │
   │ /api/doors  /api/live SSE │                  │ tools/call → gateway door │
   │ + click-telemetry beacon  │                  └─────────────┬─────────────┘
   └─────────────┬─────────────┘                                │
                 └──────────────────────┬───────────────────────┘
                                        ▼
  ═══════════════════════════ assembly.js (wiring only, P3) ══════════════════════════════
        │                               │                                 │
        ▼                               ▼                                 ▼
  ┌─────────────────────┐        ┌─────────────────────┐        ┌─────────────────────────┐
  │ IC-1: policies      │        │ IC-2: budgets       │        │ IC-3: gateway           │
  │ [C05 + C65 + L0]    │        │ [C05 + C17a]        │        │ [C02 + C03 + C09 + MSI2]│
  │                     │◄─cap───│                     │◄─cap───│                         │
  │ • rules ledger      │ eval   │ • sliding rate-lim  │ check/ │ • MCP call ARCS         │
  │ • risk classification│ (int) │ • $ cap & breaker   │ refund │ • 4-eyes HITL desk      │
  │ • 4-eyes policy     │        │ • throttled/tripped │ (int)  │ • PII output redaction  │
  └──────────┬──────────┘        └──────────┬──────────┘        └──────┬──────────┬───────┘
             │                              │                          │          │
             │                              │                    cap: execute     │
             │                              │                          ▼          │
             │                              │                ┌──────────────────┐ │
             │                              │                │ world/upstream   │ │
             │                              │                │ (sandbox OR      │ │
             │                              │                │  real MCP child) │ │
             │                              │                └──────────────────┘ │
             └──────────────────────────────┴──────────────────────────┬──────────┘
                                                                       ▼
                                                        ┌─────────────────────────────┐
                                                        │   frame/ProcessTree (P25)   │
                                                        └──────┬───────────────┬──────┘
                                                               │               │
                                    ┌──────────────────────────▼──┐      ┌─────▼──────────────────────┐
                                    │ frame/UiMirroring → SSE     │      │ L4 Hangars (MSI-8, RO)     │
                                    │ public/mirror.js (P50)      │      │ SafetyHangar × BudgetHangar│
                                    └─────────────────────────────┘      │ → 4-branch diagnosis       │
                                                                         └────────────────────────────┘
```

### Directional Bridge Traces in `assembly.js` (`MSI-4`)
1. `gateway` → `policies.evaluateCall` (`internal: true`, right `policies.internal`) — pure evaluation of risk and required mode (`allow | require_approval | deny`) for a given `toolName` and arguments.
2. `gateway` → `budgets.checkAndReserve` (`internal: true`, right `budgets.internal`) — `C17a` rate window check, breaker check, and atomic reservation of `estimatedCostUsd`.
3. `gateway` → `budgets.refund` (`internal: true`, right `budgets.internal`) — **compensating trace (P39)** on `rejected_by_human`, `timed_out`, or pre-execution abort.
4. `gateway` → `world.upstream.callTool(serverId, toolName, args, signal)` — narrowed execution capability (deterministic `sandbox-upstream` in sandbox mode, child MCP process in CLI).
5. `ProcessTree` → `SafetyComplianceHangar` & `BudgetRunawayHangar` — strictly read-only subscribers (`attach`/`detach`), **zero reverse imports** into territories.

---

## 4. Chip Datasheets (L2 Territories)

### 4.1. `policies` Territory (`namespace: 'policies'`)
- **Source of truth:** ledger of MCP tool admission rules (`PolicyRule`) and active decision-table version (`C65`).
- **Storage:** `C05 VersionedEntityLedger` over `store.scope('policies')`.
- **`PolicyRule` entity — `ARCS` table (P49):**
  - `draft` (`idle`) —`activate`→ `active` (`idle`)
  - `active` (`idle`) —`pause`→ `paused` (`idle`) *(reversible, `MSI-5`)*
  - `paused` (`idle`) —`resume`→ `active` (`idle`)
  - `draft | active | paused` —`retire`→ `retired` (`cancelled`, **terminal**, `deadEnds`)
- **Pure L0 policies (`policies.js`, P14):**
  - `RuleSchemaPolicy`: rejects empty `toolPattern`, unknown `action`, negative `approvalTimeoutMs`.
  - `ToolCallGuardPolicy.check(call, matchedRule)` → `{ decision: 'allow' | 'require_approval' | 'deny', riskClass, reason, ruleId, ruleVersion }`. *(Default-deny for unmatched destructive calls!)*
- **Entrance doors (`ActionSpec`):**
  - Public: `policies.upsertRule`, `policies.activate`, `policies.pause`, `policies.resume`, `policies.retire`
  - Internal (`internal: true`): `policies.evaluateCall`
- **Outbound capabilities:** `clock`, `store`, `tree.scope('policies')`.

### 4.2. `budgets` Territory (`namespace: 'budgets'`)
- **Source of truth:** financial limits (`capUsd`, `spentUsd`, `reservedUsd`), sliding rate-limit window (`C17a SlidingWindowRateLimiter`), and emergency circuit breaker state per `agentId`.
- **`AgentBudget` entity — `ARCS` table (P49):**
  - `healthy` (`idle`) —`hitRateLimit`→ `throttled` (`idle`) *(reversible, `MSI-5`)*
  - `throttled` (`idle`) —`recoverWindow`→ `healthy` (`idle`)
  - `healthy | throttled` —`tripBreaker`→ `tripped` (`idle` — **breaker tripped**: `capUsd` or `maxConsecutiveDenials` exceeded; resettable only manually by an operator!)
  - `tripped` (`idle`) —`resetBreaker`→ `healthy` (`idle`)
  - `healthy | throttled | tripped` —`revoke`→ `revoked` (`cancelled`, **terminal**, `deadEnds`)
- **Pure L0 policies:**
  - `BudgetReservePolicy.check(budget, rateVerdict, costUsd)`: `revoked`/`tripped` deny immediately, `rateVerdict.allowed === false` transitions to `throttled`, and `spentUsd + reservedUsd + costUsd > capUsd` triggers `tripBreaker`.
  - `BreakerResetPolicy.check(budget, actor)`: `operator` or `admin` role only (an agent cannot reset its own breaker!).
- **Entrance doors (`ActionSpec`):**
  - Public: `budgets.configure`, `budgets.resetBreaker`, `budgets.revoke`
  - Internal (`internal: true`): `budgets.checkAndReserve`, `budgets.refund`, `budgets.commitReserve`
- **Outbound capabilities:** `clock`, `store`, `tree.scope('budgets')`.

### 4.3. `gateway` Territory (`namespace: 'gateway'`)
- **Source of truth:** lifecycle of every intercepted MCP call (`ToolInvocation`), manual approval queue (`C09 HumanApprovalDesk`), and idempotency table (`MSI-2` by `callId`).
- **Embedded drop-in blocks:** `C02 BudgetedStagePipeline` (processing stages), `C03 ConcurrencyPool` (at most `N` concurrent upstream calls), `C09 HumanApprovalDesk` (operator wait with hard timeout).
- **`ToolInvocation` entity — `ARCS` table (P49):**
  - `received` (`running`) —`deny`→ `blocked` (`cancelled`, terminal)
  - `received` (`running`) —`requestApproval`→ `awaiting_human` (`idle` — consumes 0 CPU while waiting in `C09`!)
  - `received` (`running`) —`dispatch`→ `executing` (`running`)
  - `awaiting_human` (`idle`) —`approve`→ `executing` (`running`)
  - `awaiting_human` (`idle`) —`reject`→ `rejected_by_human` (`cancelled`, terminal + `budgets.refund`)
  - `awaiting_human` (`idle`) —`expire`→ `timed_out` (`failed`, terminal + `budgets.refund`)
  - `executing` (`running`) —`complete`→ `succeeded` (`completed`, terminal + `budgets.commitReserve`)
  - `executing` (`running`) —`fail`→ `failed` (`failed`, terminal + `budgets.refund`)
  - `executing` (`running`) —`abort`→ `aborted` (`cancelled`, terminal + `budgets.refund`)
- **Terminal states (`deadEnds`):** `blocked`, `rejected_by_human`, `timed_out`, `succeeded`, `failed`, `aborted` (0 outgoing arcs — strict P27!).
- **Pure L0 policies (`MSI-1`):**
  - `FourEyesApprovalPolicy.check(invocation, actor)`: requires `actor.role ∈ ['operator', 'admin']` **AND** `actor.id !== invocation.requestedBy` (an agent or initiator cannot approve its own request!).
  - `PiiRedactionPolicy.sanitize(output)`: pure deterministic masking of emails / phones / JWT / API keys (`sk-...`, `ghp_...`) in the upstream response before returning to the agent (recording the count of redacted matches in the receipt).
- **Entrance doors (`ActionSpec`):**
  - Public:
    - `gateway.submitToolCall` (`callId`, `agentId`, `serverId`, `toolName`, `args`, `estimatedCostUsd`)
    - `gateway.approveCall` (`callId`, `note?`)
    - `gateway.rejectCall` (`callId`, `reason`)
    - `gateway.runDemoScenario` (`scenarioId`: `'safe_read' | 'dangerous_drop_hitl' | 'runaway_loop' | 'pii_leak_guard'`)
    - `gateway.resetSandbox` *(sandbox mode only; resets current session demo state)*
- **Outbound capabilities:** `clock`, `store`, `tree.scope('gateway')`, `evaluateCall`, `checkAndReserve`, `commitReserve`, `refund`, `upstream.callTool`.

### 4.4. L4 Observation Dome (`hangars/`, `MSI-8`)
- **`SafetyComplianceHangar` (`lossDeclaration`: 60s sliding window, retains only counters and last 20 violations, drops argument payloads):**
  - `Quiet`: no denials and no `awaiting_human` calls stalled > 50% of timeout.
  - `Notice`: ≥ 1 call awaiting approval or 1 isolated policy denial.
  - `Breach`: ≥ 2 `destructive` attempts in the window OR a `FourEyesApprovalPolicy` bypass attempt OR an expired `timed_out` wait.
- **`BudgetRunawayHangar` (`lossDeclaration`: 60s sliding window, per-`agentId` aggregates and upstream health):**
  - `Quiet`: spend < 70% cap, 0 `throttled`/`tripped`, upstream responding within SLA.
  - `Notice`: spend 70–95% cap OR single `throttled`.
  - `Breach`: `tripped` (breaker tripped) OR ≥ 3 `throttled` in window OR upstream silent > `upstreamSilenceMs`.
- **`Safety × Budget` Intersection Matrix (rendered directly in the `mountMirror` UI):**
  - `Safety=Quiet × Budget=Quiet` → **`nominal`** *(Nominal agent operation)*
  - `Safety=Breach × Budget=Quiet` → **`targeted_policy_attack`** *(Targeted dangerous command / prompt injection)*
  - `Safety=Quiet × Budget=Breach` → **`benign_runaway_loop`** *(Benign agent loop — burning budget / rate limit)*
  - `Safety=Breach × Budget=Breach` → **`compromised_runaway_agent`** *(Combined anomaly — `budgets.revoke` recommended)*

---

## 5. Reused & Candidate Micro-Assemblies

### Reused from `canon-starter` and `logical_components_js v0.5.0`
- **Drop-in C-blocks (6 of 13 ready-made):** `C02 BudgetedStagePipeline`, `C03 ConcurrencyPool`, `C05 VersionedEntityLedger`, `C09 HumanApprovalDesk`, `C17a SlidingWindowRateLimiter`, `C65 VersionedDecisionTable`.
- **Proven `MSI` recipes (8 total):**
  - `MSI-1 DoorGuardPolicy` (`FourEyesApprovalPolicy`, `BreakerResetPolicy`, `ToolCallGuardPolicy`);
  - `MSI-2 IdempotencyGate` (prevents duplicate `callId` execution and double budget charges);
  - `MSI-3 HybridEntityRunner` (clean `shutdown()` cancelling `C09`, draining `C03`, leaving zero pending timers);
  - `MSI-4 BidirectionalBridge` (`internal: true` doors `policies.evaluateCall` and `budgets.*`);
  - `MSI-5 ReversibleHoldSplit` (`paused`/`throttled`/`tripped` as `idle` vs `retired`/`revoked`/`blocked` as `cancelled`);
  - `MSI-6 DedupExternalAdapter` (`world/sandbox-upstream.js` + test spy);
  - `MSI-7 CookieRoleSwitcher` (1-click switching between `agent` ↔ `operator` ↔ `auditor` in the browser);
  - `MSI-8 HangarCoverLattice` (`SafetyComplianceHangar × BudgetRunawayHangar`).

### Candidate Patterns (P34 observation)
1. **`DualTransportSameCore` (`HTTP/SSE` + `stdio JSON-RPC 2.0`):** a single `assembly.js` that in CLI mode simultaneously exposes an MCP `stdio` pipe for the AI agent and a local HTTP/SSE `mountMirror` console for the human operator.
2. **`PassiveClickBeacon` (`world/click-telemetry.js`):** minimal zero-deps append-only NDJSON logger for public visits and scenario clicks (`ts, sessionHash, referrer, utmSource, scenarioId`) on portfolio demos without cookies or third-party analytics.

---

## 6. Mechanical Locks & Mandatory Fault Map (*Modus tollens*, P45)

Fast test loop **≤ 5 seconds** using `fakeClock` + `scriptedChance` + `store-memory`.

| # | Lock (`test/*.test.js`) | Invariant Verified | Mandatory Fault (*Modus tollens*, P45) |
|---|---|---|---|
| **1–6** | Base 6 locks from `canon-starter` (`boundaries`, `arcs`, `doors`, `mirror`, `store`, `mirror-ui`) | Zero cross-imports between `policies`/`budgets`/`gateway`; P27 and `deadEnds` on all 3 automata; `internal: true` hidden from `/api/doors`; `mountMirror` and `store` integrity | Direct `require('../budgets')` from `gateway` breaks `boundaries.test.js`; adding an outgoing arc from `timed_out` breaks `arcs.test.js` |
| **7** | `test/four-eyes-hitl.test.js` | Dangerous call enters `awaiting_human`; approval by same actor (`requestedBy === actor.id`) fails with explicit reason; another `operator` actor approves → `succeeded` | Removing `actor.id !== invocation.requestedBy` in `FourEyesApprovalPolicy` must turn the lock red |
| **8** | `test/budget-breaker-refund.test.js` | `C17a` moves spamming agent to `throttled`; exceeding `capUsd` triggers `tripped`; rejection or `C09` timeout (via `fakeClock.advance`) refunds `reservedUsd` via `budgets.refund`; agent cannot call `resetBreaker` | Commenting out `budgets.refund` on the `expire` branch must turn the budget-leak lock red |
| **9** | `test/idempotency-pii.test.js` | Repeated `gateway.submitToolCall` with the same `callId` returns the stored receipt (`DuplicateIgnored`), does not re-invoke `upstream`, and does not double-charge; secrets (`sk-...`, email) are masked by `PiiRedactionPolicy` before response | Disabling the `seenCallIds` check makes `upstream.calls` equal `2` and turns the lock red; disabling `sk-` masking leaks the secret and fails the lock |
| **10** | `test/hangars-lattice.test.js` | All 4 `Safety × Budget` intersection branches (`nominal`, `targeted_policy_attack`, `benign_runaway_loop`, `compromised_runaway_agent`) + upstream silence detection via `fakeClock.advance` | Changing `Budget=Breach` to `Quiet` fails to localize `benign_runaway_loop` and turns the lock red |
| **11** | `test/shutdown-liveness.test.js` | Calling `close()` with active `awaiting_human` (`C09`) and occupied `C03` slot cleanly cancels waits, refunds reserves, closes all `ProcessTree` nodes, and leaves `fakeClock.pending() === 0` | Removing `approvalDesk.close()` from `gateway.close()` leaves a dangling timer in `fakeClock.pending()` and breaks the lock |
| **12** | `test/mcp-stdio-contract.test.js` | JSON-RPC 2.0 `tools/call` through `transport/mcp-stdio.js` routes through the same `gateway.submitToolCall` door, returns JSON-RPC error `-32001` on `blocked`, and sanitized `result` on `succeeded` | Breaking the `-32001` error code mapping turns the MCP proxy contract lock red |

---

## 7. Visitor 60-Second Walkthrough on VDS

1. **0–5s:** Opens the live sandbox → zero login, immediate live dashboard (top bar: 4 1-click scenario buttons + `agent / operator / admin` role switcher + portfolio link).
2. **5–20s:** Clicks **Scenario 2: Dangerous `drop_prod_table`** → watches `ProcessTree` live as the call enters `awaiting_human`; tries *Approve* as `agent` → gets deterministic `FourEyesPolicyDenied`; switches role to `operator` → approves or rejects and observes the budget commit or refund.
3. **20–40s:** Clicks **Scenario 3: Runaway AI Agent Loop** → rapid calls hit `C17a` (`throttled`) and `$ cap` (`tripped`), while the `MSI-8` Hangars panel immediately flags `benign_runaway_loop` (distinct from `targeted_policy_attack`).
4. **40–60s:** Clicks the **Architecture & CLI** tab → views the circuit board schematic, `npx guardgate-mcp` config, and the 12 mechanical locks (*Modus tollens*).
5. **Server side (silent telemetry):** Each session and scenario click is logged to a local NDJSON file with `referrer` / `utm_source`.
