'use strict';
const router = require('express').Router();
const { requireAuth, requirePermission } = require('../middleware/auth');
const ah = require('../utils/asyncHandler');
const ctrl = require('../controllers/vendorPortal.controller');

// External vendor logins. Every route is permission-gated AND party-scoped in
// the controller — the permission alone grants nothing but this portal.
router.use(requireAuth);

router.get('/summary', requirePermission('vendorPortal.read'), ah(ctrl.summary));
router.get('/purchase-orders', requirePermission('vendorPortal.read'), ah(ctrl.purchaseOrders));
router.post('/purchase-orders/:id/acknowledge', requirePermission('vendorPortal.update'), ah(ctrl.acknowledge));
router.get('/vendor-work-orders', requirePermission('vendorPortal.read'), ah(ctrl.vendorWorkOrders));
router.get('/scorecard', requirePermission('vendorPortal.read'), ah(ctrl.scorecard));

module.exports = router;
