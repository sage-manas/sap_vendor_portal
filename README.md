# VendorConnect — SAP Vendor Portal

A multi-tenant supplier portal for companies that buy through SAP. It covers the
procure-to-pay cycle: supplier registration → RFQ and bidding → award → purchase
order → shipment notice (ASN) → goods receipt → invoice → payment.

Three front ends share one Next.js app:

| Address | For | Roles |
|---|---|---|
| `/` | suppliers | `vendor` |
| `/workspace` | the buying company's back office | `client_admin`, `buyer`, `finance` |
| `/platform` | platform operators | `super_admin`, `sap_manager` |

SAP is reached through one adapter (`backend/sap/`). The `mock` driver simulates
SAP; the `s4_odata` driver talks to a real S/4 system. Each tenant chooses its
driver, and a tenant with no SAP connection gets the mock.

**Read [`PROJECT_CONTEXT.md`](PROJECT_CONTEXT.md) before you change code.** It
is the full guide: architecture, data model, every API endpoint, SAP design and
gotchas. Decisions are in [`DECISIONS.md`](DECISIONS.md); agent rules in
[`AGENTS.md`](AGENTS.md); production setup in
[`SERVER_SETUP_QUICK_READ.md`](SERVER_SETUP_QUICK_READ.md) and `docs/runbooks/`.

## Stack

- Frontend (repo root): Next.js 16, React 19, Tailwind CSS 4. Tests: Vitest, Playwright.
- Backend (`backend/`): Express 5, Socket.io, Prisma 6, PostgreSQL 16. Tests: Jest + Supertest.
- Node 24 (what CI uses).

## Run it locally

You need Node and PostgreSQL 16. `docker compose up -d postgres` starts a
matching database. Without Docker, create a role `sap_portal` (password
`sap_portal_dev`, with `CREATEDB`) and a database `sap_vendor_portal`.

```bash
# backend
cd backend
cp .env.example .env          # the defaults work for local development
npm ci
npx prisma generate           # npm 11.21+ skips Prisma's install script
npx prisma migrate deploy
npm run seed:demo             # demo tenant and accounts (password Demo@12345)
npm run seed:platform-admin -- --email you@example.com   # optional: /platform operator

# frontend (repo root)
cd ..
npm ci
```

Then start three processes, each in its own terminal:

```bash
cd backend && npm run dev        # API on http://localhost:5000
cd backend && npm run dev:jobs   # job worker: goods receipts, invoices, payments
npm run dev                      # web on http://localhost:3000
```

Open <http://localhost:3000/sign-in>. The seed script prints the demo accounts
(a supplier, a client admin, a buyer and a finance user).

Do not skip the job worker: without it, orders never get a goods receipt and
invoices are never paid.

## Tests

```bash
npm test                    # frontend (Vitest)
cd backend && npm test      # backend (Jest); uses its own *_test database
npm run e2e                 # end-to-end (Playwright); uses the test database too
```

On Node 25 or later, run the frontend tests as
`NODE_OPTIONS=--no-experimental-webstorage npm test`. Node's own `localStorage`
otherwise hides the one the tests use.

The backend and end-to-end suites delete every row in their database. They
refuse to run against the development database.
