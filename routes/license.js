const express = require('express');
const router = express.Router();
const db = require('../db');

// POST /api/license/validate
// Body: { key: string }
// Returns: { valid: boolean, state: 'MANUAL'|'AUTOMATIC'|'CLOSED'|null, reason?: string }
router.post('/validate', (req, res) => {
  const { key } = req.body || {};

  if (!key || typeof key !== 'string') {
    return res.status(400).json({ valid: false, state: null, reason: 'MISSING_KEY' });
  }

  const result = db.validateLicense(key.trim().toUpperCase());

  res.json(result);
});

// GET /api/license/:key
// Get info about a specific license (admin only in production)
router.get('/:key', (req, res) => {
  const lic = db.getLicenseByKey(req.params.key.toUpperCase());
  if (!lic) return res.status(404).json({ error: 'NOT_FOUND' });

  // Strip internal fields
  const { meta, ...rest } = lic;
  res.json(rest);
});

// GET /api/license (list all — should be admin-gated)
router.get('/', (req, res) => {
  const licenses = db.listLicenses();
  // Don't expose raw meta to non-admin callers
  const safe = licenses.map(({ meta, ...rest }) => rest);
  res.json(safe);
});

// POST /api/license
// Body: { state?: 'MANUAL'|'AUTOMATIC'|'CLOSED', expiresAt?: string, meta?: object }
// Creates a new license
router.post('/', (req, res) => {
  const { state = 'MANUAL', expiresAt = null, meta = {} } = req.body || {};

  if (!['MANUAL', 'AUTOMATIC', 'CLOSED'].includes(state)) {
    return res.status(400).json({ error: 'INVALID_STATE' });
  }

  try {
    const lic = db.createLicense(state, expiresAt, meta);
    const { meta: _, ...rest } = lic;
    res.status(201).json(rest);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// PATCH /api/license/:key/state
// Body: { state: 'MANUAL'|'AUTOMATIC'|'CLOSED' }
router.patch('/:key/state', (req, res) => {
  const { key } = req.params;
  const { state } = req.body || {};

  if (!['MANUAL', 'AUTOMATIC', 'CLOSED'].includes(state)) {
    return res.status(400).json({ error: 'INVALID_STATE' });
  }

  const updated = db.updateLicenseState(key.toUpperCase(), state);
  if (!updated) return res.status(404).json({ error: 'NOT_FOUND' });

  res.json({ success: true, state });
});

// DELETE /api/license/:key
router.delete('/:key', (req, res) => {
  const deleted = db.deleteLicense(req.params.key.toUpperCase());
  if (!deleted) return res.status(404).json({ error: 'NOT_FOUND' });
  res.json({ success: true });
});

module.exports = router;
