import { hasValidCheckCharacter, panOfGstin } from '@/lib/gstin';

// Field-level validation for the vendor registration form.
// Extracted from RegistrationView so it can be unit-tested; returns '' when valid.
//
// A supplier can be created two ways — they register themselves, or a tenant
// adds them from its directory — and both go through the rules below. The
// tenant's form asks for the identifying half only (the supplier still owns
// their banking details and documents), so that half is named once, here, and
// read by whoever renders it.
//
// `values` is the whole form, for the one rule that spans two fields: the PAN
// must be the one inside the GSTIN. The API checks that too, but only when the
// registration is verified on submit — here the supplier hears it while typing.

const GSTIN_PATTERN = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[A-Z\d]$/i;
export const IFSC_PATTERN = /^[A-Z]{4}0[A-Z\d]{6}$/i;

export const validateField = (field, value, values = {}) => {
  switch (field) {
    case 'companyName':
      if (!value || !value.trim()) return 'Legal Entity Name is required';
      return '';
    case 'tradeName':
      if (!value || !value.trim()) return 'Trade / Brand Name is required';
      return '';
    case 'businessType':
      if (!value) return 'Business Type is required';
      return '';
    case 'address':
      if (!value || !value.trim()) return 'Street address is required';
      return '';
    case 'city':
      if (!value || !value.trim()) return 'City is required';
      return '';
    case 'state':
      if (!value) return 'State registration is required';
      return '';
    case 'country':
      if (!value) return 'Country is required';
      return '';
    case 'region':
      if (!value) return 'State / Region is required';
      return '';
    case 'postalCode':
      if (!value || !value.trim()) return 'PIN code is required';
      if (!/^\d{6}$/.test(value)) return 'PIN code must be exactly 6 digits';
      return '';
    case 'email':
      if (!value || !value.trim()) return 'Contact Email is required';
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) return 'Enter a valid email address';
      return '';
    case 'phone':
      if (!value || !value.trim()) return 'Mobile / Phone is required';
      if (!/^\+?[\d\s-]{10,15}$/.test(value)) return 'Phone number must be between 10 and 15 digits';
      return '';
    case 'pan':
      if (!value || !value.trim()) return 'PAN Number is required';
      if (!/^[A-Z]{5}\d{4}[A-Z]$/i.test(value)) return 'PAN must follow standard format (e.g. ABCDE1234F)';
      // Only against a GSTIN that is itself valid: a mistyped GSTIN gets its
      // own message, not a second one blaming the PAN.
      if (values.gstin && !validateField('gstin', values.gstin) && panOfGstin(values.gstin) !== value.toUpperCase()) {
        return 'PAN does not match your GSTIN (characters 3 to 12 of a GSTIN are the PAN)';
      }
      return '';
    case 'gstin':
      if (!value || !value.trim()) return 'GSTIN is required';
      if (!GSTIN_PATTERN.test(value)) return 'GSTIN must follow standard format (e.g. 27AABCB1234F1Z8)';
      if (!hasValidCheckCharacter(value)) return 'This GSTIN is not valid: its last character does not match the rest. Check it for a typo.';
      return '';
    case 'gstType':
      if (!value) return 'GST Registration Type is required';
      return '';
    case 'tdsSection':
      if (!value) return 'TDS Section mapping is required';
      return '';
    // Trade & payment terms. These feed VENDOR_CR directly
    // (backend/sap/mappings/vendor-create.map.js), and SAP rejects the whole
    // payload — naming no field — if one is blank, so they are caught here
    // rather than on the buyer's approve click. Shipping terms 2 is the one
    // that actually bit: SAP wants Incoterms part 2 once part 1 is set.
    case 'paymentTerms':
      if (!value) return 'Payment Terms is required';
      return '';
    case 'paymentMethod':
      if (!value) return 'Payment Method is required';
      return '';
    case 'currency':
      if (!value) return 'Currency is required';
      return '';
    case 'incoterms1':
      if (!value || !value.trim()) return 'Shipping Terms 1 is required';
      return '';
    case 'incoterms2':
      if (!value || !value.trim()) return 'Shipping Terms 2 is required';
      return '';
    case 'accountName':
      if (!value || !value.trim()) return 'Account Holder Name is required';
      return '';
    case 'accountNumber':
      if (!value || !value.trim()) return 'Account Number is required';
      if (!/^\d{9,18}$/.test(value)) return 'Account Number must be 9 to 18 digits';
      return '';
    case 'ifscCode':
      if (!value || !value.trim()) return 'IFSC Code is required';
      if (!IFSC_PATTERN.test(value)) return 'IFSC Code must follow standard format (e.g. HDFC0000060)';
      return '';
    case 'bankName':
      if (!value || !value.trim()) return 'Bank Name is required';
      return '';
    case 'bankBranch':
      if (!value || !value.trim()) return 'Bank Branch is required';
      return '';
    case 'cancelledCheque':
      if (!value) return 'Cancelled Cheque document copy is required';
      return '';
    case 'panCardCopy':
      if (!value) return 'PAN Card document copy is required';
      return '';
    case 'gstCertificate':
      if (!value) return 'GST Certificate document copy is required';
      return '';
    default:
      return '';
  }
};

// What a tenant fills in when it adds a supplier itself. Labels sit beside the
// field names because the form has no list of its own to keep in step. No PAN
// and no state: the API reads both from the GSTIN (issue #367).
export const SUPPLIER_IDENTITY_FIELDS = [
  { name: 'companyName', label: 'Legal entity name' },
  { name: 'email', label: 'Contact email', type: 'email' },
  { name: 'phone', label: 'Mobile / phone' },
  { name: 'gstin', label: 'GSTIN' },
  { name: 'address', label: 'Street address' },
  { name: 'city', label: 'City' },
  { name: 'postalCode', label: 'PIN code' },
];

/**
 * Runs `validateField` over a set of fields and returns a { field: message }
 * map of the ones that failed — the same shape the API returns for a schema
 * failure, so a form renders both the same way.
 */
export const validateFields = (fields, values = {}) =>
  fields.reduce((errors, field) => {
    const name = typeof field === 'string' ? field : field.name;
    const message = validateField(name, values[name], values);
    return message ? { ...errors, [name]: message } : errors;
  }, {});
