'use strict';
const router = require('express').Router();
const { requireAuth, requirePermission } = require('../middleware/auth');
const ah = require('../utils/asyncHandler');
const ctrl = require('../controllers/email.controller');

router.use(requireAuth);

router.get('/', requirePermission('user.read'), ah(ctrl.list));
router.get('/status', requirePermission('user.read'), ah(ctrl.status));

module.exports = router;
