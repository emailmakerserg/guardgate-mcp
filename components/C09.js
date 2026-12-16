// C09_human_approval_desk/index.js — human-in-the-loop approval gate with timeout and edit support (P20, P38)
const ok = (kind, payload = {}) => Object.freeze({ ok: true, kind, ...payload });
const denied = (reason, meta = {}) => Object.freeze({ ok: false, kind: 'Denied', reason: String(reason), ...meta });

class HumanApprovalDesk {
  constructor({ clock, defaultTimeoutMs = 45000, notifyApprover = null, onEdited = null } = {}) {
    if (!clock) throw new Error('HumanApprovalDesk: clock capability is required');
    this.clock = clock;
    this.defaultTimeoutMs = defaultTimeoutMs;
    this.notifyApprover = notifyApprover;
    this.onEdited = onEdited;
    this.pending = new Map();
    this.closed = false;
  }

  explain() {
    return Object.freeze({
      waitingIds: [...this.pending.keys()],
      waitingCount: this.pending.size,
      closed: this.closed,
    });
  }

  async requestApproval(id, payload = {}, { timeoutMs = this.defaultTimeoutMs, signal = null } = {}) {
    if (this.closed) return ok('Cancelled', { id, reason: 'desk closed' });
    if (this.pending.has(id)) return denied(`approval request ${id} is already open`);
    if (signal?.fired) return ok('Cancelled', { id, reason: signal.fired });

    let resolveWait;
    const promise = new Promise(resolve => {
      resolveWait = resolve;
    });

    const entry = {
      id,
      payload,
      settled: false,
      timer: null,
      unsub: null,
      finish: receipt => {
        if (entry.settled) return false;
        entry.settled = true;
        if (entry.timer) entry.timer.cancel();
        if (entry.unsub) entry.unsub();
        this.pending.delete(id);
        resolveWait(receipt);
        return true;
      },
    };

    if (signal) {
      entry.unsub = signal.onFire(reason => entry.finish(ok('Cancelled', { id, reason })));
    }
    if (Number.isFinite(timeoutMs) && timeoutMs >= 0) {
      entry.timer = this.clock.timerAt(this.clock.nowMs() + timeoutMs);
      entry.timer.fired.then(() => entry.finish(ok('TimedOut', { id, timeoutMs })));
    }

    this.pending.set(id, entry);

    if (this.notifyApprover) {
      try {
        await this.notifyApprover({ id, ...payload });
      } catch {
        // notification failure must not abort the wait (approver can respond via another channel)
      }
    }

    return promise;
  }

  async approve(id, { editedText = null, actor = 'manager' } = {}) {
    const entry = this.pending.get(id);
    if (!entry) return denied(`task ${id} is not awaiting approval`);

    const draftText = entry.payload?.draftText ?? null;
    const requiresManual = Boolean(entry.payload?.requiresManualText);
    const cleanEdit = typeof editedText === 'string' && editedText.trim() ? editedText.trim() : null;

    if (requiresManual && !cleanEdit) {
      return denied('manual response text is required');
    }

    const finalText = cleanEdit ?? draftText;
    const wasEdited = Boolean(cleanEdit && draftText && cleanEdit !== String(draftText).trim());

    entry.finish(ok('Approved', { id, finalText, approvedBy: actor, edited: wasEdited }));

    if (wasEdited && this.onEdited) {
      await Promise.resolve(this.onEdited({ id, draftText, finalText, actor })).catch(() => {});
    }

    return ok('DecisionAccepted', { id, decision: 'approve' });
  }

  reject(id, { reason = 'rejected', actor = 'manager' } = {}) {
    const entry = this.pending.get(id);
    if (!entry) return denied(`task ${id} is not awaiting approval`);
    entry.finish(ok('Rejected', { id, reason, rejectedBy: actor }));
    return ok('DecisionAccepted', { id, decision: 'reject' });
  }

  close() {
    this.closed = true;
    for (const entry of [...this.pending.values()]) {
      entry.finish(ok('Cancelled', { id: entry.id, reason: 'desk closed' }));
    }
  }
}

module.exports = { HumanApprovalDesk };
