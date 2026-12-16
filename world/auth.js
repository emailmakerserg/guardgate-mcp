// world/auth.js — authentication + MSI-7 CookieRoleSwitcher (agent | operator | admin | auditor)
const crypto = require('node:crypto');

const ALL_RIGHTS = Object.freeze([
  'policies.read',
  'policies.write',
  'budgets.read',
  'budgets.write',
  'gateway.read',
  'gateway.submit',
  'gateway.approve',
  'gateway.demo',
]);

const ROLE_RIGHTS = Object.freeze({
  agent: Object.freeze([
    'policies.read',
    'budgets.read',
    'budgets.write', // let through the Budgets.resetBreaker door so BreakerResetPolicy enforces the domain rule
    'gateway.read',
    'gateway.submit',
    'gateway.approve', // let through the Gateway.approveCall door so FourEyesApprovalPolicy and Hangar enforce the domain rule
    'gateway.demo',
  ]),
  operator: ALL_RIGHTS,
  admin: ALL_RIGHTS,
  auditor: Object.freeze([
    'policies.read',
    'budgets.read',
    'gateway.read',
    'gateway.demo',
  ]),
});

const DEFAULT_ACTOR_IDS = Object.freeze({
  agent: 'agent-alpha',
  operator: 'op-elena',
  admin: 'admin-root',
  auditor: 'auditor-sec',
});

function makeRoleActor(role = 'operator', customId = null) {
  const safeRole = Object.hasOwn(ROLE_RIGHTS, role) ? role : 'operator';
  const id = (typeof customId === 'string' && customId.trim()) ? customId.trim().slice(0, 64) : DEFAULT_ACTOR_IDS[safeRole];
  return Object.freeze({
    id,
    name: id,
    role: safeRole,
    rights: ROLE_RIGHTS[safeRole],
  });
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const key = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `scrypt:${salt}:${key}`;
}

function verifyPassword(password, stored) {
  if (typeof stored !== 'string' || !stored.startsWith('scrypt:')) return false;
  const [, salt, keyHex] = stored.split(':');
  if (!salt || !keyHex) return false;
  const derived = crypto.scryptSync(String(password), salt, 64);
  const expected = Buffer.from(keyHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

function parseCookies(header) {
  const out = {};
  if (!header || typeof header !== 'string') return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) {
      try { out[k] = decodeURIComponent(v); } catch (_) { out[k] = v; }
    }
  }
  return out;
}

function makeActorResolver({ defaultActor = makeRoleActor('operator'), tokens = {} } = {}) {
  const tokenMap = new Map(Object.entries(tokens));
  return req => {
    // 1. Bearer token (production / CLI / automation)
    const header = String(req?.headers?.authorization || '');
    if (header.startsWith('Bearer ')) {
      const token = header.slice(7).trim();
      if (tokenMap.has(token)) return tokenMap.get(token);
      if (tokenMap.size > 0) return { id: 'anonymous', name: 'anonymous', role: 'guest', rights: [] };
    }
    // 2. MSI-7 CookieRoleSwitcher (gg_role + gg_actor)
    const cookies = parseCookies(req?.headers?.cookie || '');
    if (cookies.gg_role && Object.hasOwn(ROLE_RIGHTS, cookies.gg_role)) {
      return makeRoleActor(cookies.gg_role, cookies.gg_actor || null);
    }
    // 3. Optional explicit header for programmatic demo/tests
    const hdrRole = String(req?.headers?.['x-gg-role'] || '').trim();
    if (hdrRole && Object.hasOwn(ROLE_RIGHTS, hdrRole)) {
      const hdrActor = String(req?.headers?.['x-gg-actor'] || '').trim() || null;
      return makeRoleActor(hdrRole, hdrActor);
    }
    return defaultActor;
  };
}

module.exports = {
  ALL_RIGHTS,
  ROLE_RIGHTS,
  DEFAULT_ACTOR_IDS,
  makeRoleActor,
  hashPassword,
  verifyPassword,
  parseCookies,
  makeActorResolver,
};
