import { test, expect } from '@playwright/test';
import { ACCOUNTS, api, ok, tokenFor, signIn, signOut, createTender, confirmationTokenFor, shownNumber } from './helpers.mjs';

// The two stories a demo of this product tells, each driven through the
// screens a person actually uses.
//
// procure-to-pay.spec.mjs proves the documents chain together, but it moves the
// supplier's own steps through the API. That is exactly where this repo's
// demo-breaking defects were hiding: a registration form that could not be
// finished offline, and a job worker that exited after one tick so goods
// receipts never arrived. So here every step a supplier or the client admin
// takes is a click, a keystroke or a file chosen in a browser. The only API
// calls are the ones made as a role whose screen this is not (the buyer's
// award) and read-backs that check what was stored.

const pdf = (name) => ({
  name,
  mimeType: 'application/pdf',
  buffer: Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n'),
});

// The GSTIN's check character, as backend/utils/gstin.js computes it: the
// registration form and the API both refuse a GSTIN without the right one, so
// a made-up GSTIN needs it too. Restated here rather than imported because a
// Playwright spec cannot reliably load the app's own ES modules.
const CHARSET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const withCheckCharacter = (first14) => {
  let sum = 0;
  for (let i = 0; i < 14; i += 1) {
    const product = CHARSET.indexOf(first14[i]) * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(product / 36) + (product % 36);
  }
  return `${first14}${CHARSET[(36 - (sum % 36)) % 36]}`;
};

// A GSTIN/PAN pair unique to this run, so the spec can run against a database
// that already holds the last run's supplier.
const uniqueIdentity = () => {
  const digits = String(Date.now()).slice(-4);
  const letters = digits.split('').map((d) => 'ABCDEFGHIJ'[Number(d)]).join('');
  // PAN is five letters, four digits, one letter; the GSTIN embeds it.
  const pan = `P${letters}${digits}K`;
  return {
    company: `Sahyadri Fasteners ${digits} Pvt Ltd`,
    email: `accounts${digits}@sahyadri-fasteners.test`,
    pan,
    gstin: withCheckCharacter(`27${pan}1Z`),
  };
};

