const { prisma } = require('../db/prisma');
const { hashPassword, issueResetToken } = require('../db/credentials');
const { getTenantId } = require('../utils/tenantContext');
const ApiError = require('../utils/ApiError');
const asyncHandler = require('../utils/asyncHandler');
const logger = require('../utils/logger');
const { verifyGstinPan } = require('../services/verification.service');
const { runWithTenant } = require('../utils/tenantContext');
const { getSapAdapterForClient } = require('../sap');

const { requireVendorScope } = require('../utils/requestScope');
const { recordAudit } = require('../utils/audit');
const { AUDIT_ACTIONS } = require('../config/auditActions');
const { settingValue, groupProblems, SETTING_DEFINITIONS } = require('../config/tenantSettings');
const { toNumber } = require('../utils/money');
const {
  settingsFromClient, missingVendorCreateFields, buildVendorCreatePayload, effectiveTerms, REQUIRED_TERMS,
} = require('../sap/mappings/vendor-create.map');
const { SapDriverError } = require('../sap/contract');
const {
  VENDOR_STATUS, VENDOR_STATUSES, VENDOR_AWAITING_DECISION, VENDOR_STATUS_GROUPS,
  vendorStatusFilter, INVOICE_OPEN, INVOICE_STATUS,
} = require('../config/statuses');
const { generateVendorId, identityConflict, unguessablePassword } = require('../utils/vendorIdentity');
const { withGstinIdentity } = require('../utils/gstinIdentity');
const { profileUpdateSchema } = require('../validators/vendor.validator');
const { outstandingGroups } = require('../config/registrationChecklist');

const IDENTITY_CONFLICT_MESSAGE = {
  vendorId: 'A supplier with this vendor ID already exists',
  email: 'A supplier or user account with this email already exists',
  gstin: 'A supplier with this GSTIN already exists',
};
const { assertCanCreate } = require('../utils/usage');
const { sendMail } = require('../utils/mailer');
const { frontendUrl } = require('../config/emailTemplates');
const { RESET_TOKEN_TTL_MS } = require('../db/credentials');

// Fields nobody may set through a dynamic field-by-field update — identity,
// tenant scoping, and credential internals are all written through their own
// dedicated paths, never via "whatever keys were in the request body".
const PROTECTED_VENDOR_FIELDS = new Set([
  'pk', 'clientId', 'vendorId', 'createdAt', 'updatedAt',
  'resetPasswordToken', 'resetPasswordExpires', 'passwordChangedAt',
]);

// What a supplier's profile save may write: the profile schema's own fields
// (validators/vendor.validator.js).
const WRITABLE_PROFILE_FIELDS = new Set(Object.keys(profileUpdateSchema.shape));

// The payout account. Once a supplier is Approved, a change to any of these
// is diverted to `pendingBankChange` instead of the live columns (issue #53)
// — an approved supplier who could edit these directly, unaudited, is exactly
// the account-takeover path AP fraud runs through.
const BANK_FIELDS = ['bankName', 'accountNumber', 'ifscCode', 'accountName', 'bankBranch'];

const IDENTITY_FIELDS = ['companyName', 'gstin', 'pan', 'email'];
const normaliseIdentity = (field, value) => {
  const text = String(value ?? '').trim();
  if (field === 'email') return text.toLowerCase();
  if (field === 'gstin' || field === 'pan') return text.toUpperCase();
  return text;
};

// Maps a body carrying flat and/or legacy nested fields onto flat Vendor
// columns. The flat column the body names wins; a nested value only fills a gap.
//
// formatVendorResponse re-nests bank details into `bankDetails` on every
// response, and the registration form sends the profile it read straight back
// — so a save carries the supplier's freshly typed flat `bankName` *and* the
// stale nested copy from the last read. Flattening nested-over-flat erased
// every bank detail a supplier entered (and approval then created the SAP
// vendor master with no bank account). Only an absent or empty flat value is
// taken from the nested shape now.
const preferFlat = (flat, ...nested) => {
  if (typeof flat === 'string' && flat !== '') return flat;
  const fromNested = nested.find((value) => typeof value === 'string' && value !== '');
  return fromNested ?? flat ?? '';
};

const mapIncomingBody = (body) => {
  const mapped = { ...body };

  // If address is nested (legacy tests), flatten it
  if (body.address && typeof body.address === 'object') {
    mapped.address = preferFlat(undefined, body.address.street, body.address.address);
    mapped.city = preferFlat(body.city, body.address.city);
    mapped.state = preferFlat(body.state, body.address.state);
    mapped.postalCode = preferFlat(body.postalCode, body.address.pincode, body.address.postalCode);
  }

  // If bankDetails is nested (legacy tests), flatten it
  if (body.bankDetails && typeof body.bankDetails === 'object') {
    mapped.bankName = preferFlat(body.bankName, body.bankDetails.bankName);
    mapped.accountNumber = preferFlat(body.accountNumber, body.bankDetails.accountNumber);
    mapped.ifscCode = preferFlat(body.ifscCode, body.bankDetails.ifscCode);
    mapped.accountName = preferFlat(body.accountName, body.bankDetails.accountName, body.bankDetails.accountHolderName);
    mapped.bankBranch = preferFlat(body.bankBranch, body.bankDetails.branch, body.bankDetails.bankBranch);
    // Mongoose silently dropped an unrecognized `bankDetails` key on write
    // (strict-mode schemas ignore undeclared paths); Prisma has no such
    // tolerance and rejects an unknown field outright, so the nested shape
    // has to be removed once it's been flattened into real columns.
    delete mapped.bankDetails;
  }

  return mapped;
};

// Helper to format a Vendor row to the backwards-compatible response shape
// with nested objects.
const formatVendorResponse = (vendor) => {
  if (!vendor) return null;
  const obj = { ...vendor };

  // Never expose the password hash.
  delete obj.password;

  obj.bankDetails = {
    bankName: obj.bankName || '',
    accountNumber: obj.accountNumber || '',
    ifscCode: obj.ifscCode || '',
    accountName: obj.accountName || '',
    accountHolderName: obj.accountName || '',
    branch: obj.bankBranch || '',
    accountType: 'Current'
  };

  // Exposed as-is (not nested into bankDetails) so a caller can tell a
  // pending request apart from the live account it would replace.
  obj.pendingBankChange = obj.pendingBankChange || null;

  return obj;
};

