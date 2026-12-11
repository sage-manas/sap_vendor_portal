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

// VENDOR_CR's request is three groups of flat fields; one row per field, so a
// blank value is a visible row and not a missing one.
const requestRows = (request) => Object.entries(request || {}).flatMap(([group, value]) => (
  value && typeof value === 'object'
    ? Object.entries(value).map(([field, fieldValue]) => [`${group}.${field}`, fieldValue])
    : [[group, value]]
));

export default function ApproveSupplier({ supplier, onClose, onDone }) {
  const [preview, setPreview] = useState(null);
  const [failed, setFailed] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    apiClient.get(`/vendors/${supplier.pk}/approval-preview`)
      .then((res) => { if (live) setPreview(res); })
      .catch((err) => { if (live) setFailed(err.message); });
    return () => { live = false; };
  }, [supplier.pk]);

  const problems = preview?.problems || [];
  const settingProblems = problems.filter((problem) => problem.kind === 'setting');
  const profileProblems = problems.filter((problem) => problem.kind === 'profile');
  const blocked = !preview || problems.length > 0;

  const submit = async () => {
    setBusy(true);
    setFailed('');
    try {
      const res = await apiClient.put(`/vendors/${supplier.pk}/approve`, {});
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

      {preview?.sapVendorMaster === 'created' && (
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