test.describe('demo flows, through the UI', () => {
  test.slow();

  test('a new supplier registers, and the client admin approves them', async ({ page, request }) => {
    const who = uniqueIdentity();

    // The IFSC and PIN-code lookups are third-party calls from the browser.
    // Blocking them makes the run independent of the network and exercises the
    // manual-entry path a supplier behind a firewall gets.
    await page.route('https://ifsc.razorpay.com/**', (route) => route.abort());
    await page.route('https://api.postalpincode.in/**', (route) => route.abort());

    // --- Sign up ----------------------------------------------------------
    // The workspace comes from the link a buyer shares with its suppliers, which
    // is the only thing that names one under account tenancy (ADR-0044). `legacy`
    // is the tenant seed-demo.js creates. A bare /sign-up is deliberately not a
    // registration form any more — it has no workspace to register into.
    await page.goto('/sign-up?workspace=legacy');
    await page.getByLabel('Company Registered Name').fill(who.company);
    await page.getByLabel('Corporate Contact Email').fill(who.email);
    await page.getByLabel('Create Password').fill('Demo@12345');
    await page.getByLabel('GSTIN Number (India)').fill(who.gstin);
    // No PAN to type: it is read from the GSTIN (issue #367).
    await expect(page.getByText(who.pan)).toBeVisible();
    await page.getByRole('button', { name: 'Create Account' }).click();

    // Registering does not sign anyone in: the account exists once the emailed
    // link is followed, and that link asks for the password chosen here.
    await expect(page.getByText(/Check your email/i)).toBeVisible();
    const token = await confirmationTokenFor(who.email);
    await page.goto(`/confirm-email?token=${token}`);
    await page.getByLabel('Your password').fill('Demo@12345');
    await page.getByRole('button', { name: 'Confirm email' }).click();
    await expect(page.getByText(/Email confirmed/i)).toBeVisible();

    await signIn(page, { email: who.email, password: 'Demo@12345' });

    // A supplier who has not registered is not shown a made-up account.
    await expect(page.getByText('Next Payment')).toHaveCount(0);
    await expect(page.getByText(/Draft/).first()).toBeVisible();

    // --- Step 1: company ----------------------------------------------------
    await page.goto('/registration');
    await page.getByLabel('Trade / brand name').fill('Sahyadri Fasteners');
    await page.getByLabel('Business type').selectOption({ index: 1 });
    await page.getByLabel('Street / area').fill('Plot 14, MIDC Bhosari');
    await page.getByLabel('City').fill('Pune');
    // Country and region come from the GSTIN given at sign-up (27 is
    // Maharashtra), and are locked to it (issue #367).
    const region = page.getByRole('button', { name: 'State / Region', exact: true });
    await expect(region).toHaveText(/Maharashtra/);
    await expect(region).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Country', exact: true })).toHaveText(/India/);
    await page.getByLabel('PIN code').fill('411026');
    await page.getByLabel('Mobile / phone').fill('+91 98220 11223');
    // Trade & payment terms — validateField now requires all five for
    // VENDOR_CR (found alongside #108: SAP rejected the payload, naming no
    // field, if any were blank). Payment terms/method populate from an SAP
    // reference-data fetch, so selectOption waits out their `disabled` state.
    await page.getByLabel('Payment terms').selectOption({ index: 1 });
    await page.getByLabel('Payment method').selectOption({ index: 1 });
    await page.getByLabel('Currency').selectOption({ index: 1 });
    await page.getByLabel('Shipping terms 1').fill('FOB');
    await page.getByLabel('Shipping terms 2').fill('Mumbai Port');
    await page.getByRole('button', { name: 'Save and continue' }).click();

    // --- Step 2: tax ----------------------------------------------------------
    await expect(page.getByLabel('GST Registration Type')).toBeVisible();
    await page.getByLabel('GST Registration Type').selectOption({ index: 1 });
    await page.getByLabel('TDS Section').selectOption({ index: 1 });
    await page.getByRole('button', { name: 'Save and continue' }).click();

    // --- Step 3: bank ---------------------------------------------------------
    await expect(page.getByLabel('Account holder name')).toBeVisible();
    await page.getByLabel('Account holder name').fill(who.company);
    await page.getByLabel('Bank account number').fill('50100234567812');
    await page.getByLabel('IFSC code').fill('HDFC0000060');
    // The lookup was refused, so the two fields must open for typing.
    await expect(page.getByLabel('Bank name (auto-fetched)')).toBeEditable();
    await page.getByLabel('Bank name (auto-fetched)').fill('HDFC Bank');
    await page.getByLabel('Bank branch (auto-fetched)').fill('Bhosari, Pune');
    await page.getByLabel('Cancelled cheque copy').setInputFiles(pdf('cancelled-cheque.pdf'));
    await expect(page.getByText('cancelled-cheque.pdf')).toBeVisible();
    await page.getByRole('button', { name: 'Save and continue' }).click();

    // --- Step 4: documents ----------------------------------------------------
    await page.getByLabel('PAN card copy').setInputFiles(pdf('pan-card.pdf'));
    await expect(page.getByText('pan-card.pdf')).toBeVisible();
    await page.getByLabel('GST certificate').setInputFiles(pdf('gst-certificate.pdf'));
    await expect(page.getByText('gst-certificate.pdf')).toBeVisible();
    await page.getByRole('button', { name: 'Submit Registration' }).click();

    // --- The client admin decides, in the workspace ---------------------------
    const admin = api(request, await tokenFor(request, ACCOUNTS.admin));
    await expect
      .poll(async () => {
        const { vendors = [] } = (await admin.get(`/vendors?search=${encodeURIComponent(who.email)}`)).body;
        return vendors[0]?.status;
      }, { timeout: 30_000 })
      .toMatch(/Under Review|Pending Approval|Submitted/);

    await signOut(page);
    await signIn(page, ACCOUNTS.admin, { expectPath: '/workspace' });
    await page.goto('/workspace/suppliers');
    const row = page.getByRole('row').filter({ hasText: who.company });
    await row.getByRole('button', { name: 'Approve' }).click();
    // Approve opens a dialog showing what approval will send to SAP, and is
    // confirmed there once the preview has loaded (issue #365).
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText(/SAP simulator|vendor master in SAP/)).toBeVisible();
    await dialog.getByRole('button', { name: 'Approve' }).click();
    await expect(page.getByText(`${who.company} was approved`)).toBeVisible();

    const { vendors } = ok(await admin.get(`/vendors?search=${encodeURIComponent(who.email)}`));
    expect(vendors[0].status).toBe('Approved');
    // What the supplier typed is what was stored — including the bank
    // details entered by hand when the lookup was unavailable.
    const stored = ok(await admin.get(`/vendors/${vendors[0].vendorId}`));
    const profile = stored.vendor ?? stored;
    expect(profile.bankName).toBe('HDFC Bank');
    expect(profile.city).toBe('Pune');
  });

  test('a supplier acknowledges and ships an order, and the delivery is received', async ({ page, request }) => {
    const buyer = api(request, await tokenFor(request, ACCOUNTS.buyer));
    const supplier = api(request, await tokenFor(request, ACCOUNTS.supplierA));

    // [API · buyer] The order exists before the supplier's story starts.
    const rfq = await createTender(buyer, { description: 'Demo flow — hex bolts', vendorIds: [ACCOUNTS.supplierA.vendorId] });
    ok(await supplier.post(`/rfqs/${rfq.id}/bid`, {
      unitPrices: { 10: 14 }, gstRate: '18%', deliveryLeadTimeDays: 5, validityDate: '2099-06-30T00:00:00.000Z', freight: 0,
    }));
    const { po } = ok(await buyer.post(`/rfqs/${rfq.id}/award`, { vendorId: ACCOUNTS.supplierA.vendorId }));

    await signIn(page, ACCOUNTS.supplierA);

    // --- The dashboard tells the supplier there is an order to acknowledge ---
    await expect(page.getByText(new RegExp(`awaiting acknowledgement.*${po.id}`))).toBeVisible();

    // --- Acknowledge, by opening the order -------------------------------------
    await page.goto('/pos');
    await page.getByPlaceholder('PO number or material').fill(po.id);
    await page.getByRole('button', { name: `Open ${po.id}` }).click();

    // --- The awarded PO downloads under the name the server chose --------------
    // CORS has to expose Content-Disposition for the browser to read it at all
    // (issue #110) — without it, apiClient.getBlob() falls back to an
    // extensionless 'export', which is exactly what shipped undetected. This
    // RFQ already carries the supplier's own bid, so it no longer appears in
    // RFQ Monitor & History — the export lives on the PO's own detail page.
    const download = await Promise.all([
      page.waitForEvent('download'),
      // The export formats sit in the "Download for SAP import" menu.
      page.getByRole('button', { name: 'Download for SAP import' }).click()
        .then(() => page.getByRole('menuitem', { name: 'Download CSV' }).click()),
    ]).then(([d]) => d);
    expect(download.suggestedFilename()).toBe(`${po.id}.csv`);

    // Opening the order acknowledged it — there is no button to press.
    await expect(page.getByRole('button', { name: 'Acknowledge purchase order' })).toHaveCount(0);
    // The reference header carries the order number as the heading and the
    // status as a badge beside it, so the badge is read from the same section.
    const poHeader = page.getByRole('heading', { name: po.id }).locator('xpath=ancestor::section[1]');
    await expect(poHeader.getByText('Acknowledged', { exact: true })).toBeVisible();

    // --- Ship -------------------------------------------------------------------
    // The order's Send shipment tab leads to the ASN module's wizard, with this
    // order's open line already chosen.
    await page.getByRole('tab', { name: 'Send shipment' }).click();
    await page.getByRole('button', { name: 'Create ASN for this order' }).click();
    await expect(page).toHaveURL(new RegExp(`/asn\\?new=1&po=${po.id}`));
    await expect(page.getByRole('heading', { name: 'Create ASN', level: 1 })).toBeVisible();

    await page.getByRole('button', { name: 'Next: quantities' }).click();
    await page.getByRole('button', { name: 'Next: shipment and documents' }).click();

    // Nothing is invented on the supplier's behalf: the references start empty.
    await expect(page.getByLabel(/^Transporter( \*)?$/)).toHaveValue('');
    await expect(page.getByLabel(/^E-way bill no\./)).toHaveValue('');
    // Unique per run: an invoice number may not repeat for this supplier
    // within a financial year, and this database keeps them.
    await page.getByLabel(/^Invoice \/ challan no\./).fill(`DEMO/${Date.now() % 1e9}`);
    await page.getByLabel(/^Invoice date/).fill(new Date().toISOString().slice(0, 10));
    await page.getByLabel(/^Invoice total/).fill('1652');
    await page.getByLabel(/^Transporter( \*)?$/).fill('Safexpress');
    await page.getByLabel(/^Vehicle no\./).fill('MH-14-KL-2211');
    await page.getByRole('group', { name: 'Invoice copy' }).locator('input[type="file"]').setInputFiles(pdf('invoice.pdf'));
    await expect(page.getByText('invoice.pdf')).toBeVisible();
    await page.getByRole('button', { name: 'Next: review and submit' }).click();
    await page.getByRole('button', { name: 'Submit ASN' }).click();

    // Stored as a registration is written, without spaces or hyphens.
    await expect.poll(async () => {
      const asns = (await supplier.get('/asns')).body?.asns ?? [];
      return asns.find((asn) => asn.poId === po.id) ?? null;
    }, { timeout: 20_000 }).toMatchObject({ carrierName: 'Safexpress', vehicleNumber: 'MH14KL2211', trackingNumber: null });

    // The workspace admin approves it; only then does it go to SAP.
    const shipped = ((await supplier.get('/asns')).body?.asns ?? []).find((asn) => asn.poId === po.id);
    expect(shipped.status).toBe('Pending Approval');
    const approver = api(request, await tokenFor(request, ACCOUNTS.admin));
    ok(await approver.post(`/asns/${shipped.id}/approve`, {}));

    // --- The goods receipt arrives from the job worker --------------------------
    const grnFor = async () => ((await supplier.get('/grns')).body.grns ?? []).find((g) => g.poId === po.id) ?? null;
    await expect.poll(grnFor, { timeout: 90_000, intervals: [1000] }).not.toBeNull();
    const grn = await grnFor();

    // --- The delivery receipt shows on the supplier's ledger --------------------
    // Invoicing is AP's transaction, not the supplier's — the portal creates no
    // invoice on their behalf (PROJECT_CONTEXT.md §5.6), so the story ends once
    // the goods receipt they can act on has arrived.
    await page.goto('/pos');
    await page.getByRole('tab', { name: /Delivery receipts/ }).click();
    // By SAP's material document number, which is what the receipt is called
    // once SAP has confirmed it — not the portal's own GRN- reference.
    await expect(page.getByText(shownNumber(grn, grn.sapMigoDoc)).first()).toBeVisible({ timeout: 30_000 });
  });
});
