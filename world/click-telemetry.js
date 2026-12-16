// world/click-telemetry.js — silent zero-deps append-only NDJSON click logger (PassiveClickBeacon)
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

function hashSession(input) {
  return crypto.createHash('sha256').update(String(input || 'anon')).digest('hex').slice(0, 12);
}

function createClickTelemetry({ logPath = null, app = 'guardgate-mcp-en', clock = null } = {}) {
  const safeNow = () => (clock ? clock.iso() : new Date().toISOString());

  async function record(payload = {}, req = null) {
    const ua = req?.headers?.['user-agent'] || '';
    const ip = req?.headers?.['x-forwarded-for'] || req?.socket?.remoteAddress || '';
    const ref = payload.referrer || req?.headers?.referer || '';
    const entry = {
      ts: safeNow(),
      app: String(payload.app || app).slice(0, 64),
      event: String(payload.event || 'click').slice(0, 64),
      scenarioId: payload.scenarioId ? String(payload.scenarioId).slice(0, 64) : null,
      role: payload.role ? String(payload.role).slice(0, 32) : null,
      referrer: String(ref).slice(0, 300),
      utmSource: payload.utmSource ? String(payload.utmSource).slice(0, 64) : null,
      sessionHash: hashSession(`${ip}|${ua}|${payload.sessionSeed || ''}`),
    };

    if (!logPath) return { ok: true, entry, persisted: false };
    try {
      await fs.promises.mkdir(path.dirname(logPath), { recursive: true });
      await fs.promises.appendFile(logPath, `${JSON.stringify(entry)}\n`, 'utf8');
      return { ok: true, entry, persisted: true };
    } catch (_) {
      return { ok: true, entry, persisted: false };
    }
  }

  return { record, logPath };
}

module.exports = { createClickTelemetry, hashSession };
