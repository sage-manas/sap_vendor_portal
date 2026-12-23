const { z } = require('zod');

// PUT /pos/:id/acknowledge (ADR-0050). Both parts are optional, so an
// acknowledgement with no body is still the one-click portal record it always
// was. A connection that writes the acknowledgement to SAP needs `lines`:
// an AB confirmation carries a date, and the portal does not hold one for a
// PO line — only the supplier can give it. acknowledgePO enforces that, since
// only it knows which connection it is talking to.

const DAY = /^\d{4}-\d{2}-\d{2}$/;

const confirmedLine = z.strictObject({
  line: z.coerce.number().int().positive(),
  // A calendar day, as the supplier picked it. A full timestamp would carry a
  // timezone the supplier never chose, and SAP stores a day.
  deliveryDate: z.string().regex(DAY, { message: 'Use a date like 2027-01-15' })
    .refine((val) => !Number.isNaN(Date.parse(`${val}T00:00:00Z`)), { message: 'Invalid delivery date' }),
  quantity: z.coerce.number().positive(),
});

const poAcknowledgeSchema = z.strictObject({
  // EKPO-LABNR is CHAR 20.
  acknowledgementNo: z.string().trim().max(20, { message: 'Your reference can be at most 20 characters' })
    .transform((val) => val || undefined)
    .optional(),
  lines: z.array(confirmedLine).max(999).optional()
    .refine((lines) => !lines || new Set(lines.map((l) => l.line)).size === lines.length, { message: 'Each line can be confirmed once' }),
});

module.exports = { poAcknowledgeSchema };
