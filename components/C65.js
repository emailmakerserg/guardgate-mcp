// C65_versioned_decision_table/index.js — versioned policy/tariff decision tables with explainable rule trace (P14, P44, P47)
const ok = (kind, payload = {}) => Object.freeze({ ok: true, kind, ...payload });
const denied = (reason, meta = {}) => Object.freeze({ ok: false, kind: 'Denied', reason: String(reason), ...meta });

class VersionedDecisionTable {
  constructor({ editions = [] } = {}) {
    if (!Array.isArray(editions) || editions.length === 0) {
      throw new Error('VersionedDecisionTable: non-empty editions array is required');
    }
    const seen = new Set();
    const sorted = [...editions].sort((a, b) => a.effectiveFromMs - b.effectiveFromMs);
    for (let i = 0; i < sorted.length; i += 1) {
      const ed = sorted[i];
      if (!ed?.id) throw new Error('VersionedDecisionTable: each edition must have an id');
      if (seen.has(ed.id)) throw new Error(`VersionedDecisionTable: duplicate edition "${ed.id}"`);
      if (!Number.isFinite(ed.effectiveFromMs) || !Number.isFinite(ed.effectiveToMs) || ed.effectiveFromMs > ed.effectiveToMs) {
        throw new Error(`VersionedDecisionTable: invalid effective range for edition "${ed.id}"`);
      }
      if (i > 0 && ed.effectiveFromMs <= sorted[i - 1].effectiveToMs) {
        throw new Error(`VersionedDecisionTable: overlapping effective ranges "${sorted[i - 1].id}" and "${ed.id}" (P44)`);
      }
      if (!Array.isArray(ed.rules) || ed.rules.length === 0) {
        throw new Error(`VersionedDecisionTable: edition "${ed.id}" has no rules`);
      }
      seen.add(ed.id);
    }
    this.editions = Object.freeze(sorted.map(e => Object.freeze({ ...e, rules: Object.freeze([...e.rules]) })));
    this.byId = new Map(this.editions.map(e => [e.id, e]));
  }

  listEditions() {
    return this.editions.map(({ id, title, effectiveFromMs, effectiveToMs }) => ({ id, title: title || id, effectiveFromMs, effectiveToMs }));
  }

  getEdition(id) {
    return this.byId.get(id) || null;
  }

  resolveEdition(atMs) {
    if (!Number.isFinite(atMs)) return denied('atMs must be a finite number (epoch ms)');
    const found = this.editions.find(e => atMs >= e.effectiveFromMs && atMs <= e.effectiveToMs);
    if (!found) return denied(`no rule edition found for timestamp ${atMs}`);
    return ok('EditionResolved', {
      editionId: found.id,
      title: found.title || found.id,
      effectiveFromMs: found.effectiveFromMs,
      effectiveToMs: found.effectiveToMs,
    });
  }

  evaluate(editionId, facts = {}) {
    const edition = this.byId.get(editionId);
    if (!edition) return denied(`edition "${editionId}" not found`);

    const trace = [];
    for (const rule of edition.rules) {
      const res = rule.check(facts, edition);
      trace.push(Object.freeze({
        ruleId: rule.id,
        article: rule.article || `${edition.id}:${rule.id}`,
        passed: Boolean(res?.passed),
        detail: String(res?.detail ?? ''),
        ...(res && Object.hasOwn(res, 'value') ? { value: res.value } : {}),
      }));
    }

    const failed = trace.filter(t => !t.passed);
    const allowed = failed.length === 0;
    const outcome = typeof edition.compose === 'function' ? edition.compose(facts, trace, edition) : null;
    const reason = allowed
      ? (edition.okReason || 'all rules passed')
      : failed.map(t => `${t.article} (${t.detail})`).join('; ');

    return ok('DecisionEvaluated', {
      editionId: edition.id,
      allowed,
      outcome,
      reason,
      trace: Object.freeze(trace),
    });
  }

  evaluateAt(atMs, facts = {}) {
    const resolved = this.resolveEdition(atMs);
    if (!resolved.ok) return resolved;
    return this.evaluate(resolved.editionId, facts);
  }
}

module.exports = { VersionedDecisionTable };
