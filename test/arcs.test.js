// test/arcs.test.js — Lock #2: automaton arcs (P49) + ProcessTree status terminality check (P27)
const test = require('node:test');
const assert = require('node:assert/strict');
const { orderProblems, deadEnds, hasDeadEnd, arc, derive, ELSE } = require('../frame/arcs');
const { ProcessTree } = require('../frame/process-tree');

const RULE = require('../policies/rule');
const POLICIES_VOCAB = require('../policies/vocabulary');
const BUDGET = require('../budgets/budget');
const BUDGETS_VOCAB = require('../budgets/vocabulary');
const INVOCATION = require('../gateway/invocation');
const GATEWAY_VOCAB = require('../gateway/vocabulary');

const AUTOMATA = [
  { name: 'PolicyRule', mod: RULE, vocab: POLICIES_VOCAB },
  { name: 'AgentBudget', mod: BUDGET, vocab: BUDGETS_VOCAB },
  { name: 'ToolInvocation', mod: INVOCATION, vocab: GATEWAY_VOCAB },
];

test('orderProblems and deadEnds (liveness) are empty for all 3 entity automata (P49)', () => {
  for (const { name, mod } of AUTOMATA) {
    assert.deepEqual(orderProblems(mod.AUTOMATON), [], `${name}: arc ordering problems found`);
    assert.deepEqual(deadEnds(mod.AUTOMATON), [], `${name}: silent dead-ends found (liveness)`);
    assert.equal(hasDeadEnd(mod.AUTOMATON), false);
  }
  // Fault check: a cycle a <-> b with no terminal exit is caught by deadEnds
  const trap = derive([
    arc('to_b', 'go', ['a'], ELSE, 'b', 'B'),
    arc('to_a', 'back', ['b'], ELSE, 'a', 'A'),
    arc('done', 'ok', ['c'], ELSE, 'end', 'End'),
  ]);
  assert.deepEqual(deadEnds(trap).sort(), ['a', 'b']);
  assert.equal(hasDeadEnd(trap), true);
});

test('P27: no non-terminal automaton state is classified as completed/cancelled/failed in ProcessTree', () => {
  const TERMINAL_CLASSES = new Set(['completed', 'cancelled', 'failed']);
  const tree = new ProcessTree({ now: () => '2026-01-01T00:00:00.000Z' });
  for (const { name, mod, vocab } of AUTOMATA) {
    tree.declareStatuses(vocab.STATUSES, vocab.NAMESPACE);
    const terminal = new Set(mod.AUTOMATON.terminal);
    for (const state of mod.AUTOMATON.states) {
      const cls = tree.classify(state, vocab.NAMESPACE);
      assert.notEqual(cls, 'unknown', `${name}: state "${state}" is not declared in STATUSES`);
      if (!terminal.has(state)) {
        assert.ok(
          !TERMINAL_CLASSES.has(cls),
          `${name}: non-terminal state "${state}" is classified as "${cls}" — ProcessTree would forbid exiting it (P27)`,
        );
      } else {
        assert.ok(
          TERMINAL_CLASSES.has(cls),
          `${name}: terminal state "${state}" must have a terminal ProcessTree class`,
        );
      }
    }
  }
});

function verifyCoverage(automaton, runSteps) {
  const hit = new Set();
  const track = (entity, input, facts) => {
    const from = entity.state;
    const step = entity.apply(input, facts);
    const decl = automaton.graph.find(g => g.arc === step.arc && g.from === from && g.to === step.to);
    assert.ok(decl, `step ${step.arc}: ${from}→${step.to} missing from graph`);
    hit.add(`${step.arc}@${from}`);
    return step;
  };
  runSteps(track);
  for (const g of automaton.graph) {
    assert.ok(hit.has(`${g.arc}@${g.from}`), `uncovered arc: ${g.arc} from ${g.from}`);
  }
}

test('PolicyRule: all declared arcs are reachable and isomorphic to the table', () => {
  verifyCoverage(RULE.AUTOMATON, track => {
    let r = new RULE.PolicyRule('r1', { toolPattern: 'search_*', action: 'allow' });
    track(r, 'activate');
    track(r, 'pause', { reason: 'maintenance' });
    track(r, 'resume');
    track(r, 'retire');
    assert.equal(r.isClosed(), true);

    r = new RULE.PolicyRule('r2'); track(r, 'retire');
    r = new RULE.PolicyRule('r3'); track(r, 'activate'); track(r, 'pause'); track(r, 'retire');
  });
});

test('AgentBudget: all declared arcs are reachable and isomorphic to the table', () => {
  verifyCoverage(BUDGET.AUTOMATON, track => {
    let b = new BUDGET.AgentBudget('a1');
    track(b, 'hitRateLimit', { reason: 'burst' });
    track(b, 'recoverWindow');
    track(b, 'tripBreaker', { reason: 'cap' });
    track(b, 'resetBreaker', { actorId: 'op-1' });
    track(b, 'revoke', { actorId: 'op-1' });
    assert.equal(b.isClosed(), true);

    b = new BUDGET.AgentBudget('a2'); track(b, 'hitRateLimit'); track(b, 'tripBreaker'); track(b, 'revoke');
    b = new BUDGET.AgentBudget('a3'); track(b, 'hitRateLimit'); track(b, 'revoke');
  });
});

test('ToolInvocation: all 9 states and all declared arcs are reachable and isomorphic to the table', () => {
  assert.equal(INVOCATION.AUTOMATON.states.length, 9);
  assert.deepEqual(
    [...INVOCATION.AUTOMATON.terminal].sort(),
    ['aborted', 'blocked', 'failed', 'rejected_by_human', 'succeeded', 'timed_out'],
  );
  verifyCoverage(INVOCATION.AUTOMATON, track => {
    let inv = new INVOCATION.ToolInvocation('c1'); track(inv, 'deny', { reason: 'no' });
    inv = new INVOCATION.ToolInvocation('c2'); track(inv, 'dispatch'); track(inv, 'complete', { result: {} });
    inv = new INVOCATION.ToolInvocation('c3'); track(inv, 'dispatch'); track(inv, 'fail', { reason: 'err' });
    inv = new INVOCATION.ToolInvocation('c4'); track(inv, 'dispatch'); track(inv, 'abort', { reason: 'stop' });
    inv = new INVOCATION.ToolInvocation('c5'); track(inv, 'requestApproval'); track(inv, 'approve', { approvedBy: 'op' }); track(inv, 'complete');
    inv = new INVOCATION.ToolInvocation('c6'); track(inv, 'requestApproval'); track(inv, 'reject', { rejectedBy: 'op' });
    inv = new INVOCATION.ToolInvocation('c7'); track(inv, 'requestApproval'); track(inv, 'expire');
    inv = new INVOCATION.ToolInvocation('c8'); track(inv, 'requestApproval'); track(inv, 'abort');
    inv = new INVOCATION.ToolInvocation('c9'); track(inv, 'abort');
  });
});
