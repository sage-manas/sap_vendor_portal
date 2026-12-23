const PDFDocument = require('pdfkit');

const orDash = (value) => (value == null || value === '' ? '-' : String(value));
const day = (value, timeZone) => (value
  ? new Date(value).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone })
  : null);

const LEFT = 50;
const RIGHT = 545;
const BOTTOM = 770;
const COLUMNS = [
  { header: 'Line', x: 50, width: 35 },
  { header: 'Item', x: 90, width: 130 },
  { header: 'Description', x: 225, width: 215 },
  { header: 'Quantity', x: 445, width: 100, align: 'right' },
];

/** The number the buyer and SAP know the request by, once SAP has confirmed it. */
const rfqDocumentNumber = (rfq) => (rfq.sapDocNumber && rfq.sapSyncState === 'synced' ? rfq.sapDocNumber : rfq.id);

/**
 * The request itself as a PDF: what is asked for, and by when.
 *
 * One document whoever downloads it, so it holds nothing that is sealed from a
 * supplier: no invitees, no quotations, no award, and no target price.
 *
 * `rfq.items[].quantity` must already be a plain number.
 */
const buildRfqPdf = ({ rfq, buyerName }) => {
  const doc = new PDFDocument({ margin: LEFT, size: 'A4', info: { Title: `RFQ ${rfqDocumentNumber(rfq)}` } });
  const rule = (y) => doc.strokeColor('#d2d5d8').lineWidth(1).moveTo(LEFT, y).lineTo(RIGHT, y).stroke();
  const ink = () => doc.fillColor('#1c1c1c');

  ink().font('Helvetica-Bold').fontSize(16).text('Request for quotation', LEFT, 50);
  doc.font('Helvetica').fontSize(10).text(orDash(buyerName), LEFT, 72);
  doc.font('Helvetica-Bold').fontSize(12).text(`RFQ ${rfqDocumentNumber(rfq)}`, 345, 52, { width: 200, align: 'right' });
  rule(94);

  doc.font('Helvetica-Bold').fontSize(12).text(orDash(rfq.description), LEFT, 108, { width: RIGHT - LEFT });
  let y = doc.y + 10;
  const facts = [
    ['Raised', day(rfq.createdDate)],
    // A date, stored as UTC midnight: read as the date it is.
    ['Quotations close', day(rfq.deadlineDate, 'UTC') || 'No deadline set'],
    ['Deliver to', rfq.deliveryLocation],
    ['Payment terms', rfq.paymentTerms],
    ['Currency', rfq.currency],
  ].filter(([, value]) => value);
  doc.fontSize(9.5);
  facts.forEach(([label, value]) => {
    doc.fillColor('#666666').font('Helvetica').text(label, LEFT, y, { width: 110 });
    ink().text(value, 165, y, { width: RIGHT - 165 });
    y = doc.y + 4;
  });

  const tableHead = (top) => {
    doc.font('Helvetica-Bold').fontSize(9);
    COLUMNS.forEach((c) => ink().text(c.header, c.x, top, { width: c.width, align: c.align }));
    rule(top + 15);
    doc.font('Helvetica').fontSize(9);
    return top + 23;
  };

  y = tableHead(y + 14);
  [...(rfq.items || [])].sort((a, b) => a.line - b.line).forEach((item) => {
    const cells = [
      String(item.line),
      orDash(item.materialCode),
      orDash(item.description),
      `${item.quantity.toLocaleString('en-IN')} ${item.uom || ''}`.trim(),
    ];
    const height = Math.max(...cells.map((text, i) => doc.heightOfString(text, { width: COLUMNS[i].width })));
    if (y + height > BOTTOM) {
      doc.addPage();
      y = tableHead(50);
    }
    cells.forEach((text, i) => doc.text(text, COLUMNS[i].x, y, { width: COLUMNS[i].width, align: COLUMNS[i].align }));
    y += height + 8;
  });
  rule(y);
  return doc;
};

module.exports = { buildRfqPdf, rfqDocumentNumber };
