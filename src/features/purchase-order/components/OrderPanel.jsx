'use client';

import { AlertCircle, ArrowUpRight, Loader2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { displayDate } from '@/lib/displayDate';
import { poNumber } from '@/lib/docNumbers';
import { isToAcknowledge } from '../orderStage';
import OrderProgress from './OrderProgress';

// The order selected in the list, beside it: what it is worth, where it is,
// its lines and the parties, and the one step to take next. Everything else
// (tax, receipts, shipments, the invoicing plan) is on the full order page.
//
// `sapOrder` is the order as SAP reports it (useSapOrderDetail); until it has
// answered, or when it cannot, the portal's own copy is what shows.

const money = (value) => Number(value || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function Fact({ label, children, tone }) {
  return (
    <div className="min-w-0">
      <dt className="text-sm text-fg-muted">{label}</dt>
      <dd className={`break-words text-[15px] font-semibold ${tone || 'text-fg'}`}>{children || '—'}</dd>
    </div>
  );
}

const addressOf = (party) => [
  party?.street,
  party?.street2,
  [party?.city, party?.state, party?.postalCode].filter(Boolean).join(', '),
].filter(Boolean);

function Party({ title, party, note }) {
  return (
    <div className="min-w-0">
      <h3 className="text-sm font-semibold text-fg">{title}</h3>
      <address className="mt-1.5 text-sm leading-relaxed not-italic text-fg-muted">
        <span className="block text-[14.5px] font-semibold text-fg">{party?.name || '—'}</span>
        {addressOf(party).map((line) => <span key={line} className="block">{line}</span>)}
        <span className="mt-1 block">GSTIN <span className="mono text-fg">{party?.gstin || '—'}</span></span>
        {note && <span className="mt-2 block text-accent-text">{note}</span>}
      </address>
    </div>
  );
}

// SAP leaves the postal code off some ship-to records, so it is not compared.
const sameParty = (a, b) => ['name', 'street', 'street2', 'city', 'state', 'gstin']
  .every((key) => String(a?.[key] || '').trim().toLowerCase() === String(b?.[key] || '').trim().toLowerCase());

export default function OrderPanel({
  po, lines, plants, kindLabel, status, sapState, sapOrder, sapDetailStatus,
  canShip, shipLabel, sapDelivery, onShip, onOpenFull, onClose, acknowledgesOnShip = true,
}) {
  const currency = sapOrder?.currency || po.currency || 'INR';
  const net = lines.reduce((sum, line) => sum + (Number(line?.netValue) || 0), 0);
  const shipToSame = Boolean(sapOrder) && sameParty(sapOrder.buyer, sapOrder.shipTo);

  return (
    <aside aria-label={`Order ${poNumber(po)}`} className="relative divide-y divide-border rounded-tile border border-border bg-surface shadow-card lg:h-full lg:overflow-y-auto lg:overscroll-contain">
      <div className="px-5 py-4">
        <div className="flex items-center gap-2">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2.5 gap-y-1">
            <h2 className="text-[19px] font-semibold whitespace-nowrap text-fg">{`PO ${poNumber(po)}`}</h2>
            {status}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close order"
            className="-mr-1 grid size-9 shrink-0 cursor-pointer place-items-center rounded-full border border-border bg-surface text-fg hover:bg-hover"
          >
            <X className="size-4" strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>
        <p className="mt-3.5 mb-4 flex flex-wrap items-baseline gap-x-3">
          <span className="text-[28px] leading-9 font-bold tracking-tight tabular-nums text-fg">
            {`${currency === 'INR' ? '₹' : `${currency} `}${money(net)}`}
          </span>
          <span className="text-sm text-fg-muted">{currency} · {lines.length} {lines.length === 1 ? 'line' : 'lines'} · {kindLabel}</span>
        </p>
        {po.sapOnly && (
          <p className="mt-2 text-sm text-fg-muted">
            Read-only: your buyer raised this in SAP and the portal has not recorded it yet.
          </p>
        )}
        <div className="flex gap-2.5">
          {canShip && <Button size="lg" className="flex-1" onClick={onShip}>{shipLabel}</Button>}
          <Button size="lg" variant="secondary" className={canShip ? '' : 'flex-1'} onClick={onOpenFull}>
            View full order <ArrowUpRight className="size-4" strokeWidth={1.5} aria-hidden="true" />
          </Button>
        </div>
        {acknowledgesOnShip && isToAcknowledge(po) && !po.sapOnly && (
          <p className="mt-2 text-xs text-fg-muted">
            {canShip
              ? 'Sending the first shipment also acknowledges the order.'
              : 'Nothing to ship on this order. Services are confirmed by your buyer in SAP.'}
          </p>
        )}
      </div>

      <div className="px-5 py-4">
        <OrderProgress po={po} labels="all" />
        {sapDelivery}
      </div>

      <div className="px-5 py-4">
        {sapDetailStatus === 'loading' && (
          <p className="mb-3 flex items-center gap-2 text-xs text-fg-muted" role="status">
            <Loader2 className="size-3.5 animate-spin" strokeWidth={1.5} aria-hidden="true" /> Reading this order from SAP…
          </p>
        )}
        {sapDetailStatus === 'error' && (
          <p className="mb-3 flex items-center gap-2 text-xs text-fg-muted" role="status">
            <AlertCircle className="size-3.5" strokeWidth={1.5} aria-hidden="true" /> Could not read this order from SAP. Showing the portal&apos;s copy.
          </p>
        )}
        <dl className="grid grid-cols-2 gap-x-6 gap-y-4">
          <Fact label="Order date">{displayDate(sapOrder?.poDate || po.createdDate)}</Fact>
          {sapOrder
            ? <Fact label="Last changed">{displayDate(sapOrder.lastChangedOn)}</Fact>
            : <Fact label="Buyer">{po.buyerName}</Fact>}
          <Fact label="Buying company · Plant">{[sapOrder?.companyCode || po.companyCode, plants].filter(Boolean).join(' · ')}</Fact>
          {sapOrder && <Fact label="Created by">{sapOrder.createdBy}</Fact>}
          {sapOrder?.grossAmount != null && <Fact label="Gross value">{`${money(sapOrder.grossAmount)} ${currency}`}</Fact>}
          <Fact label="In SAP" tone={sapState === 'Confirmed' ? 'text-success' : null}>{sapState}</Fact>
        </dl>
      </div>

      <section className="px-5 py-4">
        <h3 className="mb-3 text-sm font-semibold text-fg">Line items</h3>
        {lines.length ? (
          <div className="overflow-x-auto rounded-xl border border-border">
            <table className="w-full [&_:is(th,td)]:px-3! [&_th]:bg-accent-tint/50! [&_th]:py-2.5! [&_td]:py-3! [&_td]:text-sm!">
              <caption className="sr-only">Lines of this order</caption>
              <thead>
                <tr><th>Line</th><th>Material</th><th className="text-right">Qty</th><th className="text-right">Value</th></tr>
              </thead>
              <tbody>
                {lines.map((line, i) => (
                  <tr key={line.line || i}>
                    <td className="mono">{line.line}</td>
                    <td>{line.description || line.materialCode || '—'}</td>
                    <td className="mono text-right whitespace-nowrap">{line.quantity} {line.uom || 'EA'}</td>
                    <td className="mono text-right">{money(line.netValue)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className="text-sm text-fg-muted">This order has no lines.</p>}
      </section>

      {sapOrder && (
        <div className="grid gap-x-6 gap-y-4 px-5 py-4 sm:grid-cols-2">
          <Party
            title={shipToSame ? 'Buyer & ship-to' : 'Buyer'}
            party={sapOrder.buyer}
            note={shipToSame ? 'Ship-to same as buyer' : null}
          />
          <Party title={`Supplier${sapOrder.vendor?.code ? ` · ${sapOrder.vendor.code}` : ''}`} party={sapOrder.vendor} />
          {!shipToSame && <Party title="Ship to" party={sapOrder.shipTo} />}
        </div>
      )}
    </aside>
  );
}
