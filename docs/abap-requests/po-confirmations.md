# ABAP ask: PO acknowledgement and ASN through zasn/post

**Raised:** ADR-0050, on 2026-12-21; changed the same day by ADR-0051 (both blocks in
one call). **Status:** sent to the SAP team. The portal side is
built and switched off until the connection paths are set. Update this line when the
endpoints are live and checked.

This replaces the request format in `inbound-delivery.md` for *create* and *delete*. The
SAP team already had `zasn/post`, which writes PO confirmations, and the buyer's MM
consultant confirmed on 2026-12-18 that LA confirmations from it create an inbound
delivery. The portal uses that endpoint's own format and asks for the additions below.
`inbound-delivery.md` still describes *change*, *status* and receipt matching.

## What the supplier does

The supplier only sends ASNs. There is no separate acknowledgement (ADR-0051).

1. **First ASN with a PO line:** the request has both blocks. SAP writes **AB** rows (the
   acknowledgement) and **LA** rows, and creates an **inbound delivery**.
2. **Later ASN with a line already acknowledged:** only the `shipment` block. SAP writes
   **LA** rows and creates another delivery. The line's AB rows stay as they are.
3. **Later ASN with some new lines:** `shipment` has every line; `acknowledgement` has only
   the new ones.

## MM consultant

- A confirmation control key that allows **AB** (no delivery, not GR-relevant) and **LA**
  (creates an inbound delivery, GR-relevant). Standard key `0004` has only LA.
- That key on all portal vendors (LFM1-BSTAE), so it copies to every PO line.
- Buyers tick **Acknowledgement Required** (EKPO-KZABS) on portal POs. The portal does not
  send `ackn_reqd`.
- Confirm that MRP uses the LA date once it exists.
- Delete the test deliveries on PO 4500022886 line 10, and give the portal one clean test
  PO.

## ABAP developer

### `POST /zasn/post?sap-client=800`: one endpoint, two optional blocks

```json
{
  "po_number": "4500022886",
  "vendor": "0000100045",
  "acknowledgement": {
    "acknowl_no": "SO-7781",
    "confirmations": [ { "item_no": "10", "deliv_date": "2027-01-10", "quantity": "5" } ]
  },
  "shipment": {
    "portal_asn": "ASN-2026-00123",
    "confirmations": [ { "item_no": "10", "deliv_date": "2027-01-10", "quantity": "5" } ]
  }
}
```

Accept both blocks together, and `shipment` alone. `acknowledgement` can have fewer lines
than `shipment`. `acknowl_no` is optional: it can be an empty string.

**Always**
- Check that the PO belongs to `vendor` (EKKO-LIFNR, after ALPHA conversion). If not,
  return `TYPE: "E"`.
- Do everything in one `BAPI_PO_CHANGE` and one commit (`BAPI_TRANSACTION_COMMIT`,
  `WAIT = 'X'`).
- On any E or A message: `BAPI_TRANSACTION_ROLLBACK` and return `TYPE: "E"`.
- Keep warnings as `TYPE: "W"` in `MESSAGES`. A warning is not an error; the portal shows
  it to the supplier.

**`acknowledgement` block**
- Set category `AB` and date type `D` in ABAP. The portal does not send them.
- Write `acknowl_no` to EKPO-LABNR on each line in the block. Empty: leave LABNR as it is.
- Change only the lines in the block. Other lines of the PO keep their AB rows.
- Delete the line's existing AB rows, then write the new ones. **Replace, never add**: the
  supplier can acknowledge again to move a date.
- Never touch LA rows.

**`shipment` block**
- Set category `LA` and date type `D` in ABAP. SAP creates the inbound delivery from them.
- One request must make **one** delivery. All lines in one request have the same date.
- Lock object `EZVP_ASN` on `portal_asn`, held for the whole call.
- Z-table `ZVP_ASN`: `MANDT`, `PORTAL_ASN` (CHAR 40, key), `EBELN`, `VBELN`, `STATUS`
  (`C` created, `D` deleted, `F` failed), `MESSAGE`, `ERDAT`, `ERZET`, `ERNAM`, `AEDAT`,
  `AEZET`.