// Runs the GSTIN/PAN check for a vendor and persists the result on the row.
// This is the only place gstinVerified/panVerified get set, so every
// approval path is guaranteed to go through the same check.
const runGstinPanVerification = async (vendor, sap) => {
  const result = await verifyGstinPan(vendor.gstin, vendor.pan);

  const updated = await prisma.vendor.update({
    where: { pk: vendor.pk },
    data: {
      gstinVerified: result.gstinValid,
      panVerified: result.panValid,
      verifiedAt: new Date(),
      verificationDetails: result,
    },
  });

  await sap.vendorVerifyKyc({ vendor: updated, result });

  return updated;
};

// Tells a supplier what was decided about them, if this workspace has said it
// wants that (config/tenantSettings.js). A mail failure must not undo a
// decision that has already been taken and logged to SAP, so it is caught here.
const notifyDecision = async (req, vendor, { approved, reason }) => {
  if (!settingValue(req.client, 'notifications.supplierDecisionEmail')) return;

  try {
    await sendMail({
      to: vendor.email,
      template: 'supplierDecision',
      data: {
        companyName: vendor.companyName,
        workspaceName: req.client.companyName,
        approved,
        reason,
        sapVendorCode: vendor.sapVendorCode,
        portalUrl: frontendUrl(),
      },
    });
  } catch (error) {
    logger.error(`[vendor] decision email to ${vendor.email} failed: ${error.message}`);
  }
};

// @desc    Master-data catalogues (region, payment terms, payment method) the
//          registration form's dropdowns are populated from — VENDOR_CR
//          rejects free text for these, so the form must offer only values
//          SAP actually knows.
// @route   GET /api/vendors/sap-reference-data
// @access  Private
const getSapReferenceData = asyncHandler(async (req, res) => {
  const sap = await getSapAdapterForClient(req.clientId);
  const [regions, paymentTerms, paymentMethods] = await Promise.all([
    sap.vendorRegionCatalogue(),
    sap.vendorPaymentTermsCatalogue(),
    sap.vendorPaymentMethodCatalogue(),
  ]);
  res.json({
    regions: regions.regions,
    paymentTerms: paymentTerms.paymentTerms,
    paymentMethods: paymentMethods.paymentMethods,
  });
});

// @desc    Get current vendor profile
// @route   GET /api/vendors/profile
// @access  Private
const getProfile = asyncHandler(async (req, res, next) => {
  const vendorId = requireVendorScope(req);
  const vendor = await prisma.vendor.findFirst({ where: { vendorId } });
  if (!vendor) {
    return next(ApiError.notFound('Vendor profile not found'));
  }
  res.json(formatVendorResponse(vendor));
});

// @desc    Create a supplier from the tenant's own directory
// @route   POST /api/vendors
// @access  vendor:create
//
// The tenant-side mirror of self-registration. It shares the field list, the
// validation schema and the flat/nested mapping with POST /vendors/profile —
// the only differences are whose word the record starts on and how the supplier
// gets in: the tenant never sets a password, so the account is created with one
// nobody knows and the supplier claims it through an emailed link (ADR-0026).
const createVendor = asyncHandler(async (req, res, next) => {
  const { data: mappedBody, errors: identityErrors } = withGstinIdentity(mapIncomingBody(req.body));
  if (identityErrors) {
    return next(ApiError.badRequest('The PAN does not match the GSTIN', { errors: identityErrors }));
  }
  const { companyName, gstin, pan, email } = mappedBody;

  const conflict = await identityConflict({ email, gstin, clientId: req.client.clientId });
  if (conflict) {
    return next(ApiError.conflict(IDENTITY_CONFLICT_MESSAGE[conflict], { reason: conflict }));
  }

  await assertCanCreate(req.client, 'vendors');

  // Linking a vendor master SAP already holds, instead of creating one on
  // approval. Checked before anything is written or emailed.
  const sapLink = mappedBody.sapVendorCode
    ? await confirmSapVendor(req, mappedBody.sapVendorCode)
    : null;

  const vendorId = await generateVendorId();
  const passwordFields = await hashPassword(unguessablePassword());
  const { rawToken, fields: resetFields } = issueResetToken();

  const vendor = await prisma.vendor.create({
    data: {
      ...mappedBody,
      vendorId,
      ...passwordFields,
      mustChangePassword: true,
      ...resetFields,
      // A record the tenant vouches for, but the supplier has not yet confirmed
      // or documented: it starts where a self-registered draft starts, and the
      // same submit-then-approve path applies from there.
      status: VENDOR_STATUS.DRAFT,
    },
  });

  await sendMail({
    to: vendor.email,
    template: 'supplierWelcome',
    data: {
      companyName,
      workspaceName: req.client.companyName,
      vendorId,
      setPasswordUrl: `${frontendUrl()}/reset-password?token=${rawToken}`,
      expiresInMinutes: RESET_TOKEN_TTL_MS / 60000,
      // The tenant may have filled in most of the profile (issue #369).
      outstanding: outstandingGroups(vendor),
    },
  });

  await recordAudit({
    action: AUDIT_ACTIONS.VENDOR_CREATED,
    req,
    target: { type: 'Vendor', id: vendorId, label: companyName },
    meta: { email, gstin, pan, ...(sapLink && { sapVendorCode: sapLink.sapVendorCode, sapDocumentsFound: sapLink.documents }) },
  });

  res.status(201).json({ success: true, vendor: formatVendorResponse(vendor), ...(sapLink && { sapLink }) });
});

// Confirms a vendor code the tenant typed names a vendor SAP actually knows,
// before a supplier is linked to it.
//
// The contract has no vendor-master read (XK03), so existence is judged by
// the vendor's purchasing documents: ME48 (vendorQuotationDisplay) returns
// every RFQ and PO SAP holds for the code, and answers empty for a code with
// nothing on file. Empty is refused rather than trusted — a mistyped code
// would otherwise link a supplier to nothing, and approval would then skip
// VENDOR_CR, leaving them with no vendor master at all. The cost is that a
// vendor SAP holds but has never bought from cannot be linked this way; it
// registers normally once it has a document, or through SAP's own XK01.
const confirmSapVendor = async (req, sapVendorCode) => {
  const taken = await prisma.vendor.findFirst({ where: { sapVendorCode }, select: { vendorId: true } });
  if (taken) {
    throw ApiError.conflict(
      `SAP vendor ${sapVendorCode} is already linked to supplier ${taken.vendorId} in this workspace`,
      { reason: 'sap_vendor_code_taken' },
    );
  }

  let documents;
  try {
    const sap = await getSapAdapterForClient(req.clientId);
    ({ documents } = await sap.vendorQuotationDisplay({ vendor: { sapVendorCode }, rfqs: [], pos: [] }));
  } catch (error) {
    // The code comes from the request. The schema already holds it to letters
    // and digits, but a log line should not lean on that: line breaks out.
    req.log?.warn?.(`[vendor] could not confirm SAP vendor ${String(sapVendorCode).replace(/[\r\n]/g, '')}: ${error.message}`);
    throw new ApiError(502, `Could not reach SAP to confirm vendor ${sapVendorCode}. Nothing was created — try again once SAP is reachable.`, { reason: 'sap_unreachable' });
  }

  if (!documents?.length) {
    throw ApiError.badRequest(
      `SAP holds no purchasing documents for vendor ${sapVendorCode}, so it cannot be confirmed. Check the code — or, for a supplier new to SAP, leave it empty and SAP will create one on approval.`,
      { reason: 'sap_vendor_not_found', errors: { sapVendorCode: `No documents found in SAP for ${sapVendorCode}` } },
    );
  }

  return { sapVendorCode, documents: documents.length };
};

