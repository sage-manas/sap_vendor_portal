'use client';

import React, { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import {
  Clock, Search, Download, FileText, Check, ArrowLeft, Loader2, CalendarClock, AlertCircle,
  ShoppingCart, Calendar, User, Building, Layers, Coins, ShieldCheck, Truck, XCircle, Factory,
  CircleQuestionMark, ClipboardCheck, MapPin, PackageCheck
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import ErrorBoundary from '@/components/ErrorBoundary';
import StatusBadge from '@/components/ui/StatusBadge';
import CancelShipmentDialog from '@/features/asn/components/CancelShipmentDialog';
import { ASN_STATUS_TONE } from '@/features/asn/components/AsnDashboard';
import { orderSapDelivery } from '@/features/asn/sapDelivery';
import TableSkeleton from '@/components/ui/TableSkeleton';
import DataTable from '@/components/ui/DataTable';
import { PageHeader } from '@/components/ui/Page';
import { Section } from '@/components/ui/Card';
import EmptyState from '@/components/ui/EmptyState';
import { StatCard } from '@/components/ui/dashboard';
import { DropdownMenu, Pagination, SegmentedControl, Tabs } from '@/components/ui/controls';
import { describeSyncState } from '@/lib/syncState';
import { poKind, lineKind, lineHasInvoicePlan, hasInvoicePlan as poHasInvoicePlan, hasPendingInvoicePlanChange, invoicePlanNumbers, invoicePlanLabel, poTypeLabel, poPlants } from '@/features/purchase-order/poKind';
import { useWhoami } from '@/lib/whoami';
import { useWorkspaceFeatures } from '@/lib/workspaceFeatures';
import { rfqService } from '@/features/rfq/services/rfqService';
import InvoicePlanPanel from './InvoicePlanPanel';
import OrderPanel from './OrderPanel';
import OrderProgress from './OrderProgress';
import {
  canShip, isToAcknowledge, orderStage, orderSteps, shipLabel as shipLabelFor, stageText as stageTextFor,
} from '@/features/purchase-order/orderStage';
import { useSapOrderDetail } from '@/features/purchase-order/hooks/useSapOrderDetail';

import { DATE_WINDOWS, inDateWindow } from '@/lib/dateWindow';
import { downloadCsv } from '@/lib/csv';
import { displayDate } from '@/lib/displayDate';
import { poNumber, poNumberOf, grnNumber } from '@/lib/docNumbers';

// The list screens' table look, for the tables on an order's page.
const DETAIL_TABLE = '[&_th]:font-semibold [&_th]:text-[14px]! [&_th]:px-2.5 [&_td]:px-2.5 [&_:is(th,td):first-child]:pl-5 [&_:is(th,td):last-child]:pr-5';

// A read-only value under its label, inside a <dl className="card">. Mono only
// for identifiers and amounts; status belongs to StatusBadge.
function DetailField({ label, value, isMonospace = true }) {
  return (
    // A div grouping one dt/dd pair is valid inside a <dl>.
    <div className="min-w-0">
      <dt className="text-xs text-fg-muted">{label}</dt>
      <dd className={`mt-0.5 break-words text-sm font-medium text-fg ${isMonospace ? 'mono' : ''}`}>{value || '—'}</dd>
    </div>
  );
}

// A round icon, a line of text and at most one action: what a tab says when
// the next step is elsewhere, or there is nothing to show yet.
function NoticeCard({ icon: Icon, title, text, action }) {
  return (
    <div className="card flex flex-col items-start gap-4 p-5 sm:flex-row sm:items-center">
      <span aria-hidden="true" className="grid size-10 shrink-0 place-items-center rounded-full bg-accent-tint text-accent-text">
        <Icon className="size-[18px]" strokeWidth={1.75} />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium text-fg">{title}</p>
        <p className="text-sm text-fg-muted">{text}</p>
      </div>
      {action}
    </div>
  );
}

// One party to the order as SAP names it: buyer, ship-to or supplier.
function SapParty({ title, icon: Icon, party }) {
  const place = [party?.city, party?.state, party?.postalCode].filter(Boolean).join(', ');
  return (
    <div className="card flex min-w-0 flex-col p-5">
      <div className="mb-3 flex items-center gap-2.5">
        <span aria-hidden="true" className="grid size-8 shrink-0 place-items-center rounded-full bg-accent-tint text-accent-text">
          <Icon className="size-4" strokeWidth={1.75} />
        </span>
        <h3 className="flex-1 text-sm font-medium text-fg-muted">{title}</h3>
        {party?.code && <span className="mono text-xs text-fg-subtle">{party.code}</span>}
      </div>
      <address className="flex flex-1 flex-col text-sm not-italic text-fg-muted">
        <p className="font-semibold text-fg">{party?.name || '—'}</p>
        {party?.street && <p>{party.street}</p>}
        {party?.street2 && <p>{party.street2}</p>}
        {place && <p>{place}</p>}
        <p className="mt-auto pt-3">GSTIN <span className="mono font-medium text-fg">{party?.gstin || '—'}</span></p>
      </address>
    </div>
  );
}

// A goods-receipt line with an inspection result. SAP's receipt read carries
// none, so a receipt recorded from SAP has accepted/rejected null — "not
// inspected", which used to render as "QC Passed" (issue #351).
const isInspected = (item) => item?.acceptedQuantity != null;

// The badge for a set of inspected lines; with none, says so in plain text
// rather than claiming a result.
const inspectionBadge = (inspectedLines) => {
  if (!inspectedLines.length) return <span className="text-fg-subtle">Not inspected</span>;
  return inspectedLines.some((item) => (item.rejectedQuantity || 0) > 0)
    ? <StatusBadge label="QC Discrepancy" variant="suspended" />
    : <StatusBadge label="QC Passed" variant="active" />;
};

// Saved views over the list — groups of the same statuses the status filter
// already knows; their counts are what the old KPI cards showed.
const SAVED_VIEWS = [
  { value: 'all', label: 'All', match: () => true },
  { value: 'ack', label: 'To acknowledge', match: isToAcknowledge },
  { value: 'delivery', label: 'In delivery', match: (po) => po.status === 'Dispatched' },
  { value: 'done', label: 'Completed', match: (po) => ['Delivered', 'Invoiced', 'Paid'].includes(po.status) },
];

export default function PurchaseOrdersView({
  state,
  selectedPoId,
  setSelectedPoId,
  cancelASN,
  retrySapStatus
}) {
  const router = useRouter();
  const [isLoading, setIsLoading] = useState(true);
  useEffect(() => {
    const timer = setTimeout(() => {
      setIsLoading(false);
    }, 800);
    return () => clearTimeout(timer);
  }, []);

  // -----------------------------------------------------------------
  // DATA PIPELINE SANITISATION
  // -----------------------------------------------------------------
  // Filter out any null elements or corrupt POs/GRNs/ASNs from localStorage
  const cleanPOs = (Array.isArray(state?.pos) ? state.pos : [])
    .filter(Boolean)
    .map(po => ({
      // No buyer, plant, terms or address defaults (issue #315): a missing
      // party detail renders as "—", never as an invented name or place that
      // makes an incomplete order look complete.
      currency: 'INR',
      status: 'Open',
      ...po,
      items: (po.items || []).filter(Boolean).map(item => ({
        quantity: 0,
        grnQuantity: 0,
        unitPrice: 0,
        netValue: 0,
        ...item
      }))
    }));

  const cleanGrns = (Array.isArray(state?.grns) ? state.grns : [])
    .filter(Boolean)
    // No invented defaults (issue #351): a missing posting date is not today,
    // nobody named "Stores Manager (QC Group)" checked anything, and a missing
    // accepted/rejected quantity is "not inspected", not 0.
    .map(grn => ({
      ...grn,
      items: (grn.items || []).filter(Boolean).map(item => ({
        receivedQuantity: 0,
        ...item
      }))
    }));

  const cleanAsns = (Array.isArray(state?.asns) ? state.asns : []).filter(Boolean);

  // SAP's own PO/GRN ledger for this vendor (zpo_grn_vendor/Detail) — used
  // only to cross-check that a PO we're tracking is one SAP actually has, not
  // to drive anything. sapPoStatus says whether the question was answered at
  // all — 'loading' | 'ready' | 'error' — because an unanswered check and an
  // empty answer are different things to tell a supplier.
  const sapPoOrders = state?.sapPoOrders;
  const sapPoStatus = state?.sapPoStatus ?? 'loading';
  // Filtered: an order the portal awarded carries no SAP number until SAP's
  // ledger supplies one, and `new Set([null]).has(null)` is true — which badged
  // every unmatched order as "Confirmed by SAP".
  const sapPoNumbers = new Set((sapPoOrders || []).map(o => o.poNumber).filter(Boolean));
  const isConfirmedInSap = (po) => Boolean(po.sapPoNumber) && sapPoNumbers.has(po.sapPoNumber);

  // One list, not two. An order SAP raised directly (ME21N) becomes a real
  // PurchaseOrder row when jobs/handlers/sweepPurchaseOrders.js next runs;
  // between SAP creating it and that sweep, it exists only in SAP's own
  // ledger. That window is what the separate "All SAP Orders" tab used to
  // expose, at the cost of making a supplier look in two places to answer
  // "what have I been ordered?". These rows are merged into the same table
  // instead, carrying `sapOnly` so the row can be honest about the fact that
  // nothing here is tracking it yet.
  //
  // Field names and the status rule below are the sweep's own
  // (sweepPurchaseOrders.js's item mapping, services/poStatus.service.js's
  // derivePoStatus) so a row does not change shape or status under the
  // supplier at the moment it is finally recorded.
  const trackedSapNumbers = new Set(cleanPOs.map(po => po.sapPoNumber).filter(Boolean));
  const sapOnlyPOs = (Array.isArray(sapPoOrders) ? sapPoOrders : [])
    .filter(order => order.poNumber && !trackedSapNumbers.has(order.poNumber))
    .map(order => {
      const items = (order.items || []).filter(Boolean).map(item => ({
        line: Number(item.itemNumber) || 0,
        materialCode: item.materialCode || '',
        description: item.description || '',
        quantity: item.orderedQuantity || 0,
        grnQuantity: item.receivedQuantity || 0,
        unitPrice: item.unitPrice || 0,
        netValue: item.netAmount || 0,
        uom: item.uom || 'EA',
        plant: item.plant || null,
        // What kind of line SAP says this is, and whether it is invoiced
        // against a plan — see poKind.js. Both travel on the ledger read, so
        // an unrecorded order is classified the same way a recorded one is.
        accountAssignmentCategory: item.accountAssignmentCategory || null,
        invoicePlanNumber: item.invoicePlanNumber || null,
      }));
      // derivePoStatus's delivered/dispatched/open arm only. Invoiced and Paid
      // are deliberately not inferred from SAP's INVOICED_QUANTITY: those two
      // mean the *portal* holds a matching invoice, and for an order it has
      // never seen it holds none.
      const delivered = items.length > 0 && items.every(i => Number(i.grnQuantity) >= Number(i.quantity));
      const inFlight = items.some(i => Number(i.grnQuantity) > 0);
      return {
        id: order.poNumber,
        sapPoNumber: order.poNumber,
        sapOnly: true,
        createdDate: order.poDate || null,
        buyerName: order.buyerName || '—',
        currency: order.currency || 'INR',
        docType: order.docType || null,
        status: delivered ? 'Delivered' : inFlight ? 'Dispatched' : 'Open',
        items,
        raw: order,
      };
    });

  const allPOs = [...cleanPOs, ...sapOnlyPOs];

  // 'orders' (the list, with the selected order beside it) or 'receipts'.
  const [listScreen, setListScreen] = useState('orders');
  // 'list' or 'detail', the selected order's full page.
  const [currentView, setCurrentView] = useState('list');
  // The selected order lives in the portal context, so another page (an
  // invoice's order number) can open one here. Matched on SAP's number too: an
  // order SAP raised is keyed by that until the portal records it, and must
  // stay open when it is.
  const activePo = selectedPoId
    ? allPOs.find(p => p.id === selectedPoId) || allPOs.find(p => p.sapPoNumber === selectedPoId) || null
    : null;
  // Read-only: every write on this page (ASN, invoicing plan)
  // addresses a PurchaseOrder row by id, and there is no such row for this
  // order until jobs/handlers/sweepPurchaseOrders.js records it.
  const activePoIsSapOnly = Boolean(activePo?.sapOnly);
  // The order as SAP reports it — parties, addresses, GSTINs, plant, tax,
  // receipts — read live when the order is opened. The portal's own copy is
  // shown while it loads, and if SAP cannot be reached.
  const { status: sapDetailStatus, order: sapOrder } = useSapOrderDetail(activePo);
  // The export bridge (Phase 5.2): downloads the awarded PO as a file for
  // the buyer's own MM team to import into SAP on their own schedule — not
  // a live SAP write. Keyed by rfqId (the export endpoint is RFQ-scoped) so
  // `exportingFormat` tracks which of the four buttons is in flight, but
  // only for the order currently open.
  const [exportingFormat, setExportingFormat] = useState(null);
  const handleExportPo = async (rfqId, format) => {
    setExportingFormat(format);
    try {
      await rfqService.downloadPoExport(rfqId, format);
    } catch (err) {
      alert('Failed to export purchase order: ' + (err.message || err));
    } finally {
      setExportingFormat(null);
    }
  };
  // Search and Filters for Screen 1
  const [searchQuery, setSearchQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState('all');
  const [raisedFilter, setRaisedFilter] = useState('all');
  // Read once: the clock is not something a render may depend on.
  const [now] = useState(() => Date.now());
  const [plantFilter, setPlantFilter] = useState('all');
  const [buyerFilter, setBuyerFilter] = useState('all');
  const [savedView, setSavedView] = useState('all');

  // Table Sorting
  const [sortField, setSortField] = useState('id');
  const [sortOrder, setSortOrder] = useState('desc'); // 'asc' | 'desc'

  // Pagination
  const [currentPage, setCurrentPage] = useState(1);
  const [itemsPerPage, setItemsPerPage] = useState(10);

  // Detail View Active Sub-tab ('po_detail' | 'create_asn' | 'grn_status')
  const [detailTab, setDetailTab] = useState('po_detail');

  // The shipment whose cancel dialog is open, or null.
  const [cancellingAsn, setCancellingAsn] = useState(null);

  // Invoice planning is a per-line setting, and the tab only exists for orders
  // that use it — an order invoiced against goods receipts should look exactly
  // as it did before this feature. The buying organisation's own staff see the
  // tab on every order, because they are the ones who switch planning ON.
  const { permissions } = useWhoami();
  // Shipment notices and PO acknowledgement can be switched off for the
  // workspace (both on hold). Off, nothing here offers to ship or cancel a
  // shipment, and nothing speaks of acknowledging an order.
  // The portal acknowledges an order only by its first shipment (ADR-0051),
  // so "to acknowledge" means something only while both are on.
  const { asn: asnOn, poAcknowledgement: ackSwitch } = useWorkspaceFeatures();
  const ackOn = ackSwitch && asnOn;
  const shipAllowed = (po) => asnOn && canShip(po);
  // Order status in this workspace's words: no "To acknowledge" while it is on hold.
  const wording = { acknowledgement: ackOn };
  const stageText = (po) => stageTextFor(po, wording);
  const shipLabel = (po) => shipLabelFor(po, wording);
  const savedViews = ackOn ? SAVED_VIEWS : SAVED_VIEWS.filter((view) => view.value !== 'ack');
  const canManagePlans = (permissions || []).includes('po:manage');
  const canProposePlan = (permissions || []).includes('po:invoice-plan:propose');
  // An order read straight from SAP carries its plan as a bare INV_PLANNO;
  // one the portal holds carries a plan record. poKind.js knows both spellings
  // so this tab appears for either. (A plan SAP already holds is not
  // manageable from here, only visible — see the panel's own canManage.)
  const hasInvoicePlan = poHasInvoicePlan(activePo);
  const showInvoicePlanTab = hasInvoicePlan || canManagePlans;

  // A tab that disappears must not leave the panel selected — moving from a
  // planned order to an unplanned one would otherwise render a blank detail
  // body. Derived rather than corrected in an effect, so there is no render
  // where the selection and what is on screen disagree.
  // Same reasoning for an order the portal has not recorded: it offers the
  // order-details tab only, so a selection carried over from another order
  // must not survive onto it.
  const activeDetailTab = activePoIsSapOnly
    ? 'po_detail'
    : ((detailTab === 'invoice_plan' && !showInvoicePlanTab) || (detailTab === 'create_asn' && !asnOn) ? 'po_detail' : detailTab);

  // Fetch unique plants and buyers from actual PO list for filters
  // A PO with no plant or buyer has nothing to filter by, so it adds no option.
  const uniquePlants = Array.from(new Set(allPOs.flatMap(poPlants))).sort();
  const uniqueBuyers = Array.from(new Set(cleanPOs.map(p => p.buyerName).filter(Boolean)));
  const uniqueTypes = Array.from(new Set(allPOs.map(po => poKind(po).label))).sort();


  // A shipment notice is created in the ASN module (src/features/asn), starting
  // from this order's open lines.
  const openAsnWizard = (po) => router.push(`/asn?new=1&po=${encodeURIComponent(po.id)}`);

  // Handle PO Row selection
  // Opening an order does not acknowledge it: that is the supplier's promise
  // of dates and quantities, and it goes to SAP with the first shipment
  // (ADR-0051).
  const openFullOrder = () => {
    setDetailTab('po_detail');
    setCurrentView('detail');
  };

  const handleOpenGrnDetails = (grn) => {
    if (!cleanPOs.some(p => p.id === grn.poId)) return;
    setSelectedPoId(grn.poId);
    setDetailTab('grn_status');
    setCurrentView('detail');
  };

  // Filter and sort the PO list
  const getFilteredPOs = () => {
    return allPOs
      .filter(po => {
        // Either number finds an order: SAP's is the one shown, the portal's
        // is still on older paperwork.
        const matchesSearch = [po.sapPoNumber, po.id].some(n => String(n || '').toLowerCase().includes(searchQuery.toLowerCase())) ||
          (po.items || []).some(item => item && (String(item.description || '').toLowerCase().includes(searchQuery.toLowerCase()) || String(item.materialCode || '').toLowerCase().includes(searchQuery.toLowerCase())));

        const matchesType = typeFilter === 'all' || poKind(po).label === typeFilter;
        const matchesRaised = inDateWindow(po.createdDate, raisedFilter, now);
        const matchesPlant = plantFilter === 'all' || poPlants(po).includes(plantFilter);
        const matchesBuyer = buyerFilter === 'all' || po.buyerName === buyerFilter;

        return matchesSearch && matchesType && matchesRaised && matchesPlant && matchesBuyer;
      })
      .sort((a, b) => {
        let fieldA = a[sortField];
        let fieldB = b[sortField];

        // Custom field comparisons for items/totals
        if (sortField === 'value') {
          fieldA = (a.items || []).reduce((s, i) => s + (i.netValue || 0), 0);
          fieldB = (b.items || []).reduce((s, i) => s + (i.netValue || 0), 0);
        } else if (sortField === 'itemsCount') {
          fieldA = (a.items || []).length;
          fieldB = (b.items || []).length;
        } else if (sortField === 'type') {
          fieldA = poTypeLabel(a);
          fieldB = poTypeLabel(b);
        } else if (sortField === 'plant') {
          fieldA = poPlants(a).join(', ');
          fieldB = poPlants(b).join(', ');
        } else if (sortField === 'id') {
          // By the number the column shows.
          fieldA = poNumber(a);
          fieldB = poNumber(b);
        }

        if (fieldA < fieldB) return sortOrder === 'asc' ? -1 : 1;
        if (fieldA > fieldB) return sortOrder === 'asc' ? 1 : -1;
        return 0;
      });
  };

  const filteredPOs = getFilteredPOs().filter((po) => (savedViews.find((v) => v.value === savedView) || savedViews[0]).match(po));
  const totalPages = Math.max(1, Math.ceil(filteredPOs.length / itemsPerPage));
  // Clamped: a refresh can shorten the list under the page being shown.
  const pageShown = Math.min(currentPage, totalPages);
  const paginatedPOs = filteredPOs.slice((pageShown - 1) * itemsPerPage, pageShown * itemsPerPage);
  const viewCount = (value) => allPOs.filter((po) => (savedViews.find((v) => v.value === value) || savedViews[0]).match(po)).length;

  // Status Chip formatting
  const renderStatusChip = (po) => {
    const { label, tone } = orderStage(po, wording);
    return <StatusBadge label={label} tone={tone} className="status-badge-plain w-fit" />;
  };

  // SAP hears of a shipment after it is submitted, so an order can read
  // "Acknowledged" before SAP has answered. `quiet` leaves out "Confirmed",
  // the usual case, which needs no line in the list.
  const SAP_TEXT = { danger: 'text-danger', warn: 'text-warning', progress: 'text-fg-muted', done: 'text-success' };
  const renderSapDelivery = (po, { quiet = false, className = '' } = {}) => {
    const sap = po.status === 'Dispatched' ? orderSapDelivery(po, cleanAsns) : null;
    if (!sap || (quiet && sap.state === 'confirmed')) return null;
    return (
      <span className={`block text-xs leading-4 ${SAP_TEXT[sap.tone]} ${className}`} title={sap.message ? `${sap.asnId}: ${sap.message}` : sap.asnId}>
        {sap.label}{quiet ? '' : ` · ${sap.asnId}`}{!quiet && sap.message ? `: ${sap.message}` : ''}
      </span>
    );
  };

  const money2 = (value) => Number(value || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  const lineColumns = [
    { key: 'line', header: 'Line', mono: true },
    {
      key: 'description',
      header: 'Item',
      wrap: true,
      primary: true,
      render: (item) => (
        <span className="block min-w-48">
          <span className="font-medium">{item.description}</span>
          {item.assetNumber && (
            <span className="mono ml-2 text-xs text-fg-subtle" title="The fixed asset in SAP this capex posts to (ANLN1/ANLN2)">
              asset {item.assetNumber}{item.assetSubNumber ? `-${item.assetSubNumber}` : ''}
            </span>
          )}
          {lineHasInvoicePlan(item) && (
            <button
              type="button"
              onClick={() => setDetailTab('invoice_plan')}
              title="This line is billed on an invoicing plan, not against a goods receipt"
              className="ml-2 inline-flex items-center gap-1 text-xs font-medium text-accent-text hover:opacity-80 cursor-pointer"
            >
              <CalendarClock className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
              {/* The portal's own plan knows its type; a plan read from SAP is
                  only a number until its dates are fetched. */}
              {item.invoicePlan?.type ? `${item.invoicePlan.type} plan` : `plan ${item.invoicePlanNumber}`}
            </button>
          )}
          {/* Issue #313: a service line is confirmed by entry sheet, not by a
              goods receipt; this is what counts towards its delivery. */}
          {item.serviceEntries?.length > 0 && (
            <span
              className="mono ml-2 text-xs text-fg-subtle"
              title={`Service entry sheets: ${item.serviceEntries.map(entry => entry.entrySheetNumber).join(', ')}`}
            >
              {item.serviceEntries.length} entry {item.serviceEntries.length === 1 ? 'sheet' : 'sheets'} · ₹{money2(item.serviceEntries.reduce((sum, entry) => sum + Number(entry.netAmount || 0), 0))} confirmed
            </span>
          )}
          {/* SAP allows one order to mix categories, so the kind belongs on
              the line, not only in the header. An asset or service line is
              text-only in SAP — no MATNR — so it has no code to show. */}
          <span className="block text-xs text-fg-muted">
            <span title={lineKind(item, activePo?.docType).hint}>{lineKind(item, activePo?.docType).label}</span>
            {item.materialCode && <> · <span className="mono">{item.materialCode}</span></>}
          </span>
        </span>
      ),
    },
    { key: 'quantity', header: 'Quantity', align: 'right', render: (item) => <span className="mono">{item.quantity} <span className="text-fg-muted">{item.uom || 'EA'}</span></span> },
    { key: 'unitPrice', header: 'Net price (₹)', align: 'right', render: (item) => <span className="mono">{money2(item.unitPrice)}</span> },
    // Issue #113: this used to be the literal "G1 (18%)" for every line
    // regardless of the line's real tax code. taxCode is SAP's raw MWSKZ
    // (config/gstCodes.js's G1..G6 registry is for the RFQ bid → invoice GST
    // path, not this field — an asset line's code like 'V0' isn't in it, so
    // this renders the code itself rather than guessing a rate for it) and is
    // null on every line except an asset PO's own (ADR-0042); awardRfq never
    // carries a bid's tax code onto the PO line it creates, so null is the
    // honest, common case here, not a display gap.
    { key: 'taxCode', header: 'Tax code', className: 'pl-6!', render: (item) => <span className="mono">{item.taxCode || '—'}</span> },
    { key: 'deliveryDate', header: 'Delivery', render: (item) => displayDate(item.deliveryDate) },
    { key: 'netValue', header: 'Net value (₹)', align: 'right', render: (item) => <span className="mono">{money2(item.netValue)}</span> },
  ];

  const receivedColumns = (grn) => [
    { key: 'line', header: 'Line', mono: true, primary: true },
    { key: 'materialCode', header: 'Item code', render: (item) => <span className="mono">{item.materialCode || '—'}</span> },
    { key: 'description', header: 'Description', wrap: true },
    { key: 'received', header: 'Received', align: 'right', render: (item) => <span className="mono">{item.receivedQuantity || ((item.acceptedQuantity || 0) + (item.rejectedQuantity || 0))}</span> },
    // "—", not a number, for a line nobody inspected (issue #351).
    { key: 'accepted', header: 'Accepted', align: 'right', render: (item) => (isInspected(item) ? <span className="mono">{item.acceptedQuantity}</span> : <span className="text-fg-subtle">—</span>) },
    { key: 'rejected', header: 'Rejected', align: 'right', render: (item) => (isInspected(item) ? <span className={`mono ${(item.rejectedQuantity || 0) > 0 ? 'text-danger' : 'text-fg-subtle'}`}>{item.rejectedQuantity || 0}</span> : <span className="text-fg-subtle">—</span>) },
    { key: 'uom', header: 'Unit', render: (item) => item.uom || 'EA' },
    { key: 'qc', header: 'Inspection', render: (item) => inspectionBadge(isInspected(item) ? [item] : []) },
    { key: 'date', header: 'Received on', render: () => displayDate(grn.postingDate) },
  ];

  // ── The order as SAP reports it ───────────────────────────────────────
  // SAP's lines, with the portal's own record of each line underneath for
  // what SAP does not report (delivery date, asset number, a portal-held
  // invoicing plan).
  const detailLines = sapOrder
    ? sapOrder.lines.map((line) => {
      const portalItem = (activePo?.items || []).find((item) => Number(item?.line) === line.line) || {};
      return {
        ...portalItem,
        line: line.line,
        materialCode: line.materialCode || portalItem.materialCode || '',
        description: line.description || portalItem.description || '',
        quantity: line.orderedQuantity,
        grnQuantity: line.receivedQuantity,
        invoicedQuantity: line.invoicedQuantity,
        uom: line.uom || portalItem.uom,
        unitPrice: line.unitPrice,
        netValue: line.netAmount,
        grossValue: line.grossAmount,
        plant: line.plant || portalItem.plant,
        storageLocation: line.storageLocation,
        taxCode: line.taxCode || portalItem.taxCode,
        taxes: line.taxes || [],
        grStatus: line.grStatus,
        grns: line.grns || [],
        accountAssignmentCategory: line.accountAssignmentCategory || portalItem.accountAssignmentCategory,
        invoicePlanNumber: line.invoicePlanNumber || portalItem.invoicePlanNumber,
        serviceEntries: line.serviceEntries?.length ? line.serviceEntries : portalItem.serviceEntries,
      };
    })
    : (activePo?.items || []).filter(Boolean);

  const columnFor = (key) => lineColumns.find((column) => column.key === key);
  const qty = (value) => <span className="mono">{value ?? '—'}</span>;
  const sapLineColumns = [
    columnFor('line'),
    columnFor('description'),
    { key: 'plant', header: 'Plant / storage', render: (item) => <span className="mono">{[item.plant, item.storageLocation].filter(Boolean).join(' / ') || '—'}</span> },
    columnFor('quantity'),
    { key: 'received', header: 'Received', align: 'right', render: (item) => qty(item.grnQuantity) },
    { key: 'invoiced', header: 'Invoiced', align: 'right', render: (item) => qty(item.invoicedQuantity) },
    columnFor('unitPrice'),
    {
      key: 'taxCode',
      header: 'Tax',
      className: 'pl-6!',
      render: (item) => (
        <span className="mono" title={(item.taxes || []).map((tax) => `${tax.rate || ''} ₹${money2(tax.amount)}`).join(' + ') || undefined}>
          {item.taxCode || '—'}
          {(item.taxes || []).some((tax) => Number(tax.amount) > 0) && (
            <span className="block text-xs text-fg-subtle">₹{money2(item.taxes.reduce((sum, tax) => sum + (Number(tax.amount) || 0), 0))}</span>
          )}
        </span>
      ),
    },
    ...(detailLines.some((item) => item.deliveryDate) ? [columnFor('deliveryDate')] : []),
    columnFor('netValue'),
    { key: 'grossValue', header: 'Gross value (₹)', align: 'right', render: (item) => <span className="mono">{money2(item.grossValue)}</span> },
    { key: 'grStatus', header: 'Receipt', className: 'pl-6!', render: (item) => <span className="text-fg-muted">{item.grStatus || '—'}</span> },
  ];

  // ── The figures above the tabs ────────────────────────────────────────
  const orderPlants = [...new Set(detailLines.map((item) => item.plant).filter(Boolean))].join(', ') || activePo?.plant || '';
  const orderCurrency = sapOrder?.currency || activePo?.currency;
  const inCurrency = (value) => `${!orderCurrency || orderCurrency === 'INR' ? '₹' : `${orderCurrency} `}${money2(value)}`;
  // Lines complete, never a sum of quantities: lines can be in different units.
  const linesComplete = (lines, field, done) => {
    const full = lines.filter((item) => Number(item.quantity) > 0 && Number(item[field]) >= Number(item.quantity)).length;
    const part = lines.filter((item) => Number(item[field]) > 0 && Number(item[field]) < Number(item.quantity)).length;
    return { value: `${full} of ${lines.length}`, note: part ? `${done} · ${part} partly` : done };
  };
  // A service line is confirmed by entry sheet, not by a goods receipt (issue
  // #313), so it is not counted as a line waiting to be received.
  const goodsLines = detailLines.filter((item) => lineKind(item, activePo?.docType).key !== 'service');
  const receivedFigure = goodsLines.length || !detailLines.length
    ? linesComplete(goodsLines, 'grnQuantity', 'Lines fully received')
    : { value: '—', note: 'Services are confirmed by entry sheet' };
  // Only SAP reports invoiced quantities; without its answer this is unknown,
  // not zero.
  const invoicedFigure = sapOrder
    ? linesComplete(detailLines, 'invoicedQuantity', 'Lines fully invoiced')
    : { value: '—', note: sapDetailStatus === 'loading' ? 'Reading from SAP…' : 'Not available from SAP' };

  // One row per receipt line; a GR document covering several order lines
  // appears once per line, as SAP reports it.
  const sapReceipts = detailLines.flatMap((item) => (item.grns || []).map((gr) => ({ ...gr, line: item.line })));
  const sapReceiptColumns = [
    { key: 'grNumber', header: 'Receipt', mono: true, primary: true },
    { key: 'line', header: 'Order line', mono: true },
    { key: 'grDate', header: 'Posted', render: (gr) => displayDate(gr.grDate) },
    { key: 'quantity', header: 'Quantity', align: 'right', render: (gr) => qty(gr.quantity) },
    { key: 'uom', header: 'Unit', render: (gr) => gr.uom || '—' },
    { key: 'location', header: 'Location', render: (gr) => gr.location || '—' },
    { key: 'inboundDelivery', header: 'Inbound delivery', render: (gr) => <span className="mono">{gr.inboundDelivery || '—'}</span> },
    { key: 'netAmount', header: 'Net value (₹)', align: 'right', render: (gr) => <span className="mono">{money2(gr.netAmount)}</span> },
  ];

  // ── List columns ──────────────────────────────────────────────────────
  const poAmount = (po) => Number((po.items || []).reduce((s, i) => s + (i.netValue || 0), 0) || 0)
    .toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  // The answer to "does SAP have this order?": words for the panel, an icon
  // carrying the same words for the list.
  const sapStateOf = (po) => {
    // An order carrying its own sapSyncState is answerable without the
    // ledger lookup — that field travels on the PO record. Only the
    // isConfirmedInSap fallback below needs the vendorPoGrnDisplay read, so
    // only it is left unknown when that read fails.
    if (!po.sapSyncState && sapPoStatus === 'error') {
      return { tone: 'unknown', label: 'Could not check', hint: "Could not reach your buyer's system to check this order. Nothing about the order has changed." };
    }
    if (!po.sapSyncState && (sapPoStatus === 'loading' || !Array.isArray(sapPoOrders))) return { tone: 'loading', label: 'Checking' };
    // Dual identity / sync state (Phase 3 of
    // docs/04-sap-runtime-engineering-plan.md, invariant I5): a number shown
    // to a supplier is either from SAP or clearly marked as not.
    // sapSyncState is the honest source now; isConfirmedInSap's own
    // cross-check against the vendorPoGrnDisplay read stays as the fallback
    // for a PO fetched before this field existed on the response shape.
    if (po.sapSyncState) return describeSyncState(po.sapSyncState);
    return isConfirmedInSap(po) ? { label: 'Confirmed', tone: 'active' } : { label: 'Not confirmed yet', tone: 'pending' };
  };
  const SAP_TONE = {
    active: { icon: Check, className: 'text-success' },
    suspended: { icon: AlertCircle, className: 'text-danger' },
    pending: { icon: Clock, className: 'text-fg-subtle' },
    unknown: { icon: CircleQuestionMark, className: 'text-fg-subtle' },
    loading: { icon: Loader2, className: 'animate-spin text-fg-subtle' },
  };
  const sapStateCell = (po) => {
    const { label, tone, hint } = sapStateOf(po);
    const { icon: Icon, className } = SAP_TONE[tone] || SAP_TONE.pending;
    return (
      <span className="inline-flex align-middle" title={hint || label}>
        <Icon className={`size-4 ${className}`} strokeWidth={2} aria-hidden="true" />
        <span className="sr-only">{label}</span>
      </span>
    );
  };

  const poColumns = [
    {
      key: 'id',
      header: 'Order',
      sortable: true,
      primary: true,
      render: (po) => {
        const kind = poKind(po);
        const planLabel = invoicePlanLabel(po);
        const count = (po.items || []).length;
        return (
          <span className="block leading-tight">
            <span className="mono block font-semibold text-fg">{poNumber(po)}</span>
            <span className="mt-0.5 flex items-center gap-1 text-xs text-fg-muted">
              <span title={kind.hint}>{kind.label}</span>
              {planLabel && <span title="Invoiced against an invoicing plan, not on goods receipt">· {planLabel}</span>}
              <span>· {count} {count === 1 ? 'line' : 'lines'}</span>
              {/* The one signal on this list that a supplier's proposed plan
                  change is sitting unapproved — without it, the only way to
                  find one was to already know which order to open. */}
              {canManagePlans && hasPendingInvoicePlanChange(po) && (
                <Clock className="size-3.5 text-warning" strokeWidth={1.5} aria-label="A supplier has proposed an invoicing-plan change here, awaiting your approval" />
              )}
            </span>
            {po.sapOnly && (
              <span
                className="block text-xs text-fg-subtle"
                title="Your buyer has raised this in SAP. It is not recorded in this portal yet, so there is nothing here to acknowledge or ship against."
              >
                not recorded here yet
              </span>
            )}
          </span>
        );
      },
    },
    { key: 'createdDate', header: 'Raised', sortable: true, render: (po) => displayDate(po.createdDate) },
    {
      key: 'plant',
      header: 'Buyer · Plant',
      sortable: true,
      // The open panel names both; on a laptop their column makes room for it.
      className: activePo ? 'max-2xl:hidden' : '',
      // One line per row: a long buyer name is cut, not wrapped.
      render: (po) => (
        <span className="flex max-w-60 items-baseline gap-1">
          <span className="truncate" title={po.buyerName || undefined}>{po.buyerName || '—'}</span>
          <span aria-hidden="true" className="text-fg-subtle">·</span>
          <span className="mono shrink-0">{poPlants(po).join(', ') || '—'}</span>
        </span>
      ),
    },
    { key: 'value', header: 'Value (₹)', align: 'right', sortable: true, render: (po) => <span className="mono font-medium">{poAmount(po)}</span> },
    { key: 'progress', header: 'Progress', className: 'pl-6!', render: (po) => <OrderProgress po={po} /> },
    { key: 'status', header: 'Status', sortable: true, render: (po) => <>{renderStatusChip(po)}{renderSapDelivery(po, { quiet: true, className: 'mt-0.5' })}</> },
    { key: 'confirmed', header: 'SAP', render: sapStateCell },
  ];

  const handleExportList = () => downloadCsv(
    'purchase-orders',
    ['Order', 'Portal reference', 'Raised', 'Type', 'Buyer', 'Plant', 'Lines', 'Value', 'Currency', 'Status', 'In SAP'],
    filteredPOs.map((po) => [
      poNumber(po), po.sapOnly ? '' : po.id, displayDate(po.createdDate), poTypeLabel(po), po.buyerName, poPlants(po).join(', '),
      (po.items || []).length, (po.items || []).reduce((s, i) => s + (Number(i.netValue) || 0), 0).toFixed(2), po.currency, stageText(po), sapStateOf(po).label,
    ]),
  );

  const filtersOn = searchQuery || [plantFilter, buyerFilter, typeFilter, raisedFilter].some((v) => v !== 'all');
  const resetFilters = () => {
    setSearchQuery('');
    setTypeFilter('all');
    setRaisedFilter('all');
    setPlantFilter('all');
    setBuyerFilter('all');
    setCurrentPage(1);
  };
  const onFilter = (set) => (e) => { set(e.target.value); setCurrentPage(1); };

  const grnColumns = [
    // SAP's material document (MIGO) once there is one — the number the
    // buyer's stores and the supplier's books both know the receipt by.
    { key: 'id', header: 'Receipt', icon: Truck, primary: true, render: (grn) => <span className="mono">{grnNumber(grn)}</span> },
    { key: 'poId', header: 'Order', icon: FileText, render: (grn) => <span className="mono">{poNumberOf(grn, cleanPOs)}</span> },
    { key: 'postingDate', header: 'Posted', icon: Calendar, render: (grn) => displayDate(grn.postingDate) },
    { key: 'receivedBy', header: 'Checked by', icon: User, render: (grn) => grn.receivedBy || '—' },
    // Totals over inspected lines only. A receipt read from SAP has no
    // inspection result (accepted/rejected null), and must not read as
    // "QC Passed" or as all rejected (issue #351).
    {
      key: 'accepted',
      header: 'Accepted',
      icon: Layers,
      align: 'right',
      render: (grn) => {
        const inspected = (grn.items || []).filter(isInspected);
        if (!inspected.length) return <span className="text-fg-subtle">—</span>;
        return <span className="mono">{inspected.reduce((s, i) => s + (i.acceptedQuantity || 0), 0)}</span>;
      },
    },
    {
      key: 'rejected',
      header: 'Rejected',
      icon: XCircle,
      align: 'right',
      render: (grn) => {
        const inspected = (grn.items || []).filter(isInspected);
        if (!inspected.length) return <span className="text-fg-subtle">—</span>;
        const rejected = inspected.reduce((s, i) => s + (i.rejectedQuantity || 0), 0);
        return <span className={`mono ${rejected > 0 ? 'text-danger' : 'text-fg-subtle'}`}>{rejected}</span>;
      },
    },
    {
      key: 'qc',
      header: 'Inspection',
      icon: ShieldCheck,
      render: (grn) => inspectionBadge((grn.items || []).filter(isInspected)),
    },
  ];

  if (isLoading) {
    return (
      <ErrorBoundary>
        <div className="card">
          <TableSkeleton rows={6} cols={5} />
        </div>
      </ErrorBoundary>
    );
  }

  // On wide screens the list fills the shell (.fill-page): the page itself does
  // not scroll, the list and the open order each do.
  const fillsPage = currentView === 'list' && listScreen === 'orders';

  return (
    <ErrorBoundary>
      {/* The orders screens are dense: drawn at 90%, except on phones, where
          the text and touch targets keep their full size. */}
      <div className={`pb-16 ${fillsPage ? 'fill-page lg:flex lg:h-full lg:flex-col lg:pb-0' : currentView === 'list' ? 'grow-page lg:pb-0' : ''}`}>

        {/* PAGE HEADER — list view only; the detail view titles itself with
            the order it is showing. */}
        {currentView === 'list' && listScreen === 'orders' && (
          <PageHeader
            title="Purchase orders"
            icon={ShoppingCart}
            description={`${allPOs.length} ${allPOs.length === 1 ? 'order' : 'orders'}${ackOn ? ` · ${viewCount('ack')} to acknowledge` : ''} · ${viewCount('delivery')} in delivery`}
            primary={asnOn ? <Button onClick={() => router.push('/asn?new=1')}>Create ASN</Button> : undefined}
          >
            <Button variant="secondary" onClick={handleExportList} disabled={!filteredPOs.length}>
              <Download strokeWidth={1.5} /> Export
            </Button>
            <Button variant="secondary" onClick={() => setListScreen('receipts')}>Delivery receipts ({cleanGrns.length})</Button>
          </PageHeader>
        )}
        {currentView === 'list' && listScreen === 'receipts' && (
          <PageHeader
            breadcrumb={(
              <button type="button" onClick={() => setListScreen('orders')} className="inline-flex items-center gap-1 hover:text-fg cursor-pointer">
                <ArrowLeft className="size-4" strokeWidth={1.5} aria-hidden="true" /> Purchase orders
              </button>
            )}
            title="Delivery receipts"
            icon={PackageCheck}
            description="Every delivery your buyer has checked in and confirmed."
          />
        )}

        {/* ================================================================= */}
        {/* SCREEN 1: ORDERS, with the selected one beside the list           */}
        {/* ================================================================= */}
        {currentView === 'list' && listScreen === 'orders' && (
          <div className="space-y-4 lg:flex lg:min-h-0 lg:flex-1 lg:flex-col">

            {/* The SAP ledger read (zpo_grn_vendor/Detail) supplies both the
                not-yet-recorded rows merged into the table below and the
                per-row Confirmed badge. When it has not answered, say so once
                here rather than leaving a quietly short list. */}
            {sapPoStatus === 'error' ? (
              <div className="flex items-start gap-2.5 rounded-lg border border-warning/30 bg-warning-tint px-3 py-2.5 text-sm text-warning" role="status">
                <AlertCircle className="mt-0.5 size-4 shrink-0" strokeWidth={1.5} aria-hidden="true" />
                <p className="flex-1">
                  Could not reach your buyer&rsquo;s records, so any order they raised that this
                  portal has not recorded yet is missing from this list. Everything already
                  tracked here is unaffected.
                </p>
                {retrySapStatus && (
                  <Button size="sm" variant="secondary" onClick={retrySapStatus}>Try again</Button>
                )}
              </div>
            ) : (sapPoStatus === 'loading' || !Array.isArray(sapPoOrders)) ? (
              <p className="flex items-center gap-2 text-sm text-fg-subtle" role="status">
                <Loader2 className="size-4 animate-spin" strokeWidth={1.5} /> Checking your buyer&rsquo;s records for orders not yet listed here&hellip;
              </p>
            ) : null}

            {/* One toolbar: saved views, search and compact filters. */}
            {allPOs.length > 0 && (
            <div className={`toolbar toolbar-outlined flex-wrap items-center gap-2 rounded-tile border border-border bg-surface px-3 py-2.5 ${activePo ? 'hidden xl:flex' : 'flex'}`}>
              <SegmentedControl
                aria-label="Show orders"
                className="shadow-none!"
                value={savedView}
                onChange={(view) => { setSavedView(view); setCurrentPage(1); }}
                options={savedViews.map((view) => ({
                  value: view.value,
                  label: <span className="inline-flex items-center gap-1.5">{view.label} <span className="count-pill">{viewCount(view.value)}</span></span>,
                }))}
              />
              <div className="relative min-w-40 flex-[2_1_160px]">
                <Search className="toolbar-icon" strokeWidth={1.5} aria-hidden="true" />
                <input
                  type="search"
                  aria-label="Search orders"
                  placeholder="PO number or material"
                  value={searchQuery}
                  onChange={onFilter(setSearchQuery)}
                />
              </div>
              <select aria-label="Plant" value={plantFilter} onChange={onFilter(setPlantFilter)} className="w-auto! max-w-44">
                <option value="all">Plant: All</option>
                {uniquePlants.map((plant) => <option key={plant} value={plant}>{plant}</option>)}
              </select>
              <select aria-label="Buyer" value={buyerFilter} onChange={onFilter(setBuyerFilter)} className="w-auto! max-w-32 2xl:max-w-44">
                <option value="all">Buyer: All</option>
                {uniqueBuyers.map((buyer) => <option key={buyer} value={buyer}>{buyer}</option>)}
              </select>
              <select aria-label="Type" value={typeFilter} onChange={onFilter(setTypeFilter)} className="w-auto! max-w-44">
                <option value="all">Type: All</option>
                {uniqueTypes.map((type) => <option key={type} value={type}>{type}</option>)}
              </select>
              <select aria-label="Raised" value={raisedFilter} onChange={onFilter(setRaisedFilter)} className="w-auto! max-w-48">
                {DATE_WINDOWS.map((w) => <option key={w.value} value={w.value}>{w.value === 'all' ? 'Raised: Any time' : w.label}</option>)}
              </select>
              {filtersOn && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={resetFilters}
                >
                  Reset filters
                </Button>
              )}
            </div>
            )}

            {/* Below xl there is no room for both: the open order takes the
                list's place, and closing it brings the list back. */}
            <div className={`grid grid-cols-[minmax(0,1fr)] gap-4 lg:min-h-0 lg:flex-1 lg:grid-rows-[minmax(0,1fr)] ${activePo ? 'xl:grid-cols-[minmax(0,1fr)_27rem]' : ''}`}>
              <div className={`min-w-0 lg:min-h-0 ${activePo ? 'hidden xl:block' : ''}`}>
                <DataTable
                  fill
                  scrollKey={pageShown}
                  caption="Purchase orders"
                  className="rounded-tile! [&_th]:px-2.5 [&_th]:text-[14px]! [&_td]:px-2.5 [&_tbody_td]:py-2 [&_:is(th,td):first-child]:pl-4"
                  columns={poColumns}
                  rows={paginatedPOs.filter(Boolean)}
                  sort={{ key: sortField, dir: sortOrder }}
                  onSortChange={({ key, dir }) => { setSortField(key); setSortOrder(dir); }}
                  onRowClick={(po) => setSelectedPoId(po.id)}
                  currentId={activePo?.id}
                  rowLabel={(po) => poNumber(po)}
                  // The panel carries the same step for the open order.
                  inlineActions={activePo ? undefined : (po) => (shipAllowed(po)
                    ? <Button size="sm" variant="secondary" onClick={() => openAsnWizard(po)}>{shipLabel(po)}</Button>
                    : null)}
                  empty={allPOs.length ? (
                    <EmptyState
                      icon={Search}
                      title="No orders match these filters."
                      action={<Button variant="secondary" size="sm" onClick={() => { resetFilters(); setSavedView('all'); }}>Show all orders</Button>}
                    />
                  ) : (
                    <EmptyState
                      icon={ShoppingCart}
                      title="No purchase orders yet"
                      description={`They appear here as soon as your buyer issues one to your company.${ackOn ? ' Your first shipment acknowledges it.' : ''}`}
                    />
                  )}
                  footer={filteredPOs.length > 0 && (
                    <Pagination
                      page={pageShown}
                      pageCount={totalPages}
                      total={filteredPOs.length}
                      pageSize={itemsPerPage}
                      pageSizes={[10, 25, 50, 100]}
                      variant="steps"
                      onPageChange={setCurrentPage}
                      onPageSizeChange={(size) => { setItemsPerPage(size); setCurrentPage(1); }}
                    />
                  )}
                />
              </div>
              {activePo && (
                <div className="min-w-0 lg:min-h-0">
                  <OrderPanel
                    key={activePo.id}
                    po={activePo}
                    lines={detailLines}
                    plants={orderPlants}
                    kindLabel={poKind(activePo).orderLabel}
                    status={renderStatusChip(activePo)}
                    sapState={sapStateOf(activePo).label}
                    sapOrder={sapOrder}
                    sapDetailStatus={sapDetailStatus}
                    canShip={shipAllowed(activePo)}
                    acknowledgesOnShip={ackOn}
                    shipLabel={shipLabel(activePo)}
                    sapDelivery={renderSapDelivery(activePo, { className: 'mt-1' })}
                    onShip={() => openAsnWizard(activePo)}
                    onOpenFull={openFullOrder}
                    onClose={() => setSelectedPoId(null)}
                  />
                </div>
              )}
            </div>
          </div>
        )}

        {/* ================================================================= */}
        {/* SCREEN 1: DELIVERY RECEIPTS                                       */}
        {/* ================================================================= */}
        {currentView === 'list' && listScreen === 'receipts' && (
          <DataTable
            grow
            caption="Delivery receipts"
            className="rounded-tile! [&_th]:bg-subtle [&_th]:font-semibold [&_th]:px-2.5 [&_td]:px-2.5 [&_:is(th,td):first-child]:pl-5"
            columns={grnColumns}
            rows={cleanGrns.filter(Boolean)}
            onRowClick={handleOpenGrnDetails}
            rowLabel={(grn) => grnNumber(grn)}
            empty={(
              <EmptyState
                icon={PackageCheck}
                title="No deliveries confirmed yet"
                description="Once you send shipment details, your buyer checks the goods in and the receipt appears here."
              />
            )}
          />
        )}

        {/* ================================================================= */}
        {/* SCREEN 2: PO DETAIL / OBJECT PAGE                                */}
        {/* ================================================================= */}
        {currentView === 'detail' && activePo && (
          <div>
            {/* What kind of order this is, and whether it is invoiced to a
                plan — two independent facts (poKind.js). Asset and service
                orders behave differently enough on the supplier's side (no
                stock receipt for a service line; capex approval for an asset
                one) that the header should answer "what am I looking at"
                without opening a line. */}
            {(() => {
              const kind = poKind(activePo);
              const planNumbers = invoicePlanNumbers(activePo);
              return (
                <PageHeader
                  breadcrumb={(
                    <button type="button" onClick={() => setCurrentView('list')} className="inline-flex items-center gap-1 hover:text-fg cursor-pointer">
                      <ArrowLeft className="size-4" strokeWidth={1.5} aria-hidden="true" /> Purchase orders
                    </button>
                  )}
                  title={<span className="mono">{poNumber(activePo)}</span>}
                  badge={renderStatusChip(activePo)}
                  description={(
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span title={kind.hint}>{kind.orderLabel}</span>
                      <span aria-hidden="true">·</span>
                      <span>Raised {displayDate(sapOrder?.poDate || activePo.createdDate)}</span>
                      {poHasInvoicePlan(activePo) && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span
                            className="inline-flex items-center gap-1"
                            title={planNumbers.length
                              ? `Invoiced against SAP invoicing plan ${planNumbers.join(', ')} — billed on the plan's dates, not on goods receipt.`
                              : 'Invoiced against an invoicing plan — billed on the plan’s dates, not on goods receipt.'}
                          >
                            <CalendarClock className="size-4" strokeWidth={1.5} aria-hidden="true" />
                            Invoicing plan{planNumbers.length ? <span className="mono"> {planNumbers.join(', ')}</span> : null}
                          </span>
                        </>
                      )}
                    </span>
                  )}
                  secondary={!activePoIsSapOnly && activePo.fromRfqId ? (
                    <DropdownMenu
                      label="Download for SAP import"
                      items={['csv', 'xlsx', 'json', 'idoc'].map((format) => ({
                        label: exportingFormat === format ? `Preparing ${format.toUpperCase()}…` : `Download ${format.toUpperCase()}`,
                        icon: Download,
                        disabled: exportingFormat !== null,
                        onClick: () => handleExportPo(activePo.fromRfqId, format),
                      }))}
                    />
                  ) : null}
                  primary={activePoIsSapOnly ? (
                    <span
                      className="text-sm text-fg-muted"
                      title="Your buyer raised this in SAP. It is not recorded in this portal yet, so there is nothing here to acknowledge, ship against or discuss."
                    >
                      Read-only — not recorded in this portal yet
                    </span>
                  ) : shipAllowed(activePo) ? (
                    <Button onClick={() => openAsnWizard(activePo)}>{shipLabel(activePo)}</Button>
                  ) : null}
                />
              );
            })()}

            {/* The order's figures. The value is the sum of its own lines, the
                same figure as the line-items total. */}
            <div className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <StatCard
                featured
                icon={Coins}
                label="Order value"
                value={inCurrency((activePo.items || []).reduce((s, i) => s + (Number(i?.netValue) || 0), 0))}
                note={sapOrder?.grossAmount != null ? `${inCurrency(sapOrder.grossAmount)} including tax` : 'Net value'}
              />
              <StatCard icon={Layers} label="Order lines" value={detailLines.length} note={orderPlants ? `Plant ${orderPlants}` : poKind(activePo).label} />
              <StatCard icon={Truck} label="Received" {...receivedFigure} />
              <StatCard icon={FileText} label="Invoiced" {...invoicedFigure} />
            </div>

            {/* Where the order is: created → paid. The ASN wizard's stepper. */}
            {(() => {
              const steps = orderSteps(wording);
              // Each status names a step already reached, so the current one is
              // finished too — it is only marked as the latest.
              // Shipping is the exception: part of the goods can still be here.
              const stage = orderStage(activePo, wording);
              const currentIdx = stage.step;
              const sapLine = renderSapDelivery(activePo);
              return (
                <div className="card mb-5">
                <ol className="flex items-center gap-2 overflow-x-auto px-5 py-3 no-scrollbar" aria-label="Order progress">
                  {steps.map((step, idx) => {
                    const reached = idx <= currentIdx;
                    const current = idx === currentIdx;
                    return (
                      <li
                        key={step.key}
                        aria-current={current ? 'step' : undefined}
                        className={`flex items-center gap-2 ${idx < steps.length - 1 ? 'flex-1' : ''}`}
                      >
                        <span
                          aria-hidden="true"
                          className={`grid size-7 shrink-0 place-items-center rounded-full border text-[13px] font-semibold ${
                            current ? 'border-accent-solid bg-accent-solid text-accent-fg'
                              : reached ? 'border-success bg-success text-white'
                                : 'border-border text-fg-muted'}`}
                        >
                          {current && stage.partial ? <Truck className="size-4" strokeWidth={2} /> : reached ? <Check className="size-4" strokeWidth={2.5} /> : idx + 1}
                        </span>
                        <span className={`whitespace-nowrap text-sm font-medium ${current ? 'text-accent-text' : reached ? 'text-fg' : 'text-fg-muted'}`}>
                          {current && stage.detail ? stageText(activePo) : step.label}
                        </span>
                        {idx < steps.length - 1 && (
                          <span aria-hidden="true" className={`mx-1 h-px min-w-4 flex-1 ${idx < currentIdx ? 'bg-success' : 'bg-border'}`} />
                        )}
                      </li>
                    );
                  })}
                </ol>
                {sapLine && <p className="border-t border-border px-5 py-2.5">{sapLine}</p>}
                </div>
              );
            })()}

            <Tabs
              aria-label="Order sections"
              value={activeDetailTab}
              onValueChange={(tab) => {
                setDetailTab(tab);
              }}
              items={activePoIsSapOnly
                // Shipment, delivery status and invoicing plan all act on a
                // PurchaseOrder row this order does not have yet; offering the
                // tabs would be offering steps that cannot be taken.
                ? [{ value: 'po_detail', label: 'Order details' }]
                : [
                  { value: 'po_detail', label: 'Order details' },
                  ...(asnOn ? [{ value: 'create_asn', label: 'Send shipment' }] : []),
                  { value: 'grn_status', label: 'Delivery status' },
                  ...(showInvoicePlanTab ? [{ value: 'invoice_plan', label: 'Invoicing plan' }] : []),
                ]}
            />

            <div className="pt-6">
              {/* TAB 1: PO Detail View */}
              {activeDetailTab === 'po_detail' && (
                <div className="space-y-6">
                  {sapDetailStatus === 'loading' && (
                    <p className="flex items-center gap-2 text-sm text-fg-muted" role="status">
                      <Loader2 className="size-4 animate-spin" strokeWidth={1.5} aria-hidden="true" />
                      Reading this order from SAP…
                    </p>
                  )}
                  {sapDetailStatus === 'error' && (
                    <p className="flex items-center gap-2 text-sm text-fg-muted" role="status">
                      <AlertCircle className="size-4" strokeWidth={1.5} aria-hidden="true" />
                      Could not read this order from SAP just now. Showing the portal&apos;s copy.
                    </p>
                  )}

                  <Section icon={Layers} title="Line items">
                    <DataTable
                      caption="Line items"
                      className={DETAIL_TABLE}
                      columns={sapOrder ? sapLineColumns : lineColumns}
                      rows={detailLines}
                      getRowId={(item, i) => item.line || i}
                      rowLabel={(item) => `line ${item.line}`}
                      maxHeight="560px"
                      empty="This order has no lines."
                      totals={detailLines.length > 1 ? {
                        label: `${detailLines.length} lines`,
                        netValue: <span className="mono">{money2(detailLines.reduce((s, i) => s + (Number(i?.netValue) || 0), 0))}</span>,
                        ...(sapOrder ? { grossValue: <span className="mono">{money2(detailLines.reduce((s, i) => s + (Number(i?.grossValue) || 0), 0))}</span> } : {}),
                      } : undefined}
                    />
                  </Section>

                  {sapReceipts.length > 0 && (
                    <Section icon={PackageCheck} title="Goods receipts in SAP">
                      <DataTable
                        caption="Goods receipts in SAP"
                        className={DETAIL_TABLE}
                        columns={sapReceiptColumns}
                        rows={sapReceipts}
                        getRowId={(gr, i) => `${gr.grNumber}-${gr.grItemNumber || gr.line}-${i}`}
                        rowLabel={(gr) => `receipt ${gr.grNumber}`}
                        maxHeight="400px"
                      />
                    </Section>
                  )}

                  {/* The order number, date and values are in the page head and
                      the figures above; this is the rest of the header. */}
                  <Section icon={FileText} title="Order information">
                    <dl className="card grid gap-x-8 gap-y-4 p-5 grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
                      {/* The portal's own reference, for an order SAP has
                          numbered: older shipment paperwork may still quote it. */}
                      {poNumber(activePo) !== activePo.id && (
                        <DetailField label="Portal reference" value={activePo.id} />
                      )}
                      <DetailField label="Buying company" value={sapOrder?.companyCode || activePo.companyCode} />
                      <DetailField label="Plant" value={orderPlants} />
                      <DetailField label="Currency" value={sapOrder?.currency || activePo.currency} />
                      {sapOrder ? (
                        <>
                          <DetailField label="Last changed" value={displayDate(sapOrder.lastChangedOn)} isMonospace={false} />
                          <DetailField label="Created by" value={sapOrder.createdBy} />
                          {sapOrder.requisitionNumber && <DetailField label="Requisition" value={sapOrder.requisitionNumber} />}
                          {sapOrder.transporter && <DetailField label="Transporter" value={sapOrder.transporter} isMonospace={false} />}
                          {sapOrder.status && <DetailField label="SAP status" value={sapOrder.status} isMonospace={false} />}
                        </>
                      ) : (
                        <>
                          <DetailField label="Buyer GSTIN" value={activePo.buyerGstin} />
                          <DetailField label="Buyer" value={activePo.buyerName} isMonospace={false} />
                        </>
                      )}
                    </dl>
                  </Section>

                  {sapOrder && (
                    <Section icon={Building} title="Parties">
                      <div className="grid gap-3 md:grid-cols-3">
                        <SapParty title="Buyer" icon={Building} party={sapOrder.buyer} />
                        <SapParty title="Ship to" icon={MapPin} party={sapOrder.shipTo} />
                        <SapParty title="Supplier" icon={Factory} party={sapOrder.vendor} />
                      </div>
                    </Section>
                  )}
                </div>
              )}

              {/* TAB 2: Send shipment */}
              {activeDetailTab === 'create_asn' && asnOn && (
                canShip(activePo) ? (
                  <NoticeCard
                    icon={Truck}
                    title={isToAcknowledge(activePo) ? (ackOn ? 'Confirm this order by shipping it' : 'Ship this order') : 'Send the rest of this order'}
                    text={isToAcknowledge(activePo)
                      ? (ackOn ? 'Your first shipment also acknowledges the order. Its open lines start selected.' : 'Its open lines start selected.')
                      : 'The lines still open on this order start selected.'}
                    action={<Button onClick={() => openAsnWizard(activePo)}>Create ASN for this order</Button>}
                  />
                ) : (
                  <NoticeCard
                    icon={ClipboardCheck}
                    title="Nothing left to ship"
                    text={isToAcknowledge(activePo)
                      ? 'This order has no goods to ship. Services are confirmed by your buyer in SAP.'
                      : 'Every line of this order has been shipped or received.'}
                  />
                )
              )}

              {/* TAB: Invoicing plan */}
              {activeDetailTab === 'invoice_plan' && (
                <InvoicePlanPanel po={activePo} canManage={canManagePlans} canPropose={canProposePlan} />
              )}

              {/* TAB 3: Delivery status */}
              {activeDetailTab === 'grn_status' && (
                <div className="space-y-6">
                  {(() => {
                    // Every shipment sent against this order, newest first —
                    // an order can ship in parts, and a cancelled shipment
                    // stays in the list as history.
                    // A shipment can carry lines of several orders, so it is
                    // this order's if any of its lines is.
                    const onThisOrder = (a) => a.poId === activePo.id || (a.items || []).some(item => item.poId === activePo.id);
                    const poAsns = cleanAsns.filter(onThisOrder);
                    if (!poAsns.length) return null;
                    // A line of another order on the same shipment is named
                    // with its order, so the quantities are not read as this one's.
                    const lineSummary = (asn, field) => (asn.items || [])
                      .map(item => `${item.poId && item.poId !== activePo.id ? `${poNumberOf(item, cleanPOs)}/` : ''}${item.line}: ${item[field] ?? '—'}`)
                      .join(' · ');
                    const shipmentColumns = [
                      { key: 'id', header: 'Shipment', mono: true, primary: true },
                      { key: 'status', header: 'Status', render: (asn) => <StatusBadge label={asn.status} tone={ASN_STATUS_TONE[asn.status]} /> },
                      { key: 'shipDate', header: 'Dispatched', render: (asn) => displayDate(asn.shipDate) },
                      // SAP's own inbound delivery number, once SAP has made
                      // one (ADR-0049). Blank is the honest answer on a
                      // connection that does not create deliveries.
                      {
                        key: 'sapInboundDelivery',
                        header: 'SAP delivery',
                        render: (asn) => (asn.sapInboundDelivery
                          ? <span className="mono">{asn.sapInboundDelivery}</span>
                          : <span className="text-fg-subtle" title="SAP has no inbound delivery for this shipment">—</span>),
                      },
                      { key: 'shipped', header: 'Shipped (line: qty)', render: (asn) => <span className="mono">{lineSummary(asn, 'shippedQuantity')}</span> },
                      {
                        key: 'received',
                        header: 'Received',
                        render: (asn) => {
                          if (asn.status !== 'Received') return <span className="text-fg-subtle">—</span>;
                          const short = (asn.items || []).some(item => (item.receiptVariance || 0) !== 0);
                          return (
                            <span className={`mono ${short ? 'text-danger' : ''}`} title={short ? 'SAP received a different quantity from what was shipped' : undefined}>
                              {lineSummary(asn, 'receivedQuantity')}
                            </span>
                          );
                        },
                      },
                      { key: 'ewayBillNo', header: 'E-way bill', render: (asn) => <span className="mono">{asn.ewayBillNo || '—'}</span> },
                      { key: 'documents', header: 'Files', align: 'right', render: (asn) => <span className="mono">{(asn.documents || []).length || '—'}</span> },
                    ];
                    return (
                      <Section icon={Truck} title="Shipments">
                        <DataTable
                          caption="Shipments"
                          className={DETAIL_TABLE}
                          columns={shipmentColumns}
                          rows={poAsns}
                          getRowId={(asn) => asn.id}
                          rowLabel={(asn) => asn.id}
                          inlineActions={(asn) => (asnOn && cancelASN && (asn.status === 'Submitted' || asn.status === 'In Transit') ? (
                            <Button size="sm" variant="ghost" onClick={() => setCancellingAsn(asn)}>Cancel</Button>
                          ) : null)}
                        />
                        {poAsns.some(a => a.status === 'Cancelled' && a.cancelReason) && (
                          <ul className="mt-2 space-y-1 text-xs text-fg-subtle">
                            {poAsns.filter(a => a.status === 'Cancelled' && a.cancelReason).map(a => (
                              <li key={a.id}><span className="mono">{a.id}</span> cancelled: {a.cancelReason}</li>
                            ))}
                          </ul>
                        )}
                      </Section>
                    );
                  })()}
                  {cancellingAsn && (
                    <CancelShipmentDialog
                      asn={cancellingAsn}
                      onClose={() => setCancellingAsn(null)}
                      onCancel={(reason) => cancelASN(activePo.id, cancellingAsn.id, reason)}
                    />
                  )}
                  {(() => {
                    const grn = cleanGrns.find(g => g.poId === activePo.id);
                    if (!grn) {
                      if (activePo.status === 'Dispatched') {
                        return (
                          <NoticeCard
                            icon={Truck}
                            title="Shipment sent."
                            text="Your buyer confirms the delivery once the goods are checked in. The delivery receipt appears here then."
                          />
                        );
                      }
                      if (['Delivered', 'Invoiced', 'Paid'].includes(activePo.status)) {
                        return (
                          <NoticeCard
                            icon={PackageCheck}
                            title="Goods received — receipt details not synced yet."
                            text="Your buyer has received this order in SAP. The delivery receipt appears here once it has synced."
                          />
                        );
                      }
                      return (
                        <NoticeCard
                          icon={Truck}
                          title="No delivery confirmed yet."
                          text="Send your shipment details first — the delivery receipt appears once your buyer checks the goods in."
                        />
                      );
                    }

                    // Inspected lines only: a receipt read from SAP carries no
                    // inspection result, and must not say it was checked and
                    // accepted (issue #351).
                    const inspectedLines = (grn.items || []).filter(isInspected);
                    return (
                      <Section
                        icon={PackageCheck}
                        title="Delivery receipt"
                        description={inspectedLines.length
                          ? 'Checked by your buyer’s receiving team.'
                          : 'Received by your buyer. No inspection result has been reported.'}
                        actions={<StatusBadge label={grn.invoiceSubmitted ? 'Invoiced' : 'Awaiting invoice'} tone={grn.invoiceSubmitted ? 'done' : 'progress'} />}
                      >
                        <dl className="card mb-6 grid gap-x-8 gap-y-4 p-5 grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
                          <DetailField label="Receipt number" value={grnNumber(grn)} />
                          <DetailField label="Received on" value={displayDate(grn.postingDate)} isMonospace={false} />
                          <DetailField label="Received by" value={grn.receivedBy || 'Receiving team'} isMonospace={false} />
                          <DetailField label="Purchase order" value={poNumber(activePo)} />
                          <DetailField label="Inspection" value={inspectionBadge(inspectedLines)} isMonospace={false} />
                        </dl>

                        <section>
                          <h3 className="mb-3 text-base font-semibold text-fg">Items received and inspection result</h3>
                          <DataTable
                            caption="Items received"
                            className={DETAIL_TABLE}
                            columns={receivedColumns(grn)}
                            rows={(grn.items || []).filter(Boolean)}
                            getRowId={(item, i) => item.line || i}
                            rowLabel={(item) => `line ${item.line}`}
                            maxHeight="560px"
                            empty="No lines on this receipt."
                          />
                        </section>
                      </Section>
                    );
                  })()}
                </div>
              )}
            </div>
          </div>
        )}

      </div>
    </ErrorBoundary>
  );
}
