'use client';

import React, { useEffect, useState } from 'react';
import { apiClient } from '@/lib/api-client';
import { useIndianStates } from '@/lib/indianStates';
import { panOfGstin } from '@/lib/gstin';
import { sapRegionForState, stateOfGstin } from '@/lib/sapRegion';
import { Notice, Field } from '@/components/console/primitives';
import Modal from '@/components/ui/Modal';
import { validateField } from '../validation';
import { BUSINESS_TYPES, GST_TYPES, TDS_SECTIONS } from '../registrationSteps';

// A supplier the tenant enters on their behalf (issue #369). The tenant often
// knows most of the company profile already — from a quotation, an invoice, a
// previous system — so it can fill all of it in, and the supplier is left with
// what only they can give: bank details and documents. Only the legal name,
// email and GSTIN are required here; anything left blank the supplier
// completes, and the welcome email says what that is.
//
// The GSTIN fills the PAN and the region exactly as on the supplier's own
// form (lib/sapRegion.js, issue #367), and the API derives them again.

const EMPTY = {
  gstin: '', companyName: '', tradeName: '', businessType: '',
  email: '', phone: '',
  address: '', city: '', postalCode: '', region: '',
  gstType: '', tdsSection: '', cin: '', msmeNumber: '',
  sapVendorCode: '',
};

const REQUIRED = ['companyName', 'email', 'gstin'];

// Checked only when filled in: a blank optional field is the supplier's to
// complete, but a malformed one would be stored as it is.
const CHECKED_WHEN_FILLED = ['phone', 'postalCode'];

const select = (options, value, onChange, disabled, format = ({ code, label }) => `${label} (${code})`) => (
  <select className="w-full" value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)}>
    <option value="">Not known — the supplier fills it in</option>
    {options.map((option) => <option key={option.code} value={option.code}>{format(option)}</option>)}
  </select>
);