// @desc    Update current vendor profile
// @route   PUT /api/vendors/profile
// @access  Private
const updateProfile = asyncHandler(async (req, res, next) => {
  const vendorId = requireVendorScope(req);
  const vendor = await prisma.vendor.findFirst({ where: { vendorId } });
  if (!vendor) {
    return next(ApiError.notFound('Vendor profile not found'));
  }

  const { data: mappedBody, errors: identityErrors } = withGstinIdentity(mapIncomingBody(req.body), vendor);
  if (identityErrors) {
    return next(ApiError.badRequest('The PAN does not match the GSTIN', { errors: identityErrors }));
  }

  // Every column the profile schema declares, and nothing else. The schema is
  // strict, so an undeclared key never got this far, but the copy no longer
  // relies on that: it writes only names on this list (allow-list), with the
  // protected ones taken out (deny-list), and never assigns a property whose
  // name came from the request.
  const data = Object.fromEntries(Object.entries(mappedBody).filter(
    ([key]) => WRITABLE_PROFILE_FIELDS.has(key) && !PROTECTED_VENDOR_FIELDS.has(key),
  ));

  // The legal identity a buyer approved — and SAP's vendor master was
  // created from — is not the supplier's to rewrite afterwards. Before
  // approval it may still change, but a changed GSTIN or PAN voids the
  // verification already run on the old one, so approveVendor re-runs it.
  const changedIdentity = IDENTITY_FIELDS.filter(
    (field) => field in data && normaliseIdentity(field, data[field]) !== normaliseIdentity(field, vendor[field]),
  );
  if (changedIdentity.length && vendor.status === VENDOR_STATUS.APPROVED) {
    return next(ApiError.conflict(
      'Your company name, GSTIN, PAN and email are locked once you are approved. Ask your buyer to update them.',
      { reason: 'identity_locked', fields: changedIdentity },
    ));
  }
  if (changedIdentity.includes('gstin') || changedIdentity.includes('pan')) {
    Object.assign(data, { gstinVerified: false, panVerified: false, verifiedAt: null, verificationDetails: null });
  }

  // Once Approved, a bank-field change is never written to the live row
  // directly — it becomes a pending request the tenant must approve
  // (approveBankChange/rejectBankChange below), and every request is
  // audited with the old and new values regardless of outcome. Every other
  // field on the same PUT still applies immediately; only the bank fields
  // are held back. Before approval, a supplier's bank details are still part
  // of the one review their whole registration goes through, so this only
  // engages post-approval.
  let bankChangeRequested = false;
  if (vendor.status === VENDOR_STATUS.APPROVED) {
    const requestedBank = {};
    for (const field of BANK_FIELDS) {
      if (field in data && data[field] !== vendor[field]) {
        requestedBank[field] = data[field];
      }
      delete data[field];
    }

    if (Object.keys(requestedBank).length) {
      bankChangeRequested = true;
      data.pendingBankChange = { ...requestedBank, requestedAt: new Date().toISOString() };

      await recordAudit({
        action: AUDIT_ACTIONS.VENDOR_BANK_CHANGE_REQUESTED,
        req,
        target: { type: 'Vendor', id: vendor.vendorId, label: vendor.companyName },
        meta: {
          old: Object.fromEntries(BANK_FIELDS.map((field) => [field, vendor[field]])),
          new: Object.fromEntries(BANK_FIELDS.map((field) => [field, field in requestedBank ? requestedBank[field] : vendor[field]])),
        },
      });
    }
  }

  const updated = await prisma.vendor.update({ where: { pk: vendor.pk }, data });
  res.json({
    ...formatVendorResponse(updated),
    ...(bankChangeRequested && {
      message: 'Your other changes were saved. The bank account change needs your buyer’s approval before it takes effect.',
    }),
  });
});

// @desc    Submit registration for review
// @route   POST /api/vendors/profile/submit
// @access  Private
const submitRegistration = asyncHandler(async (req, res, next) => {
  const vendorId = requireVendorScope(req);
  const vendor = await prisma.vendor.findFirst({ where: { vendorId } });
  if (!vendor) {
    return next(ApiError.notFound('Vendor profile not found'));
  }

  // The vendor master is not created in SAP until a client admin approves —
  // see approveVendor. An approved registration is finished; resubmitting it
  // would put it back in the approval queue. Keyed on the status, not on
  // holding a vendor code: a supplier the tenant linked to an existing SAP
  // vendor (createVendor's sapVendorCode) holds a code from the start and
  // still has to submit once.
  if (vendor.status === VENDOR_STATUS.APPROVED) {
    return next(ApiError.conflict(
      'This registration has already been approved and created in SAP.',
      { reason: 'already_approved' },
    ));
  }

  // Everything VENDOR_CR needs a value for has to be here before this can be
  // submitted. Approval is where the vendor master is created, and SAP rejects
  // an incomplete payload with a bare "Vendor Creation Failed" naming no field
  // — so without this check the gap surfaces as a 502 on the admin's approve
  // click, about a form the admin cannot fix. The list is derived from the
  // VENDOR_CR field map, not restated here. A linked supplier skips it:
  // approval never sends VENDOR_CR for one, and its terms already live on the
  // vendor master SAP holds.
  const missing = vendor.sapVendorCode ? [] : missingVendorCreateFields(vendor);
  if (missing.length) {
    return next(ApiError.badRequest(
      'Your registration is missing details needed before it can be approved.',
      {
        reason: 'incomplete_profile',
        // Same field → message shape middleware/validate.js returns for a zod
        // failure, so the registration form renders this identically.
        errors: Object.fromEntries(missing.map((field) => [field, 'This is required before you can submit'])),
      },
    ));
  }

  let updated = await prisma.vendor.update({
    where: { pk: vendor.pk },
    data: {
      status: vendor.status === 'Pending' ? 'Under Review' : 'Pending Approval',
      submittedAt: new Date(),
    },
  });

  const sap = await getSapAdapterForClient(req.clientId);

  // Verify GSTIN/PAN as part of submission — approval is blocked until this
  // passes. SAP itself is not told about this vendor yet: the vendor master
  // (VENDOR_CR) is only created once a client admin approves.
  updated = await runGstinPanVerification(updated, sap);

  res.json({
    message: 'Registration submitted and awaiting admin approval.',
    vendor: formatVendorResponse(updated)
  });
});

