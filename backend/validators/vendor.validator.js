const { z } = require('zod');
const { gstinField } = require('./common.validator');

// Allows digits in the PAN's alphabetic slots (gap #8 of
// docs/03-verification-layer-design.md). The GSTIN's rule lives in
// common.validator.js.
const panRegex = /^[A-Z0-9]{5}[0-9]{4}[A-Z]{1}$/i;
// Matches the registration form's own check (src/features/profile/validation.js):
// an optional leading '+', then digits/spaces/hyphens, 10-15 characters — the
// form auto-fills phone as "+91 9935675669" from the PIN code lookup, so a
// bare-10-digit regex here rejects every submission that used it.
const phoneRegex = /^\+?[\d\s-]{10,15}$/;

const addressSchema = z.union([
  z.string(),
  z.strictObject({
    street: z.string().optional(),
    address: z.string().optional(),
    city: z.string().optional(),
    state: z.string().optional(),
    pincode: z.string().optional(),
    postalCode: z.string().optional(),
    country: z.string().optional(),
  })
]).optional();

// What FileUploadZone hands back from POST /uploads, and what the profile
// form then submits verbatim. A bare string is also accepted for older
// records/tests written before uploads carried full metadata.
const uploadedDocumentSchema = z.union([
  z.string(),
  z.strictObject({
    documentId: z.string(),
    originalName: z.string().optional(),
    url: z.string().optional(),
  }),
]).optional().nullable();

const bankDetailsSchema = z.union([
  z.string(),
  z.strictObject({
    bankName: z.string().optional(),
    accountNumber: z.string().optional(),
    ifscCode: z.string().optional(),
    accountName: z.string().optional(),
    accountHolderName: z.string().optional(),
    branch: z.string().optional(),
    bankBranch: z.string().optional(),
    accountType: z.string().optional(),
  })
]).optional();

// GET /vendors/profile answers null for every column a supplier has not filled
// in, and the registration form sends that profile back on save and submit. An
// optional field therefore has to accept null as well as a missing key, or a
// profile cannot round-trip through the API that produced it — which is what
// happened: a supplier fresh from sign-up holds vendorCategory: null, so every
// save and every submission answered 400 and no new supplier could register.
// A null is read as "not sent" (undefined), so the column is left as it is:
// several of these are non-nullable (status, the two invoice-check booleans)
// and writing null there would trade the 400 for a 500. An empty string still
// clears a text field.
const optionalText = z.string().nullish().transform((value) => value ?? undefined);
const optionalFlag = z.boolean().nullish().transform((value) => value ?? undefined);
// A key the supplier may send but never sets (see the purchasing terms below).
const buyerOwned = z.unknown().optional().transform(() => undefined);

const PURCHASING_TERM_KEYS = {
  paymentTerms: true, paymentMethod: true, currency: true, incoterms1: true, incoterms2: true,
  doubleInvoiceCheck: true, grBasedInvoiceVerification: true,
};

const profileCreateSchema = z.strictObject({
  vendorId: z.string(),
  companyName: z.string().min(3).max(100),
  gstin: gstinField,
  // Optional: the server takes it from the GSTIN and refuses one that
  // disagrees (utils/gstinIdentity.js, issue #367).
  pan: z.string().regex(panRegex, { message: "Invalid PAN format" }).optional(),
  email: z.string().email({ message: "Invalid email format" }),
  phone: z.string().regex(phoneRegex, { message: "Invalid phone number format" }).optional().or(z.literal('')),
  
  // Flat fields (optional)
  tradeName: optionalText,
  businessType: optionalText,
  incorporationDate: optionalText,
  cin: optionalText,
  msmeNumber: optionalText,
  // GST registration type ('01' Regular, '02' Composition, …). Step 2 of the
  // registration form collects and requires it and the Vendor column exists,
  // but it was missing here and from the form's own writable list
  // (src/features/profile/profileFields.js), so the form dropped it before
  // every save: the value never persisted and the field read as required again
  // on every reload.
  gstType: optionalText,
  tdsSection: optionalText,
  vendorCategory: optionalText,
  msmeRegistered: optionalFlag,
  // No `status`: a supplier's lifecycle is the workflow's to set (submit,
  // approve, reject), never the caller's. Accepting it here let a Draft
  // supplier PUT itself to Approved, and let an anonymous self-registration
  // arrive already Approved. Zod strips the key if a client still sends it.
  
  // Flat address & bank details
  address: addressSchema,
  city: optionalText,
  state: optionalText,
  country: optionalText,
  region: optionalText,
  postalCode: optionalText,

  bankName: optionalText,
  accountNumber: optionalText,
  ifscCode: optionalText,
  accountName: optionalText,
  bankBranch: optionalText,
  bankDetails: bankDetailsSchema,

  // The purchasing terms are the buyer's, set at approval (issue #368) — a
  // supplier could otherwise pick its own payment terms and switch off the
  // buyer's duplicate-invoice and GR-based checks on its own vendor master.
  // Accepted and dropped rather than refused: a registration form loaded
  // before the deploy still sends them, and refusing would fail its save.
  paymentTerms: buyerOwned,
  paymentMethod: buyerOwned,
  currency: buyerOwned,
  incoterms1: buyerOwned,
  incoterms2: buyerOwned,
  doubleInvoiceCheck: buyerOwned,
  grBasedInvoiceVerification: buyerOwned,

  // Document attachments (client sends null before a document is uploaded)
  cancelledCheque: uploadedDocumentSchema,
  panCardCopy: uploadedDocumentSchema,
  gstCertificate: uploadedDocumentSchema,
  msmeCertificate: uploadedDocumentSchema
});

