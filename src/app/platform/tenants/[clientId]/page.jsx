'use client';

import React, { use, useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, Download, Mail, PlugZap } from 'lucide-react';
import { platformApi, describeFailure } from '@/lib/platform-client';
import { usePlatformSession } from '@/lib/platform-session';
import { useIndianStates } from '@/lib/indianStates';
import { PageHeader, Notice, Field, Status, Table, Loading, useResource, formatDate } from '@/components/console/primitives';

// One tenant: its configuration, who administers it, how much of it exists,
// and the lifecycle actions. Termination is soft and says so — the export
// button beside it is the reason that matters.

const LIFECYCLE = {
  Trial: [{ action: 'suspend', label: 'Suspend', className: 'btn-r' }, { action: 'terminate', label: 'Terminate', className: 'btn-r' }],
  Active: [{ action: 'suspend', label: 'Suspend', className: 'btn-r' }, { action: 'terminate', label: 'Terminate', className: 'btn-r' }],
  Suspended: [{ action: 'reactivate', label: 'Reactivate', className: 'btn-g' }, { action: 'terminate', label: 'Terminate', className: 'btn-r' }],
  Terminated: [],
};

// An emptied limit field means "no limit", which the API stores as null.
// Number('') is 0, and 0 is a real (and refused) limit, so it cannot be sent
// for an empty field.
const limitValue = (value) => (String(value).trim() === '' ? null : Number(value));
const showLimit = (value) => (value == null ? 'Unlimited' : value);

// Modules on hold (ADR-0052). Off by default and the platform's alone to
// switch: the workspace's own settings screen does not offer them. Stored in
// Client.featureFlags; an absent flag is off.
const HELD_MODULES = [
  {
    flag: 'asn',
    label: 'Shipment notices (ASN)',
    on: 'Suppliers can send, change and cancel ASNs; admins approve them; inbound deliveries are created in SAP.',
    off: 'Existing ASNs are read-only and frozen; nothing new is sent to SAP.',
  },
  {
    flag: 'poAcknowledgement',
    label: 'PO acknowledgement',
    on: 'A supplier\'s first shipment acknowledges the order, in the portal and in SAP.',
    off: 'Orders are not acknowledged; nothing is sent to SAP for them.',
  },
];

const CONFIRM = {
  suspend: 'Suspend this workspace? Its users will not be able to sign in.',
  terminate: 'Terminate this workspace? Nobody will be able to sign in. Data is retained and can still be exported.',
  reactivate: 'Reactivate this workspace?',
};