const SETTING_LABEL = new Map(SETTING_DEFINITIONS.map((setting) => [setting.key, setting.label]));

// What approving a supplier will do in SAP, and what would stop it. One
// function behind both the preview an approver reads and the approval itself,
// so the two cannot disagree (issue #365).
//
// A supplier already holding a vendor code is linked, and nothing is sent. For
// the rest, VENDOR_CR is built exactly as the driver will build it. Its blockers
// are the ones SAP answers with a bare "Vendor Creation Failed": a workspace
// setting that is blank or cannot be a SAP code, or a profile field the
// supplier left empty. Only a real SAP is held to them — the simulator reads
// none of these values.
//
// The purchasing terms are the buyer's (issue #368): `chosen` is what the
// approver picked for this supplier, laid over the workspace's defaults (see
// effectiveTerms). A blank one is a blocker, and so is a payment term or
// method SAP's own catalogue does not hold — checked against the catalogue
// when it can be read, and not held against the approver when it cannot.
const approvalPlan = async (req, vendor, sap, chosen = {}) => {
  if (vendor.sapVendorCode) {
    return { sapVendorMaster: 'linked', sapVendorCode: vendor.sapVendorCode, terms: null, request: null, problems: [] };
  }

  const terms = effectiveTerms(req.client, vendor, chosen);
  const realSap = sap.driver !== 'mock';
  const problems = realSap ? [
    ...Object.entries(groupProblems(req.client, 'sapVendorCreate')).map(([key, problem]) => ({
      kind: 'setting', key, label: SETTING_LABEL.get(key), problem,
    })),
    ...await termProblems(sap, terms),
    ...missingVendorCreateFields(vendor).map((key) => ({ kind: 'profile', key, problem: 'is required' })),
  ] : [];

  return {
    sapVendorMaster: 'created',
    sapVendorCode: null,
    terms,
    request: buildVendorCreatePayload({ ...vendor, ...terms }, settingsFromClient(req.client)),
    problems,
  };
};

const termLabel = (field) => SETTING_LABEL.get(`purchasingTerms.${field}`);

const termProblems = async (sap, terms) => {
  const problems = REQUIRED_TERMS
    .filter((field) => String(terms[field] ?? '').trim() === '')
    .map((field) => ({ kind: 'terms', key: field, label: termLabel(field), problem: 'is required' }));

  const listed = async (read, pick) => {
    try {
      return pick(await read());
    } catch {
      return null;
    }
  };
  const [paymentTerms, paymentMethods] = await Promise.all([
    terms.paymentTerms ? listed(() => sap.vendorPaymentTermsCatalogue(), (data) => data.paymentTerms) : null,
    terms.paymentMethod ? listed(() => sap.vendorPaymentMethodCatalogue(), (data) => data.paymentMethods.map((row) => row.code)) : null,
  ]);

  if (paymentTerms && !paymentTerms.includes(terms.paymentTerms)) {
    problems.push({ kind: 'terms', key: 'paymentTerms', label: termLabel('paymentTerms'), problem: `"${terms.paymentTerms}" is not a payment term in SAP` });
  }
  // ZWELS may list several one-character methods; each must be SAP's.
  if (paymentMethods && ![...String(terms.paymentMethod)].every((code) => paymentMethods.includes(code))) {
    problems.push({ kind: 'terms', key: 'paymentMethod', label: termLabel('paymentMethod'), problem: `"${terms.paymentMethod}" is not a payment method in SAP` });
  }
  return problems;
};

// @desc    What approving this supplier will send to SAP, before it is sent
// @route   GET /api/vendors/:id/approval-preview
// @access  vendor:approve
//
// The query string carries the terms the approver has picked so far, so the
// preview shows the request their choice would send.
const getApprovalPreview = asyncHandler(async (req, res, next) => {
  const vendor = await prisma.vendor.findFirst({ where: { pk: req.params.id } });
  if (!vendor) {
    return next(ApiError.notFound('Vendor not found'));
  }

  const sap = await getSapAdapterForClient(req.clientId);
  res.json({ success: true, driver: sap.driver, ...await approvalPlan(req, vendor, sap, req.query) });
});

