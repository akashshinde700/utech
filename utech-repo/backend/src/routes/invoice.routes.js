'use strict';
const router = require('express').Router();
const { requireAuth, requirePermission } = require('../middleware/auth');
const validate = require('../middleware/validate');
const ah = require('../utils/asyncHandler');
const ctrl = require('../controllers/invoice.controller');
const gst = require('../controllers/gst.controller');
const {
  createInvoiceSchema, updateInvoiceSchema, paymentSchema,
} = require('../validators/invoice.schema');

router.use(requireAuth);

router.get('/', requirePermission('invoice.read'), ah(ctrl.list));
router.get('/tax-config', requirePermission('invoice.read'), ah(ctrl.taxConfig));
router.get('/:id', requirePermission('invoice.read'), ah(ctrl.get));
router.get('/:id/pdf', requirePermission('invoice.read'), ah(ctrl.downloadPdf));
// Same permission as the invoice itself: anyone who can open the invoice can
// download its GST INV-01 payload, without needing a report role.
router.get('/:id/e-invoice.json', requirePermission('invoice.read'), ah(gst.einvoice));
router.post('/', requirePermission('invoice.create'), validate(createInvoiceSchema), ah(ctrl.create));
router.put('/:id', requirePermission('invoice.update'), validate(updateInvoiceSchema), ah(ctrl.update));
router.delete('/:id', requirePermission('invoice.delete'), ah(ctrl.remove));
router.post('/:id/payments', requirePermission('invoice.update'), validate(paymentSchema), ah(ctrl.addPayment));

module.exports = router;
