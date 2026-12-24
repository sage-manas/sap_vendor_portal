# Decisions

Architecture decision records for the VendorConnect SaaS conversion. Newest first.
Each entry: the call, why, and what it costs.

---

## ADR-0052 — Shipment notices and PO acknowledgement are on hold, behind per-workspace switches

**Shipments, purchase orders · 2026-12-24 · Accepted**

**Context.** The manager put the ASN module and PO acknowledgement on hold. Both reach
deep into the order flow (PO stages, goods-receipt matching, `GRN.asnId`), and production
already holds ASNs, so deleting the code or the tables would break other modules and lose
data.

**Decision.**

- **Two settings, off by default.** `features.asn` and `features.poAcknowledgement` in
  `config/tenantSettings.js` (stored in `Client.featureFlags`), set per workspace.
- **The platform's to switch, not the workspace's.** Both are `platformOnly`: the
  workspace settings screen does not list them and its PATCH refuses them. An operator
  with `tenant:manage` switches them on the console's tenant page ("Modules on hold"),
  through `PUT /api/platform/tenants/:clientId` `featureFlags`, which is audited
  (`tenant.updated`).
- **Off closes the API, not just the screen** (ADR-0023's `requireFeature`, 404). ASN off:
  create, change, cancel, approve, reject, retry and drafts. Acknowledgement off:
  `PUT /pos/:id/acknowledge`, and a shipment no longer acknowledges its lines, so no
  `acknowledgement` block goes to SAP.
- **Frozen, not removed.** Existing ASNs stay readable to the supplier and the workspace;
  one waiting for approval stays waiting. `createInboundDelivery` fails with its reason
  instead of calling SAP, and the workspace's Retry sends it once ASN is on again. The
  goods-receipt watch and the SAP sweeps keep running, so PO stages still follow SAP.

**Consequences.** Lifting the hold is a platform operator turning the switches on; no code or data comes back.
While off, an order stays Open until SAP shows a receipt. Test workspaces (`seedClient`,
e2e setup) switch both on; `tests/asn-po-ack-switched-off.test.js` covers them off.

---

## ADR-0051 — The first shipment acknowledges the order; there is no separate acknowledgement step

**Purchase orders · 2026-12-21 · Accepted**

**Context.** ADR-0050 kept acknowledging an order and shipping it as two supplier actions,
and noted that one `zasn/post` call could carry both. The product owner decided on
2026-12-21 that suppliers will not acknowledge separately.

**Decision.**

- **One call.** An ASN's `zasn/post` carries the `shipment` block and, for the lines no
  earlier shipment acknowledged, the `acknowledgement` block (`AsnItem.acknowledges`
  records which). SAP replaces a line's AB rows, so a second shipment of a line sends
  `shipment` only: acknowledging the smaller remainder would overwrite the first promise.
- **One order per ASN.** `zasn/post` takes one order. A new ASN with lines of several is
  refused (`multiple_orders`); one sent before this rule can still be changed, not extended.
- **What the supplier sees** comes from one module, `purchase-order/orderStage.js`:
  nothing shipped is "To acknowledge" (Confirm and ship); some shipped is "Acknowledged ·
  Partially shipped" (Send shipment); all shipped is "Acknowledged · Fully shipped". The
  stored statuses do not change. A stored `Acknowledged` with nothing shipped (from before
  this rule, or after its only ASN was cancelled) reads "To acknowledge".
- **SAP's answer is shown beside the status.** The call is made by a job after submit, so
  the order can read "Acknowledged" before SAP has agreed. `GET /asns` returns
  `sapDelivery` (sending, confirmed, refused with SAP's reason, awaiting approval), and
  `asn:sap_updated` refreshes it.
- **`acknowl_no` is optional.** Given with the first shipment, kept on the order, shown on
  later ones, sent as an empty string when blank.
- `PUT /pos/:id/acknowledge` stays for API callers. No screen uses it.

**Consequences.**

1. A buyer gets no acceptance before goods are on the way. An order a supplier will ship
   in six weeks reads "To acknowledge" for six weeks.
2. Cancelling a line's first shipment releases its acknowledgement in the portal, and the
   next shipment sends it again. SAP keeps the AB rows in between (`zasn/cancel` removes
   only the delivery), and the new ones replace them.
3. An order of services only has nothing to ship, so it stays "To acknowledge" with no
   action until its service entry in SAP moves it on.
4. Both blocks go through or neither does, so SAP must write them in one commit
   (`docs/abap-requests/po-confirmations.md`). Untested against the real endpoint.

---

## ADR-0050 — Acknowledgement and shipment both go to SAP as PO confirmations, through the SAP team's own zasn/post

**SAP integration · 2026-12-21 · Accepted**

**Context.** ADR-0049 built the inbound-delivery write against a contract the portal
wrote (`docs/abap-requests/inbound-delivery.md`), and switched it off until SAP built it.
SAP built something else first: `zasn/post`, which writes confirmation rows to a PO line
(EKES). Tested live on 2026-12-18, LA rows from it create an inbound delivery (confirmed
by the buyer's MM consultant), and AB rows are the standard order acknowledgement.
Meanwhile "Acknowledge PO" was a portal-only record that SAP, MRP and the buyer never
saw. The live endpoint returned no delivery number and had no idempotency key, no delete
and no vendor check.

**Decision.** Use the SAP team's format, and ask for what the portal needs on top of it
(`docs/abap-requests/po-confirmations.md`).

- **One endpoint, two optional blocks.** `acknowledgement` (AB rows plus EKPO-LABNR) and
  `shipment` (LA rows, which create the delivery). They stay two separate user actions,
  so the portal sends one block per call. Combining them in one call was considered and
  is supported by the request shape, but has no button yet.
- **`poAcknowledge`, a new contract method.** It is `needsLiveDocument`, so conformance
  skips it. SAP replaces a line's AB rows rather than adding to them, so it is safe to
  repeat. `acknowledgePO` calls SAP first and changes the order only on success; a
  refusal leaves it Open and shows SAP's sentence. Lines are optional in the request,
  but a connection with a path needs them (an AB row has a date, and the portal holds no
  delivery date for a PO line), so a body-less acknowledgement there is a 400.
- **Portal record where SAP cannot take it:** no `poAcknowledgePath`, an `ecc_rfc`
  connection (not_implemented), an order with no SAP number yet, or a vendor with no SAP
  code. The response says which with `sap.sent`.
- **The inbound-delivery methods keep their ADR-0049 behaviour** and change only the
  wire format. The idempotency key moves from `PORTAL_ASN` to `shipment.portal_asn`,
  `DELIVERY` is still required on success, and delete goes to `zasn/cancel`.
- **One order per delivery.** `zasn/post` takes one PO and the portal keeps one delivery
  per shipment, so a shipment across several orders is not sent (`multiple_orders`) and
  stays a portal record.
- **Warnings are not failures.** This envelope reports SAP's BAPIRET2 list in `MESSAGES`,
  with W rows on successes ("next workday is 21.12.2026"). Only E and A fail a call. W
  text is returned to the caller.

**Consequences.**

1. The shipment request no longer carries the invoice number, vehicle, e-way bill or
   bill of lading. `zasn/post` has no fields for them, so LIKP-LIFEX and the transport
   fields stay empty unless SAP adds them. This drops ADR-0049's decision D1 until then.
2. A delivery can't be changed through the portal: `inboundDeliveryChangePath` stays
   blank, so the supplier cancels and resends.
3. Re-acknowledging after the order is Acknowledged is not offered yet, although SAP's
   replace rule would make it safe.
4. Untested against the real endpoints, like ADR-0049. The tests pin the format SAP
   answered with on 2026-12-18 plus the fields asked for.

---

## ADR-0049 — A shipment notice becomes an inbound delivery in SAP, through an endpoint switched off until it exists

**SAP integration · 2026-11-20 · Accepted**

**Context.** `sap/contract.js` said, as a rule: *"There is no deliveryCreate: the portal
does not write an inbound delivery into SAP."* An ASN was a portal record, and the goods
receipt was found by polling SAP's PO/GRN ledger on the purchase-order number. That was
workable while an order could take one shipment. Once orders ship in parts (the ASN
lifecycle change), a receipt on a line no longer says which shipment it was for, and the
portal can only guess by date and elimination. Separately, the warehouse has no advance
notice: SAP learns of the goods when they arrive. The user confirmed on 2026-11-20 that the
SAP team can expose the endpoints needed.

**Decision.** Create the delivery in SAP, and do it the way ADR-0042 allowed asset POs:
SAP issues the number, and the portal never invents one.

- Two contract methods, `inboundDeliveryCreate` (`createsDocument`) and
  `inboundDeliveryCancel` (a new `deletesDocument` flag), against custom Z endpoints whose
  contract is written up in `docs/abap-requests/inbound-delivery.md`. The conformance
  runner skips both. The three skip flags are now read through one predicate,
  `isUnsafeToExercise`, because spelling them out at each site is exactly how two tests
  ended up counting the old two flags when a third arrived.
- **Off until configured.** The S/4 driver has no default path for either endpoint. With
  none set, it sends nothing, logs nothing, and answers `{ created: false }`, so the
  shipment stays a portal record exactly as before. Throwing `not_implemented` was the
  alternative, and it was rejected: the adapter writes every thrown call into the tenant's
  SAP log as FAILED, so every shipment would have shown a failed SAP call that was never
  made.
- **Asynchronous create, synchronous delete.** `submitASN` enqueues `createInboundDelivery`,
  because a slow SAP must not stop a supplier recording a dispatch. `cancelASN` calls
  delete *before* cancelling, and refuses (502, or 409 when the connection cannot delete)
  rather than leave SAP expecting a truck the portal says is not coming. The SAP call is
  made before the PO row lock is taken, never under it.
- **Idempotent on the ASN id.** The create request carries the portal ASN id
  (`PORTAL_ASN`), which the endpoint keeps in its Z-table ZVP_ASN_HDR and answers a repeat
  of with the existing delivery. That is what makes a retried job safe, and it is what lets
  the job undo a delivery it created while the supplier was cancelling. LIKP-LIFEX carries
  the supplier's invoice number instead, as the ASN design doc sets it (decision D1): MIGO
  shows LIFEX as the delivery note, and that is the number stores staff match the paper to.
- **`ASN.sapInboundDelivery` is the delivery SAP holds now.** It is cleared when the
  delivery is deleted. The number survives in the SAP log and the `asn.cancelled` audit
  entry.
- **Receipts match on the delivery where SAP reports one.** The ABAP ask adds `INB_DELIVERY`
  (MSEG-VBELN_IM) to each receipt row. Where present, a receipt naming a delivery is only
  ever that delivery's shipment's, and the sweep links a second MIGO posting against the
  same delivery to its ASN instead of leaving it unlinked. Where absent, the elimination rule
  stands.
- The ASN's `sapSyncState` still tracks the goods receipt, not the delivery. A delivery that
  fails to create shows on the jobs board. The goods-receipt watch carries on regardless.

**Consequences.**

1. **A third document-creating write.** It follows the asset-PO precedent (SAP's number,
   SAP-first, never conformance-run), and does not widen it to material POs.
2. **Nothing is live until the ABAP work lands and someone sets the two connection paths.**
   Until then this is code that does nothing on a real tenant. That is deliberate, and it
   is also untested against a real system: the contract tests pin the shape we *asked
   for*, not one SAP has answered with. Expect a fix-up when the real responses arrive, as
   with ADR-0041.
3. **Delete has a window.** If SAP deletes the delivery and the cancel transaction then
   fails, the delivery is gone while the ASN stays open. Retrying the cancel is safe,
   because delete is idempotent. Running the SAP call inside the lock would close the
   window at the cost of holding a row lock across HTTP.
4. **The mock driver now issues delivery numbers**, the same way it already issues MIGO
   numbers. Only a tenant that selected the `mock` driver ever sees one.

---

## ADR-0048 — A KPI is labelled after its status group, not after the word "open"

**Integrity · 2026-10-21 · Accepted**

**Context.** "Open orders" named three different sets of purchase orders. The supplier's
Overview counted `Open + Acknowledged`; the same supplier's Reports page counted those plus
`Dispatched + Delivered`; the tenant workspace overview counted `Open + Acknowledged` again.
So one supplier, on two tabs of the same portal, read two different "Open orders" numbers
with nothing on either screen explaining the difference (issue #288). Reports also filtered
on a `Cancelled` status, which the `PoStatus` enum has never had, so that filter matched
nothing and always had.

Both counts are legitimate — "what do I have to act on?" and "how much have I still to
bill?" are different questions a supplier genuinely asks. The defect was not that there
were two numbers; it was that one word was doing duty for both.

**Decision.** `config/statuses.js` names four PO groups — `PO_AWAITING_SUPPLIER`
(Open, Acknowledged), `PO_IN_FLIGHT` (Dispatched, Delivered), `PO_NOT_INVOICED` (the union)
and `PO_CLOSED` (Invoiced, Paid) — and every count, filter and KPI reads one of them by
name. The screens are labelled by meaning: **"Awaiting you"** on the Overview, **"Not yet
invoiced"** on Reports. `GET /api/dashboard/summary` renames `pos.inFlightCount`/
`inFlightValue` to `notInvoicedCount`/`notInvoicedValue` to match, since the old names said
"in flight" about a group that included orders not yet acknowledged. `src/lib/documentStatus.js`
mirrors the groups for render-time filters, and its test fails if the two files drift.

The `Cancelled` filter is deleted rather than backed by a new enum value: an order SAP no
longer lists is marked with `sapDeletedAt` by `sweepPurchaseOrders`, so cancellation is a
column in this system, not a status.

**Cost.** A breaking rename in the summary payload, which is acceptable because the field's
old name was itself part of the bug. Two tiles that used to show the same word now show
different words, which will read as a change to anyone who had learned to ignore the
discrepancy. And four groups is more vocabulary than two: the guard is that
`documentStatus.test.js` asserts the groups partition the enum, so a new PO status cannot be
added without landing in exactly one side of it.

---

## ADR-0047 — A figure a supplier reads is counted in the database, not in the browser

**Integrity · 2026-10-19 · Accepted**

**Context.** Every number on the supplier's Overview and Reports screens was computed in
render from `state.pos` / `state.invoices` / `state.payments` / `state.grns` / `state.rfqs`.
Those arrays hold **one page** of their list endpoints — the hooks called them with no
`limit`, so each held the server's default twenty rows. "Open orders", "To invoice",
"Awaiting payment", the order pipeline, the invoiced-and-paid chart, total and open order
value, order value by month/material/plant, the invoice ageing buckets, MSME overdue, GST
invoiced, TDS, the ledger running balance **and every CSV export** were therefore functions
of page size. A supplier with twenty-one documents of any kind read figures covering twenty
of them, and the screens said nothing — the KPI card above a table agreed with the file
exported from it, because both came from the same truncated array (issue #280). The older
documents were also simply unreachable: the tables paginate client-side over the page they
were handed.

The tempting fix is to ask for more rows. It is not a fix: it moves the cliff, and a
threshold that nobody can see is exactly what went wrong. The honest division is that a
*total* is a question for the database and a *row* is a question for a list.

**Decision.** `GET /api/dashboard/summary` answers every headline figure, computed with
`count`/`aggregate`/`groupBy` in `services/supplierSummary.service.js`, vendor-scoped by
`withVendorScope` (tenant-wide for staff, with `scope` naming which). The supplier screens
render it and **no longer aggregate the arrays at all** — the replaced code is deleted, not
left beside it, so there is one source of truth. A figure the summary has not answered yet
renders as a skeleton, never as a partial total. The four report CSVs became server
endpoints (`controllers/reportExport.controller.js`) that write every matching row. Status
groupings moved into `config/statuses.js` (`INVOICE_OPEN`, `PO_IN_FLIGHT`, …), mirrored for
render-time filters in `src/lib/documentStatus.js` with a test that fails if the two drift.
Where a view genuinely needs the documents — the ageing and ledger tables, the lists —
`lib/fetchAllPages.js` pages to exhaustion and reports `truncated` at its ceiling rather
than returning a first page as if it were everything.

**Consequences.** A supplier's figures no longer change meaning as their document count
crosses a page boundary, and `tests/supplier-summary.test.js` pins each one against a
direct Prisma aggregate over 25 documents of each kind. Two costs, both accepted. (1) The
screens now depend on one more endpoint: if it fails, figures are absent rather than
wrong — the deliberate trade. (2) `fetchAllPages` is interim. Server pagination driving the
tables (`page`/`limit` with `pagination.total` rendered) is the right shape and is a change
to four large views; option (b) of the issue's plan was taken for now, and the ceiling is
explicit instead of accidental. The by-month/by-material/by-plant breakdowns read a narrow
line-item projection and reduce in JS, because Prisma cannot `groupBy` across a relation —
still the whole set, bounded by one supplier's history.

---

## ADR-0046 — A request that names no workspace resolves to no workspace, in both tenancy modes

**Tech debt · 2026-10-15 · Accepted** — amends ADR-0004, completes ADR-0044

**Context.** ADR-0004 gave `utils/resolveClient.js` a terminal fallback: `DEFAULT_CLIENT_SLUG
|| 'legacy'`. That was correct when there was one deployment and one tenant in it. Under
multi-tenancy it means a request that named no workspace — no `PORTAL_BASE_DOMAIN`, no usable
subdomain, no dev header — is answered with whichever tenant holds the `legacy` slug. An
operator who configured neither variable got a portal that booted cleanly and quietly routed
every signed-out visitor, and every self-registration, into one specific tenant. ADR-0044's
`account` mode already modelled the honest answer (`{ slug: null, source: 'none' }`); the
`subdomain` path could not express it.

**Decision.** Drop the `|| LEGACY_CLIENT_SLUG` default. With `DEFAULT_CLIENT_SLUG` unset,
`realmFromRequest` returns `{ slug: null, source: 'none' }`; set, it returns
`{ slug, source: 'default' }` as before. `GET /api/auth/workspace` answers `workspace: null`
on an unnamed realm in either mode and reports which mode answered, and `validateEnv` warns
at boot when `subdomain` tenancy has neither variable configured. `LEGACY_CLIENT_SLUG` stays
exported: the seed and migration paths name that tenant deliberately.

**Consequences.** A deployment that wants the old behaviour opts in by naming the slug, where
an operator reading the environment can see it. One that does not gets 404 "Unknown workspace"
on registration and login — a loud failure in place of a silent misdirection — with a boot
warning that points at the cause. The Jest suite pins `DEFAULT_CLIENT_SLUG=legacy`
(`tests/env.js`), as CI already did, because ~a dozen call sites reach the fallback.

---

## ADR-0045 — An operator's TOTP code is single-use, and verification is guarded like a login

**Security · 2026-10-13 · Accepted**

**Context.** ADR-0016 made the platform console two-step: the password mints a half-session,
and only `POST /platform/auth/mfa/verify` mints the token `requireMfa` accepts. The password
half had the protections an attack surface gets — a per-account lockout
(`middleware/accountGuard.js`) and an `operator.login_failed` audit entry per wrong guess.
The code half had neither. It is the weaker of the two to attack: six digits, no rate limit,
and reachable with nothing but a stolen or reset password. Ten thousand requests cover the
space of a 6-digit code, and nothing recorded that they had been made. Separately,
`totp.verifyToken` answered only "is this code valid", so a code stayed usable for every
request inside its ±1-step window — a code read over someone's shoulder, phished, or
captured by a proxy could be spent a second time by whoever got there first (issue #246).

**Decision.** Three changes, all on the verify endpoint:

- **A per-operator lockout.** `guards.platformMfaVerify`, mounted after `protectPlatform`, so
  the identifier is the operator the half-session names, not anything the body claims. Three
  free attempts, then progressive delay, then a 15-minute lock at five — tighter than
  login's ten, because someone reading a code off their phone does not need ten tries.
- **Every failure is audited** as `operator.mfa_failed`, with a `reason` of `invalid_code` or
  `code_already_used`. The code itself is never recorded.
- **One code, one verification.** `totp.matchCounter` now returns *which* step a code
  belongs to, and `platform_users.mfaLastStepAt` remembers the last step accepted. A code
  from that step or earlier is refused. The write is a conditional `updateMany` whose
  condition *is* the replay check, so two requests carrying the same code cannot both pass
  it; the loser updates nothing. The marker is cleared whenever the secret changes
  (enrolment, and a super admin's MFA reset).

**What it costs.** A replayed code answers with the same message as a wrong one — the
distinction is in the `reason` field and the audit trail, not the message, because to whoever
is replaying it "spent" and "wrong" should look alike. The lockout is lockable: an attacker
holding a valid password can lock that operator out of the console for fifteen minutes by
failing five codes. That is the standard account-lockout trade (see `accountGuard`'s own
note), it is bounded, and it touches one operator; another operator's lock has no effect on
anyone else. And an operator who genuinely needs to sign in twice inside thirty seconds must
wait for the next code.

---

## ADR-0044 — Tenancy by account is an opt-in mode; the subdomain stays the default

**Deployment · 2026-10-12 · Accepted**

**Context.** ADR-0028 made the hostname the front door: `acme.<PORTAL_BASE_DOMAIN>` is Acme's
workspace, and nothing else may choose one. The cost it named was wildcard DNS and a
wildcard certificate before a second tenant can be onboarded. A first real deployment met
it: onboarding a demo tenant needed a DNS record, a certificate, an nginx `server_name` and a
CORS origin per tenant, none of which the operator could do from the console. The same read
of the code showed the hostname was doing less than ADR-0028 implied. Login has always found
the tenant from the *account* (the `clientId` on the Vendor or User row), and the
cross-tenant refusal at a subdomain is a belt on top of that, not the thing that isolates
tenants — every query is scoped by the tenant context the session token binds (ADR-0001).
Transactional email already links to the single `FRONTEND_URL`, so in subdomain mode a new
tenant administrator's first sign-in link led to an address that answers 404.

**Decision.** `PORTAL_TENANCY_MODE` is `subdomain` (unset means this; unchanged in every
respect) or `account`. Under `account`:

- The hostname is not read, and neither is `x-client-slug`. One address serves every tenant.
- **Login** needs no workspace. The account names its own, and the response carries that
  workspace's public face so the sign-in screen can remember it.
- A tenant's administrator shares `/sign-in?workspace=<slug>` and `/sign-up?workspace=<slug>`.
  The slug picks only two things for a signed-out visitor: whose branding is shown, and which
  tenant a **self-registration** lands in. It authorises nothing: an account arriving through
  another tenant's link still signs in to its own.
- `GET /api/auth/workspace` with no link answers 200 `{ workspace: null, tenancy: 'account' }`,
  not 404, so the platform's own sign-in works and the sign-up screen can say that
  registration starts from a link. A link to an unknown or suspended tenant is still the same
  404 as before.
- Registration with no link answers 404 and creates nothing. Invitations are unaffected —
  the invitation token already names the tenant.
- `PORTAL_BASE_DOMAIN` is no longer required in production. An unrecognised mode value stops
  the boot rather than falling back to the other model.

**What this does not weaken.** Tenant isolation after sign-in is untouched: the session token
binds the tenant, and every model is scoped by it. Email addresses are already unique across
the platform (ADR-0002, `assertEmailAvailable`), so "the account decides" is unambiguous. The
slug in a link is public by design — it appears in a URL the tenant hands out — and is
validated against the provisioning pattern before use.

**What it costs.** Two things are given up, both deliberately. The address no longer proves
which company a visitor meant, so a supplier who mistypes a link signs in to their own
workspace instead of being refused at the wrong one. And whether a given slug exists is
visible to anyone who tries it (200 versus 404 on the workspace endpoint), where under
subdomains DNS made that visible anyway. A tenant that wants a branded address of its own
(a custom domain) is still not supported, in either mode.

---

## ADR-0043 — One supplier login per buyer relationship, confirmed for go-live

**Go-live readiness · 2026-10-06 · Accepted**

**Context.** ADR-0039 fixed #67 by making `Vendor.gstin` unique per tenant, so one real
company can be onboarded by any number of buyer tenants. It deliberately left `vendorId` and
`email` globally unique, and recorded the consequence rather than hiding it: a supplier who
trades with two tenants needs **two accounts with two different email addresses**, because the
pre-tenancy login lookup resolves on those two fields and cannot de-duplicate a non-unique key
without guessing which account the caller meant.

That ADR also named the better design and the condition for building it — *"the identity/
master-data split is the right design once a supplier's shared login across tenants is an
actual requirement, not just a theoretical one"* — and asked for the question to be put again
rather than rediscovered. The go-live readiness review put it (item 4.5).

**Decision.** Keep Option A. One `Vendor` row, and one login, per (tenant, supplier)
relationship, for go-live. No code changes; this record is the answer, so the next reader
finds a decision rather than an open question.

Three things make this the right call *now* rather than merely the cheaper one:

- **The trigger ADR-0039 named has still not fired.** No tenant has asked for one login
  across buyers. The defect reported was the GSTIN collision, which is fixed; the email
  limitation has never been reported by anyone.
- **It collides with work already scheduled.** Option B — a global supplier *identity*
  separate from N tenant-scoped vendor master-data records — touches the login path,
  `signToken`, socket authentication, and every handler that assumes `req.vendorId` names
  exactly one tenant-scoped row. Findings 1.1/1.2 are about to replace the session model
  wholesale (httpOnly cookie, short access token, rotating refresh token in a new session
  table, socket auth moved onto the cookie). Rewriting what a token *identifies* at the same
  time as rewriting how it is *carried* means two large changes to the same code with no
  intermediate state that is reviewable on its own.
- **The ordering is strictly better the other way round.** A session model that is already
  cookie-based, revocable and server-side is a considerably easier place to add
  "which of this identity's tenant relationships is this session acting in" than a 30-day
  JWT in `localStorage` is. Doing identity first means doing it twice.

**Consequences.**

What a supplier trading with two tenants does today: registers twice, with a different email
per tenant. Same GSTIN and PAN on both (ADR-0039), separate approval lifecycles, separate
credentials, separate sessions. For the pilot tenant this is not hypothetical-but-fine, it is
simply unused — CLT-0001 is the only tenant with suppliers.

What this costs when the trigger does fire: a supplier who already holds two accounts will
need them merged, and a merge has to decide which account's `vendorId` survives, since that
string is referenced by every PO, invoice, ASN, GRN and payment row in both tenants. That
migration gets harder the more such suppliers exist — which is the real reason to keep asking
the question rather than letting this ADR stand indefinitely.

**Revisit when** any of these is true, and treat the first as the decisive one:

1. A real supplier asks to use one login across two buyer tenants, or a tenant asks on their
   behalf.
2. More than a handful of suppliers hold duplicate accounts distinguishable only by email —
   the point at which the merge migration stops being trivial.
3. Findings 1.1/1.2 have shipped, which removes the sequencing objection above entirely.

Until then, `vendorId` and `email` stay globally unique and the login path keeps resolving on
them, exactly as ADR-0002 and ADR-0039 describe.

---

## ADR-0042 — Asset PO creation is a narrow, confirmed exception to "the portal creates no purchase orders in SAP"

**SAP integration · 2026-09-17 · Accepted**

**Context.** `docs/04-sap-runtime-engineering-plan.md` §B3 listed portal-side PO creation
under **Things to refuse**: *"you removed `POST /pos/simulate` for good reason. Do not
reintroduce it."* A confirmed live endpoint then arrived — `POST /zasset_po/create`, which
raises an **asset** purchase order (account assignment category A) and answers with
`{ TYPE, MESSAGE, PO_NUMBER: '4500022807', RESULTS: [...] }`.

Taking it at face value would contradict a written decision. Refusing it on the letter of
that decision would be equally wrong, because the decision's *reason* does not apply.

**Decision.** Allow it, scoped to asset POs only, and amend the refuse-list rather than
quietly working around it.

The removed `poProvision` was a **fabricator**: it invented `'4500' + six random digits`, a
number indistinguishable from a real SAP order number, and showed it to suppliers. That is
what the rule was written against. A call where SAP creates the document and reports its own
number is the cure for that failure, not a repetition of it — the driver throws if a success
response arrives without a `PO_NUMBER`, precisely so the fabrication cannot creep back in.

Capex is also the one procurement path where read-only leaves the portal *wrong*: an asset PO
has no RFQ, no award and no supplier bid behind it, so unlike a material order there is no
SAP-side ledger for a discovery sweep to correlate against later.

Implementation, in the order that matters:

- **SAP first, then persist.** `createAssetPo` calls SAP and writes locally only on success,
  storing the number SAP returned with `sapSyncState: 'synced'`. There is no local-first path
  and no fallback. A driver that cannot do it (the ECC skeleton) throws and nothing is saved.
- **`sapSyncState: 'synced'`, not `'pending'`.** The order *is* SAP's from creation, and this
  is also what stops `sweepPurchaseOrders` creating a duplicate local record when it later
  rediscovers the order (it matches on `sapPoNumber` and returns early on synced).
- **The asset number is operator-entered and unverifiable.** The portal holds no asset master.
  `assetNumber`/`assetSubNumber` are validated for *shape* only (ANLN1/ANLN2, digits) and
  passed through verbatim; the driver refuses to default either. The audit entry
  (`po.asset_created`) records who chose them, because that is the only accountability
  available — a well-formed wrong number posts capex to the wrong fixed asset and nothing in
  this system can detect it. The UI says so in as many words.
- **Behind `po:manage`**, which no supplier role holds: a supplier must never originate an
  order against themselves.
- **Not conformance-testable.** The contract marks it `createsDocument: true` and the
  conformance runner reports it `skipped` with a reason. Running it would consume a real
  purchase order number and leave an orphan capex order on every run. `skipped` is a third
  status added for this: `passed` would be a lie and `failed` would put a red mark against a
  working driver, in the one report an operator reads to decide whether a sandbox is wired up.

**Consequences.** The portal can raise capex orders end to end, and they enter the normal
ASN → GRN → invoice → payment chain with a real `sapPoNumber` from the start — which
portal-awarded material orders still do not (§5.6). Costs:

1. **A genuinely irreversible action now exists in the UI.** No draft, no undo; reversing is an
   ME22N/ME23N job on SAP's side. Mitigated by a warning on the form, not by a confirmation
   dialog — the decision was that an accurate description beats a modal people click through.
2. **The asset-number gap is real and unclosed.** Closing it needs an asset-master read
   (AS03-equivalent) that does not exist yet; with one, this becomes a picker and the
   validator can stop guessing. Worth asking ABAP for.
3. **The precedent is narrow by construction.** A general `zpo_create` does *not* inherit this
   exception — the export bridge already covers material orders, so that case would have to be
   argued on its own merits.
4. `zasset_po/create` is a fourteenth unauthenticated Z endpoint, and the **third write** —
   see ADR-0040, still open.

---

## ADR-0041 — The invoicing plan write is the confirmed contract, and plan numbers are discovered rather than assumed

**SAP integration · 2026-09-17 · Accepted**

**Context.** Milestone invoicing was built end to end — schema (`InvoicePlan`/`InvoicePlanLine`),
arithmetic (`services/invoicePlan.service.js`), API, and the buyer-facing panel — against a
*read* endpoint confirmed live (`zinv_milestone/plan`) and a *write* endpoint that was a
guess. `s4odata.driver.js` posted a nested `{header, dates[]}` document to
`/zpo_invplan/PLAN_UPD`, a path that does not exist, so `configureInvoicePlan` threw for
every tenant on the `s4_odata` driver; only the mock made the feature appear to work. Two
further contracts have now been captured from the sandbox: the real update
(`POST /zinv_plan/update`) and a single-order detail read (`GET /zpo_grn/Detail`).

**Decision.** Three changes, each pinned by a live-payload test in
`tests/sap-read-contracts.test.js`:

- **`poInvoicePlanUpdate` speaks the real contract.** It is flat and bulk — every FPLT date
  is its own row in one `DATA` array, repeating the PO number, item and header customizing —
  success is `TYPE`, not `STATUS`, and the **dates are `MM/DD/YYYY` while the read endpoint
  returns `YYYYMMDD`**. That asymmetry sits inside one feature, so the two directions get two
  visibly different helpers (`isoToSapDay` / `isoToSapSlashDay`) rather than one with a flag.
  Because the endpoint is bulk, the per-PO `RESULTS` row is checked as well as the envelope:
  a response that reports `S` overall while rejecting this order would otherwise be recorded
  as a clean push.
- **Plan numbers are discovered, via a new `poInvoicePlanNumbers`.** `zinv_milestone/plan` is
  keyed on the FPLA plan number and has no "list the plans on this order" form, so the portal
  could only read back a plan whose number it had assigned itself — a plan configured directly
  in ME22N was invisible to Sync no matter how often a buyer pressed it, and the update
  response reports no plan number at all. `zpo_grn/Detail` carries `INV_PLANNO` per line item,
  which is the only read where SAP volunteers one. `syncInvoicePlan` now asks it first, and
  `poInvoicePlanUpdate` reads the assigned number back through it after a successful push.
- **The plan's customizing is tenant config, not constants.** `CATEGORY`, `INV_PLAN_TYPE`,
  `DATE_CATG`, `DATE_DESC`, `BILL_RULE` and the two block codes are IMG values that differ
  per SAP client. The observed sandbox values are the defaults; each is a connection field.

**Consequences.** Milestone invoicing works against a real SAP for the first time, and a plan
SAP owns is now adoptable. Three costs, taken deliberately:

1. **A periodic plan is refused until the tenant names its SAP plan type.** Only the
   partial/milestone type (`M2`) has been observed live. Pushing a periodic schedule under
   `M2` would file it in SAP as something it is not, so `invoicePlanTypePeriodic` has no
   default and the error names the setting. This is a visible refusal rather than a silent
   misfiling, consistent with §5.6's "no simulation fallback" rule.
2. **The blocked-date block code is still unverified.** No blocked row has been seen live.
   `'01'` (SAP's standard FAKSP block) is the default and a config field, flagged inline, so
   FI can correct it without a deploy. The unblocked code is `'99'` — this sandbox's own
   spelling of "not blocked", already established by the read side.
3. **A failed read-back does not fail the push.** Once the POST succeeds the plan *is* in SAP;
   losing that over the follow-up discovery read would tell a buyer that a plan SAP accepted
   was rejected. The plan number stays null and the next sync picks it up.

Still unaddressed: `zpo_grn/Detail` is an eleventh custom Z service on the same
unauthenticated footing as the rest — see ADR-0040.

---

## ADR-0040 — The Z-endpoint authentication gap is disclosed and gated, not silently fixed

**Risk acknowledgment · 2026-09-16 · Accepted**

**Context.** Every read this integration performs, and its one vendor-master write, go
through eleven custom Z REST services on the sandbox, documented in `s4odata.driver.js` as
reachable with no authentication: the standard OData gateway needs a technical user this
tenant's `SapConnection` has no credentials for, so `authHeader()` returns `undefined` and the
request still succeeds (#79). This is a real exposure on the customer's system and a
portability problem (a second customer will not have these eleven services) — and neither
half is something a code change in this repo can fix on its own. Only the customer's Basis
team can enable authentication on services that live in their landscape.

**Decision.** Split what is actually addressable now from what depends on someone outside
this repo acting on it:

- **Written up, not sent.** `docs/abap-requests/z-endpoint-authentication-disclosure.md`
  lists all eleven endpoints and exactly what each exposes, for the customer's Basis/security
  team. It is explicitly marked as drafted rather than delivered — this repo has no channel
  to that team, and claiming a disclosure happened when it hasn't would be worse than not
  writing it at all.
- **Gated, not just documented, in code.** `sap/drivers/requireProductionCredentials.js`
  (shared by `s4odata.driver.js` and `eccrfc.driver.js`'s `validateConfig`) refuses to save a
  `production`-environment `SapConnection` with any of that driver's declared credentials
  missing. `configureSap` (`controllers/platformSap.controller.js`) now passes
  `{ environment, secrets }` through to `validateConfig` so this can be enforced at the one
  place a connection is written, not left to an operator's judgement. This does not prove the
  Z endpoints actually *enforce* authentication once credentials exist — only that the console
  can no longer promote a tenant to production while carrying an admittedly-unauthenticated
  configuration.
- **Standard-vs-custom scoped, not built.**
  `docs/abap-requests/standard-vs-custom-endpoint-matrix.md` sorts the eleven into
  plausible-standard-replacement / likely-needs-custom / unknown, based on what
  `s4odata.driver.js` already declares (`API_BUSINESS_PARTNER`,
  `API_PURCHASEORDER_PROCESS_SRV`, `API_SUPPLIERINVOICE_PROCESS_SRV` — declared, unused) and
  the driver's own prior conclusions about sourcing (RFQ/quotation flows are explicitly
  Ariba/Business-Network territory, not core S/4). Every verdict is stated as unverified —
  consistent with ADR-0036/ADR-0037's rule against manufacturing confidence a live system
  hasn't actually confirmed.

**What this explicitly does not claim.** Not done, and not claimed as done: the disclosure
has not been sent or acknowledged; authentication has not been enabled on the Z endpoints;
the portal has not been tested against authenticated versions of them (there is no sandbox to
test against); no standard-API replacement has been built or verified. All four are the
acceptance criteria issue #79 lists that a code change in this repository cannot itself
satisfy — they need a person to send the disclosure, a Basis team to act on it, and a
sandbox — real or design-partner — to test and build against afterward.

**Consequences.** A tenant can no longer be silently promoted to a production SAP connection
with no credentials configured; that promotion now fails loudly with a clear reason instead
of succeeding on an unauthenticated pipe. The underlying exposure on the sandbox itself is
unchanged by this PR — it is the customer's system to lock down, and the disclosure document
exists so that conversation starts with complete information instead of "some endpoints are
open."

---

## ADR-0039 — Vendor.gstin moves to per-tenant uniqueness; vendorId and email stay global

**Bug fix · 2026-09-19 · Accepted**

**Context.** ADR-0002 made `Vendor.vendorId`, `Vendor.email` and `Vendor.gstin` all globally
unique, on the reasoning that login happens before any tenant is known and all three were
being treated as login identities. That conflated two different things `Vendor` carries: the
account a supplier logs into, and the master data a buyer holds about them. `gstin` is the
second — it is never looked up on the login path (`login()` in `auth.controller.js` resolves
on `vendorId`/`email` only) — and a global unique index on it meant a real supplier who trades
with two buyer tenants could only ever onboard with the first one; the second registration
failed on `vendors_gstin_key` (#67). ADR-0002 flagged this exact limitation and named its own
trigger: "revisit in Phase 6 when registration becomes subdomain-aware." That phase has
shipped — `resolveRealmForRequest`/`resolveClientForRequest` (`utils/resolveClient.js`) already
resolve a tenant by subdomain, with header/slug fallbacks for local development, and `login()`
already refuses a cross-tenant match once a real subdomain is present.

**Decision.** `Vendor.gstin` becomes `@@unique([clientId, gstin])`. `vendorId` and `email` are
unchanged — they stay globally unique — because they are the two fields the pre-tenancy login
lookup (`withoutTenantScope` in `login()`) actually queries on, and de-duplicating a login
lookup across tenants with a non-unique key means guessing which of several matching accounts
the caller meant, which subdomain resolution only partially covers today (the non-subdomain
fallback path still exists for local development and is explicitly documented as "a guess").
`utils/vendorIdentity.js`'s `identityConflict()` — the one place that checks all three fields
before a `Vendor` row is created, called from both self-registration
(`auth.controller.js#register`) and the two tenant-side creation paths
(`vendor.controller.js#createProfile`/`createVendor`) — now takes a `clientId` and scopes only
its `gstin` check to it; the `vendorId`/`email` checks are untouched and remain cross-tenant.

This is Option A from the issue: the smaller fix, keeping one `Vendor` row per (tenant,
supplier) and one login per buyer relationship. Option B — a global supplier *identity*
separate from N tenant-scoped *vendor master-data records*, letting one login serve every
buyer relationship a supplier has — is the more complete answer to the same login-side
duplication ADR-0002 already accepted as a known cost (one company still cannot register with
the same *email* to two tenants; that limitation is unchanged by this ADR). It is not built
here: it touches the login/token/session model (`utils/authToken.js`'s `signToken`, everywhere
a request handler assumes `req.vendorId` names exactly one tenant-scoped row), not just a
unique index, and no current tenant has asked for one login across buyers — the reported
defect is the GSTIN collision, not the email one. Recorded here so it isn't rediscovered from
scratch: **the identity/master-data split is the right design once a supplier's shared login
across tenants is an actual requirement, not just a theoretical one** — the same trigger
ADR-0002 named, now more precisely aimed at `email` specifically rather than at
`vendorId`/`email`/`gstin` together.

That question was put again at the go-live readiness review and answered: **ADR-0043** keeps
Option A for go-live and records the conditions that should reopen it, so this paragraph is no
longer the newest word on the subject.

**Consequences.** The same GSTIN can be onboarded by any number of tenants — each gets its own
`Vendor` row, its own status/approval lifecycle, its own login. Tenant isolation is unaffected:
each row still carries its own `clientId` and every existing tenant-scoping mechanism
(`db/tenantExtension.js`) applies to it exactly as it did before. The known remaining gap —
one company, two buyers, wants one login instead of two — is unchanged from ADR-0002 and is
now the specific, narrower thing to revisit before it starts costing a real onboarding, rather
than the three-field problem originally described.

---

## ADR-0038 — A document-by-id lookup is scoped through one helper, enforced at review

**Security remediation · 2026-09-15 · Accepted**

**Context.** `GET /api/pos/:id`, `/api/pos/:id/asn`, `/api/invoices/:id`, `/api/payments/:id`
and `/api/grns/:id` each resolved on `findFirst({ where: { id: req.params.id } })` alone. The
Prisma tenant extension kept the lookup inside the caller's tenant; nothing kept it inside the
caller's own documents. `VENDOR` holds `PO_READ`/`INVOICE_READ`/`PAYMENT_READ`/`GRN_READ`
(`config/permissions.js`), so any approved supplier could read any other supplier's purchase
order, invoice, payment or delivery receipt in the same tenant by guessing or enumerating a
sequential id (#51).

The list endpoints never had this problem — `getInvoices`, `getPayments`, `getGRNs`, `getPOs`
all build their `where` from `withVendorScope(req)`. Only the by-id paths, added or edited
later, skipped it — the same shape of miss as #50 (sealed-bid visibility): a helper existed for
the common case, and the singular lookup was written by hand each time instead of reusing it.

**Decision.** One additional helper beside `withVendorScope`, for the by-id case it doesn't
cover:

```js
// utils/requestScope.js
const scopedWhere = (req, where = {}) =>
  isSupplier(req) && vendorScope(req) ? { ...where, vendorId: vendorScope(req) } : where;
```

Every supplier-reachable `findFirst`/`findMany` keyed on a document id goes through it —
`prisma.purchaseOrder.findFirst({ where: scopedWhere(req, { id: req.params.id }) })` — so a
document that isn't the caller's own resolves to nothing, and the route's existing "not found"
branch turns that into the same 404 a nonexistent id would produce. A parent/child lookup
(`GET /pos/:id/asn`) scopes on the parent it's actually authorizing access to, not the child
rows, which carry the same vendorId anyway.

**What we did not build, and why.** The issue proposed a lint rule banning
`findFirst({ where: { id: req.params.id } })` outright. Measured before building: roughly a
dozen such calls survive by design — `updatePOStatus`, `configureInvoicePlan`,
`syncInvoicePlan` and the other `po:manage`-gated writes are buyer/staff-only and reachable by
no supplier role at all, so scoping them would silently no-op for the only callers who can
reach them while adding a query condition that protects nobody. A rule that fires on all of
them either produces constant justified suppressions (training reviewers to click past it) or
has to encode which permission gates which route to stay silent on the safe ones — logic that
belongs in `route-role-matrix.test.js`, not a text-matching lint pass.

The signal that actually matters is "does `VENDOR` hold the permission this route requires" —
semantic, and answered by `config/permissions.js`, not by the shape of the query. So this stays
a review-time check: **before adding or editing a `:id` route, confirm a supplier who holds
that route's permission cannot resolve another supplier's document through it** — via
`scopedWhere`, or, for a parent/child route, by checking the parent. `tests/route-role-matrix.test.js`
proves every route declares a permission and that the permission exists; it does not and
cannot prove ownership is checked, which is why `tests/cross-supplier-document-access.test.js`
exists beside it as the ownership counterpart — two different questions, two different tests.

**Cost.** Same as ADR-0037: a rule enforced by review has no mechanical backstop and can be
skipped under a rushed one. The five endpoints in #51 are fixed and covered by
`cross-supplier-document-access.test.js`; a sixth added later without `scopedWhere` will not
fail CI on its own; it will only be caught if a reviewer — human or agent — checks for it, or if
someone extends that test file's matrix to include the new route.

---

## ADR-0037 — API-bypassing test setup is a defect report, enforced at review rather than by a grep
**QA remediation · 2026-09-12 · Accepted**

**Context.** The two highest-severity defects found in the QA sweep — an uninvited supplier
could bid on a sealed tender (#17), and the first bid closed that tender to every other
invited supplier (#18) — both survived a suite of 30+ backend files. Neither path was
untested. Both were tested *wrongly*, and in each case the author could evidently see the
problem, because the evidence is in their own words:

```js
it('accepts a bid from a non-invited vendor by dynamically inviting them', …)
//  ^ an authorisation hole written down as expected behaviour

// Seed two competing bids directly (API closes bidding after the first bid)
//  ^ an accurate bug report that never became one
```

The second is the more interesting failure. The ME48 evaluation test validated the scoring
arithmetic correctly — on data the API could not produce. The maths was right and
unreachable, and the comment explaining why sat in the file for as long as the bug did.

An untested path is a known unknown: coverage tooling finds it and nobody argues. A wrongly
tested path is worse on every axis — it reads as covered, it goes green on every run, and it
actively resists repair, because fixing the code turns the test red. Under deadline pressure
the test is at least as likely to be "fixed" as the code.

**Decision.** Three rules, carried where the people and the agents doing the work will meet
them: `.github/pull_request_template.md` (two checkboxes) and `AGENTS.md` (the reasoning,
since most sessions here are agent-driven).

1. **API-bypassing setup is a defect report.** Writing through Prisma to construct a state
   the API is supposed to be able to produce is a finding about the API — fix it, or file it
   and link the issue from the test. Seeding *preconditions* the test does not exercise (a
   tenant, an approved supplier, historical rows, another tenant's data) stays normal and
   expected.
2. **No test name describes a defect approvingly.** A reviewer scanning names should be able
   to tell.
3. **A test pinning known-imperfect behaviour links the issue** tracking the decision, so the
   debt stays visible rather than curing into "that's just how it works".

**What we did not build, and why.** The issue proposed an optional CI grep flagging
`prisma.*.create(` inside `backend/tests/*.test.js`. Measured before building: 102
occurrences across 18 files, almost all of them legitimate. `tenant-isolation.test.js` alone
accounts for 31 and could not exist otherwise — writing directly as one tenant and reading as
another *is* the test. A warning that fires 102 times teaches everyone to ignore it, and the
next real instance scrolls past with the rest.

The signal that actually distinguishes the two cases is not "writes directly to the
database" but "writes the state the endpoint under test is supposed to produce" — which is
semantic, and which a grep cannot see. So this one is enforced by review, deliberately, and
this paragraph exists so the guard is not re-proposed on the assumption nobody thought of it.

**Cost.** A rule enforced by review is a rule that can be skipped by a rushed review; there
is no mechanical backstop, and we have accepted that in exchange for not training the team to
ignore a noisy one. The two example tests have been rewritten (#17, #18), so the pattern no
longer has a live instance in the repo to point at — which is itself a reason the reasoning
is written down here rather than left in the diffs.

---

## ADR-0036 — Phase 8 stays gated on a design-partner sandbox; only the conformance harness ships
**Phase 8 · 2026-08-14 · Accepted**

**Context.** The plan is explicit: "Phase 8 — Real SAP (only with a design-partner
sandbox)." No sandbox credentials exist anywhere in this repo or were available when this
phase was picked up. Writing a "real" `s4_odata`/`ecc_rfc` implementation with no system to
call it against would mean guessing at OData/RFC request and response shapes and asserting
tests pass against fixtures invented for the occasion — exactly the kind of pretending the
skeletons in `sap/drivers/s4odata.driver.js` and `eccrfc.driver.js` were built (Phase 4,
ADR-0019-ish) to refuse. The scope question was also raised and settled separately: SAP
connections stay `Client`-scoped, not `Vendor`-scoped (matches the existing per-tenant
architecture), and no third driver type (Business One, generic webhook) is added
speculatively — one gets built when a concrete tenant needs it.

**Decision.** Build the piece of Phase 8 that doesn't need a sandbox: the conformance
suite. `sap/conformance/runner.js` runs every method in the `SapAdapter` contract
(`sap/contract.js`) against a live adapter and reports `passed` / `not_implemented` / `failed`
per method, with a timeout so a driver that never answers doesn't hang the suite forever.
`sap/conformance/fixtures.js` holds one representative payload per method, shaped like
`sap/drivers/mock.driver.js` reads them, so the same fixtures exercise the mock, the
skeletons, and — unchanged — whatever real driver eventually replaces them.
`scripts/sap-conformance.js` is the CLI: `--client <id>` runs it against an
already-configured tenant, `--driver <key> --config file.json --secrets file.json` runs it
against a throwaway adapter for a sandbox with no tenant set up yet. Both raise (or, for
`--client`, warn about) the per-adapter circuit breaker's failure threshold for the run,
because 5 consecutive `not_implemented` results would otherwise trip it and hide every
method after the fifth behind `sap_circuit_open` instead of the honest answer. The script
also disables Mongoose's write-buffering — without a live DB connection each failed call's
`SapLog` write was blocking for the driver's 10s buffering timeout, turning an
instant 18-method skeleton run into three minutes.

`s4_odata` and `ecc_rfc` remain exactly the skeletons Phase 4 left them: `testConnection`
and `health` answer for real, everything else throws `not_implemented`. Nothing here claims
otherwise.

**Consequences.** The moment a design-partner sandbox exists, pointing
`sap-conformance.js --driver s4_odata --config sandbox.json --secrets creds.json` at it is
the first thing to run, before or after any implementation work — it will report
`not_implemented` for everything until the driver's methods are actually filled in, then
flip to `passed`/`failed` one at a time as they are, which is the pass/fail-per-method
progress report the plan asked for. Until then this phase produces no forward motion on the
real drivers themselves — that work is genuinely blocked, not simulated.

---

## ADR-0035 — The offboarding export already existed; it is not re-litigated in Phase 7
**Phase 7 · 2026-08-13 · Accepted**

**Context.** The Phase 7 brief lists "tenant offboarding export" among its deliverables.
Phase 3 already built one (`GET /platform/tenants/:clientId/export`, ADR-0015): a whole-
tenant JSON archive, audited, the one place a platform operator sees tenant documents.

**Decision.** No new export endpoint. `docs/runbooks/tenant-suspension.md` documents the
existing one as the offboarding deliverable and records the one real gap found while writing
that runbook: the export bundles database rows, not the files in `backend/uploads/` — a
tenant's compliance PDFs are not in the archive. That gap is recorded, not fixed, in this
phase: bundling files means either reading them into the JSON response (memory cost
proportional to a tenant's total upload size) or switching the endpoint to a streamed zip,
which is a larger, separately-reviewable change than "add usage metering."

**Consequences.** The offboarding flow works today with a known, documented limitation
rather than an undocumented one. Whoever picks up file-bundling next has the shape of the
problem already written down instead of having to rediscover it mid-incident.

---

## ADR-0034 — Plan limits are enforced at the write, counted fresh, and null means unlimited
**Phase 7 · 2026-08-13 · Accepted**

**Context.** `Client.limits` and `usage.js`'s `against()` helper (vendors, RFQs-this-month)
existed since Phase 3/5 for *display* — the health board and workspace overview could show a
tenant it was over its plan, but nothing stopped them from going further over it. Enforcing
a limit needs a decision the display code never had to make: what does a limit of `0` mean?

**Decision.** `assertCanCreate(client, metric)` counts the metric fresh — no cached counter
that could drift from the truth — and refuses the write with `402 plan_limit_reached` when
`used >= limit`. It treats a limit as unlimited only when it is `null`/`undefined`
(`limit == null`); `0` is a real limit and blocks immediately. This reads differently from
the pre-existing `against()` display helper, which uses `Boolean(limit && …)` and so shows
`0` the same as unlimited — a pre-existing quirk in a read path, left alone rather than
changed as a side effect of adding enforcement. It is called from every place a vendor or an
RFQ is created: `POST /auth/register`, `POST /vendors/profile` (both self-registration),
`POST /vendors` (tenant-created), and `POST /rfqs`.

**Consequences.** A tenant cannot exceed its plan by racing the count — the assertion and
the creation both run inside the same tenant-bound context, and there is no window between
"checked" and "created" that a second concurrent request widens in practice for this
workload (a real race under heavy concurrent load could still admit one extra document; a
hard atomic guard would need a conditional update on a running counter, which is future work
if plan limits become a real commercial lever rather than today's soft cap). The cost is one
extra count query per creation — acceptable at this scale, and the same query the health
board already ran.

---

## ADR-0033 — Billing is an interface with one provider, and it never blocks the request it's attached to
**Phase 7 · 2026-08-13 · Accepted**

**Context.** "Billing behind an interface, stub first" is explicit in the plan. There is no
payment processor integrated yet and, per the plan, none is expected until there's a real
commercial need — this phase has to leave the seam without pretending there's a provider
behind it.

**Decision.** `services/billing.service.js` mirrors the shape `utils/mailer.js` and
`sap/index.js` already established for this codebase: a small contract
(`onTenantCreated`, `onTenantStatusChanged`, `reportUsage`), a provider registry keyed by
name, and env-var selection (`BILLING_PROVIDER`, default `null`). The `null` provider logs
every call and returns a stub success — it is a truthful "nothing happened," not a silent
no-op. Usage reporting is operator-triggered (`POST
/platform/tenants/:clientId/billing/sync-usage`) rather than scheduled, because there is no
job runner anywhere in this codebase to schedule it on; adding one would be infrastructure
this phase doesn't need yet to prove the seam works.

**Consequences.** Wiring a real processor later is one more entry in `PROVIDERS` behind the
env var — nothing that calls `getBillingProvider()` changes. Tenant creation and every
lifecycle transition call the provider unconditionally and await it, so a future real
provider's failure needs its own decision (retry? block the transition? log and proceed?)
that this phase does not have to make yet because the only provider that exists cannot fail.

---

## ADR-0032 — Rate limiting gets a second axis: the tenant, not just the IP
**Phase 7 · 2026-08-13 · Accepted**

**Context.** `apiLimiter` (Phase 1 and earlier) is IP-keyed and production-only. On a
shared deployment, a single noisy tenant — a runaway integration, a buggy poll loop — is
invisible to it if that tenant's calls come from many addresses (a NAT, a cloud egress
pool), and one IP-keyed bucket doesn't stop one tenant's traffic from starving every other
tenant's share of it.

**Decision.** `tenantLimiter` (`middleware/rateLimiter.js`) is keyed on `req.clientId`,
which only exists once `protect` has bound it — so it is mounted immediately after `protect`
on every tenant/supplier route (`routes/index.js`'s `protectTenant = [protect,
tenantLimiter]`, and the same pairing added route-by-route in `vendor.routes.js` for the
routes that mount `protect` individually). It is independent of `apiLimiter` and always on
except under `NODE_ENV=test`, where per-tenant throttling would make the test suite's rapid
sequential requests fail for a reason that has nothing to do with what's being tested.

**Consequences.** A noisy tenant now gets `429`s scoped to itself; every other tenant's
traffic is unaffected because they don't share a bucket. The cost is one more middleware
array to remember when adding a new protected route — `protectTenant`, not bare `protect` —
and a fallback to IP-keying (via `express-rate-limit`'s `ipKeyGenerator`, required by the
library for correct IPv6 handling) for the sliver of a request that could reach the limiter
without a bound tenant, which should not happen given the mount order but must not crash if
it somehow does.

---

## ADR-0031 — `req.log` carries clientId by construction; the sweep of every existing log call is deliberately not done
**Phase 7 · 2026-08-13 · Accepted**

**Context.** "Structured logging with clientId correlation" could mean either "make the
correlation available" or "guarantee every log line in the codebase carries it." The second
is a mechanical sweep of every `logger.info`/`.warn`/`.error` call site across every
controller — dozens of call sites, most of them unrelated to anything this phase is
otherwise touching, and each one a chance to introduce an unrelated bug in a change whose
whole point is operational safety.

**Decision.** `middleware/requestLogger.js` attaches `req.log` once, right where
`requestId` is generated: `req.log.info/warn/error(message, meta)` stamps `requestId` and,
once `protect` (or a pre-auth resolver) has set `req.clientId`, `clientId` — automatically,
for any call site that chooses to use it. The two log lines that already existed for every
request — the completion line in `requestLogger.js` and the error line in
`errorHandler.js` — were updated to include `clientId` directly, since those two see every
request and every error respectively and are the ones an incident actually greps first (see
`docs/runbooks/incident-response.md` §3). New or touched call sites should use `req.log`;
existing ones were not swept.

**Consequences.** The two log lines that matter most for tracing an incident to a tenant —
"this request happened" and "this request failed" — carry the correlation on every request,
today, with no further work. Deep-in-a-controller `logger.info()` calls that predate this
phase do not yet carry `clientId` unless and until they're touched and switched to `req.log`;
that is an accepted, incremental gap rather than a today problem, since the two universal log
lines already answer "which tenant hit this error."

---

## ADR-0030 — A tenant's brand moves one variable, not a palette
**Phase 6 · 2026-08-13 · Accepted**

**Context.** Suppliers arrive at their buyer's address and should find their buyer's
workspace, not ours. But `DESIGN.md` says no new colours and no new type scale, and a
tenant with a colour picker is a tenant who can produce an unreadable console — white text
on white, or a palette that fails contrast on every surface.

**Decision.** Branding is two things and no more: a logo URL and an accent. The accent
moves `--color-emerald-default-rgb`, the single variable the Kinetic Industrial Console
already derives every accented surface from — buttons, focus rings, the sidebar rail, the
BAPI console — and nothing else changes. `accentVariables()` is a pure function that
returns `{}` for anything that is not a six-digit hex colour, so a malformed setting is
the default, never a broken one. The variables go on `<html>`, since accented surfaces are
not all in one subtree.

**Consequences.** Every tenant's portal is legible by construction: backgrounds, text
colours and contrast ratios are the ones the design system shipped, and the accent is the
only thing that travels. A tenant who wants their exact brand colour on a surface the
accent does not touch cannot have it, which is the intended limit. The platform console
stays unbranded — it is VendorConnect's own plane, and painting it in a tenant's colour
would misrepresent whose screen it is.

---

## ADR-0029 — The full-cycle acceptance test goes through the API, not a browser
**Phase 6 · 2026-08-13 · Accepted**

**Context.** The phase brief asks for a Playwright path proving an RFQ→award→PO→ASN→GRN→
invoice→payment cycle inside one tenant with a second tenant invisible. Playwright would
add a browser download, a dev server and a seeded database to CI, and its assertions would
still be about what the API answered — read through three layers of chrome that can only
blur the result.

**Decision.** `backend/tests/lifecycle-e2e.test.js` drives the whole cycle over HTTP with
supertest against the real router and the mock driver, then asks the second tenant for
every document by id (404 on each) and for every list (empty, not filtered). It runs in
seven seconds inside the suite that already exists.

**Consequences.** The isolation claim — the one that matters — is asserted at the boundary
that enforces it, on every commit, with no new infrastructure. What is not covered is the
browser layer: that the screens render those documents and that the branding lands. Those
are UI regressions, not tenancy leaks, and they stay a manual check until there is a
reason to pay for a browser in CI. The mock driver's zero test timings (Phase 4) are what
make this possible at all; the same test against the 10s/12s demo timings would take half
a minute per cycle.

---

## ADR-0028 — The subdomain is the front door; a header is only a dev key
**Phase 6 · 2026-08-13 · Accepted**

**Context.** Since Phase 1 an unauthenticated request found its tenant through
`x-client-slug`, then the hostname, then a default — a deliberate placeholder, because a
header any browser can set must not be able to choose a workspace. Phase 6 has to settle
it, and settle what happens when an account from one tenant signs in at another's address.

**Decision.** The hostname's first label decides the tenant, with `www`/`platform`/`api`/
`app`/`admin` reserved and a bare IP never read as one. `x-client-slug` still works
outside production and is ignored outright when `NODE_ENV=production`. The resolver
returns *how* it decided (`subdomain` / `header` / `default`), and only a real subdomain is
trusted enough to refuse a login: at `contoso.vendorconnect.io`, a Northwind account gets
`Invalid credentials` — the same answer as a wrong password, so the door never reports
that an account exists somewhere else. `GET /api/auth/workspace` serves the realm to
signed-out screens and answers 404 for both an unknown slug and a suspended tenant.

**Consequences.** A tenant's address is now a real boundary rather than a label, and it
holds without a session. Local development and the test suite keep working through the
header, which is the affordance that lets one machine be any tenant. The cost is that the
deployment now needs wildcard DNS and a wildcard certificate before a second tenant can be
onboarded, and that a misconfigured proxy which drops `X-Forwarded-Host` sends every
visitor to `DEFAULT_CLIENT_SLUG` — a loud failure (the wrong company's name on the sign-in
screen) rather than a silent one, which is the right way round.

---

## ADR-0027 — The chrome asks the server who is signed in
**Phase 5 · 2026-08-13 · Accepted**

**Context.** The supplier portal decided who was an administrator with
`email.endsWith('@enterprise.com') || role === 'admin'` — in the sidebar and, separately,
in the command palette. Phase 2 deleted the `admin` role, so both checks had quietly
become "does this address end in @enterprise.com", which is not an authorisation rule at
all. Meanwhile the workspace layout has a full session provider that neither component is
inside of.

**Decision.** A small `useWhoami()` hook reads `GET /api/auth/me` once, caches the promise
at module scope so the two components share the request, and answers one question:
`isTenantStaff`. The back-office link appears when the server says the account is on the
tenant plane.

**Consequences.** The link is shown by the same fact the API enforces, and the two copies
of the rule became one. It costs one extra request on portal load for signed-in users, and
the cache lives until the page reloads — which is what sign-out does anyway. The full
session provider stays where it belongs, in the workspace layout; lifting it into the
portal shell to serve one boolean would have been the larger change.

---

## ADR-0026 — A tenant-created supplier gets a record, not a password
**Phase 5 · 2026-08-13 · Accepted**

**Context.** A tenant needs to add a supplier who will never fill in a registration form
themselves. That account needs credentials, and the obvious shapes are both wrong: letting
the tenant choose the supplier's password hands one party the other's login, and creating a
passwordless document leaves a row that `comparePassword` can never refuse safely.

**Decision.** `POST /api/vendors` creates the supplier with a random password nobody ever
sees, sets `mustChangePassword`, issues the ordinary reset token and emails a
`supplierWelcome` link. The record starts as `Draft` — the same place a self-registered
supplier starts — so the submit-then-approve path that follows is the existing one. The
route validates with `vendorCreateSchema`, which is `profileCreateSchema.omit({ vendorId,
status })`: the tenant supplies the same fields minus the two it does not own.

**Consequences.** There is exactly one field list for a supplier's identity, on both sides
of the wire — the API derives its schema, and the form renders from
`SUPPLIER_IDENTITY_FIELDS` in `src/features/profile/validation.js`, running the same
per-field rules the supplier's own form runs. The supplier's banking details and documents
stay theirs to enter. The cost is that a tenant can create a record for an email that never
answers, which shows up as a `Draft` in the directory and nothing worse. Plan limits are
not enforced on this path yet; metering is Phase 7's, and enforcing it here alone would
have made the two creation routes behave differently.

---

## ADR-0025 — A tenant reads its own trail, and an operator is "VendorConnect operations"
**Phase 5 · 2026-08-13 · Accepted**

**Context.** `AuditLog` is deliberately not tenant-scoped (ADR-0014), so the tenant audit
view has to scope itself. Two questions followed: may a tenant see rows a platform operator
wrote about them, and if so, may they see which operator.

**Decision.** Yes, and no. `GET /api/workspace/audit` filters on `req.clientId` — taken
from the token, never from the query, so there is no request shape that names another
tenant — and includes platform-plane rows, because a workspace being suspended is its own
business. `formatAuditEntry` reduces a platform actor to the label "VendorConnect
operations" and drops their email and IP for the tenant view. The formatter, the subject
filter and the pagination now live in `utils/auditView.js`, shared with the platform
explorer, which reads the same rows whole.

**Consequences.** A tenant can answer "what happened to us, and roughly by whom" without
learning our staff's names or addresses. One formatter serves both planes, so a field added
to the trail appears in both views and is redacted in exactly one place. The cost is that a
tenant investigating an incident may have to ask us who acted — which is the same
conversation they would have had anyway.

---

## ADR-0024 — The workspace is its own plane, not a tab in the supplier portal
**Phase 5 · 2026-08-13 · Accepted**

**Context.** The tenant back office was one `/admin` page inside the supplier portal's
shell: same sidebar, same BAPI console, same session, gated on a role that no longer
exists. Phase 5 turns it into five screens for three roles.

**Decision.** `/workspace` becomes a route group with its own layout, its own session
provider over `GET /api/auth/me`, and its own nav registry (`src/lib/workspaceNav.js`)
filtered by the permissions the API reports — the same contract `/platform` already uses.
`src/lib/planes.js` grew `hasOwnChrome()`, which is what tells the portal layout to step
aside. `/admin` is now a redirect. The shared vocabulary — tables, page headers, notices,
`useResource` — moved from `components/platform/` to `components/console/` and is used by
both back offices.

**Consequences.** Three planes, three shells, one design system, and a nav item is hidden
by the same permission that would have refused the request behind it — asserted by
`workspaceNav.test.js`, which reads the real permission map rather than a copy. Tenant
staff still use the portal's own RFQ, PO and invoice screens; scoping those properly is
Phase 6's job, so for now the workspace links across to them.

---

## ADR-0023 — Tenant settings are a registry, and a feature flag closes the API
**Phase 5 · 2026-08-13 · Accepted**

**Context.** Branding, feature flags, approval thresholds and notification policy are four
kinds of thing that all want to be "a settings screen". Written the obvious way, each field
appears in five places: the model, the validator, the screen, the reader, and the default
it falls back to when nobody set it.

**Decision.** `backend/config/tenantSettings.js` holds one entry per setting — its dot path
on `Client`, its type, its default, its label and hint, and the note of what reads it. The
screen renders from `describeSettings()`, the PATCH endpoint validates through
`applySettings()`, and every consumer asks `settingValue(client, key)`, so "what happens
when it was never set" is answered once. A patch is rejected whole rather than
half-applied, with a `{ key: message }` map in the same shape a zod failure returns.
Branding and feature flags keep the `Client` fields the platform plane already edits;
thresholds and notifications live under a new `Client.settings`.

**Decision, second half.** A feature flag closes the API, not just the screen.
`middleware/requireFeature.js` takes a registry key and answers **404**, not 403, on a route
whose module the workspace has switched off — to that workspace the endpoint does not
exist, and "forbidden" would tell a caller about a feature they do not have. Its original
worked example, `requireFeature('features.supplierChat')` on `/api/chats`, was removed along
with the rest of the (never-built-on) supplier-messaging feature (issue #168) —
`tests/requireFeature.test.js` now exercises the middleware directly rather than through a
route, so the pattern stays covered independent of which route uses it next.
Self-registration is a related but distinct pattern: an inline `settingValue()` check in the
controller answers 403, not 404 (an unregistered supplier is meant to know self-service
exists — the API isn't hidden, just closed), with one exemption: an invited supplier is not
self-service, so a pending or accepted invitation reopens the door for that email.

**Consequences.** Adding a setting is one entry, and no screen changes. Every setting in
the registry is read by something — the `readBy` field is there to keep it that way, and a
setting nobody reads is a lie the screen tells. The cost is that `Client.settings` is
`Mixed`, so Mongoose does not validate it; the registry does, and it is the only writer.
Statuses moved to `config/statuses.js` for the same reason and are served to the directory
with the list, so the filter dropdown offers the registry's answer rather than its own.

---

## ADR-0022 — The driver owns *when*, the controller owns *what to persist*
**Phase 4 · 2026-08-13 · Accepted**

**Context.** Three of the simulator's behaviours are deferred: a goods receipt ten
seconds after an ASN, an F110 payment run twelve seconds after an invoice, a vendor
confirmation five seconds after submission. Each was a `setTimeout` in a controller wrapping
a `runWithTenant`, a state re-check, two model writes and two log writes. A real SAP would
deliver the same answers by webhook or poll — the *timing* mechanism differs, everything
else does not.

**Decision.** Deferred contract methods take a handler: `sap.awaitGoodsReceipt(args,
handler)`. The driver decides when the answer arrives and what is in it; the wrapper
re-binds the tenant context and writes the SapLog; the handler — which stays in the
controller — decides what to store. A handler returns what it persisted, or `null` to
decline the answer, and a declined answer produces no log entries and leaves any pending
call open, because as far as our records go it never happened.

**Consequences.** Swapping the mock for a real driver changes when the handler runs and
nothing else, which is the property Phase 8 needs. `runWithTenant` disappears from three
controllers; the only place a deferred answer re-binds a tenant is `sap/index.js`. The
timings become `SapConnection.config.timings`, so a demo runs at ten seconds, a test at
zero, and a pilot wherever the design partner wants — no code change. The cost is that a
handler runs outside any request: it has no `res` to fail into, so a thrown error becomes a
FAILED log line and a logger error, and nothing else. That is the same deal the old
`catch (err) { console.error(...) }` made, made explicit and in one place.

---

## ADR-0021 — Every SAP result says where it came from
**Phase 4 · 2026-08-13 · Accepted**

**Context.** With mock, sandbox and production drivers running side by side across tenants,
a number on a screen has no inherent provenance. "Cleared 12s ago by F110" reads identically
whether F110 ran in Walldorf or in `mock.driver.js`, and during a pilot both are true for
different tenants at the same time.

**Decision.** The adapter wrapper stamps `{ source, syncedAt }` on every result, `source`
being the driver key. `mock` is a truthful answer, not a placeholder. It also stamps
`transaction: { code, type }` from the registry, so a caller that wants to announce a call
over a socket reads it from the result instead of retyping the BAPI name — which is how the
old code ended up with `'BAPI_GOODSMVT_CREATE'` written in four places.

**Consequences.** The health board can distinguish "no traffic" from "no connection", and a
tenant on the simulator can be shown as such rather than implied to be live. Phase 5 and 6
screens inherit the guarantee for free. The cost is a slightly larger result object on every
call, and one rule for driver authors: return `{ data, log }`, never a bare value.

---

## ADR-0020 — Connection config is stored per environment; promotion is a separate act
**Phase 4 · 2026-08-13 · Accepted**

**Context.** A tenant needs somewhere to prove a connection before their live traffic
depends on it. Editing one row and hoping nobody transacts during the edit is not that
place.

**Decision.** `SapConnection` is unique on `{clientId, environment}` with two environments,
sandbox and production. Which one a tenant's traffic uses is a single field on `Client`,
`sapEnvironment`, and only `POST /sap/promote` writes it. Promotion *to* production requires
`lastTest.ok`; going back to sandbox requires nothing, because a rollback you have to
qualify for is a rollback you cannot use in an incident. Any edit to a connection clears its
`lastTest`, since a green tick against settings that have since changed is worse than no
tick at all.

**Consequences.** Configuring and going live are two audited actions with different
preconditions, and "who put this tenant on production, when, and had it been tested" is one
query. The mock driver is the default for an unconfigured tenant, so a freshly created
workspace works before anyone has visited the SAP screen — which is exactly what every
tenant did before this phase. The cost is that two rows exist per tenant and an operator has
to understand which one is live; the console marks it and the board lists it.

---

## ADR-0019 — SAP credentials use envelope encryption, and `SapConnection` is not tenant-scoped
**Phase 4 · 2026-08-13 · Accepted**

**Context.** ADR-0017 left `v2` as the seam for per-client data keys. This phase needs it:
SAP credentials are long-lived, per tenant, and the kind of secret an auditor asks about
key rotation for.

**Decision.** A random 32-byte data key per connection encrypts each credential (`v2:` blob);
the data key is wrapped under the master key (`v1:` blob) and stored beside it. Rotating the
master key re-wraps N small keys instead of re-encrypting every secret, and a KMS swap
replaces exactly two functions — `wrapDataKey` and `unwrapDataKey` — because nothing else
touches the master key. `wrappedDataKey` is `select: false`, so a document loaded for
display physically cannot decrypt; `decryptSecrets()` is a greppable method with one caller,
the driver factory. `toJSON` strips both halves.

`SapConnection` and `SapConnectionAudit` do **not** carry the tenant plugin, for the reason
ADR-0014 gave for `AuditLog`: they are tenant *configuration*, written only from the platform
plane where no tenant is bound, so the plugin would make `withoutTenantScope()` the normal
path on these collections. `clientId` is an ordinary required indexed field and every read
takes it as an argument.

**Consequences.** No endpoint returns a credential — the API answers with the *names* of the
ones that are set, which is what the console renders, and the test suite asserts the
plaintext appears in no response, no audit row and no log line. The trade for opting out of
the plugin is that these two models are not covered by the isolation suite's blanket rule
and need their own cases; they have them. `SapConnectionAudit` is append-only by the same
mechanism as `AuditLog`, and records field-level before/after for config while recording
only *names* for credentials.

---

## ADR-0018 — One registry of SAP transactions, and the adapter writes the log
**Phase 4 · 2026-08-13 · Accepted**

**Context.** `'BAPI_GOODSMVT_CREATE'` and its two companions `type: 'BAPI'` and
`direction: 'INBOUND'` were written out at each of twenty-five call sites across five
controllers. Nothing checked that the three agreed, and a typo produced a `SapLog` row no
filter would ever match.

**Decision.** `config/sapTransactions.js` declares each transaction once — code, type,
direction, label — and `transaction(key)` throws on an unknown key, the same bargain
`config/auditActions.js` makes. Controllers no longer call `createSapLog` at all: the driver
returns `{ data, log }` and the adapter wrapper writes the entry, so a log row cannot
disagree with the call it describes. A failed call is logged too, because a log that records
only successes is the one you cannot debug with.

**Consequences.** `createSapLog` is gone; `recordSapCall`/`resolveSapCall` replace it and
have one caller. Adding a transaction is one registry entry plus the driver method that
uses it. Controllers got shorter and stopped knowing what a BAPI is — `po.controller.js`
lost roughly seventy lines. The cost is one indirection between "we called SAP" and "it was
logged", which is what makes the log trustworthy.

---

## ADR-0017 — Secrets at rest go through one box, and the TOTP is ours
**Phase 3 · 2026-08-12 · Accepted**

**Context.** Mandatory MFA needs a shared TOTP secret stored per operator. It is the
first true secret the application holds, and Phase 4 adds SAP credentials behind the same
requirement: stored, never returned, never logged.

**Decision.** `utils/secretBox.js` — AES-256-GCM, random 12-byte IV per message, stored as
a versioned self-describing string `v1:<iv>:<tag>:<ciphertext>`. The key comes from
`MASTER_KEY`; production refuses to start without it, while development and test derive a
stable key from `JWT_SECRET` so nobody has to configure two secrets to run the app.
`utils/totp.js` implements RFC 6238 on node's crypto rather than adding a dependency, and
is tested against the RFC's own published vectors plus drift and constant-time comparison.

**Consequences.** The version prefix is the seam Phase 4 needs: per-client data keys wrapped
by this master key become `v2`, with `v1` still readable. Two costs. The derived
development key means a dev database's MFA secrets are decryptable by anyone holding
`JWT_SECRET` — acceptable because production cannot use that path. And we own ~60 lines of
crypto arithmetic; the RFC vectors are what make that defensible, and they are in
`tests/crypto-primitives.test.js`.

---

## ADR-0016 — MFA is mandatory on the platform plane, and the token carries the proof
**Phase 3 · 2026-08-12 · Accepted**

**Context.** The console can create, suspend and terminate every tenant on the platform.
A stolen operator password cannot be allowed to be sufficient, and "MFA is available in
settings" is not a control.

**Decision.** Sign-in is always two steps. The password check mints a token carrying
`mfa: false`; it opens `/api/platform/auth/*` and nothing else. `verifyMfa` mints the only
token `requireMfa` accepts. `requireMfa` guards the whole console via a single
`router.use(protectPlatform, requireMfa)`, and distinguishes its two refusals with a
machine-readable `reason` — `mfa_enrolment_required` versus `mfa_verification_required` —
because "set up an authenticator" and "type your code" are different screens. Enrolment
cannot be skipped and there is no endpoint that turns MFA off; a lost device is recovered
by a super admin clearing the enrolment (`operator:manage`), which forces a fresh one.

**Consequences.** An operator with no authenticator cannot use the console at all, including
the operator who bootstrapped the platform — deliberate. Clearing enrolment immediately
demotes every session that account holds, since `requireMfa` re-reads `mfaEnabled` on each
request. `ApiError` gained an options bag to carry `reason`; the response's existing `code`
field still means the HTTP status, so nothing downstream changed.

---

## ADR-0015 — Termination is soft, and the export is the one place the platform reads tenant data
**Phase 3 · 2026-08-12 · Accepted**

**Context.** The plan's hard rule is that platform roles hold no tenant business data. But
offboarding a tenant means handing back everything they put in, and a tenant that can be
deleted through an API is a tenant that can be deleted by mistake.

**Decision.** `terminate` is a status change plus a timestamp; no endpoint deletes a
tenant's documents, and destruction after the retention period is a deliberate out-of-band
job. `GET /tenants/:clientId/export` is the single exception to the no-tenant-data rule: it
requires `tenant:manage`, produces a whole-tenant archive in one audited action, and is not
a browsing surface — there is no endpoint that returns one tenant's RFQs, invoices or
messages to an operator. Everything else the console shows about a tenant is counts and
totals, produced by `countDocuments` inside `runWithTenant`. `config/tenantModels.js` is the
registry both the export and those counts iterate, and the test suite asserts the two agree.

**Consequences.** An exit right that only the tenant can exercise is worthless when their
own admin has left, so this is the shape the right has to take; the price is one operator
capability that must be watched, which is why it is audited with per-collection counts.
Suspension and termination both take effect on the next request, because `protect` already
re-checks `client.isOperational()` every time.

---

## ADR-0014 — `AuditLog` is not tenant-scoped, and is append-only
**Phase 3 · 2026-08-12 · Accepted**

**Context.** Every other collection carrying a `clientId` gets the tenant plugin. The audit
trail cannot: creating an operator concerns no tenant at all, and reading across tenants is
the console's entire purpose. Applying the plugin would mean either a `required` clientId
that platform actions cannot supply, or a `withoutTenantScope()` on every read — the escape
hatch as the normal path, which is how escape hatches stop being noticed.

**Decision.** `clientId` is an ordinary optional indexed field, and `utils/audit.js` is the
only way anything is written: it stamps the bound tenant automatically, derives actor,
plane and IP from the request, redacts secret-shaped keys, and rejects any action not in
`config/auditActions.js`. The model refuses updates and deletes outright.

**Consequences.** A tenant-plane action cannot be recorded without its `clientId`, because
the recorder reads it from the context rather than from the call site. The trade is that
Phase 5's tenant-facing audit view must filter explicitly rather than being filtered for it
— that view will go through a helper that requires a `clientId`, and it is the one place
this decision has to be remembered. A typo'd action throws rather than logging, because an
unlisted action would be invisible to every filter in the explorer; a failed audit *write*
only logs an error, since losing the trail must not also lose the operation it described.

---

## ADR-0013 — A role change invalidates every token that account already holds
**Phase 2 · 2026-08-12 · Accepted**

**Context.** Tokens live for 30 days and carry the role they were minted with. A
client_admin demoted to buyer — or suspended outright — would otherwise keep administrator
permissions until their token expired.

**Decision.** `protect` compares the token's `role` claim against the account's current
role and answers 401 ("session is stale — sign in again") when they differ. `canAuthenticate()`
is re-checked on every request, not only at login.

**Consequences.** Demotion and suspension take effect on the next request, with no
revocation list or session store. The cost is one extra failure mode for clients: a role
change forces a re-login, which the UI must handle as "sign in again" rather than as an
error. Legacy tokens minted before Phase 2 carry no role claim and are accepted as
supplier tokens, re-validated against the account.

---

## ADR-0012 — Routes declare a permission; the registry decides who holds it
**Phase 2 · 2026-08-12 · Accepted**

**Context.** Authorization was `authorize('admin')` inline in three route files, and
everything else was open to any authenticated account. Six roles across three planes makes
that unworkable, and the plan forbids duplicated role lists.

**Decision.** `config/permissions.js` is the single map of role → permissions. Every route
declares exactly one permission via `requirePermission(PERMISSIONS.X)`; no route names a
role. The declaration is readable off the middleware function (`fn.permission`), and
`tests/route-role-matrix.test.js` walks the real Express router and fails when a route
declares nothing, declares an unknown permission, or declares one no role holds. Public
endpoints are an explicit allow-list inside that test.

**Consequences.** Adding a role is a one-file change; adding a route without thinking about
authorization breaks CI on the same commit. The matrix test also asserts the plan's hard
rule directly: platform roles hold no tenant-business permission and tenant/supplier roles
hold no platform permission. The cost is one permission per route — coarser than per-field
rules, which is deliberate for now.

---

## ADR-0011 — Reset links and invitations are emailed, and never logged
**Phase 2 · 2026-08-12 · Accepted**

**Context.** `forgotPassword` wrote the reset URL to the application log because no mail
service existed. That put a working credential-reset token into log files, log shipping and
anyone's `grep`.

**Decision.** `utils/mailer.js` with three transports: `smtp` (nodemailer), `log`
(development — prints recipient, subject and template name, never the body) and `memory`
(tests assert against it). Selection is `MAIL_TRANSPORT`, else smtp in production, memory
under test, log in development. `assertMailerConfigured()` runs at boot and refuses to start
a production server on anything but SMTP. All copy lives in `config/emailTemplates.js`.

**Consequences.** A production deployment now needs `SMTP_HOST` (and normally
`SMTP_USER`/`SMTP_PASSWORD`/`MAIL_FROM`) or it will not start — deliberate, since
invitations and resets are the only way staff accounts are created. `MAIL_DEBUG_BODY=true`
restores body logging in development only.

---

## ADR-0010 — The `x-vendor-id` header is gone from every environment
**Phase 2 · 2026-08-12 · Accepted**

**Context.** `protect` authenticated a tokenless request from an `x-vendor-id` header
whenever `NODE_ENV !== 'production'`, and eleven controllers independently resolved "whose
data is this" as `req.clerkUserId || req.headers['x-vendor-id'] || 'mock_vendor_id'`. The
header path meant any caller could name any supplier — and, in the last fallback, a
fictional one — with the production guard sitting in one place and the header reads in
another.

**Decision.** Removed entirely: from `protect`, from every controller, from the upload
middleware's storage path, and from the CORS allow-list (`x-client-slug` replaces it there).
Scope now comes from the principal via `utils/requestScope.js` — a supplier is pinned to
their own `vendorId` whatever the request says, and tenant staff see their whole tenant
unless they narrow it with `?vendorId=`.

**Consequences.** One rule, one file, no environment-dependent auth. The `'mock_vendor_id'`
literal is gone from the backend. Tests and dev tools must sign a token; anything that
relied on the header now gets a 401. Actions that need a supplier and are performed by staff
(raising a payment, uploading on a supplier's behalf) must name the `vendorId` in the
request body, and get a 400 if they do not.

---

## ADR-0009 — `ADMIN_BOOTSTRAP_EMAILS` is removed, and its presence fails boot
**Phase 2 · 2026-08-12 · Accepted**

**Context.** An email listed in that env var received `role: 'admin'` on registration — a
public, unauthenticated endpoint minting an administrator, with the safety property being
"remember to unset the variable afterwards".

**Decision.** Deleted. Staff accounts come from an invitation or from tenant provisioning;
the first platform operator comes from `scripts/seed-platform-admin.js`. `validateEnv()`
exits with an explanatory message if `ADMIN_BOOTSTRAP_EMAILS` is still set anywhere.

**Consequences.** Self-registration can only ever produce a supplier, which the test suite
asserts. Existing deployments must remove the variable before the server will start —
loud, on purpose, because silently ignoring it would leave operators believing a
provisioning path still exists.

---

## ADR-0008 — Platform operators are a separate collection with a separate login
**Phase 2 · 2026-08-12 · Accepted**

**Context.** The platform plane holds no tenant, so its accounts cannot live in a
tenant-scoped collection. They could have been `User` documents with a null `clientId`.

**Decision.** `PlatformUser` is its own collection, not tenant-scoped, reachable only
through `/api/platform/auth/*` behind `protectPlatform`. Operator credentials are rejected
at `/api/auth/login` and tenant credentials at the platform login. A tenant account calling
a platform endpoint gets **404**, not 403 — the same "never confirm what you may not see"
rule the plan sets for cross-tenant reads, applied to the console itself.

**Consequences.** A tenant query can never surface an operator, whatever goes wrong with
scoping, because there is no operator in that collection to surface. MFA fields live on
`PlatformUser` now and Phase 3 makes enrolment mandatory before the console loads. The cost
is a second login surface and a second reset flow, which is the point.

---

## ADR-0007 — Tenant staff live in a new `User` collection, not a widened `Vendor`
**Phase 2 · 2026-08-12 · Accepted**

**Context.** Today's tenant administrator is a `Vendor` document with `role: 'admin'` —
carrying GSTIN, PAN, bank details, compliance uploads and an onboarding status, none of
which mean anything for a buyer or a finance user. Phase 2 needs three tenant roles.

**Decision.** A separate `User` collection for `client_admin`/`buyer`/`finance`, tenant-scoped
by the same plugin. `Vendor` stays exactly what it is: the supplier master record plus
supplier login, and its role enum narrows to `vendor` alone. Password and reset-token
behaviour is shared by all three identity collections through `models/plugins/credentialsPlugin.js`
so the rules cannot drift apart. Email remains globally unique in both collections, because
login resolves an account before any tenant is known. `scripts/migrate-identity.js` moves
existing admin vendors across, carrying their password hash so their credentials keep
working, and refuses to touch any admin vendor that also has business documents.

**Consequences.** `protect` now resolves three account kinds, and `req.vendor` is set only
for suppliers — tenant staff get `req.user` and a null `req.scopeVendorId`, which is what
makes them see the whole tenant instead of one supplier's rows. The login response returns
`user` rather than `vendor` for staff; the current `/admin` screen still speaks the old
shape and is rebuilt in Phase 5. Two collections must be searched at login and on password
reset — an acceptable cost for not carrying a compliance record around every buyer.

---

## ADR-0006 — Anonymous socket connections are no longer possible
**Phase 1 · 2026-08-12 · Accepted**

**Context.** The socket handshake accepted a `vendorId` from `handshake.auth`, falling
back to the literal `'mock_vendor_id'`, and joined a room named after it. Rooms are now
keyed on `clientId`, which only the JWT can be trusted to carry.

**Decision.** The handshake requires a valid JWT containing a `clientId`. The
`vendorId`/`x-vendor-id`/`mock_vendor_id` fallbacks are removed from the socket path
entirely, in every environment.

**Consequences.** A client can no longer name the room it joins — it gets
`client:{clientId}:vendor:{vendorId}` from its own token and nothing else. Any dev tool
that opened a tokenless socket (e.g. the root `test_sockets.js` script) must now sign a
token first. `src/lib/socket.js` still sends an `auth.vendorId` field; it is inert and is
cleaned up when the supplier plane is reworked in Phase 6.

---

## ADR-0005 — The simulator timers re-bind the tenant context explicitly
**Phase 1 · 2026-08-12 · Accepted**

**Context.** The SAP simulation runs in `setTimeout` callbacks (5s vendor auto-approve,
10s GRN, 12s F110 payment run, 2s chat auto-reply). These fire after the request has
ended, so the `AsyncLocalStorage` context is gone and every query inside them would throw.

**Decision.** Each timer captures `req.clientId` at schedule time and wraps its body in
`runWithTenant(clientId, …)`.

**Consequences.** Deferred work is tenant-safe today, and the pattern is the one any
future job or queue consumer must follow: whoever schedules the work carries the tenant to
it. Phase 4 moves these timers wholesale into the `mock` SAP driver, where the same
binding requirement applies at the adapter boundary instead of in controllers.

---

## ADR-0004 — Unauthenticated endpoints resolve their tenant from the request
**Phase 1 · 2026-08-12 · Accepted**

**Context.** `POST /api/auth/register` and `POST /api/vendors/profile` create suppliers
without a JWT, so there is no tenant to bind from. The plan makes tenant resolution
subdomain-driven, but that is Phase 6 work.

**Decision.** A single resolver, `utils/resolveClient.js`, determines the workspace in this
order: an explicit `x-client-slug` header (dev affordance) → the host's subdomain, when
the host is a real multi-label hostname and not a bare IP → `DEFAULT_CLIENT_SLUG` →
`legacy`. An unknown slug is a 400; a non-operational tenant is a 403.

> Amended by ADR-0046: the terminal `→ legacy` step is gone. With `DEFAULT_CLIENT_SLUG`
> unset, the resolver answers "no workspace" rather than naming a tenant nobody chose.

**Consequences.** The existing single-tenant deployment keeps working unchanged, because
everything lands in `CLT-0001`. Phase 6 replaces the header affordance with real subdomain
routing without touching the call sites.

---

## ADR-0003 — Platform accounts are rejected at tenant endpoints, not merely unscoped
**Phase 1 · 2026-08-12 · Accepted**

**Context.** The plan's hard rule is that platform roles hold no tenant business data.
Relying on those accounts simply having `clientId: null` would mean the tenant plugin
throws a 500 on their first query — the right outcome, but for the wrong reason and with an
unhelpful error.

**Decision.** `config/roles.js` is the single registry of roles → planes. `protect` reads
the plane and refuses platform-plane accounts at tenant endpoints with an explicit 403,
before any query runs.

**Consequences.** The registry is in place for the six roles Phase 2 introduces, with only
`admin` (tenant) and `vendor` (supplier) populated today. Phase 3 gives the platform plane
its own `/api/platform/*` surface, and this guard is what keeps the two apart in the
meantime.

---

## ADR-0002 — Supplier login identities stay globally unique; everything else is per-tenant
**Phase 1 · 2026-08-12 · Accepted**

**Context.** Business IDs (`RFQ-2026-001`, `PO-2026-0001`, …) become unique per tenant, via
compound `{clientId, id}` indexes. `Vendor` is different: it is both supplier master data
*and* the login principal, and login happens before any tenant is known.

**Decision.** `Vendor.vendorId`, `Vendor.email` and `Vendor.gstin` keep their **global**
unique indexes. `Vendor.sapVendorCode` becomes unique **per tenant** (partial compound
index), since it is issued by each tenant's own SAP. All other collections move to
per-tenant uniqueness.

**Consequences.** Login stays unambiguous with no realm selection in the UI, and the
pre-auth lookups are honest about being cross-tenant (they go through
`withoutTenantScope()`). The cost: one company cannot register as a supplier to two
tenants with the same email or GSTIN. That is a real limitation, and the point at which it
bites is the point at which suppliers should be split into a global identity plus a
per-tenant supplier record — revisit in Phase 6 when registration becomes subdomain-aware.

---

## ADR-0001 — Tenant isolation is enforced by a Mongoose plugin that throws, not by convention
**Phase 1 · 2026-08-12 · Accepted**

**Context.** The alternatives were database-per-tenant, a shared database with
discipline-enforced `clientId` filters, or a shared database with enforcement in the ODM.
Discipline fails silently and in the worst direction: a forgotten filter returns *every*
tenant's rows.

**Decision.** An `AsyncLocalStorage` tenant context bound by `protect`, plus a Mongoose
plugin applied to all ten tenant-scoped schemas. It injects `clientId` into every
find/update/delete/count/aggregate, stamps it on save, ignores any caller-supplied
`clientId`, refuses to move a document between tenants — and **throws** when no context is
bound. Platform work opts out through the single, greppable `withoutTenantScope()`.

**Consequences.** The failure mode of forgetting the tenant is a loud 500 in development,
not a silent leak in production. Two costs, both accepted: (1) queries must execute
*inside* the context, so the helpers `await` their callback — returning a lazy Mongoose
Query un-awaited would run it after the store unwound (this bit during implementation and
is now commented at the source); (2) test code that touches models directly must bind a
tenant too, via the `asTenant()` helper. `estimatedDocumentCount` is deliberately not
intercepted — it takes no filter and cannot be made tenant-safe; use `countDocuments`.
