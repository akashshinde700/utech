'use strict';
const router = require('express').Router();
const { requireAuth, requirePermission } = require('../middleware/auth');
const validate = require('../middleware/validate');
const ah = require('../utils/asyncHandler');
const ctrl = require('../controllers/purchase.controller');
const suggestions = require('../controllers/purchaseSuggestions.controller');
const {
  createPurchaseOrderSchema,
  updatePurchaseOrderSchema,
  reasonSchema,
} = require('../validators/purchase.schema');
const { createFromSuggestionsSchema } = require('../validators/purchaseSuggestions.schema');

router.use(requireAuth);
// Static paths must precede /:id so "suggestions" is not read as an id.
router.get('/suggestions', requirePermission('purchase.read'), ah(suggestions.list));
router.post('/suggestions/purchase-order', requirePermission('purchase.create'), validate(createFromSuggestionsSchema), ah(suggestions.createPurchaseOrder));
router.get('/', requirePermission('purchase.read'), ah(ctrl.list));
router.get('/:id', requirePermission('purchase.read'), ah(ctrl.get));
router.post('/', requirePermission('purchase.create'), validate(createPurchaseOrderSchema), ah(ctrl.create));
router.put('/:id', requirePermission('purchase.update'), validate(updatePurchaseOrderSchema), ah(ctrl.update));
router.post('/:id/approve', requirePermission('purchase.update'), ah(ctrl.approve));
router.post('/:id/reject', requirePermission('purchase.update'), validate(reasonSchema), ah(ctrl.reject));
router.delete('/:id', requirePermission('purchase.delete'), validate(reasonSchema), ah(ctrl.cancel));

module.exports = router;
