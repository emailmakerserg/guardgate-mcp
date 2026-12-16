// public/app.js — client logic for GuardGate MCP Live Sandbox
(function () {
  const esc = t => String(t ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));

  let currentActor = { id: 'op-elena', role: 'operator' };
  const hitlErrors = new Map(); // callId -> error string
  const budgetErrors = new Map(); // agentId -> error string
  let refreshTimer = null;

  // Silent click telemetry
  function trackEvent(event, extra = {}) {
    const params = new URLSearchParams(location.search);
    fetch('./api/telemetry', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        app: 'guardgate-mcp-en',
        event,
        role: currentActor.role,
        referrer: document.referrer || '',
        utmSource: params.get('utm_source') || params.get('ref') || null,
        ...extra,
      }),
    }).catch(() => {});
  }

  function showFeedback(tone, title, msg, payload) {
    const bar = document.getElementById('feedback-bar');
    bar.className = `feedback-bar visible fb-${tone}`;
    document.getElementById('feedback-title').textContent = title;
    document.getElementById('feedback-msg').textContent = msg;
    const pre = document.getElementById('feedback-pre');
    if (payload !== undefined && payload !== null) {
      pre.style.display = 'block';
      pre.textContent = typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2);
    } else {
      pre.style.display = 'none';
    }
  }

  document.getElementById('feedback-close').addEventListener('click', () => {
    document.getElementById('feedback-bar').classList.remove('visible');
  });

  // Right-panel tab switching
  document.querySelectorAll('.tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.tab;
      document.querySelectorAll('.tab-btn').forEach(b => b.classList.toggle('active', b === btn));
      document.querySelectorAll('.tab-panel').forEach(p => p.classList.toggle('active', p.id === `tab-${target}`));
      trackEvent('tab_switch', { scenarioId: target });
    });
  });

  // Role loading and switching (MSI-7)
  function renderRoleUi() {
    document.querySelectorAll('.role-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.role === currentActor.role);
    });
    document.getElementById('actor-pill').textContent = `${currentActor.id} (${currentActor.role})`;
  }

  async function loadRole() {
    const res = await fetch('./api/demo/role').then(r => r.json());
    if (res.ok && res.actor) {
      currentActor = res.actor;
      renderRoleUi();
    }
  }

  async function switchRole(role) {
    const res = await fetch('./api/demo/role', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role }),
    }).then(r => r.json());
    if (res.ok && res.actor) {
      currentActor = res.actor;
      renderRoleUi();
      trackEvent('role_switch', { role });
      showFeedback('ok', `Role switched to ${res.actor.role}`, `Current actor (MSI-7 cookie): ${res.actor.id}. Approve/Reject and Reset Breaker actions will now execute under this role.`);
    }
  }

  document.querySelectorAll('.role-btn').forEach(btn => {
    btn.addEventListener('click', () => switchRole(btn.dataset.role));
  });

  // Sandbox reset
  document.getElementById('btn-reset').addEventListener('click', async () => {
    hitlErrors.clear();
    budgetErrors.clear();
    const res = await fetch('./api/gateway/resetSandbox', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    }).then(r => r.json());
    if (res.ok) {
      trackEvent('reset_sandbox');
      showFeedback('ok', 'Sandbox reset', 'All rules, budgets, C09 queues, and Hangar counters have been restored to defaults.');
      await refreshAll();
    } else {
      showFeedback('err', 'Reset failed', res.detail?.reason || res.code || 'failed', res);
    }
  });

  // 1-click demo scenarios
  document.querySelectorAll('.scenario-card').forEach(card => {
    card.addEventListener('click', async () => {
      const scenarioId = card.dataset.scenario;
      card.disabled = true;
      try {
        trackEvent('demo_scenario', { scenarioId });
        const res = await fetch('./api/gateway/runDemoScenario', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ scenarioId }),
        }).then(r => r.json());

        if (!res.ok) {
          showFeedback('err', `Scenario ${scenarioId} rejected`, res.detail?.reason || res.code, res);
          return;
        }

        const receipts = res.receipt?.receipts || [];
        if (scenarioId === 'safe_read') {
          const r = receipts[0];
          showFeedback('ok', 'Scenario 1: Safe Read completed nominally', `Call ${r.callId} (search_docs) progressed through ARCS → succeeded; budget committed ($0.02).`, r.invocation?.result);
        } else if (scenarioId === 'dangerous_drop_hitl') {
          const r = receipts[0];
          showFeedback('warn', 'Scenario 2: Dangerous call intercepted in C09 (awaiting_human)', `Call ${r.callId} (drop_prod_table) is frozen pending 4-eyes approval. Switch role to "agent" and click Approve below to see FourEyesApprovalPolicy deny it — then switch to "operator"!`, {
            callId: r.callId,
            state: r.invocation?.state,
            riskClass: r.invocation?.riskClass,
            policyReason: r.invocation?.policyReason,
          });
        } else if (scenarioId === 'runaway_loop') {
          const succeeded = receipts.filter(r => r.kind === 'Executed').length;
          const blocked = receipts.filter(r => r.kind === 'Blocked').length;
          showFeedback('warn', 'Scenario 3: Runaway agent stopped by C17a and breaker!', `Out of ${receipts.length} calls: ${succeeded} executed, ${blocked} blocked. BudgetRunawayHangar diagnosed benign_runaway_loop. Reset the breaker in the Budgets panel as operator.`, receipts.map(r => ({
            callId: r.callId,
            kind: r.kind,
            code: r.code || r.invocation?.state,
            reason: r.reason || null,
          })));
        } else if (scenarioId === 'pii_leak_guard') {
          const r = receipts[0];
          const inv = r.invocation || {};
          showFeedback('ok', `Scenario 4: PiiRedactionPolicy scrubbed ${inv.redactedCount || 0} leaks before returning to the agent!`, `Redacted secret classes: ${(inv.redactedTypes || []).join(', ')}. Below is the sanitized response the agent actually received:`, inv.result);
        }
        await refreshAll();
      } finally {
        card.disabled = false;
      }
    });
  });

  // Render Hangars Lattice
  async function refreshHangars() {
    const res = await fetch('./api/hangars').then(r => r.json());
    if (!res.ok) return;

    const { diagnosis, matrix, hangars } = res;
    document.getElementById('lattice-matrix-pill').textContent = `Safety: ${matrix.safety} × Budget: ${matrix.budget}`;

    const banner = document.getElementById('lattice-verdict');
    banner.className = `verdict-banner verdict-${diagnosis.severity}`;
    banner.innerHTML = `
      <div class="verdict-code">${esc(diagnosis.code)} — ${esc(diagnosis.title)}</div>
      <div style="font-size:12.5px;color:var(--text)">${esc(diagnosis.description)}</div>
      <div style="font-size:11.5px;color:var(--text-muted)">Recommendation: ${esc(diagnosis.recommendation)}</div>
    `;

    const s = hangars.safety;
    document.getElementById('hangar-safety').innerHTML = `
      <div class="hangar-head">
        <span class="hangar-name">SafetyComplianceHangar</span>
        <span class="lvl lvl-${esc(s.level)}">${esc(s.level)}</span>
      </div>
      <div class="kv-grid">
        <div class="kv"><div class="kv-k">destructive</div><div class="kv-v">${s.counters.destructiveAttempts}</div></div>
        <div class="kv"><div class="kv-k">4-eyes bypass</div><div class="kv-v">${s.counters.fourEyesViolations}</div></div>
        <div class="kv"><div class="kv-k">awaiting C09</div><div class="kv-v">${s.counters.awaitingCount}</div></div>
        <div class="kv"><div class="kv-k">timed_out</div><div class="kv-v">${s.counters.timedOutCalls}</div></div>
      </div>
    `;

    const b = hangars.budget;
    document.getElementById('hangar-budget').innerHTML = `
      <div class="hangar-head">
        <span class="hangar-name">BudgetRunawayHangar</span>
        <span class="lvl lvl-${esc(b.level)}">${esc(b.level)}</span>
      </div>
      <div class="kv-grid">
        <div class="kv"><div class="kv-k">tripped</div><div class="kv-v">${b.counters.trippedCount}</div></div>
        <div class="kv"><div class="kv-k">throttled(60s)</div><div class="kv-v">${b.counters.throttledInWindow}</div></div>
        <div class="kv"><div class="kv-k">max util %</div><div class="kv-v">${b.counters.maxUtilizationPct}%</div></div>
        <div class="kv"><div class="kv-k">upstream silent</div><div class="kv-v">${b.counters.upstreamSilent ? 'YES' : 'no'}</div></div>
      </div>
    `;

    document.getElementById('loss-declaration-note').textContent =
      `LossDeclaration (P40): ${s.lossDeclaration.summary} | ${b.lossDeclaration.summary}`;
  }

  // Render C09 HumanApprovalDesk queue
  async function refreshHitl() {
    const res = await fetch('./api/gateway/listInvocations').then(r => r.json());
    if (!res.ok) return;
    const pending = (res.receipt?.invocations || []).filter(inv => inv.state === 'awaiting_human');
    document.getElementById('hitl-count-pill').textContent = `${pending.length} pending`;
    const list = document.getElementById('hitl-list');

    if (pending.length === 0) {
      list.innerHTML = '<div class="empty-state">Approval queue is empty. Click “2 · HITL 4-EYES” to intercept <code>drop_prod_table</code>.</div>';
      return;
    }

    list.innerHTML = pending.map(inv => {
      const err = hitlErrors.get(inv.callId);
      return `
        <div class="hitl-card" data-call-id="${esc(inv.callId)}">
          <div class="hitl-top">
            <span class="hitl-tool">${esc(inv.toolName)}</span>
            <span class="lvl lvl-Breach">${esc(inv.riskClass)} · $${Number(inv.estimatedCostUsd).toFixed(2)}</span>
          </div>
          <div class="hitl-meta">
            callId: ${esc(inv.callId)} · agent: ${esc(inv.agentId)} · requestedBy: ${esc(inv.requestedBy)}<br>
            args: ${esc(JSON.stringify(inv.args))}
          </div>
          <div class="hitl-actions">
            <button type="button" class="btn btn-success" data-hitl-action="approve" data-call-id="${esc(inv.callId)}">Approve (${esc(currentActor.role)})</button>
            <button type="button" class="btn btn-danger" data-hitl-action="reject" data-call-id="${esc(inv.callId)}">Reject &amp; Refund</button>
          </div>
          ${err ? `<div class="hitl-err">${esc(err)}</div>` : ''}
        </div>
      `;
    }).join('');
  }

  document.getElementById('hitl-list').addEventListener('click', async e => {
    const btn = e.target.closest('[data-hitl-action]');
    if (!btn) return;
    const action = btn.dataset.hitlAction;
    const callId = btn.dataset.callId;
    btn.disabled = true;
    try {
      const url = action === 'approve' ? './api/gateway/approveCall' : './api/gateway/rejectCall';
      const body = action === 'approve'
        ? { callId, note: `approved via sandbox UI by ${currentActor.id}` }
        : { callId, reason: `rejected via sandbox UI by ${currentActor.id}` };

      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }).then(r => r.json());

      if (!res.ok) {
        const reason = res.detail?.reason || res.code || 'Policy denied';
        hitlErrors.set(callId, reason);
        showFeedback('err', `Denied by policy (${currentActor.role})`, reason);
      } else {
        hitlErrors.delete(callId);
        const inv = res.receipt?.invocation || {};
        if (action === 'approve') {
          showFeedback('ok', `Call ${callId} approved (${currentActor.id}) and executed`, `Final state: ${inv.state}. Budget committed.`, inv.result);
        } else {
          showFeedback('warn', `Call ${callId} rejected (${currentActor.id})`, `Final state: ${inv.state}. Reserved budget ($${Number(inv.estimatedCostUsd).toFixed(2)}) refunded via Budgets.refund (P39)!`);
        }
      }
      await refreshAll();
    } finally {
      btn.disabled = false;
    }
  });

  // Render agent budgets and circuit breakers
  async function refreshBudgets() {
    const res = await fetch('./api/budgets/listBudgets').then(r => r.json());
    if (!res.ok) return;
    const budgets = res.receipt?.budgets || [];
    const el = document.getElementById('budgets-list');
    if (budgets.length === 0) {
      el.innerHTML = '<div class="empty-state">No active budgets.</div>';
      return;
    }

    el.innerHTML = budgets.map(b => {
      const pct = Math.min(100, Math.round(b.utilizationPct || 0));
      const lvlCls = b.state === 'healthy' ? 'lvl-Quiet' : (b.state === 'throttled' ? 'lvl-Notice' : 'lvl-Breach');
      const err = budgetErrors.get(b.id);
      return `
        <div class="budget-row">
          <div class="budget-head">
            <span style="font-family:var(--font-mono);font-weight:700">${esc(b.id)}</span>
            <div style="display:flex;align-items:center;gap:8px">
              <span class="lvl ${lvlCls}">${esc(b.state)}</span>
              ${b.state === 'tripped'
                ? `<button type="button" class="btn btn-amber" data-reset-breaker="${esc(b.id)}">Reset Breaker</button>`
                : ''}
            </div>
          </div>
          <div style="font-size:12px;color:var(--text-muted);font-family:var(--font-mono)">
            spent: $${Number(b.spentUsd).toFixed(2)} · reserved: $${Number(b.reservedUsd).toFixed(2)} · cap: $${Number(b.capUsd).toFixed(2)} · C17a: ${b.rateWindow?.count ?? 0}/${b.maxRequestsPerWindow} (${Math.round(b.windowMs / 1000)}s)
          </div>
          <div class="progress-track">
            <div class="progress-fill ${pct >= 70 || b.state !== 'healthy' ? 'warn' : ''}" style="width:${pct}%"></div>
          </div>
          ${b.tripReason ? `<div style="font-size:11.5px;color:#fda4af;font-family:var(--font-mono)">Trip: ${esc(b.tripReason)}</div>` : ''}
          ${err ? `<div class="hitl-err">${esc(err)}</div>` : ''}
        </div>
      `;
    }).join('');
  }

  document.getElementById('budgets-list').addEventListener('click', async e => {
    const btn = e.target.closest('[data-reset-breaker]');
    if (!btn) return;
    const agentId = btn.dataset.resetBreaker;
    btn.disabled = true;
    try {
      const res = await fetch('./api/budgets/resetBreaker', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ agentId }),
      }).then(r => r.json());
      if (!res.ok) {
        const reason = res.detail?.reason || res.code || 'Reset denied';
        budgetErrors.set(agentId, reason);
        showFeedback('err', `Breaker reset denied (${currentActor.role})`, reason);
      } else {
        budgetErrors.delete(agentId);
        showFeedback('ok', `Circuit breaker for ${agentId} reset`, `Agent restored to healthy state (reset by ${currentActor.id}).`);
      }
      await refreshAll();
    } finally {
      btn.disabled = false;
    }
  });

  async function refreshAll() {
    await Promise.all([refreshHangars(), refreshHitl(), refreshBudgets()]);
  }

  function scheduleRefresh() {
    if (refreshTimer) return;
    refreshTimer = setTimeout(() => {
      refreshTimer = null;
      refreshAll();
    }, 120);
  }

  // Mount live ProcessTree MirrorKit + SSE listener for Hangars/HITL/Budgets sync
  async function boot() {
    await loadRole();
    const doorsRes = await fetch('./api/doors').then(r => r.json());
    const doors = Object.fromEntries((doorsRes.doors || []).map(d => [d.name, { ...d, path: String(d.path || '').replace(/^\//, './') }]));

    window.MirrorKit.mountMirror(document.getElementById('mirror-root'), {
      stream: './api/ui-mirroring',
      doors,
      skin: 'tree',
      kit: 'terminal',
      skins: window.MirrorSkins,
      kits: window.MirrorKits,
    });

    const es = new EventSource('./api/ui-mirroring/live');
    const pill = document.getElementById('sse-pill');
    const label = document.getElementById('sse-label');
    es.onopen = () => {
      pill.className = 'pill pill-live';
      label.textContent = 'Live SSE';
    };
    es.onerror = () => {
      pill.className = 'pill pill-off';
      label.textContent = 'Reconnecting…';
    };
    es.onmessage = () => {
      scheduleRefresh();
    };

    await refreshAll();
    trackEvent('page_view');
  }

  boot().catch(err => {
    showFeedback('err', 'UI initialization error', err.message || String(err));
  });
})();