// @desc    Approve vendor (Admin)
// @route   PUT /api/vendors/:id/approve
// @access  Admin/Private
const approveVendor = asyncHandler(async (req, res, next) => {
  const { id } = req.params;
  let vendor = await prisma.vendor.findFirst({ where: { pk: id } });
  if (!vendor) {
    return next(ApiError.notFound('Vendor not found'));
  }

  const sap = await getSapAdapterForClient(req.clientId);

  // Refused before anything is sent, rather than left for SAP to refuse with a
  // sentence that names no field — which reached the approver as a bare 502.
  const { problems, terms } = await approvalPlan(req, vendor, sap, req.body.terms);
  const settingProblems = problems.filter((problem) => problem.kind === 'setting');
  const termIssues = problems.filter((problem) => problem.kind === 'terms');
  if (settingProblems.length) {
    return next(ApiError.conflict(
      `This workspace's SAP vendor creation settings are incomplete: ${settingProblems.map((problem) => problem.label).join(', ')}. An administrator can fix them under Settings.`,
      {
        reason: 'sap_settings_incomplete',
        errors: Object.fromEntries(settingProblems.map((problem) => [problem.key, `${problem.label} ${problem.problem}`])),
      },
    ));
  }
  if (termIssues.length) {
    return next(ApiError.conflict(
      `The purchasing terms are incomplete: ${termIssues.map((problem) => `${problem.label} ${problem.problem}`).join('; ')}.`,
      {
        reason: 'purchasing_terms_incomplete',
        errors: Object.fromEntries(termIssues.map((problem) => [`terms.${problem.key}`, `${problem.label} ${problem.problem}`])),
      },
    ));
  }
  if (problems.length) {
    return next(ApiError.conflict(
      'This registration is missing details SAP needs to create the vendor. Decline it with a note so the supplier can complete them.',
      {
        reason: 'incomplete_profile',
        errors: Object.fromEntries(problems.map((problem) => [problem.key, 'This is required before approval'])),
      },
    ));
  }

  if (!vendor.verifiedAt) {
    vendor = await runGstinPanVerification(vendor, sap);
  }

  if (!vendor.gstinVerified || !vendor.panVerified) {
    return next(ApiError.badRequest('Vendor cannot be approved: GSTIN/PAN verification failed or has not been completed'));
  }

  // The vendor master is created in SAP right here, on approval — not at
  // submission. VENDOR_CR is not idempotent, so a vendor that already holds a
  // code (e.g. a retried approval request) must not be sent to SAP again.
  let { sapVendorCode } = vendor;
  const createdInSap = !sapVendorCode;
  if (createdInSap) {
    try {
      ({ sapVendorCode } = await sap.vendorCreate({ vendor: { ...vendor, ...terms }, settings: settingsFromClient(req.client) }));
    } catch (error) {
      if (!(error instanceof SapDriverError)) throw error;
      // SAP answered and said no. Its own sentence is meant for a person; the
      // rest of the driver's message (our endpoint path, the HTTP status) is
      // not, and stays in the SAP log with the request that was sent.
      const said = error.cause?.sapMessage;
      return next(new ApiError(
        502,
        `SAP did not create the vendor master${said ? `: "${said}"` : ''}. Nothing was changed in the portal; the SAP log has the request that was sent.`,
        { reason: 'sap_vendor_create_refused' },
      ));
    }
  }

  // The row keeps the terms SAP was given, so the portal shows what the vendor
  // master holds. A linked vendor's live in SAP already and are left alone.
  const updated = await prisma.vendor.update({
    where: { pk: vendor.pk },
    data: { status: VENDOR_STATUS.APPROVED, approvedAt: new Date(), sapVendorCode, ...(createdInSap && terms) },
  });

  await notifyDecision(req, updated, { approved: true });

  await recordAudit({
    action: AUDIT_ACTIONS.VENDOR_APPROVED,
    req,
    target: { type: 'Vendor', id: updated.vendorId, label: updated.companyName },
    // Whether this approval made the vendor master or adopted one SAP already
    // held (a linked supplier) — the two are very different events in SAP.
    meta: { sapVendorCode, sapVendorMaster: createdInSap ? 'created' : 'linked', ...(createdInSap && { terms }) },
  });

  res.json({ message: 'Vendor approved successfully', vendor: formatVendorResponse(updated) });
});

// @desc    Reject vendor (Admin)
// @route   PUT /api/vendors/:id/reject
// @access  Admin/Private
const rejectVendor = asyncHandler(async (req, res, next) => {
  const { id } = req.params;
  const { reason } = req.body;
  if (!reason) {
    return next(ApiError.badRequest('Rejection reason is required'));
  }

  const vendor = await prisma.vendor.findFirst({ where: { pk: id } });
  if (!vendor) {
    return next(ApiError.notFound('Vendor not found'));
  }

  const updated = await prisma.vendor.update({
    where: { pk: vendor.pk },
    data: { status: VENDOR_STATUS.REJECTED, rejectionReason: reason },
  });

  // A rejection is the portal's decision, and it is already saved. SAP only
  // has something to hear about if it holds this vendor's master — which it
  // doesn't until approval, so a supplier rejected at onboarding is never
  // sent. When it does hold one, a failure to tell it (s4_odata has no
  // endpoint for this yet: not_implemented) is recorded in the SAP log by the
  // adapter wrapper, but must not undo the decision or skip the audit entry
  // and the supplier's email below — it used to answer 501 after the status
  // had already changed.
  if (updated.sapVendorCode) {
    const sap = await getSapAdapterForClient(req.clientId);
    try {
      await sap.vendorReject({ vendor: updated, reason });
    } catch (error) {
      logger.warn(`[vendor] rejection of ${updated.vendorId} not sent to SAP: ${error.message}`);
    }
  }

  await notifyDecision(req, updated, { approved: false, reason });

  await recordAudit({
    action: AUDIT_ACTIONS.VENDOR_REJECTED,
    req,
    target: { type: 'Vendor', id: updated.vendorId, label: updated.companyName },
    meta: { reason },
  });

  res.json({ message: 'Vendor rejected successfully', vendor: formatVendorResponse(updated) });
});

// Only the five bank columns ever move from a request onto the live row —
// the request JSON also carries requestedAt and, once approved, sapApproval.
const requestedBankOf = (pending) => Object.fromEntries(
  BANK_FIELDS.filter((field) => field in pending).map((field) => [field, pending[field]]),
);

const bankSnapshot = (row) => Object.fromEntries(BANK_FIELDS.map((field) => [field, row[field]]));

// Moves an approved request onto the live row and records it. Shared by the
// two ways an approval completes: SAP accepted it directly, or a person has
// confirmed it was entered in SAP by hand.
const applyBankChange = async (req, vendor, { action, sapSync }) => {
  const updated = await prisma.vendor.update({
    where: { pk: vendor.pk },
    data: { ...requestedBankOf(vendor.pendingBankChange), pendingBankChange: null },
  });
  await recordAudit({
    action,
    req,
    target: { type: 'Vendor', id: updated.vendorId, label: updated.companyName },
    meta: { old: bankSnapshot(vendor), new: bankSnapshot(updated), sapSync },
  });
  return updated;
};

