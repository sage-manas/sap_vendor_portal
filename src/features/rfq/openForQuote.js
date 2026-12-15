// The two refusals submitBid makes (rfq.controller.js): the status, then the
// deadline. A null deadline (an RFQ SAP raised directly) means no cutoff, not
// a passed one. Every "open for quotation" figure goes through these, so the
// nav badge, the dashboard and the RFQ screen agree with what the server will
// accept — a `Bidding Open` RFQ past its deadline is closed to bids.
export const deadlinePassed = (rfq, now = Date.now()) =>
  !!rfq?.deadlineDate && now > new Date(rfq.deadlineDate).getTime();

export const isBiddable = (rfq, now = Date.now()) =>
  rfq?.status === 'Bidding Open' && !deadlinePassed(rfq, now);

// Still for this supplier to quote: biddable, and no bid of theirs on it yet.
export const isOpenForQuote = (rfq, vendorId, now = Date.now()) =>
  isBiddable(rfq, now) && !(rfq.bids || []).some((b) => b.vendorId === vendorId);
