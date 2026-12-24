const router = require('express').Router();
const {
  getPOs,
  getPOById,
  acknowledgePO,
  submitASN,
  cancelASN,
  getASNForPO,
  getSapPoStatus,
  getSapPoDetail,
  createAssetPo,
  getInvoicePlan,
  configureInvoicePlan,
  setInvoicePlanLineBlock,
  syncInvoicePlan,
  proposeInvoicePlanChange,
  approveInvoicePlanChange,
  rejectInvoicePlanChange,
} = require('../controllers/po.controller');

const validate = require('../middleware/validate');
const { noBody } = require('../validators/common.validator');
const validateQuery = require('../middleware/validateQuery');
const { requirePermission } = require('../middleware/auth');
const { PERMISSIONS } = require('../config/permissions');
const { asnCreateSchema, asnCancelSchema } = require('../validators/asn.validator');
const { invoicePlanSchema, invoicePlanLineBlockSchema, rejectInvoicePlanChangeSchema } = require('../validators/invoicePlan.validator');
const { assetPoSchema } = require('../validators/assetPo.validator');
const { poAcknowledgeSchema } = require('../validators/poAcknowledge.validator');
const { paginationSchema } = require('../validators/pagination.validator');
const requireFeature = require('../middleware/requireFeature');

router.get('/', requirePermission(PERMISSIONS.PO_READ), validateQuery(paginationSchema), getPOs);
// Must come before ':id' — 'sap-status' would otherwise be swallowed as a PO id.
router.get('/sap-status', requirePermission(PERMISSIONS.PO_READ), getSapPoStatus);
// The one endpoint in this application that creates a document in SAP
// (ADR-0042). Behind po:manage, which no supplier role holds: raising capex is
// the buying organisation's decision, and a supplier must never be able to
// originate an order against themselves. Must come before ':id' for the same
// reason as 'sap-status' above.
router.post('/asset', requirePermission(PERMISSIONS.PO_MANAGE), validate(assetPoSchema), createAssetPo);
router.get('/:id', requirePermission(PERMISSIONS.PO_READ), getPOById);
router.get('/:id/sap-detail', requirePermission(PERMISSIONS.PO_READ), getSapPoDetail);

// Invoicing plans (FPLA/FPLT). Reading one is part of reading the order — a
// supplier has to see what they are allowed to bill. Configuring one is the
// buying organisation's decision, so it sits behind po:manage, which no
// supplier role holds.
router.get('/:id/invoice-plan', requirePermission(PERMISSIONS.PO_READ), getInvoicePlan);
router.post('/:id/invoice-plan/sync', requirePermission(PERMISSIONS.PO_MANAGE), validate(noBody), syncInvoicePlan);
// Dates only (assertDatesOnlyChange, po.controller.js) — a buyer moves a
// plan's settlement dates, same as a supplier's own propose/approve flow.
// There is no DELETE here: a plan is SAP's own record, and nothing in this
// portal's SAP-write contract can tell SAP to remove one.
router.put('/:id/items/:line/invoice-plan', requirePermission(PERMISSIONS.PO_MANAGE), validate(invoicePlanSchema), configureInvoicePlan);
router.put('/:id/items/:line/invoice-plan/lines/:lineNumber/block', requirePermission(PERMISSIONS.PO_MANAGE), validate(invoicePlanLineBlockSchema), setInvoicePlanLineBlock);
// A supplier proposing a change to their own PO's plan — never a write to
// SAP itself (po:invoice-plan:propose is a distinct permission from
// po:manage precisely so this cannot reach SAP on its own). Approving or
// rejecting the proposal is still the buying organisation's decision.
router.put('/:id/items/:line/invoice-plan/propose', requirePermission(PERMISSIONS.PO_INVOICE_PLAN_PROPOSE), validate(invoicePlanSchema), proposeInvoicePlanChange);
router.put('/:id/items/:line/invoice-plan/propose/approve', requirePermission(PERMISSIONS.PO_MANAGE), validate(noBody), approveInvoicePlanChange);
router.put('/:id/items/:line/invoice-plan/propose/reject', requirePermission(PERMISSIONS.PO_MANAGE), validate(rejectInvoicePlanChangeSchema), rejectInvoicePlanChange);
router.put('/:id/acknowledge', requireFeature('features.poAcknowledgement'), requirePermission(PERMISSIONS.PO_ACKNOWLEDGE), validate(poAcknowledgeSchema), acknowledgePO);
// No PUT /:id/status: PurchaseOrder.status is derived, never written directly
// (issue #60) — see db/poHelpers.js's syncPoStatus.
router.post('/:id/asn', requireFeature('features.asn'), requirePermission(PERMISSIONS.ASN_CREATE), validate(asnCreateSchema), submitASN);
router.get('/:id/asn', requirePermission(PERMISSIONS.ASN_READ), getASNForPO);
// Withdrawing a shipment notice is the supplier's own act on their own
// document, so it sits behind the permission that created it.
router.post('/:id/asn/:asnId/cancel', requireFeature('features.asn'), requirePermission(PERMISSIONS.ASN_CREATE), validate(asnCancelSchema), cancelASN);

module.exports = router;
