// A supplier opening their RFQs asks SAP, there and then, whether it has
// issued them anything new — the same per-vendor sweep the job worker runs
// (jobs/handlers/sweepQuotations.js), on demand.
//
// Why: an RFQ is a portal row before it can be quoted on, and the worker is
// the only other thing that creates one. Its cadence is adaptive — a vendor
// with no open order and no recent activity is polled hourly, backing off to
// once a day — and if the worker is down nothing arrives at all. Purchase
// orders never had this gap: the PO screen reads SAP live (GET
// /pos/sap-status). So a supplier could see an order SAP raised this morning
// and not the RFQ raised beside it.
//
// Bounded three ways, so a slow or absent SAP never costs the list:
//   - at most once per vendor per MIN_INTERVAL_MS (per API process);
//   - one sweep in flight per vendor — a second caller waits on the first;
//   - the list waits at most BUDGET_MS; a slower sweep finishes in the
//     background and its RFQs show on the next load.
// Failures are logged and swallowed: the list answers from the database.
const { prisma } = require('../db/prisma');
const { getSapAdapterForClient } = require('../sap');
const { sweepOneVendor } = require('../jobs/handlers/sweepQuotations');
const logger = require('../utils/logger');

const MIN_INTERVAL_MS = 60_000;
const BUDGET_MS = 5_000;

const lastStarted = new Map();
const inFlight = new Map();

const waitAtMost = (promise, ms) => {
  let timer;
  const timeout = new Promise((resolve) => { timer = setTimeout(resolve, ms); });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
};

const discoverSupplierRfqs = async ({ clientId, vendorId, budgetMs = BUDGET_MS, now = Date.now() } = {}) => {
  if (!clientId || !vendorId) return;
  const key = `${clientId}:${vendorId}`;

  const running = inFlight.get(key);
  if (running) return waitAtMost(running, budgetMs);
  if (now - (lastStarted.get(key) || 0) < MIN_INTERVAL_MS) return;
  lastStarted.set(key, now);

  const run = (async () => {
    const vendor = await prisma.vendor.findFirst({ where: { vendorId } });
    // No SAP code, nothing SAP could answer about — the worker skips these too.
    if (!vendor?.sapVendorCode) return;
    const adapter = await getSapAdapterForClient(clientId);
    await sweepOneVendor({ clientId, vendor, adapter });
  })()
    .catch((error) => {
      logger.warn(`[rfq] on-demand SAP RFQ discovery failed for vendor ${vendorId}: ${error.message}`);
    })
    .finally(() => inFlight.delete(key));

  inFlight.set(key, run);
  return waitAtMost(run, budgetMs);
};

// Tests only: forget the throttle between cases.
const resetDiscoveryThrottle = () => { lastStarted.clear(); inFlight.clear(); };

module.exports = { discoverSupplierRfqs, resetDiscoveryThrottle, MIN_INTERVAL_MS, BUDGET_MS };
