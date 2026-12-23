-- A supplier's acknowledgement now says what they promise, per line, and can
-- be written to SAP as an AB confirmation (ADR-0050). Every column is nullable:
-- an order acknowledged before this existed promised nothing in particular,
-- and null says so rather than inventing a date or a quantity for it.
ALTER TABLE "purchase_orders" ADD COLUMN "acknowledgementNo" TEXT;
ALTER TABLE "purchase_order_items" ADD COLUMN "confirmedDeliveryDate" TIMESTAMP(3);
ALTER TABLE "purchase_order_items" ADD COLUMN "confirmedQuantity" DECIMAL(13,3);