export default function AddSupplier({ onClose, onCreated }) {
  const [form, setForm] = useState(EMPTY);
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState('');
  const [regions, setRegions] = useState(null);
  const indianStates = useIndianStates();

  useEffect(() => {
    let live = true;
    apiClient.get('/vendors/sap-reference-data')
      .then((res) => { if (live) setRegions(res?.regions || null); })
      .catch(() => {});
    return () => { live = false; };
  }, []);

  const set = (key) => (value) => setForm((current) => ({ ...current, [key]: value }));

  const gstinValid = Boolean(form.gstin) && !validateField('gstin', form.gstin);
  const gstinState = gstinValid ? stateOfGstin(form.gstin, indianStates.states) : null;
  const gstinRegion = gstinState ? sapRegionForState(gstinState.name, regions) : null;
  const region = gstinRegion?.code ?? form.region;

  const submit = async (event) => {
    event.preventDefault();

    // The supplier's own form's rules — the fast answer; the API applies them
    // again.
    const found = {};
    for (const field of REQUIRED) {
      const message = validateField(field, form[field], form);
      if (message) found[field] = message;
    }
    for (const field of CHECKED_WHEN_FILLED) {
      const message = form[field] ? validateField(field, form[field], form) : '';
      if (message) found[field] = message;
    }
    setErrors(found);
    if (Object.keys(found).length) return;

    // Only what was filled in: a blank is the supplier's to complete, not a
    // value to store.
    const body = Object.fromEntries(
      Object.entries({ ...form, region, ...(gstinState && { country: 'IN' }) })
        .map(([key, value]) => [key, typeof value === 'string' ? value.trim() : value])
        .filter(([, value]) => value),
    );

    setBusy(true);
    setFailed('');
    try {
      const res = await apiClient.post('/vendors', body);
      onCreated(res.vendor, res.sapLink);
    } catch (err) {
      if (err.errors) setErrors(err.errors);
      setFailed(err.message);
    } finally {
      setBusy(false);
    }
  };

  const text = (key, label, props = {}) => (
    <Field label={label} value={form[key]} disabled={busy} error={errors[key]}
      onChange={(event) => set(key)(event.target.value)} {...props} />
  );

  return (
    <Modal
      open
      onClose={onClose}
      title="Add a supplier"
      className="max-w-2xl"
      footer={
        <>
          <button type="button" className="btn btn-o h-9" onClick={onClose}>Cancel</button>
          <button type="submit" form="add-supplier" className="btn btn-v h-9" disabled={busy}>
            {busy ? 'Creating…' : 'Create and email them'}
          </button>
        </>
      }
    >
      <Notice tone="error">{failed}</Notice>
      <p className="mb-4 text-xs leading-relaxed text-fg-muted">
        Fill in what you know; only the legal name, email and GSTIN are required. The supplier receives a link to
        choose a password and completes the rest — at least their bank details and documents, which stay theirs to enter.
      </p>

      <form id="add-supplier" onSubmit={submit} className="space-y-5">
        <fieldset className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <legend className="mb-2 text-sm font-semibold text-fg">Company</legend>
          {text('gstin', 'GSTIN', {
            className: 'mono w-full uppercase',
            maxLength: 15,
            onChange: (event) => set('gstin')(event.target.value.toUpperCase()),
            hint: gstinValid
              ? `PAN ${panOfGstin(form.gstin)}${gstinState ? `, registered in ${gstinState.name}` : ''}`
              : 'The PAN and state are read from it.',
          })}
          {text('companyName', 'Legal entity name', { maxLength: 35 })}
          {text('tradeName', 'Trade / brand name', { maxLength: 35 })}
          <Field label="Business type" error={errors.businessType}>
            {select(BUSINESS_TYPES, form.businessType, set('businessType'), busy)}
          </Field>
          {text('email', 'Contact email', { type: 'email' })}
          {text('phone', 'Mobile / phone', { maxLength: 16 })}
        </fieldset>

        <fieldset className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <legend className="mb-2 text-sm font-semibold text-fg">Registered address</legend>
          <div className="sm:col-span-2">{text('address', 'Street address', { maxLength: 35 })}</div>
          {text('city', 'City', { maxLength: 35 })}
          {text('postalCode', 'PIN code', {
            maxLength: 6,
            className: 'mono w-full',
            onChange: (event) => set('postalCode')(event.target.value.replace(/\D/g, '')),
          })}
          <Field
            label="State / region"
            error={errors.region}
            hint={gstinRegion
              ? 'From the GSTIN'
              : gstinState && regions ? `SAP has no region named ${gstinState.name}. Pick the one your SAP uses.` : undefined}
          >
            {regions
              ? select(regions.map(({ code, label }) => ({ code, label })), region, set('region'), busy || Boolean(gstinRegion))
              : <input className="w-full" value={gstinState?.name || ''} disabled placeholder="From the GSTIN" />}
          </Field>
        </fieldset>

        <fieldset className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <legend className="mb-2 text-sm font-semibold text-fg">Tax</legend>
          <Field label="GST registration type" error={errors.gstType}>
            {select(GST_TYPES, form.gstType, set('gstType'), busy)}
          </Field>
          <Field label="TDS section" error={errors.tdsSection}>
            {select(TDS_SECTIONS, form.tdsSection, set('tdsSection'), busy, ({ code, label }) => `${code} - ${label}`)}
          </Field>
          {text('cin', 'CIN', {
            maxLength: 21,
            className: 'mono w-full uppercase',
            onChange: (event) => set('cin')(event.target.value.toUpperCase()),
          })}
          {text('msmeNumber', 'MSME / Udyam number', {
            maxLength: 20,
            className: 'mono w-full uppercase',
            onChange: (event) => set('msmeNumber')(event.target.value.toUpperCase()),
          })}
        </fieldset>

        {/* A supplier SAP already holds is linked to that vendor master, not
            given a second one on approval. The API confirms the code against
            SAP's own documents before anything is created. */}
        {/* No maxLength: it counts a pasted space, and silently cutting
            " 1120250081" to "112025008" names a different vendor. The value
            is trimmed on submit and the API enforces the length. */}
        {text('sapVendorCode', 'Existing SAP vendor code (optional)', {
          className: 'w-full mono',
          hint: 'Only for a supplier SAP already has. Leave empty and SAP creates the vendor when you approve them.',
        })}
      </form>
    </Modal>
  );
}
