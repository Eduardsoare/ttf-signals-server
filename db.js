const Database = require('better-sqlite3');
const path = require('path');
const { v4: uuidv4 } = require('uuid');

const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'license.db');

let db;

function initDb() {
  db = new Database(DB_PATH);

  // Enable WAL mode for better concurrency
  db.pragma('journal_mode = WAL');

  // Licenses table
  db.exec(`
    CREATE TABLE IF NOT EXISTS licenses (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      key          TEXT    NOT NULL UNIQUE,
      state        TEXT    NOT NULL DEFAULT 'MANUAL',
      expires_at   TEXT,
      created_at   TEXT    NOT NULL DEFAULT (datetime('now')),
      updated_at   TEXT    NOT NULL DEFAULT (datetime('now')),
      last_seen    TEXT,
      meta         TEXT    DEFAULT '{}'
    )
  `);

  // Validation log (optional: for tracking usage)
  db.exec(`
    CREATE TABLE IF NOT EXISTS validation_log (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      license_key TEXT    NOT NULL,
      ip          TEXT,
      valid       INTEGER NOT NULL,
      state       TEXT,
      created_at  TEXT    NOT NULL DEFAULT (datetime('now'))
    )
  `);

  // Signal log
  db.exec(`
    CREATE TABLE IF NOT EXISTS signal_log (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      direction       TEXT,
      entry           TEXT,
      sl              TEXT,
      tp1             TEXT,
      tp2             TEXT,
      tp3             TEXT,
      tp4             TEXT,
      raw_message     TEXT,
      received_at     TEXT    NOT NULL DEFAULT (datetime('now')),
      processed       INTEGER DEFAULT 0,
      error           TEXT
    )
  `);

  // Ensure an admin license exists (for initial setup)
  const adminExists = db.prepare('SELECT 1 FROM licenses WHERE key = ?').get('TTF-ADMIN-000-000-000');
  if (!adminExists) {
    db.prepare(`
      INSERT INTO licenses (key, state, meta) VALUES (?, 'AUTOMATIC', ?)
    `).run('TTF-ADMIN-000-000-000', JSON.stringify({ isAdmin: true, note: 'Admin key' }));
    console.log('[DB] Admin license created: TTF-ADMIN-000-000-000');
  }

  return db;
}

// ── License CRUD ────────────────────────────────────────────────

function generateKey() {
  const part = () => uuidv4().replace(/-/g, '').substring(0, 6).toUpperCase();
  return `TTF-${part()}-${part()}-${part()}`;
}

/**
 * Create a new license.
 * @param {'MANUAL'|'AUTOMATIC'|'CLOSED'} state
 * @param {string|null} expiresAt — ISO date string, or null for no expiry
 * @param {object} meta
 */
function createLicense(state = 'MANUAL', expiresAt = null, meta = {}) {
  const key = generateKey();
  db.prepare(`
    INSERT INTO licenses (key, state, expires_at, meta)
    VALUES (?, ?, ?, ?)
  `).run(key, state, expiresAt, JSON.stringify(meta));
  return getLicenseByKey(key);
}

function getLicenseByKey(key) {
  const row = db.prepare('SELECT * FROM licenses WHERE key = ?').get(key);
  if (!row) return null;
  return { ...row, meta: JSON.parse(row.meta || '{}') };
}

function getLicenseById(id) {
  const row = db.prepare('SELECT * FROM licenses WHERE id = ?').get(id);
  if (!row) return null;
  return { ...row, meta: JSON.parse(row.meta || '{}') };
}

function listLicenses() {
  return db.prepare('SELECT * FROM licenses ORDER BY created_at DESC').all()
    .map(row => ({ ...row, meta: JSON.parse(row.meta || '{}') }));
}

/**
 * Update license state.
 * @param {string} key
 * @param {'MANUAL'|'AUTOMATIC'|'CLOSED'} newState
 */
function updateLicenseState(key, newState) {
  const validStates = ['MANUAL', 'AUTOMATIC', 'CLOSED'];
  if (!validStates.includes(newState)) throw new Error(`Invalid state: ${newState}`);
  const info = db.prepare(`
    UPDATE licenses SET state = ?, updated_at = datetime('now') WHERE key = ?
  `).run(newState, key);
  return info.changes > 0;
}

/**
 * Validate a license key. Returns { valid, state }.
 * Checks: key exists, not expired.
 */
function validateLicense(key) {
  const lic = getLicenseByKey(key);
  if (!lic) return { valid: false, state: null, reason: 'NOT_FOUND' };

  // Expiry check
  if (lic.expires_at && new Date(lic.expires_at) < new Date()) {
    return { valid: false, state: 'CLOSED', reason: 'EXPIRED' };
  }

  // Log validation
  db.prepare(`
    INSERT INTO validation_log (license_key, valid, state) VALUES (?, 1, ?)
  `).run(key, lic.state);

  // Update last_seen
  db.prepare(`
    UPDATE licenses SET last_seen = datetime('now') WHERE key = ?
  `).run(key);

  return { valid: true, state: lic.state, reason: null };
}

/**
 * Delete a license.
 */
function deleteLicense(key) {
  const info = db.prepare('DELETE FROM licenses WHERE key = ?').run(key);
  return info.changes > 0;
}

/**
 * Get all validation events (for admin dashboard).
 */
function getValidationLog(limit = 100) {
  return db.prepare(`
    SELECT * FROM validation_log ORDER BY created_at DESC LIMIT ?
  `).all(limit);
}

/**
 * Get signal log.
 */
function getSignalLog(limit = 100) {
  return db.prepare(`
    SELECT * FROM signal_log ORDER BY received_at DESC LIMIT ?
  `).all(limit);
}

/**
 * Log a parsed signal.
 */
function logSignal(data) {
  db.prepare(`
    INSERT INTO signal_log (direction, entry, sl, tp1, tp2, tp3, tp4, raw_message)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    data.direction || null,
    data.entry || null,
    data.sl || null,
    data.tp1 || null,
    data.tp2 || null,
    data.tp3 || null,
    data.tp4 || null,
    data.raw_message || null
  );
}

/**
 * Mark a signal as processed or errored.
 */
function markSignalProcessed(id, error = null) {
  db.prepare(`
    UPDATE signal_log SET processed = ?, error = ? WHERE id = ?
  `).run(error ? 0 : 1, error, id);
}

// ── Stats ──────────────────────────────────────────────────────

function getStats() {
  const total = db.prepare('SELECT COUNT(*) as n FROM licenses').get().n;
  const byState = db.prepare(`
    SELECT state, COUNT(*) as n FROM licenses GROUP BY state
  `).all();
  const activeLast24h = db.prepare(`
    SELECT COUNT(*) as n FROM licenses
    WHERE last_seen >= datetime('now', '-1 day')
  `).get().n;
  const signals24h = db.prepare(`
    SELECT COUNT(*) as n FROM signal_log
    WHERE received_at >= datetime('now', '-1 day')
  `).get().n;
  const validations24h = db.prepare(`
    SELECT COUNT(*) as n FROM validation_log
    WHERE created_at >= datetime('now', '-1 day')
  `).get().n;

  return { total, byState: Object.fromEntries(byState.map(r => [r.state, r.n])), activeLast24h, signals24h, validations24h };
}

module.exports = {
  initDb,
  createLicense,
  getLicenseByKey,
  getLicenseById,
  listLicenses,
  updateLicenseState,
  validateLicense,
  deleteLicense,
  getValidationLog,
  getSignalLog,
  logSignal,
  markSignalProcessed,
  getStats,
};
