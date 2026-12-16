// gateway/vocabulary.js — canonical vocabulary for the gateway territory (L0, P10)
const NAMESPACE = 'gateway';

const NODE_TYPES = Object.freeze({
  SCOPE: 'GatewayScope',
  INVOCATION: 'ToolInvocation',
  STAGE: 'GatewayStage',
});

// Note: 'failed' is already defined in ProcessTree HANDLE_CLASSES as 'failed'
// and must not be redeclared in declareStatuses (P27).
const STATUSES = Object.freeze({
  accepting: 'idle',
  closed: 'completed',
  received: 'running',
  blocked: 'cancelled',
  awaiting_human: 'idle',
  executing: 'running',
  rejected_by_human: 'cancelled',
  timed_out: 'failed',
  succeeded: 'completed',
  aborted: 'cancelled',
});

const DEMO_SCENARIOS = Object.freeze([
  'safe_read',
  'dangerous_drop_hitl',
  'runaway_loop',
  'pii_leak_guard',
]);

module.exports = {
  NAMESPACE,
  NODE_TYPES,
  STATUSES,
  DEMO_SCENARIOS,
};
