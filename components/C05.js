// C05_versioned_entity_ledger/index.js — single-file drop-in entity ledger with version, CAS, and rollback on persist failure (P35)

const defaultClone = value => (typeof structuredClone === 'function' ? structuredClone(value) : JSON.parse(JSON.stringify(value)));
const ok = (kind, payload = {}) => Object.freeze({ ok: true, kind, ...payload });
const fail = (kind, reason, meta = {}) => Object.freeze({ ok: false, kind, reason: String(reason), ...meta });

class VersionedEntityLedger {
  constructor({ persist = null, removeRecord = null, clone = defaultClone } = {}) {
    this.persist = persist;
    this.removeRecord = removeRecord;
    this.clone = clone;
    this._records = new Map(); // id -> { id, version, data }
    this.totalMutations = 0;
    this.rollbacks = 0;
    this.versionConflicts = 0;
  }

  has(id) {
    return this._records.has(String(id));
  }

  get(id) {
    const rec = this._records.get(String(id));
    return rec ? this.clone(rec) : null;
  }

  list() {
    return [...this._records.values()].map(rec => this.clone(rec));
  }

  async create(id, initialData) {
    const k = String(id ?? '');
    if (!k) return fail('Denied', 'id must be non-empty');
    if (this._records.has(k)) return fail('Denied', `entity "${k}" already exists`, { id: k });

    const record = { id: k, version: 1, data: this.clone(initialData) };
    this._records.set(k, record);
    try {
      if (this.persist) await this.persist(this.clone(record));
    } catch (err) {
      this._records.delete(k);
      this.rollbacks += 1;
      return fail('PersistFailed', err?.message || String(err), { id: k });
    }
    this.totalMutations += 1;
    return ok('Created', { record: this.clone(record) });
  }

  async mutate(id, mutator, { expectedVersion = null } = {}) {
    if (typeof mutator !== 'function') throw new Error('VersionedEntityLedger: mutator must be a function');
    const k = String(id ?? '');
    const prev = this._records.get(k);
    if (!prev) return fail('NotFound', `entity "${k}" not found`, { id: k });

    if (expectedVersion !== null && prev.version !== expectedVersion) {
      this.versionConflicts += 1;
      return fail('VersionConflict', `expected version ${expectedVersion}, actual ${prev.version}`, {
        id: k,
        expectedVersion,
        actualVersion: prev.version,
      });
    }

    const draft = this.clone(prev.data);
    let nextData;
    try {
      const res = mutator(draft);
      nextData = res === undefined ? draft : res;
    } catch (err) {
      return fail('Denied', err?.message || String(err), { id: k });
    }

    const next = { id: k, version: prev.version + 1, data: this.clone(nextData) };
    this._records.set(k, next);
    try {
      if (this.persist) await this.persist(this.clone(next));
    } catch (err) {
      this._records.set(k, prev);
      this.rollbacks += 1;
      return fail('PersistFailed', err?.message || String(err), { id: k, version: prev.version });
    }
    this.totalMutations += 1;
    return ok('Updated', { record: this.clone(next) });
  }

  async remove(id, { expectedVersion = null } = {}) {
    const k = String(id ?? '');
    const prev = this._records.get(k);
    if (!prev) return fail('NotFound', `entity "${k}" not found`, { id: k });
    if (expectedVersion !== null && prev.version !== expectedVersion) {
      this.versionConflicts += 1;
      return fail('VersionConflict', `expected version ${expectedVersion}, actual ${prev.version}`, {
        id: k,
        expectedVersion,
        actualVersion: prev.version,
      });
    }

    this._records.delete(k);
    try {
      if (this.removeRecord) await this.removeRecord(k);
    } catch (err) {
      this._records.set(k, prev);
      this.rollbacks += 1;
      return fail('PersistFailed', err?.message || String(err), { id: k, version: prev.version });
    }
    this.totalMutations += 1;
    return ok('Removed', { id: k, previousVersion: prev.version });
  }

  snapshot() {
    return { records: this.list() };
  }

  restore(snap) {
    this._records.clear();
    if (!snap || !Array.isArray(snap.records)) return 0;
    for (const rec of snap.records) {
      if (!rec || !rec.id || !Number.isInteger(rec.version)) continue;
      this._records.set(String(rec.id), this.clone(rec));
    }
    return this._records.size;
  }

  explain() {
    return Object.freeze({
      count: this._records.size,
      totalMutations: this.totalMutations,
      rollbacks: this.rollbacks,
      versionConflicts: this.versionConflicts,
    });
  }
}

module.exports = { VersionedEntityLedger };
