import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';
import { REGISTRATION_STEPS, firstOutstandingStep } from './registrationSteps';
import { validateField } from './validation';

const require = createRequire(import.meta.url);
const { REGISTRATION_CHECKLIST } = require('../../../backend/config/registrationChecklist');

// The welcome email tells a supplier the tenant added what is left for them
// (issue #369). Its checklist is the backend's; the form's steps are this
// module's. They must name the same required fields, step for step.
describe('the backend checklist and the form agree', () => {
  const requiredIn = (step) => step.sections
    .flatMap((section) => section.fields)
    .filter((field) => validateField(field, '', {}));

  it.each(REGISTRATION_STEPS.map((step, index) => [step.name, index]))('%s', (_name, index) => {
    expect([...REGISTRATION_CHECKLIST[index].fields].sort()).toEqual(requiredIn(REGISTRATION_STEPS[index]).sort());
  });

  it('has one checklist group per step', () => {
    expect(REGISTRATION_CHECKLIST).toHaveLength(REGISTRATION_STEPS.length);
  });
});

const COMPANY = {
  gstin: '27AAKCN4821P1ZV', pan: 'AAKCN4821P', companyName: 'Nirmaan Precision Components', tradeName: 'Nirmaan',
  businessType: 'MFGR', address: 'Plot 42, MIDC Bhosari', city: 'Pune', country: 'IN', region: '13',
  postalCode: '411026', email: 'accounts@nirmaan.example.com', phone: '+91 9823456710',
};
const TAX = { gstType: '01', tdsSection: '194C' };
const BANK = {
  accountName: 'Nirmaan Precision Components', accountNumber: '123456789012', ifscCode: 'HDFC0000060',
  bankName: 'HDFC Bank', bankBranch: 'Pune', cancelledCheque: { documentId: 'doc-1' },
};

describe('firstOutstandingStep', () => {
  it('lands a profile the tenant filled in on the bank step', () => {
    expect(firstOutstandingStep({ ...COMPANY, ...TAX })).toBe(3);
  });

  it('lands on step 1 when the company details are incomplete', () => {
    expect(firstOutstandingStep({ ...COMPANY, tradeName: '', ...TAX })).toBe(1);
  });

  it('counts a malformed value as outstanding, not only a missing one', () => {
    expect(firstOutstandingStep({ ...COMPANY, postalCode: '4110' })).toBe(1);
  });

  it('answers null when everything is in', () => {
    expect(firstOutstandingStep({
      ...COMPANY, ...TAX, ...BANK, panCardCopy: { documentId: 'doc-2' }, gstCertificate: { documentId: 'doc-3' },
    })).toBeNull();
  });
});