// @desc    Approve a supplier's pending bank-account change
// @route   PUT /api/vendors/:id/bank-change/approve
// @access  Admin/Private (vendor:approve — the same gate the original
//          onboarding approval sits behind)
//
// F110 pays from SAP's vendor master, not from this row, so an approval is
// only real once SAP holds the new account. SAP is asked first; the live row
// moves only if it accepted. When the tenant's SAP has no endpoint for this
// yet (the driver throws not_implemented — see
// docs/abap-requests/vendor-bank-update.md), the approval is recorded but the
// live row keeps showing the account SAP will actually pay, until someone
// confirms the change was made in XK02 (confirmBankChangeInSap below). Any
// other SAP failure leaves everything as it was.
const approveBankChange = asyncHandler(async (req, res, next) => {
  const { id } = req.params;
  const vendor = await prisma.vendor.findFirst({ where: { pk: id } });
  if (!vendor) {
    return next(ApiError.notFound('Vendor not found'));
  }
  if (!vendor.pendingBankChange) {
    return next(ApiError.badRequest('This supplier has no bank-account change awaiting approval'));
  }
  if (vendor.pendingBankChange.sapApproval) {
    return next(ApiError.badRequest(
      'This change is already approved and waiting to be confirmed in SAP.',
      { reason: 'awaiting_sap_confirmation' },
    ));
  }

  // A supplier with no SAP vendor master has nothing in SAP to fall out of
  // step with.
  if (!vendor.sapVendorCode) {
    const updated = await applyBankChange(req, vendor, { action: AUDIT_ACTIONS.VENDOR_BANK_CHANGE_APPROVED, sapSync: 'not_in_sap' });
    return res.json({ message: 'Bank account change approved and applied', vendor: formatVendorResponse(updated) });
  }

  const sap = await getSapAdapterForClient(req.clientId);
  try {
    await sap.vendorBankUpdate({ vendor, bank: requestedBankOf(vendor.pendingBankChange) });
  } catch (error) {
    if (error.code !== 'not_implemented') throw error;

    const updated = await prisma.vendor.update({
      where: { pk: vendor.pk },
      data: {
        pendingBankChange: {
          ...vendor.pendingBankChange,
          sapApproval: { approvedAt: new Date().toISOString(), approvedBy: req.auth?.email || null },
        },
      },
    });
    await recordAudit({
      action: AUDIT_ACTIONS.VENDOR_BANK_CHANGE_APPROVED,
      req,
      target: { type: 'Vendor', id: updated.vendorId, label: updated.companyName },
      meta: { old: bankSnapshot(vendor), new: requestedBankOf(vendor.pendingBankChange), sapSync: 'manual_required' },
    });
    return res.json({
      message: `Approved. SAP can't take this change automatically yet — update vendor ${vendor.sapVendorCode}'s bank details in SAP (XK02), then confirm it here. Until then SAP keeps paying the current account.`,
      awaitingSapConfirmation: true,
      vendor: formatVendorResponse(updated),
    });
  }

  const updated = await applyBankChange(req, vendor, { action: AUDIT_ACTIONS.VENDOR_BANK_CHANGE_APPROVED, sapSync: 'synced' });
  res.json({ message: 'Bank account change approved and updated in SAP', vendor: formatVendorResponse(updated) });
});

// @desc    Confirm an approved bank-account change has been made in SAP by
//          hand, and apply it to the live row
// @route   PUT /api/vendors/:id/bank-change/confirm-sap
// @access  Admin/Private (vendor:approve)
const confirmBankChangeInSap = asyncHandler(async (req, res, next) => {
  const { id } = req.params;
  const vendor = await prisma.vendor.findFirst({ where: { pk: id } });
  if (!vendor) {
    return next(ApiError.notFound('Vendor not found'));
  }
  if (!vendor.pendingBankChange?.sapApproval) {
    return next(ApiError.badRequest(
      'There is no approved bank-account change waiting to be confirmed in SAP.',
      { reason: 'nothing_to_confirm' },
    ));
  }

  const updated = await applyBankChange(req, vendor, {
    action: AUDIT_ACTIONS.VENDOR_BANK_CHANGE_SAP_CONFIRMED,
    sapSync: 'manual_confirmed',
  });
  res.json({ message: 'Confirmed. The portal now shows the account SAP pays.', vendor: formatVendorResponse(updated) });
});

// @desc    Reject a supplier's pending bank-account change — the live row is
//          left exactly as it was. Also withdraws an approval still waiting
//          to be confirmed in SAP (e.g. the XK02 change was never made).
// @route   PUT /api/vendors/:id/bank-change/reject
// @access  Admin/Private (vendor:approve)
const rejectBankChange = asyncHandler(async (req, res, next) => {
  const { id } = req.params;
  const { reason } = req.body || {};

  const vendor = await prisma.vendor.findFirst({ where: { pk: id } });
  if (!vendor) {
    return next(ApiError.notFound('Vendor not found'));
  }
  if (!vendor.pendingBankChange) {
    return next(ApiError.badRequest('This supplier has no bank-account change awaiting approval'));
  }

  const updated = await prisma.vendor.update({ where: { pk: vendor.pk }, data: { pendingBankChange: null } });

  await recordAudit({
    action: AUDIT_ACTIONS.VENDOR_BANK_CHANGE_REJECTED,
    req,
    target: { type: 'Vendor', id: updated.vendorId, label: updated.companyName },
    meta: {
      requested: vendor.pendingBankChange,
      reason: reason || null,
    },
  });

  res.json({ message: 'Bank account change rejected', vendor: formatVendorResponse(updated) });
});

// @desc    List all vendors (Admin)
// @route   GET /api/vendors
// @access  Admin/Private
const listVendors = asyncHandler(async (req, res, next) => {
  const { status, search, page = 1, limit = 20 } = req.query;

  const where = {};
  if (status) {
    // The directory's filter offers the registry's statuses and its named
    // groups; anything else is a malformed request rather than an empty page.
    // A group ('awaiting') resolves to several statuses, so a tile counting a
    // group can link to the list that holds exactly what it counted.
    const statuses = vendorStatusFilter(status);
    if (!statuses) {
      return next(ApiError.badRequest(
        `status must be one of: ${[...VENDOR_STATUSES, ...Object.keys(VENDOR_STATUS_GROUPS)].join(', ')}`
      ));
    }
    where.status = statuses.length === 1 ? statuses[0] : { in: statuses };
  }
  if (search) {
    const term = String(search);
    where.OR = [
      { companyName: { contains: term, mode: 'insensitive' } },
      { vendorId: { contains: term, mode: 'insensitive' } },
      { email: { contains: term, mode: 'insensitive' } },
      { gstin: { contains: term, mode: 'insensitive' } },
    ];
  }

  const skip = (page - 1) * limit;
  const [vendors, total] = await Promise.all([
    prisma.vendor.findMany({ where, orderBy: { createdAt: 'desc' }, skip, take: Number(limit) }),
    prisma.vendor.count({ where }),
  ]);

  res.json({
    vendors: vendors.map(formatVendorResponse),
    // The directory's filter is offered by the registry rather than typed into
    // the screen, so a new status appears in the dropdown by existing.
    filters: {
      statuses: VENDOR_STATUSES,
      awaitingDecision: VENDOR_AWAITING_DECISION,
      // Each group is a `?status=` value in its own right, so the dropdown
      // can offer "Awaiting a decision" without naming its members.
      groups: Object.entries(VENDOR_STATUS_GROUPS).map(([value, group]) => ({ value, label: group.label })),
    },
    pagination: {
      total,
      page: Number(page),
      limit: Number(limit),
      pages: Math.ceil(total / limit)
    }
  });
});

