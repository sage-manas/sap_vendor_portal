'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { apiClient } from '@/lib/api-client';
import { Notice, Loading } from '@/components/console/primitives';
import Modal from '@/components/ui/Modal';

// Approving a supplier, from wherever the decision is taken — the directory
// list or one supplier's own page. Shared for the same reason DeclineSupplier
// is: approval is where SAP's vendor master gets created, and what the approver
// is shown first should not depend on which button they pressed.
//
// The dialog reads the API's own preview of the approval (issue #365): whether
// it creates a vendor master or links one, the exact VENDOR_CR request, and
// anything that would make SAP refuse it. SAP's refusal names no field, so
// this is the only place an approver can see what is wrong before it fails.
//
// It is also where the purchasing terms are decided (issue #368). They are the
// buyer's, not the supplier's: pre-filled from the workspace's defaults, and
// changed here for this one supplier. Every change is previewed again, so the
// request shown is the request the choice would send.

// VENDOR_CR's request is three groups of flat fields; one row per field, so a
// blank value is a visible row and not a missing one.
const requestRows = (request) => Object.entries(request || {}).flatMap(([group, value]) => (
  value && typeof value === 'object'
    ? Object.entries(value).map(([field, fieldValue]) => [`${group}.${field}`, fieldValue])
    : [[group, value]]
));

const PREVIEW_DELAY_MS = 300;

const previewUrl = (pk, terms) => {
  const query = new URLSearchParams(
    Object.entries(terms).map(([key, value]) => [key, String(value)]),
  ).toString();
  return `/vendors/${pk}/approval-preview${query ? `?${query}` : ''}`;
};

// A SAP code picked from SAP's own list when the list could be read, typed
// otherwise — the API checks it against the catalogue either way.
function CodeField({ id, label, value, options, onChange, error, maxLength }) {
  return (
    <div>
      <label className="label" htmlFor={id}>{label}</label>
      {options ? (
        <select id={id} className="w-full" value={value} onChange={(event) => onChange(event.target.value)}
          aria-invalid={Boolean(error)}>
          <option value="">Choose…</option>
          {/* Keep a current value SAP's list lacks visible, so the problem
              below has something to point at. */}
          {value && !options.some((option) => option.code === value) && <option value={value}>{value}</option>}
          {options.map((option) => (
            <option key={option.code} value={option.code}>
              {option.label && option.label !== option.code ? `${option.label} (${option.code})` : option.code}
            </option>
          ))}
        </select>
      ) : (
        <input id={id} className="mono w-full uppercase" maxLength={maxLength} value={value}
          aria-invalid={Boolean(error)} onChange={(event) => onChange(event.target.value.toUpperCase())} />
      )}
      {error && <p className="mt-1 text-xs text-danger">{error}</p>}
    </div>
  );
}

function PurchasingTerms({ terms, problems, reference, onChange }) {
  const problemFor = (key) => {
    const found = problems.find((problem) => problem.kind === 'terms' && problem.key === key);
    return found ? `${found.label} ${found.problem}` : '';
  };
  const text = (key, label, maxLength, upper = true) => (
    <div>
      <label className="label" htmlFor={`terms-${key}`}>{label}</label>
      <input id={`terms-${key}`} className={`w-full ${upper ? 'mono uppercase' : ''}`} maxLength={maxLength}
        value={terms[key] ?? ''} aria-invalid={Boolean(problemFor(key))}
        onChange={(event) => onChange(key, upper ? event.target.value.toUpperCase() : event.target.value)} />
      {problemFor(key) && <p className="mt-1 text-xs text-danger">{problemFor(key)}</p>}
    </div>
  );

  return (
    <section className="mb-4">
      <h3 className="text-sm font-semibold text-fg">Purchasing terms</h3>
      <p className="mb-3 mt-0.5 text-xs text-fg-muted">
        This workspace&apos;s defaults, for you to change for this supplier. <Link href="/workspace/settings" className="underline">Change the defaults</Link>
      </p>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <CodeField id="terms-paymentTerms" label="Payment terms" maxLength={4}
          value={terms.paymentTerms ?? ''} error={problemFor('paymentTerms')}
          options={reference?.paymentTerms?.map((code) => ({ code }))}
          onChange={(value) => onChange('paymentTerms', value)} />
        <CodeField id="terms-paymentMethod" label="Payment method" maxLength={10}
          value={terms.paymentMethod ?? ''} error={problemFor('paymentMethod')}
          options={reference?.paymentMethods}
          onChange={(value) => onChange('paymentMethod', value)} />
        {text('currency', 'Order currency', 5)}
        {text('incoterms1', 'Incoterms', 3)}
        <div className="sm:col-span-2">{text('incoterms2', 'Incoterms location', 35, false)}</div>
        <label className="flex items-center gap-2 text-sm text-fg">
          <input type="checkbox" checked={Boolean(terms.doubleInvoiceCheck)}
            onChange={(event) => onChange('doubleInvoiceCheck', event.target.checked)} />
          Check for duplicate invoices
        </label>
        <label className="flex items-center gap-2 text-sm text-fg">
          <input type="checkbox" checked={Boolean(terms.grBasedInvoiceVerification)}
            onChange={(event) => onChange('grBasedInvoiceVerification', event.target.checked)} />
          Goods-receipt-based invoice verification
        </label>
      </div>
    </section>
  );
}

