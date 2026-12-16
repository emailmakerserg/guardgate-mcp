// gateway/redact.js — pure deterministic L0 PiiRedactionPolicy (P14)
const PATTERNS = Object.freeze([
  { type: 'API_KEY', re: /\bsk-(?:live|test|proj)?-?[A-Za-z0-9_-]{8,}\b/g, mask: '[REDACTED:API_KEY]' },
  { type: 'GH_TOKEN', re: /\bgh[pousr]_[A-Za-z0-9]{10,}\b/g, mask: '[REDACTED:GH_TOKEN]' },
  { type: 'JWT', re: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, mask: '[REDACTED:JWT]' },
  { type: 'EMAIL', re: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, mask: '[REDACTED:EMAIL]' },
  { type: 'PHONE', re: /(?:\+?\d{1,3}[\s-]?)?(?:\(\d{3}\)|\d{3})[\s-]\d{3}[\s-]\d{2,4}(?:[\s-]\d{2})?\b/g, mask: '[REDACTED:PHONE]' },
]);

function redactString(input, stats) {
  let out = input;
  for (const { type, re, mask } of PATTERNS) {
    re.lastIndex = 0;
    out = out.replace(re, () => {
      stats.count += 1;
      stats.types.add(type);
      return mask;
    });
  }
  return out;
}

function walk(value, stats) {
  if (typeof value === 'string') return redactString(value, stats);
  if (Array.isArray(value)) return value.map(item => walk(item, stats));
  if (value && typeof value === 'object') {
    const copy = {};
    for (const [k, v] of Object.entries(value)) {
      copy[k] = walk(v, stats);
    }
    return copy;
  }
  return value;
}

const PiiRedactionPolicy = Object.freeze({
  sanitize(output) {
    const stats = { count: 0, types: new Set() };
    const sanitized = walk(output, stats);
    return Object.freeze({
      sanitized,
      redactedCount: stats.count,
      redactedTypes: Object.freeze([...stats.types]),
    });
  },
});

module.exports = { PiiRedactionPolicy, PATTERNS };
