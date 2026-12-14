-- The supplier's quotation reference, discount and Incoterms, as their own
-- columns. They used to be packed into the free-text `remarks` column, which
-- the RFQ screen could not read back reliably once it began showing a
-- supplier their submitted quotation. Existing bids keep their `remarks`; the
-- new columns stay null for them rather than being parsed out of it.
ALTER TABLE "rfq_bids" ADD COLUMN "quoteRef" TEXT;
ALTER TABLE "rfq_bids" ADD COLUMN "discountPct" DECIMAL(5,2);
ALTER TABLE "rfq_bids" ADD COLUMN "incoterms" TEXT;