export default function TenantDetailPage({ params }) {
  const { clientId } = use(params);
  const { can } = usePlatformSession();
  const { data, error, loading, reload } = useResource(() => platformApi.getTenant(clientId), clientId);
  // The state registry the server enforces, not a copy (src/lib/indianStates.js).
  const states = useIndianStates();

  const [message, setMessage] = useState('');
  const [failure, setFailure] = useState('');
  const [busy, setBusy] = useState(false);
  const [edit, setEdit] = useState(null);

  const act = async (fn, note) => {
    setBusy(true);
    setFailure('');
    try {
      const res = await fn();
      setMessage(note || res.message || 'Done.');
      await reload();
    } catch (err) {
      setFailure(describeFailure(err));
    } finally {
      setBusy(false);
    }
  };

  const lifecycle = (action) => {
    const reason = window.prompt(`${CONFIRM[action]}\n\nReason (recorded in the audit trail):`);
    if (reason === null) return;
    act(() => platformApi.tenantLifecycle(clientId, action, reason));
  };

  const exportTenant = () => act(async () => {
    const payload = await platformApi.exportTenant(clientId);
    const url = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }));
    const link = Object.assign(document.createElement('a'), { href: url, download: `${payload.tenant.slug}-export.json` });
    link.click();
    URL.revokeObjectURL(url);
    return { message: 'Export downloaded. The download is recorded in the audit trail.' };
  });

  const switchModule = (module, turnOn) => {
    const consequence = turnOn ? module.on : module.off;
    if (!window.confirm(`Turn ${module.label} ${turnOn ? 'on' : 'off'} for this workspace?\n\n${consequence}`)) return;
    act(
      () => platformApi.updateTenant(clientId, { featureFlags: { [module.flag]: turnOn } }),
      `${module.label} is ${turnOn ? 'on' : 'off'} for this workspace.`,
    );
  };

  const saveEdit = (event) => {
    event.preventDefault();
    act(async () => {
      await platformApi.updateTenant(clientId, {
        companyName: edit.companyName,
        plan: edit.plan,
        limits: {
          vendors: limitValue(edit.vendors),
          rfqsPerMonth: limitValue(edit.rfqsPerMonth),
          storageMb: limitValue(edit.storageMb),
        },
        // The tenant's own GST registration (finding 4.4). Sent uppercased
        // because a GSTIN is one — the server's regex is case-insensitive, so
        // this is about what gets stored and shown, not about passing
        // validation. '' is sent as-is and the server stores null, which is
        // how an operator clears a registration entered in error.
        gstin: edit.gstin.trim().toUpperCase(),
        state: edit.state,
      });
      setEdit(null);
      return { message: 'Configuration updated.' };
    });
  };

  if (loading && !data) return <Loading label="Loading workspace" />;
  if (!data) return <Notice>{error || 'Workspace not found.'}</Notice>;

  const { tenant, administrators, counts } = data;

  return (
    <div>
      <PageHeader
        breadcrumb={(
          <Link href="/platform/tenants" className="inline-flex items-center gap-1 hover:text-fg">
            <ArrowLeft className="size-4" strokeWidth={1.5} aria-hidden="true" /> All tenants
          </Link>
        )}
        title={tenant.companyName}
        caption={`${tenant.clientId} · ${tenant.slug} · created ${formatDate(tenant.createdAt)}${tenant.createdBy ? ` by ${tenant.createdBy}` : ''}`}
      >
        <Status value={tenant.status} />
        {can('sap:configure') && (
          <Link href={`/platform/tenants/${clientId}/sap`} className="btn btn-o h-8">
            <PlugZap className="size-3.5" /> SAP
          </Link>
        )}
        {can('tenant:manage') && (
          <>
            <button type="button" className="btn btn-o h-8" onClick={exportTenant} disabled={busy}>
              <Download className="size-3.5" /> Export
            </button>
            {LIFECYCLE[tenant.status].map((option) => (
              <button key={option.action} type="button" className={`btn ${option.className} h-8`} disabled={busy}
                onClick={() => lifecycle(option.action)}>
                {option.label}
              </button>
            ))}
          </>
        )}
      </PageHeader>

      <Notice tone="success" onDismiss={() => setMessage('')}>{message}</Notice>
      <Notice onDismiss={() => setFailure('')}>{failure || error}</Notice>

      <div className="grid gap-x-10 gap-y-8 lg:grid-cols-3">
        <section className="border-t border-border pt-5 lg:col-span-2">
          <div className="mb-4 flex items-center justify-between">
            <h2 className="text-base font-semibold text-fg">Configuration</h2>
            {can('tenant:manage') && !edit && (
              <button type="button" className="btn btn-o h-7 text-xs" onClick={() => setEdit({
                companyName: tenant.companyName,
                plan: tenant.plan,
                vendors: tenant.limits?.vendors ?? '',
                rfqsPerMonth: tenant.limits?.rfqsPerMonth ?? '',
                storageMb: tenant.limits?.storageMb ?? '',
                gstin: tenant.gstin ?? '',
                state: tenant.state ?? '',
              })}>Edit</button>
            )}
          </div>

          {edit ? (
            <form onSubmit={saveEdit} className="grid gap-4 md:grid-cols-2">
              <Field label="Company name" required value={edit.companyName}
                onChange={(e) => setEdit({ ...edit, companyName: e.target.value })} />
              <Field label="Plan" value={edit.plan} onChange={(e) => setEdit({ ...edit, plan: e.target.value })} />
              <Field label="Supplier limit" type="number" min="1" value={edit.vendors} placeholder="Unlimited"
                hint="Leave empty for no limit."
                onChange={(e) => setEdit({ ...edit, vendors: e.target.value })} />
              <Field label="RFQs per month" type="number" min="1" value={edit.rfqsPerMonth} placeholder="Unlimited"
                onChange={(e) => setEdit({ ...edit, rfqsPerMonth: e.target.value })} />
              <Field label="Storage (MB)" type="number" min="1" value={edit.storageMb} placeholder="Unlimited"
                onChange={(e) => setEdit({ ...edit, storageMb: e.target.value })} />

              {/* The tenant's own GST registration (finding 4.4). Both columns
                  existed and nothing could set them, so gst.service.js never
                  had a place of supply to derive and every invoice's tax was
                  split as "state unknown". */}
              <Field
                label="GSTIN"
                value={edit.gstin}
                maxLength={15}
                placeholder="27AABCU9603R1ZN"
                aria-label="GSTIN"
                className="w-full mono"
                hint="The buying organisation's own GST registration. Its first two digits must match the state."
                onChange={(e) => setEdit({ ...edit, gstin: e.target.value })}
              />

              {/* A select, not a text box, and deliberately so: isIntraState
                  compares this against the supplier's own state as a string,
                  and the supplier picked theirs from this same list. A typed
                  'MH' matches no supplier state and the resulting mis-split is
                  silent, so the server refuses anything off-registry — this
                  makes that constraint visible instead of a 400. */}
              <Field
                label="State (place of supply)"
                error={states.failed ? 'Could not load the state list, so this field cannot be edited right now.' : ''}
                hint="Determines whether an invoice is split CGST+SGST or IGST."
              >
                <select
                  className="w-full"
                  aria-label="State (place of supply)"
                  value={edit.state}
                  disabled={states.loading || states.failed}
                  onChange={(e) => setEdit({ ...edit, state: e.target.value })}
                >
                  {/* Clearing the field is a real action — an operator who
                      entered the wrong registration needs to take it back
                      out, and the server stores '' as null. */}
                  <option value="">Not set</option>
                  {states.states.map((option) => (
                    <option key={option.code} value={option.name}>{option.name}</option>
                  ))}
                </select>
              </Field>

              <div className="flex items-end gap-2">
                <button type="submit" className="btn btn-v h-9" disabled={busy}>Save</button>
                <button type="button" className="btn btn-o h-9" onClick={() => setEdit(null)} disabled={busy}>Cancel</button>
              </div>
            </form>
          ) : (
            <dl className="grid grid-cols-2 gap-x-6 gap-y-3 text-sm md:grid-cols-3">
              {[
                ['Workspace address', tenant.slug],
                ['Plan', tenant.plan],
                ['Supplier limit', showLimit(tenant.limits?.vendors)],
                ['RFQs per month', showLimit(tenant.limits?.rfqsPerMonth)],
                ['Storage (MB)', showLimit(tenant.limits?.storageMb)],
                // Finding 4.4 — both render '—' when unset, which is the
                // honest reading: no registration on file, so no place of
                // supply can be derived for this tenant's invoices.
                ['GSTIN', tenant.gstin],
                ['State (place of supply)', tenant.state],
                ['Activated', formatDate(tenant.activatedAt)],
                ['Suspended', formatDate(tenant.suspendedAt)],
                ['Terminated', formatDate(tenant.terminatedAt)],
              ].map(([label, value]) => (
                <div key={label}>
                  <dt className="label mb-0.5">{label}</dt>
                  <dd className="mono text-fg">{value ?? '—'}</dd>
                </div>
              ))}
            </dl>
          )}
        </section>

        <section className="border-t border-border pt-5">
          <h2 className="mb-4 text-base font-semibold text-fg">Contents</h2>
          <dl className="space-y-1.5 text-sm">
            {Object.entries(counts).map(([name, count]) => (
              <div key={name} className="flex items-center justify-between border-b border-border pb-1.5 last:border-0">
                <dt className="text-fg-muted">{name}</dt>
                <dd className="mono">{count}</dd>
              </div>
            ))}
          </dl>
        </section>
      </div>

      <section className="mt-6 border-t border-border pt-5" aria-labelledby="held-modules">
        <h2 id="held-modules" className="mb-1 text-base font-semibold text-fg">Modules on hold</h2>
        <p className="mb-3 text-sm text-fg-muted">Off by default. Only the platform switches these; the workspace cannot.</p>
        <ul className="divide-y divide-border text-sm">
          {HELD_MODULES.map((module) => {
            const on = tenant.featureFlags?.[module.flag] === true;
            return (
              <li key={module.flag} className="flex flex-wrap items-center justify-between gap-3 py-2.5">
                <div className="min-w-0">
                  <span className="font-medium text-fg">{module.label}</span>
                  <span className={`ml-2 mono text-xs ${on ? 'text-success' : 'text-fg-subtle'}`}>{on ? 'On' : 'Off'}</span>
                  <p className="text-fg-muted">{on ? module.on : module.off}</p>
                </div>
                {can('tenant:manage') && (
                  <button type="button" className={`btn ${on ? 'btn-r' : 'btn-g'} h-7 text-xs`} disabled={busy}
                    onClick={() => switchModule(module, !on)}>
                    {on ? 'Turn off' : 'Turn on'}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      </section>

      <section className="mt-6 border-t border-border pt-5">
        <h2 className="mb-3 text-base font-semibold text-fg">Administrators</h2>
        <Table
          columns={[
            { key: 'email', header: 'Email' },
            { key: 'name', header: 'Name', render: (row) => <span className="text-fg">{row.name}</span> },
            { key: 'status', header: 'Status', render: (row) => <Status value={row.status} /> },
            {
              key: 'mustChangePassword',
              header: 'Credentials',
              render: (row) => (
                <span className="mono text-xs text-fg-subtle">
                  {row.mustChangePassword ? 'temporary — not yet changed' : 'set by the user'}
                </span>
              ),
            },
            { key: 'lastLoginAt', header: 'Last sign-in', render: (row) => <span className="mono text-fg-muted">{formatDate(row.lastLoginAt)}</span> },
            ...(can('tenant:manage') ? [{
              key: 'actions',
              header: '',
              render: (row) => (
                <button
                  type="button" className="btn btn-o h-7 text-xs" disabled={busy}
                  onClick={() => act(() => platformApi.reissueCredentials(clientId, row.id))}
                >
                  <Mail className="size-3" /> Re-issue
                </button>
              ),
            }] : []),
          ]}
          rows={administrators.map((admin) => ({ ...admin, key: admin.id }))}
          empty="This workspace has no administrator — re-provisioning is needed."
        />
      </section>
    </div>
  );
}
