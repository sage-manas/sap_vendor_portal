// What a supplier still has to provide before their registration can be
// submitted, in the four groups the registration form is built from.
//
// Used to tell a supplier the tenant added what is left for them (issue #369):
// a tenant can now fill in most of the company profile, and the welcome email
// says which parts remain. The groups and their required fields mirror the
// form's steps (src/features/profile/registrationSteps.js); a frontend test
// fails if the two disagree, so neither copy can drift.

const REGISTRATION_CHECKLIST = [
  {
    label: 'Company details',
    fields: ['gstin', 'companyName', 'tradeName', 'businessType', 'address', 'city', 'country', 'region', 'postalCode', 'email', 'phone'],
  },
  { label: 'Tax details', fields: ['gstType', 'tdsSection'] },
  { label: 'Bank account', fields: ['accountName', 'accountNumber', 'ifscCode', 'bankName', 'bankBranch', 'cancelledCheque'] },
  { label: 'Documents (PAN card and GST certificate)', fields: ['panCardCopy', 'gstCertificate'] },
];

const isMissing = (value) => value === undefined || value === null || String(value).trim() === '';

/**
 * The labels of the checklist groups a vendor row has something missing from,
 * in form order. Presence only — the form checks formats as the supplier types.
 */
const outstandingGroups = (vendor = {}) =>
  REGISTRATION_CHECKLIST
    .filter((group) => group.fields.some((field) => isMissing(vendor[field])))
    .map((group) => group.label);

module.exports = { REGISTRATION_CHECKLIST, outstandingGroups };
