import { validateField } from './validation';

// What a supplier registration consists of: the four steps of the form, the
// fields each one requires, and the fixed lists some of those fields choose
// from. Shared by the supplier's own form (RegistrationView), the tenant's Add
// supplier form, and — through a test that compares the two —
// backend/config/registrationChecklist.js, which tells a supplier the tenant
// added what is left for them to do (issue #369).

export const BUSINESS_TYPES = [
  { code: 'MFGR', label: 'Manufacturer' },
  { code: 'TRDR', label: 'Trader / Distributor' },
  { code: 'SRVC', label: 'Service Provider' },
  { code: 'MSME', label: 'Micro Enterprise' },
];

export const GST_TYPES = [
  { code: '01', label: 'Regular Taxpayer' },
  { code: '02', label: 'Composition Scheme' },
  { code: '03', label: 'SEZ Developer' },
  { code: '04', label: 'Exempt / Unregistered' },
];

export const TDS_SECTIONS = [
  { code: '194C', label: 'Contractor Payments' },
  { code: '194J', label: 'Professional Service Fees' },
  { code: '194I', label: 'Renting Clearances' },
  { code: '194Q', label: 'Goods Purchase Credits' },
  { code: 'EXMP', label: 'TDS Exempt status' },
];

export const REGISTRATION_STEPS = [
  {
    name: 'Company Information',
    sections: [
      // GSTIN first: it fills the PAN and the state below (issue #367).
      { title: 'COMPANY IDENTITY', fields: ['gstin', 'companyName', 'tradeName', 'businessType', 'incorporationDate'] },
      // No payment or shipping terms: those are the buyer's, set when the
      // registration is approved (issue #368).
      { title: 'REGISTERED ADDRESS', fields: ['address', 'city', 'country', 'region', 'postalCode', 'email', 'phone'] },
    ],
  },
  {
    name: 'Tax & Regulatory',
    sections: [
      { title: 'INDIAN TAX IDS', fields: ['gstType', 'cin', 'msmeNumber', 'tdsSection'] },
    ],
  },
  {
    name: 'Bank Details',
    sections: [
      { title: 'BANK ACCOUNT', fields: ['accountName', 'accountNumber', 'ifscCode', 'bankName', 'bankBranch', 'cancelledCheque'] },
    ],
  },
  {
    name: 'Document Uploads',
    sections: [
      { title: 'MANDATORY', fields: ['panCardCopy', 'gstCertificate'] },
      { title: 'OPTIONAL', fields: ['msmeCertificate'] },
    ],
  },
];

const stepFields = (step) => step.sections.flatMap((section) => section.fields);

/**
 * The fields of a step that `validateField` would refuse for these values —
 * required and empty, or malformed. Optional fields left blank are not listed.
 */
export const outstandingFields = (step, values) =>
  stepFields(step).filter((field) => validateField(field, values[field], values));

/**
 * The 1-based number of the first step with something outstanding, or null
 * when every step is complete. Where a supplier resuming a registration — or
 * opening one a tenant started for them — should land.
 */
export const firstOutstandingStep = (values) => {
  const index = REGISTRATION_STEPS.findIndex((step) => outstandingFields(step, values).length > 0);
  return index === -1 ? null : index + 1;
};