// A Postgres uuid column throws a type error if compared against a
// non-uuid-shaped string, so `pk` can only go in a lookup's OR when `id`
// actually looks like one — mirrors the old `mongoose.isValidObjectId(id)`
// branch that picked `_id` vs `vendorId`.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// @desc    One supplier in full — their profile, their compliance state, and
//          how much trading they have actually done with this workspace
// @route   GET /api/vendors/:id
// @access  Private (vendor:read — tenant staff, never another supplier)
//
// `:id` accepts either the row's own `pk` (what the directory list carries,
// the modern equivalent of the old Mongo `_id`) or the supplier's own
// `vendorId`. The activity aggregates below now run as real SQL against
// PurchaseOrder/Invoice/Payment/RFQ/GRN/ASN's relational tables (Phase 2 of
// the migration plan) — `$queryRaw` bypasses the tenant extension entirely,
// so `clientId` is filtered explicitly in every one of these queries.
const getVendorById = asyncHandler(async (req, res, next) => {
  const { id } = req.params;

  const vendor = await prisma.vendor.findFirst({
    where: UUID_RE.test(id) ? { OR: [{ pk: id }, { vendorId: id }] } : { vendorId: id },
  });
  if (!vendor) {
    return next(ApiError.notFound('Supplier not found'));
  }

  const { vendorId } = vendor;
  const clientId = getTenantId();
  const sap = await getSapAdapterForClient(req.clientId);

  // One round trip each, in parallel — a supplier with a long history should
  // not make this page noticeably slower than one with none.
  const [
    poStatusCounts,
    invoiceStatusCounts,
    openInvoiceTotals,
    paymentTotals,
    rfqInvitations,
    grnCount,
    asnCount,
    recentOrders,
    regionCatalogue,
  ] = await Promise.all([
    prisma.$queryRaw`
      SELECT po.status AS status, COUNT(DISTINCT po.pk)::int AS count,
             COALESCE(SUM(poi."netValue"), 0)::float AS value
      FROM purchase_orders po
      LEFT JOIN purchase_order_items poi ON poi."poPk" = po.pk
      WHERE po."vendorId" = ${vendorId} AND po."clientId" = ${clientId}
      GROUP BY po.status
    `,
    prisma.$queryRaw`
      SELECT status, COUNT(*)::int AS count, COALESCE(SUM("totalAmount"), 0)::float AS value
      FROM invoices
      WHERE "vendorId" = ${vendorId} AND "clientId" = ${clientId}
      GROUP BY status
    `,
    // What this supplier is still owed (issue #283). Not derivable from the
    // by-status sums above: a Rejected invoice is not a receivable at all,
    // and an open one is owed only its unpaid balance — an invoice can be
    // settled across several F110 runs (issue #63), so what is paid against
    // it is the sum of its PaymentItems, not a column. GREATEST(…, 0) clamps
    // per invoice, so one overshooting clearing cannot pay down another
    // invoice's balance; the pre-aggregated subquery keeps the join from
    // fanning an invoice's total out once per settlement.
    prisma.$queryRaw`
      SELECT COUNT(*)::int AS count,
             COALESCE(SUM(GREATEST(i."totalAmount" - COALESCE(p.paid, 0), 0)), 0)::float AS outstanding
      FROM invoices i
      LEFT JOIN (
        SELECT "clientId", "invoiceId", SUM("grossAmount") AS paid
        FROM payment_items GROUP BY "clientId", "invoiceId"
      ) p ON p."clientId" = i."clientId" AND p."invoiceId" = i.id
      WHERE i."vendorId" = ${vendorId} AND i."clientId" = ${clientId}
        AND i.status = ANY(${INVOICE_OPEN})
    `,
    prisma.$queryRaw`
      SELECT COUNT(*)::int AS count, COALESCE(SUM("grossAmount"), 0)::float AS gross,
             COALESCE(SUM("netAmount"), 0)::float AS net, COALESCE(SUM("tdsDeducted"), 0)::float AS tds
      FROM payments
      WHERE "vendorId" = ${vendorId} AND "clientId" = ${clientId}
    `,
    prisma.rfqInvitedVendor.count({ where: { vendorExtId: vendorId } }),
    prisma.gRN.count({ where: { vendorId } }),
    prisma.aSN.count({ where: { vendorId } }),
    // Enough recent orders to show the shape of the relationship without
    // turning this into the purchase order list.
    prisma.purchaseOrder.findMany({ where: { vendorId }, include: { items: true }, orderBy: { createdAt: 'desc' }, take: 5 }),
    // vendor.region is the SAP region code (e.g. "13"), not a display name —
    // resolve it against the same catalogue the registration form's dropdown
    // uses, so this screen shows "Maharashtra" rather than the raw code.
    sap.vendorRegionCatalogue().catch(() => ({ regions: [] })),
  ]);

  const totalOf = (rows, field) => rows.reduce((sum, row) => sum + (row[field] || 0), 0);
  const byStatus = (rows) => Object.fromEntries(rows.map((row) => [row.status, { count: row.count, value: row.value || 0 }]));
  const regionLabel = (regionCatalogue.regions || []).find((r) => r.code === vendor.region)?.label || null;

  res.json({
    vendor: { ...formatVendorResponse(vendor), regionLabel },
    // Whether this supplier is a decision waiting to happen is the registry's
    // answer, the same as it is for the directory list — a screen that retyped
    // the list would silently stop offering the buttons the day a status is
    // added.
    awaitingDecision: VENDOR_AWAITING_DECISION.includes(vendor.status),
    activity: {
      purchaseOrders: {
        total: totalOf(poStatusCounts, 'count'),
        value: totalOf(poStatusCounts, 'value'),
        byStatus: byStatus(poStatusCounts),
      },
      invoices: {
        total: totalOf(invoiceStatusCounts, 'count'),
        // Face value of everything raised, rejections included — the history
        // of what was billed, which is what this list is.
        value: totalOf(invoiceStatusCounts, 'value'),
        // A rejected invoice was never a receivable, so it is not part of
        // what was legitimately billed either (issue #283).
        receivableValue: totalOf(
          invoiceStatusCounts.filter((row) => row.status !== INVOICE_STATUS.REJECTED),
          'value',
        ),
        openCount: openInvoiceTotals[0]?.count || 0,
        // Still owed: open invoices only, each net of what has been paid
        // against it.
        outstandingValue: openInvoiceTotals[0]?.outstanding || 0,
        byStatus: byStatus(invoiceStatusCounts),
      },
      payments: {
        total: paymentTotals[0]?.count || 0,
        grossPaid: paymentTotals[0]?.gross || 0,
        netPaid: paymentTotals[0]?.net || 0,
        tdsDeducted: paymentTotals[0]?.tds || 0,
      },
      rfqInvitations,
      goodsReceipts: grnCount,
      shipments: asnCount,
    },
    recentOrders: recentOrders.map((po) => ({
      id: po.id,
      sapPoNumber: po.sapPoNumber || null,
      status: po.status,
      createdDate: po.createdDate,
      currency: po.currency,
      // netValue is a Decimal-typed column, and `po` here is a raw (unformatted)
      // Prisma read — see utils/money.js for why `sum + item.netValue` would
      // otherwise silently concatenate strings instead of summing.
      value: (po.items || []).reduce((sum, item) => sum + (toNumber(item.netValue) || 0), 0),
      lines: (po.items || []).length,
    })),
  });
});

