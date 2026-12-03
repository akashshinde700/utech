'use strict';
const router = require('express').Router();
const { requireAuth, requirePermission } = require('../middleware/auth');
const ah = require('../utils/asyncHandler');
const ctrl = require('../controllers/email.controller');

router.use(requireAuth);

// The local outbox may contain historical sensitive messages. Limit both its
// contents and mail transport metadata to the top administrator tier.
function requireMailAdministrator(req, res, next) {
  if (req.user.role === 'SUPERADMIN' || (req.user.hierarchyLevel != null && req.user.hierarchyLevel <= 1)) {
    return next();
  }
  return res.status(403).json({ error: 'Forbidden', message: 'Only top-level administrators can view email records' });
}

router.get('/', requirePermission('user.read'), requireMailAdministrator, ah(ctrl.list));
router.get('/status', requirePermission('user.read'), requireMailAdministrator, ah(ctrl.status));

module.exports = router;
