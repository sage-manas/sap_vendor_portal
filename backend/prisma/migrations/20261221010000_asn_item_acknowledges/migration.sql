-- A PO line is acknowledged by the first shipment that carries it (ADR-0051).
-- This marks which shipment line did, so SAP is sent an acknowledgement for
-- it once, and cancelling that shipment takes the promise back. False on
-- every existing row: those shipments acknowledged nothing.
ALTER TABLE "asn_items" ADD COLUMN "acknowledges" BOOLEAN NOT NULL DEFAULT false;
