'use client';

import React from 'react';
import { rfqService } from '@/features/rfq/services/rfqService';
import {
  PageHeader, Notice, Status, Table, Loading, ListFilters, useResource, formatDateOnly,
} from '@/components/console/primitives';
import { useListQuery } from '@/components/console/useListQuery';
import { rfqNumber } from '@/lib/docNumbers';

// Every RFQ this workspace's suppliers hold, across every supplier — the
// buyer's (and client_admin's) tenant-wide sourcing monitor. GET /api/rfqs
// already returns every vendor's RFQs to tenant staff with no vendorId filter
// (see backend/tests/tenant-wide-visibility.test.js); this is the first
// screen that reads that list in the workspace plane rather than the
// supplier one.
//
// Every RFQ here originates in SAP (ME41) and is discovered by
// jobs/handlers/sweepQuotations.js, never raised from the portal (issue
// #117) — this screen is read-only, same as Purchase Orders, for the same
// reason: there is no "create" action on a document this workspace does not
// originate. Cancel/reissue/award still act on the RFQ once discovered, from
// the supplier-facing RFQ workflow.

const PAGE_SIZE = 50;

// RFQ.status is a plain string column with no registry grouping behind it, so
// these are literal values — the two the overview counts ("RFQs open for
// bidding", "RFQs awarded") first, since those are the tiles that link here.
const SHOW = [
  { value: 'status:Bidding Open', label: 'Open for bidding' },
  { value: 'status:Awarded', label: 'Awarded' },
  { value: 'status:Closed', label: 'Closed' },
];

export default function WorkspaceRfqsPage() {
  const query = useListQuery({ pageSize: PAGE_SIZE, filterKeys: ['status', 'from', 'to'] });
  const { data, error, loading } = useResource(() => rfqService.getRFQs(query.params), query.key);
  const rfqs = data?.rfqs || [];

  return (
    <>
      <PageHeader title="RFQs" caption="Every request for quotation SAP holds for this workspace's suppliers" />
      <Notice tone="error">{error}</Notice>

      <ListFilters query={query} show={SHOW} dateLabel="Deadline" />

      {loading ? (
        <Loading label="Loading RFQs" />
      ) : (
        <Table
          columns={[
            // SAP's quotation number (ME41) — every RFQ here was discovered from SAP.
            { key: 'id', header: 'RFQ', render: (row) => <span className="mono">{rfqNumber(row)}</span> },
            { key: 'description', header: 'Description', mono: false },
            {
              key: 'invited',
              header: 'Invited',
          align: 'right',
              render: (row) => <span className="mono">{(row.invitedVendors || []).length}</span>,
            },
            {
              key: 'bids',
              header: 'Bids received',
          align: 'right',
              render: (row) => <span className="mono">{(row.bids || []).length}</span>,
            },
            {
              key: 'awardedVendorName',
              header: 'Awarded to',
              render: (row) => (row.awardedVendorName ? <span className="mono">{row.awardedVendorName}</span> : '—'),
            },
            { key: 'status', header: 'Status', render: (row) => <Status value={row.status} /> },
            { key: 'deadlineDate', header: 'Deadline', render: (row) => <span className="whitespace-nowrap">{formatDateOnly(row.deadlineDate)}</span> },
          ]}
          rows={rfqs.map((rfq) => ({ ...rfq, key: rfq.id }))}
          empty={query.active ? 'No RFQs match these filters.' : 'No RFQs discovered from SAP yet.'}
          pagination={{
            page: query.page,
            pageSize: PAGE_SIZE,
            total: data?.pagination?.total ?? rfqs.length,
            onPageChange: query.setPage,
            noun: 'RFQs',
          }}
        />
      )}
    </>
  );
}