const profileUpdateSchema = profileCreateSchema.partial();

// SAP's LIFNR: up to ten characters, letters and digits.
const sapVendorCodeRegex = /^[A-Z0-9]{1,10}$/i;

// A supplier created from the tenant's directory. Derived from the
// self-registration schema rather than restated, so the two can never drift:
// the tenant supplies the same fields minus the vendorId (issued server-side).
//
// Plus one field only the tenant may send: the code of a vendor master SAP
// already holds. A supplier who has been trading with this buyer for years is
// linked to that record rather than given a second one — approval then skips
// VENDOR_CR (see approveVendor). Never on the supplier's own schemas: a
// supplier naming its own SAP code could attach itself to another vendor's
// documents and payments.
//
// Not the purchasing terms: those are decided at approval, where the approver
// sees them (issue #368), so a create that names them is refused rather than
// quietly dropped.
const vendorCreateSchema = profileCreateSchema.omit({ vendorId: true, ...PURCHASING_TERM_KEYS }).extend({
  sapVendorCode: z.union([
    z.literal(''),
    z.string().trim().regex(sapVendorCodeRegex, { message: 'SAP vendor code must be up to 10 letters or digits' }),
  ]).optional().transform((value) => value || undefined),
});

// The purchasing terms an approver chose for one supplier, overriding the
// workspace's defaults (issue #368). Every key optional: an absent one takes
// the default. Lengths are the SAP fields' (see config/tenantSettings.js).
const trimmed = (max) => z.string().trim().max(max);
const purchasingTermsSchema = z.strictObject({
  paymentTerms: trimmed(4).optional(),
  paymentMethod: trimmed(10).optional(),
  currency: trimmed(5).optional(),
  incoterms1: trimmed(3).optional(),
  incoterms2: trimmed(35).optional(),
  doubleInvoiceCheck: z.boolean().optional(),
  grBasedInvoiceVerification: z.boolean().optional(),
});

const approveVendorSchema = z.strictObject({
  terms: purchasingTermsSchema.optional(),
});

// The same choice, for the approval preview — sent as a query string, so the
// two flags arrive as 'true'/'false'.
const flagParam = z.enum(['true', 'false']).transform((value) => value === 'true').optional();
const approvalPreviewQuerySchema = purchasingTermsSchema.extend({
  doubleInvoiceCheck: flagParam,
  grBasedInvoiceVerification: flagParam,
});

const rejectVendorSchema = z.strictObject({
  reason: z.string().min(1, { message: "Rejection reason is required" })
});

// The reason is optional on a bank-change rejection (the supplier is told the
// change was refused either way); an empty body is fine.
const bankChangeRejectSchema = z.strictObject({
  reason: z.string().max(500).optional()
});

module.exports = {
  PURCHASING_TERM_KEYS,
  approveVendorSchema,
  approvalPreviewQuerySchema,
  bankChangeRejectSchema,
  profileCreateSchema,
  profileUpdateSchema,
  vendorCreateSchema,
  rejectVendorSchema
};
