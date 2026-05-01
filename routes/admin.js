const express = require('express');
const router = express.Router();
const db = require('../db');

// Simple admin password middleware
function adminAuth(req, res, next) {
  const password = req.headers['x-admin-password'] || req.query.password;
  if (!password || password !== process.env.ADMIN_PASSWORD) {
    return res.status(401).json({ error: 'UNAUTHORIZED' });
  }
  next();
}

// GET /api/admin/stats
router.get('/stats', adminAuth, (req, res) => {
  res.json(db.getStats());
});

// GET /api/admin/validations
router.get('/validations', adminAuth, (req, res) => {
  const limit = Math.min(parseInt(req.query.limit) || 100, 500);
  res.json(db.getValidationLog(limit));
});

// GET /api/admin/signals
router.get('/signals', adminAuth, (req, res) => {
  const limit = Math.min(parseInt(req.query.limit) || 100, 500);
  res.json(db.getSignalLog(limit));
});

// POST /api/admin/license
// Body: { state, expiresAt?, meta? }
router.post('/license', adminAuth, (req, res) => {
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

// PATCH /api/admin/license/:key/state
router.patch('/license/:key/state', adminAuth, (req, res) => {
  const { key } = req.params;
  const { state } = req.body || {};

  if (!['MANUAL', 'AUTOMATIC', 'CLOSED'].includes(state)) {
    return res.status(400).json({ error: 'INVALID_STATE' });
  }

  const updated = db.updateLicenseState(key.toUpperCase(), state);
  if (!updated) return res.status(404).json({ error: 'NOT_FOUND' });

  res.json({ success: true, state });
});

// DELETE /api/admin/license/:key
router.delete('/license/:key', adminAuth, (req, res) => {
  const deleted = db.deleteLicense(req.params.key.toUpperCase());
  if (!deleted) return res.status(404).json({ error: 'NOT_FOUND' });
  res.json({ success: true });
});

// GET /api/admin/licenses — full list
router.get('/licenses', adminAuth, (req, res) => {
  const licenses = db.listLicenses();
  const safe = licenses.map(({ meta, ...rest }) => rest);
  res.json(safe);
});

module.exports = router;