- Before posting, look up `portal_asn`:
  - `C`: return `TYPE: "S"` with the saved `DELIVERY`. Post nothing.
  - `F`: return `TYPE: "E"` with the saved `MESSAGE`. Post nothing.
  - `D`: return `TYPE: "E"`: "This ASN was cancelled."
- To find the delivery: read EKES (EBELN, EBTYP = `LA`) before and after the BAPI. The new
  rows' VBELN is the delivery. If it is empty right after the commit, try again up to five
  times, one second apart (the delivery may be made in the update task).
- Exactly one delivery: save `STATUS = 'C'` and return it in `DELIVERY`. None, or more
  than one: save `STATUS = 'F'` with the reason, and return `TYPE: "E"`.

**Response**

```json
{ "TYPE": "S", "MESSAGE": "PO Confirmation Updated Successfully", "PO_NUMBER": "4500022886",
  "DELIVERY": "0180000123", "MESSAGES": [ { "TYPE": "W", "MESSAGE": "..." } ] }
```

`DELIVERY` is required when a `shipment` block was sent, and empty otherwise. The portal
treats `TYPE: "S"` without `DELIVERY` on a shipment as a failure.

### `POST /zasn/cancel?sap-client=800`

```json
{ "portal_asn": "ASN-2026-00123", "delivery": "0180000123" }
```

- Lock `EZVP_ASN`. Read `ZVP_ASN`. Unknown ASN, or `VBELN` different from `delivery`:
  return `TYPE: "E"`. Already `D`: return `TYPE: "S"`.
- Goods receipt check: LIKP-WBSTK `B` or `C` → `TYPE: "E"`: "Goods receipt already posted
  for delivery …". Delivery not found in LIKP → set `D`, return `TYPE: "S"`.
- Delete with `BAPI_INB_DELIVERY_CHANGE`: `HEADER_DATA-DELIV_NUMB`,
  `HEADER_CONTROL-DELIV_NUMB`, `HEADER_CONTROL-DLV_DEL = 'X'`. E or A → rollback,
  `TYPE: "E"`.
- Make sure the delivery's LA rows are gone from EKES. Keep the AB rows.
- Set `ZVP_ASN-STATUS = 'D'`. Same response format as `zasn/post`.

### Security

- SICF, both nodes: no anonymous logon; **Security Requirement: SSL** (HTTPS only).
- A dedicated system user for the portal with only what it needs: PO change (M_BEST_BSA,
  M_BEST_EKO, M_BEST_WRK), inbound delivery change, S_ICF for these nodes.

### Tests before handover

1. Acknowledge only: AB rows are written, there is no delivery, LABNR is set.
2. Acknowledge again with a new date: the old AB rows are replaced, not added to.
3. ASN only: one delivery is created and returned in `DELIVERY`.
4. ASN with three lines, same date: still one delivery.
5. Same `portal_asn` sent twice: the same delivery, no new EKES rows.
6. Wrong `vendor`: `TYPE: "E"`, nothing changes.
7. Quantity above the open quantity: `TYPE: "E"`, nothing changes.
8. Cancel: the delivery and its LA rows are gone, and the AB rows stay.
9. Cancel after a goods receipt: refused.
10. HTTP, or no user: refused.
11. Both blocks in one call: AB and LA rows are written, one delivery is created, and
    `DELIVERY` has only the LA rows' delivery.
12. Both blocks, and one of them fails: nothing is written.
13. Line 10 is acknowledged; then an ASN acknowledges and ships line 20: line 10's AB rows
    do not change.

## Portal side (for reference)

| Connection setting | Value | Effect |
|---|---|---|
| `inboundDeliveryCreatePath` | `/zasn/post` | Submitting an ASN sends `shipment`, plus `acknowledgement` for lines not acknowledged yet |
| `poAcknowledgePath` | blank | Only for `PUT /pos/:id/acknowledge`, which no screen uses |
| `inboundDeliveryCancelPath` | `/zasn/cancel` | Cancelling an ASN deletes the delivery |
| `inboundDeliveryChangePath` | blank | A shipment with a delivery cannot be changed; cancel and resend |

An ASN carries lines of one PO.
