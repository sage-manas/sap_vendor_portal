// The single registry of SAP transactions this product speaks.
//
// Before Phase 4 these names were string literals scattered across five
// controllers, each one paired with a hand-written `type` and `direction` that
// nothing checked. A typo produced a SapLog row that no filter would ever
// match, and adding a call meant remembering three facts in one place.
//
// Now a transaction is declared once — code, type, direction, and the plain
// sentence a human reads in the log viewer — and the drivers look it up. A call
// naming an unregistered transaction throws (see `transaction()` below), which
// is the same bargain `config/auditActions.js` makes for the audit trail.

const SAP_TRANSACTIONS = {
  // Vendor master (XK01 / MK01 family)
  VENDOR_CREATE:      { code: 'BAPI_VENDOR_CREATE',        type: 'BAPI',  direction: 'OUTBOUND', label: 'Create vendor master record' },
  VENDOR_CONFIRM:     { code: 'OData_VENDOR_CONFIRM',      type: 'OData', direction: 'INBOUND',  label: 'Vendor master confirmed' },
  VENDOR_REJECT:      { code: 'OData_VENDOR_REJECT',       type: 'OData', direction: 'INBOUND',  label: 'Vendor master rejected' },
  VENDOR_BANK_UPDATE: { code: 'ZVENDOR_BANK_UPDATE',       type: 'OData', direction: 'OUTBOUND', label: 'Update vendor master bank details' },
  VENDOR_KYC_VERIFY:  { code: 'GSTIN_PAN_VERIFY',          type: 'KYC',   direction: 'OUTBOUND', label: 'GSTIN and PAN verification' },

  // Purchase orders. The portal creates no *material* orders — ME21N for one
  // is SAP's own, and an awarded order reaches a buyer's MM team through the
  // export bridge. One outbound call: the narrow creation exception (ADR-0042)
  // — an asset PO, where SAP issues the document and reports its real number
  // back.
  PO_ASSET_CREATE:    { code: 'ZASSET_PO_CREATE',          type: 'OData', direction: 'OUTBOUND', label: 'Create asset purchase order' },

  // A supplier's acknowledgement, as AB confirmations on the order SAP holds
  // (ADR-0050). RFC_PO_ACKNOWLEDGE rows in an older SapLog are from the
  // simulator this replaced, which wrote nothing.
  PO_ACKNOWLEDGE:     { code: 'ZPO_ACKNOWLEDGE',           type: 'OData', direction: 'OUTBOUND', label: 'Confirm purchase order (order acknowledgement)' },

  // Invoicing plan (ME22N item → Invoicing Plan; FPLA header + FPLT dates).
  // The second write the portal makes to an order SAP already owns.
  PO_INVOICE_PLAN_UPDATE: { code: 'ZPO_INVPLAN_UPDATE',    type: 'OData', direction: 'OUTBOUND', label: 'Update purchase order invoicing plan' },

  // Quotation (ME47). The one sourcing write SAP actually exposes: updating
  // the net price on line items of a quotation document SAP already holds.
  QUOTATION_PRICE_UPDATE: { code: 'ZQUOT_NETPR_UPDPR',     type: 'OData', direction: 'OUTBOUND', label: 'Update quotation net price' },

  // Inbound delivery (VL31N / VL32N) — ADR-0049. The supplier's shipment
  // notice as a delivery document SAP issues the number for.
  INBOUND_DELIVERY_CREATE: { code: 'ZINB_DELIVERY_CREATE', type: 'OData', direction: 'OUTBOUND', label: 'Create inbound delivery' },
  INBOUND_DELIVERY_CHANGE: { code: 'ZINB_DELIVERY_CHANGE', type: 'OData', direction: 'OUTBOUND', label: 'Change inbound delivery' },
  INBOUND_DELIVERY_CANCEL: { code: 'ZINB_DELIVERY_CANCEL', type: 'OData', direction: 'OUTBOUND', label: 'Delete inbound delivery' },

  // Goods receipt (MIGO). Discovered in SAP, never posted by the portal.
  GOODS_RECEIPT:      { code: 'BAPI_GOODSMVT_CREATE',      type: 'BAPI',  direction: 'INBOUND',  label: 'Post goods receipt' },
  GOODS_RECEIPT_READ: { code: 'BAPI_GOODSMVT_GETDETAIL',   type: 'RFC',   direction: 'INBOUND',  label: 'Read goods receipt detail' },

  // Invoice and payment (MIRO / F110 / FBL1N)
  PAYMENT_RUN:        { code: 'FBL1N_RFITEMGL',            type: 'OData', direction: 'INBOUND',  label: 'Payment run clearing' },

  // Connectivity — not a business document, but it is a call to SAP and it
  // belongs in the same log as everything else.
  PING:               { code: 'RFC_PING',                  type: 'SYS',   direction: 'OUTBOUND', label: 'Connection test' },
};

const ALL_TRANSACTIONS = Object.values(SAP_TRANSACTIONS);

/**
 * Looks a transaction up by registry key. Throws on an unknown key, because an
 * unregistered transaction is a programming error that would otherwise only
 * show up as an unfilterable row in the SAP log weeks later.
 */
const transaction = (key) => {
  const entry = SAP_TRANSACTIONS[key];
  if (!entry) {
    throw new Error(`Unknown SAP transaction "${key}" — add it to config/sapTransactions.js`);
  }
  return entry;
};

const TRANSACTION_KEYS = Object.keys(SAP_TRANSACTIONS);

module.exports = { SAP_TRANSACTIONS, ALL_TRANSACTIONS, TRANSACTION_KEYS, transaction };