// @desc    Get vendor performance score
// @route   GET /api/vendors/performance
// @access  Private
//
// Same raw-SQL-with-explicit-clientId approach as getVendorById above, for
// the same reason: these three joins/aggregations have no single-table
// Prisma query-builder equivalent.
const getPerformance = asyncHandler(async (req, res, next) => {
  const vendorId = requireVendorScope(req);
  const vendor = await prisma.vendor.findFirst({ where: { vendorId } });
  if (!vendor) {
    return next(ApiError.notFound('Vendor profile not found'));
  }
  const clientId = getTenantId();

  // 1. Calculate Quality Acceptance from GRNs — inspected lines only (issue
  // #351). A null acceptedQuantity is a receipt nobody inspected (every one
  // read from SAP); counting its received quantity with nothing accepted
  // would score it as a rejection. No inspected line at all falls to the
  // same no-data default the other two measures use.
  const [grnStats] = await prisma.$queryRaw`
    SELECT COALESCE(SUM(gi."receivedQuantity"), 0)::float AS "totalReceived",
           COALESCE(SUM(gi."acceptedQuantity"), 0)::float AS "totalAccepted"
    FROM grn_items gi
    JOIN grns g ON g.pk = gi."grnPk"
    WHERE g."vendorId" = ${vendorId} AND g."clientId" = ${clientId}
      AND gi."acceptedQuantity" IS NOT NULL
  `;

  let qualityAcceptance = 100;
  if (grnStats && grnStats.totalReceived > 0) {
    qualityAcceptance = (grnStats.totalAccepted / grnStats.totalReceived) * 100;
  }

  // 2. Delivery OTIF (On-Time In-Full), measured per receipted shipment.
  //
  // "On time" is when the goods were actually received against when the
  // supplier promised them: the GRN's posting date versus the ASN's estimated
  // delivery date, compared by day, since a shipment received on its promised
  // date is on time whatever o'clock the receipt was posted. This used to
  // compare the ASN's ETA against the PO's *creation* date, which an ETA is
  // always later than — so every supplier scored 0% OTIF and no realistic data
  // could ever score anything else.
  //
  // "In full" is received against shipped. Quantity rejected on inspection is
  // deliberately not counted here: that is what qualityAcceptance above
  // measures, and charging it to both metrics would penalise it twice.
  //
  // A shipment still in transit has no receipt to judge, so it is outside the
  // denominator rather than counted as late.
  const [asnStats] = await prisma.$queryRaw`
    SELECT COUNT(*)::int AS "receiptedAsns",
           SUM(CASE WHEN date_trunc('day', d."postingDate") <= date_trunc('day', d."estimatedDeliveryDate")
                     AND d.received >= d.shipped
                    THEN 1 ELSE 0 END)::int AS "otifAsns"
    FROM (
      SELECT a."estimatedDeliveryDate",
             g."postingDate",
             COALESCE((SELECT SUM(ai."shippedQuantity") FROM asn_items ai WHERE ai."asnPk" = a.pk), 0) AS shipped,
             COALESCE((SELECT SUM(gi."receivedQuantity") FROM grn_items gi WHERE gi."grnPk" = g.pk), 0) AS received
      FROM asns a
      JOIN grns g ON g."clientId" = a."clientId" AND g."asnId" = a.id
      WHERE a."vendorId" = ${vendorId} AND a."clientId" = ${clientId}
    ) d
  `;

  let deliveryOTIF = 100;
  if (asnStats && asnStats.receiptedAsns > 0) {
    deliveryOTIF = (asnStats.otifAsns / asnStats.receiptedAsns) * 100;
  }

  // 3. Invoice Accuracy
  const [invoiceStats] = await prisma.$queryRaw`
    SELECT COUNT(*)::int AS "totalInvoices",
           SUM(CASE WHEN "matchWarning" IS NOT NULL THEN 1 ELSE 0 END)::int AS "warningInvoices"
    FROM invoices
    WHERE "vendorId" = ${vendorId} AND "clientId" = ${clientId}
  `;

  let invoiceAccuracy = 100;
  if (invoiceStats && invoiceStats.totalInvoices > 0) {
    invoiceAccuracy = ((invoiceStats.totalInvoices - invoiceStats.warningInvoices) / invoiceStats.totalInvoices) * 100;
  }

  // 4. Calculate Grade based on weighted score
  const weightedScore = (qualityAcceptance * 0.4) + (deliveryOTIF * 0.4) + (invoiceAccuracy * 0.2);

  let grade = 'A';
  if (weightedScore < 70) grade = 'D';
  else if (weightedScore < 85) grade = 'C';
  else if (weightedScore < 95) grade = 'B';

  res.json({
    vendorId,
    companyName: vendor.companyName,
    sapVendorCode: vendor.sapVendorCode,
    qualityAcceptance: Math.round(qualityAcceptance * 100) / 100,
    deliveryOTIF: Math.round(deliveryOTIF * 100) / 100,
    invoiceAccuracy: Math.round(invoiceAccuracy * 100) / 100,
    weightedScore: Math.round(weightedScore * 100) / 100,
    grade
  });
});

module.exports = {
  getProfile,
  createVendor,
  updateProfile,
  submitRegistration,
  getApprovalPreview,
  approveVendor,
  rejectVendor,
  approveBankChange,
  confirmBankChangeInSap,
  rejectBankChange,
  listVendors,
  getVendorById,
  getPerformance,
  getSapReferenceData
};