export default function ApproveSupplier({ supplier, onClose, onDone }) {
  const [preview, setPreview] = useState(null);
  // Only what the approver has changed; everything else is the preview's.
  const [edits, setEdits] = useState({});
  const [reference, setReference] = useState(null);
  const [failed, setFailed] = useState('');
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(true);

  // Re-previewed on every change, a moment after the last keystroke, so the
  // problems and the request below answer for the terms on screen.
  useEffect(() => {
    let live = true;
    const timer = setTimeout(() => {
      setChecking(true);
      apiClient.get(previewUrl(supplier.pk, edits))
        .then((res) => { if (live) { setPreview(res); setFailed(''); } })
        .catch((err) => { if (live) setFailed(err.message); })
        .finally(() => { if (live) setChecking(false); });
    }, Object.keys(edits).length ? PREVIEW_DELAY_MS : 0);
    return () => { live = false; clearTimeout(timer); };
  }, [supplier.pk, edits]);

  // SAP's own payment lists. Without them the two codes are typed, and the
  // API still checks them against SAP.
  useEffect(() => {
    let live = true;
    apiClient.get('/vendors/sap-reference-data')
      .then((res) => { if (live) setReference(res); })
      .catch(() => {});
    return () => { live = false; };
  }, []);

  const creates = preview?.sapVendorMaster === 'created';
  const terms = { ...(preview?.terms || {}), ...edits };
  const problems = preview?.problems || [];
  const settingProblems = problems.filter((problem) => problem.kind === 'setting');
  const profileProblems = problems.filter((problem) => problem.kind === 'profile');
  const blocked = !preview || checking || problems.length > 0;

  const submit = async () => {
    setBusy(true);
    setFailed('');
    try {
      // The terms on screen, in full: what the approver saw is what is sent.
      const res = await apiClient.put(`/vendors/${supplier.pk}/approve`, creates ? { terms } : {});
      const code = res?.vendor?.sapVendorCode;
      onDone(`${supplier.companyName} was approved${code ? ` as SAP vendor ${code}` : ''}.`);
    } catch (err) {
      setFailed(err.message);
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={`Approve ${supplier.companyName}`}
      className="max-w-2xl"
      footer={
        <>
          <button type="button" className="btn btn-o h-9" onClick={onClose}>Cancel</button>
          <button type="button" className="btn btn-v h-9" onClick={submit} disabled={busy || blocked}>
            {busy ? 'Working…' : 'Approve'}
          </button>
        </>
      }
    >
      <Notice tone="error">{failed}</Notice>

      {!preview && !failed && <Loading label="Checking what approval will send to SAP" />}

      {preview?.sapVendorMaster === 'linked' && (
        <Notice tone="info">
          Linked to SAP vendor <span className="mono">{preview.sapVendorCode}</span>. Approval sends nothing to SAP.
        </Notice>
      )}

      {creates && (
        preview.driver === 'mock' ? (
          <Notice tone="info">This workspace runs the SAP simulator, so no real vendor master is created.</Notice>
        ) : (
          <Notice tone="warn">Approving creates this supplier&apos;s vendor master in SAP. It cannot be undone from the portal.</Notice>
        )
      )}

      {settingProblems.length > 0 && (
        <Notice tone="error">
          <p>SAP will refuse this until the workspace&apos;s SAP vendor creation settings are complete:</p>
          <ul className="mt-1.5 list-disc pl-5">
            {settingProblems.map((problem) => (
              <li key={problem.key}>{problem.label} {problem.problem}</li>
            ))}
          </ul>
          <p className="mt-1.5">
            <Link href="/workspace/settings" className="underline">Open Settings</Link> to fill them in. Values come from your SAP team.
          </p>
        </Notice>
      )}

      {profileProblems.length > 0 && (
        <Notice tone="error">
          <p>The registration is missing details SAP needs:</p>
          <ul className="mt-1.5 list-disc pl-5">
            {profileProblems.map((problem) => <li key={problem.key} className="mono">{problem.key}</li>)}
          </ul>
          <p className="mt-1.5">Decline it with a note so the supplier can complete them.</p>
        </Notice>
      )}

      {creates && (
        <PurchasingTerms
          terms={terms}
          problems={problems}
          reference={reference}
          onChange={(key, value) => setEdits((current) => ({ ...current, [key]: value }))}
        />
      )}

      {preview?.request && (
        <details className="mt-1" open={problems.length > 0}>
          <summary className="cursor-pointer text-fg-muted">The request SAP will be sent</summary>
          <div className="mt-2 overflow-x-auto rounded-md border border-border">
            <table className="w-full border-collapse text-sm">
              <caption className="sr-only">VENDOR_CR request</caption>
              <thead>
                <tr>
                  <th scope="col">Field</th>
                  <th scope="col">Value</th>
                </tr>
              </thead>
              <tbody>
                {requestRows(preview.request).map(([field, value]) => (
                  <tr key={field}>
                    <th scope="row" className="mono font-normal text-fg-muted">{field}</th>
                    <td className="mono">
                      {/* Muted, not red: a blank SAP flag (check_double_invoice)
                          is a legitimate "no". What is actually wrong is listed above. */}
                      {value === '' ? <span className="text-fg-subtle">(blank)</span> : String(value)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </Modal>
  );
}
