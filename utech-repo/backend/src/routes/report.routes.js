'use strict';
const router = require('express').Router();
const { requireAuth, requirePermission } = require('../middleware/auth');
const ah = require('../utils/asyncHandler');
const ctrl = require('../controllers/report.controller');
const gst = require('../controllers/gst.controller');
const receivables = require('../controllers/receivables.controller');

router.use(requireAuth);

router.get('/invoices.xlsx', requirePermission('report.read'), ah(ctrl.invoices));
router.get('/jobcards.xlsx', requirePermission('report.read'), ah(ctrl.jobcards));
router.get('/items.xlsx', requirePermission('report.read'), ah(ctrl.items));
router.get('/expenses.xlsx', requirePermission('report.read'), ah(ctrl.expenses));
router.get('/party-ledger/:partyId.xlsx', requirePermission('report.read'), ah(ctrl.partyLedger));
router.get('/customer-stock.xlsx', requirePermission('report.read'), ah(ctrl.customerStock));
router.get('/vendor-stock.xlsx', requirePermission('report.read'), ah(ctrl.vendorStock));
router.get('/stock-ledger.xlsx', requirePermission('report.read'), ah(ctrl.stockLedgerReport));

// GST filing files. These are downloads for review/upload, never submissions.
router.get('/gstr-1.json', requirePermission('report.read'), ah(gst.gstr1));
router.get('/gstr-3b.json', requirePermission('report.read'), ah(gst.gstr3b));
router.get('/itc-summary', requirePermission('report.read'), ah(gst.itcSummary));
router.get('/receivables-aging.json', requirePermission('report.read'), ah(receivables.aging));

module.exports = router;
