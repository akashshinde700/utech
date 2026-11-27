'use strict';
const router = require('express').Router();
const { requireAuth, requirePermission } = require('../middleware/auth');
const validate = require('../middleware/validate');
const ah = require('../utils/asyncHandler');
const ctrl = require('../controllers/dispatch.controller');
const { createDispatchSchema, dispatchStatusParamsSchema } = require('../validators/jobcard.schema');

router.use(requireAuth);

router.get('/', requirePermission('dispatch.read'), ah(ctrl.list));
router.get('/:id', requirePermission('dispatch.read'), ah(ctrl.get));
router.get('/:id/eway-bill', requirePermission('dispatch.read'), ah(ctrl.ewayBill));
router.get('/:id/eway-bill.json', requirePermission('dispatch.read'), ah(ctrl.ewayBillJson));
router.post('/', requirePermission('dispatch.create'), validate(createDispatchSchema), ah(ctrl.create));
router.post('/:id/status/:status', requirePermission('dispatch.update'), validate(dispatchStatusParamsSchema, 'params'), ah(ctrl.markStatus));

module.exports = router;
