// test/boundaries.test.js — Lock #1: parameterized grep-locks for ignorance boundaries (P9, P28, P30, P46)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

// Canonical list of GuardGate MCP territories
const TERRITORIES = ['policies', 'budgets', 'gateway'];

function collectJs(dir) {
  const full = path.join(ROOT, dir);
  if (!fs.existsSync(full)) return [];
  const out = [];
  for (const entry of fs.readdirSync(full, { withFileTypes: true })) {
    const p = path.join(full, entry.name);
    if (entry.isDirectory()) out.push(...collectJs(path.relative(ROOT, p)));
    else if (entry.name.endsWith('.js')) out.push(p);
  }
  return out;
}

function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

function assertClean(dir, forbiddenPatterns, label) {
  const hits = [];
  for (const file of collectJs(dir)) {
    const code = stripComments(fs.readFileSync(file, 'utf8'));
    for (const pattern of forbiddenPatterns) {
      if (pattern.test(code)) hits.push(`${path.relative(ROOT, file)} violated ${pattern}`);
    }
  }
  assert.deepEqual(hits, [], `${label}: boundary violations found`);
}

test('frame/ knows nothing of domain, transport, Date, or setTimeout', () => {
  const domainRe = new RegExp(`require\\(['"][^'"]*(${TERRITORIES.join('|')})`, 'i');
  assertClean('frame', [
    domainRe,
    /require\(['"][^'"]*transport/,
    /\bnew Date\b|\bDate\.now\b|\bsetTimeout\b|\bsetInterval\b/,
  ], 'frame/');
});

test('territories know nothing of process-tree, transport, world/, Date, Math.random, process.env, or fetch', () => {
  for (const dir of TERRITORIES) {
    assertClean(dir, [
      /frame\/process-tree/,
      /require\(['"][^'"]*(transport|world)\//,
      /\bnew Date\b|\bDate\.now\b|\bMath\.random\b|\bprocess\.env\b|\bfetch\(/,
    ], dir);
  }
});

test('territories do not import each other directly (P28)', () => {
  for (const dir of TERRITORIES) {
    const others = TERRITORIES.filter(t => t !== dir);
    if (!others.length) continue;
    const re = new RegExp(`require\\(['"]\\.\\.\\/(?:\\.\\.\\/)*(${others.join('|')})(?:\\/|['"])`);
    assertClean(dir, [re], `${dir} → neighbor`);
  }
});

test('hangars/ (L4) is read-only: does not import territories, transport, world/, Date, or setTimeout', () => {
  const domainRe = new RegExp(`require\\(['"][^'"]*(${TERRITORIES.join('|')}|transport|world|frame\\/process-tree)`);
  assertClean('hangars', [
    domainRe,
    /\bnew Date\b|\bDate\.now\b|\bsetTimeout\b|\bsetInterval\b|\bprocess\.env\b/,
  ], 'hangars/');
});

test('transport/ knows nothing of domain or process-tree', () => {
  const re = new RegExp(`require\\(['"][^'"]*(${TERRITORIES.join('|')}|frame\\/process-tree)`);
  assertClean('transport', [re], 'transport/');
});

test('world/ knows nothing of domain territories', () => {
  const re = new RegExp(`require\\(['"][^'"]*(${TERRITORIES.join('|')})`);
  assertClean('world', [re], 'world/');
});

test('components/ knows nothing of domain, transport, world/, Date, or setTimeout', () => {
  const domainRe = new RegExp(`require\\(['"][^'"]*(${TERRITORIES.join('|')})`, 'i');
  assertClean('components', [
    domainRe,
    /require\(['"][^'"]*(transport|world)\//,
    /\bnew Date\b|\bDate\.now\b|\bsetTimeout\b|\bsetInterval\b/,
  ], 'components/');
});

test('chassis/ knows nothing of domain, transport, world/, Date, or setTimeout (P9, 05 §3)', () => {
  const domainRe = new RegExp(`require\\(['"][^'"]*(${TERRITORIES.join('|')})`, 'i');
  assertClean('chassis', [
    domainRe,
    /require\(['"][^'"]*(transport|world)\//,
    /\bnew Date\b|\bDate\.now\b|\bsetTimeout\b|\bsetInterval\b/,
  ], 'chassis/');
});
