// Phase 4: the SapAdapter contract, envelope-encrypted credentials, the driver
// factory and the platform screens that configure them.
const request = require('supertest');
const buildTestApp = require('./testApp');

const { prisma, rawPrisma } = require('../db/prisma');
const { setSecrets, decryptSecrets, secretNames } = require('../db/sapConnectionHelpers');
const { SapLogType, SapLogDirection } = require('@prisma/client');

const { runWithTenant, withoutTenantScope } = require('../utils/tenantContext');
const { encrypt, decrypt, generateDataKey, wrapDataKey, unwrapDataKey, encryptWithDataKey, decryptWithDataKey } = require('../utils/secretBox');
const { METHOD_NAMES, SAP_METHODS, DEFERRED_METHODS, assertImplements, notImplementedDriver } = require('../sap/contract');
const { DRIVERS, DRIVER_KEYS, driverCatalogue } = require('../sap/drivers');
const { SAP_TRANSACTIONS, transaction } = require('../config/sapTransactions');
const { createCircuitBreaker } = require('../sap/circuitBreaker');
const { getSapAdapterForClient, invalidateSapAdapter, buildTransientAdapter } = require('../sap');
const { AUDIT_ACTIONS } = require('../config/auditActions');
const { createOperatorSession, seedClient } = require('./helpers');
const { ROLES } = require('../config/roles');

const app = buildTestApp();
const bearer = (token) => ({ Authorization: `Bearer ${token}` });

beforeEach(() => invalidateSapAdapter());

describe('the SapAdapter contract', () => {
  it('every declared method names a transaction that exists in the registry', () => {
    for (const [method, spec] of Object.entries(SAP_METHODS)) {
      if (!spec.transaction) continue;
      expect(() => transaction(spec.transaction)).not.toThrow();
    }
  });

  it('every registered transaction declares a type and a direction the SapLog accepts', () => {
    const types = Object.values(SapLogType);
    const directions = Object.values(SapLogDirection);

    for (const entry of Object.values(SAP_TRANSACTIONS)) {
      expect(types).toContain(entry.type);
      expect(directions).toContain(entry.direction);
      expect(entry.label).toBeTruthy();
    }
  });

  it.each(DRIVER_KEYS)('the %s driver satisfies the whole contract', (key) => {
    const driver = DRIVERS[key].create({ clientId: 'CLT-0001', config: {}, secrets: {} });
    for (const method of METHOD_NAMES) {
      expect(typeof driver[method]).toBe('function');
    }
  });

  it('refuses to build a driver that is missing a method', () => {
    const incomplete = { ...notImplementedDriver('broken') };
    delete incomplete.vendorCreate;

    expect(() => assertImplements(incomplete, 'broken')).toThrow(/missing vendorCreate/);
  });

  it('the ecc_rfc skeleton throws not_implemented rather than pretending', async () => {
    const adapter = buildTransientAdapter({ clientId: 'CLT-0001', driver: 'ecc_rfc', config: {}, secrets: {} });

    await expect(runWithTenant('CLT-0001', () => adapter.vendorCreate({ vendor: { vendorId: 'v' } })))
      .rejects.toMatchObject({ code: 'not_implemented' });
  });

  // Issue #70's own reproduction: an unbuilt ecc_rfc method called repeatedly
  // must not trip the breaker for the whole tenant — testConnection (which
  // ecc_rfc *does* implement) has to keep answering.
  it('repeatedly calling an unimplemented ecc_rfc method never opens the breaker for the rest of the tenant', async () => {
    const adapter = buildTransientAdapter({ clientId: 'CLT-0001', driver: 'ecc_rfc', config: {}, secrets: {} });

    for (let attempt = 0; attempt < 10; attempt += 1) {
      // eslint-disable-next-line no-await-in-loop
      await expect(runWithTenant('CLT-0001', () => adapter.vendorCreate({ vendor: { vendorId: 'v' } })))
        .rejects.toMatchObject({ code: 'not_implemented' });
    }

    expect(adapter.circuit().state).toBe('closed');
    await expect(runWithTenant('CLT-0001', () => adapter.testConnection())).resolves.toMatchObject({ ok: false });
  });

  it('s4_odata is implemented, so it fails on the unreachable gateway rather than reporting not_implemented', async () => {
    const adapter = buildTransientAdapter({ clientId: 'CLT-0001', driver: 's4_odata', config: {}, secrets: {} });

    // The distinction that matters: a skeleton says "not built"; a real driver
    // that cannot reach its gateway says so. s4_odata is the latter.
    await expect(runWithTenant('CLT-0001', () => adapter.vendorCreate({ vendor: { vendorId: 'v' } })))
      .rejects.toMatchObject({ code: 'sap_call_failed' });
  });

  it('stamps every result with its source and freshness', async () => {
    const adapter = buildTransientAdapter({ clientId: 'CLT-0001', driver: 'mock', config: {}, secrets: {} });
    const result = await adapter.testConnection();

    expect(result.source).toBe('mock');
    expect(Date.parse(result.syncedAt)).not.toBeNaN();
  });

  it('declares exactly the deferred methods the drivers schedule', () => {
    expect(DEFERRED_METHODS.sort()).toEqual(['awaitGoodsReceipt', 'awaitPaymentRun']);
  });
});

describe('envelope encryption', () => {
  it('wraps a data key under the master key and round-trips a secret through it', () => {
    const dataKey = generateDataKey();
    const wrapped = wrapDataKey(dataKey);

    expect(wrapped.startsWith('v1:')).toBe(true);
    expect(wrapped).not.toContain(dataKey.toString('base64'));

    const sealed = encryptWithDataKey(dataKey, 'hunter2');
    expect(sealed.startsWith('v2:')).toBe(true);
    expect(sealed).not.toContain('hunter2');

    expect(decryptWithDataKey(unwrapDataKey(wrapped), sealed)).toBe('hunter2');
  });

  it('still reads v1 blobs, so Phase 3 MFA secrets keep working', () => {
    expect(decrypt(encrypt('JBSWY3DPEHPK3PXP'))).toBe('JBSWY3DPEHPK3PXP');
  });

  it('refuses a secret encrypted under a different data key', () => {
    const sealed = encryptWithDataKey(generateDataKey(), 'hunter2');
    expect(() => decryptWithDataKey(generateDataKey(), sealed)).toThrow();
  });

  it('a connection stores credentials encrypted and never serialises them', async () => {
    const connection = await withoutTenantScope(() => rawPrisma.sapConnection.create({
      data: { clientId: 'CLT-0001', environment: 'sandbox', driver: 's4_odata' },
      omit: { wrappedDataKey: false },
    }));
    const wrappedDataKey = await setSecrets(connection, { username: 'RFCUSER', password: 'hunter2' });
    await withoutTenantScope(() => rawPrisma.sapConnection.update({ where: { pk: connection.pk }, data: { wrappedDataKey } }));

    const secretRow = await rawPrisma.sapConnectionSecret.findFirst({ where: { connectionPk: connection.pk, name: 'password' } });
    expect(secretRow.ciphertext).not.toContain('hunter2');
    expect(secretRow.ciphertext.startsWith('v2:')).toBe(true);

    // The obvious accident — res.json(connection) — cannot leak either half:
    // wrappedDataKey/secrets are omitted from a default (non-raw) fetch.
    const forDisplay = await withoutTenantScope(() => prisma.sapConnection.findFirst({ where: { clientId: 'CLT-0001' } }));
    const serialised = JSON.stringify(forDisplay);
    expect(serialised).not.toContain('hunter2');
    expect(serialised).not.toContain(wrappedDataKey);

    const reloaded = await withoutTenantScope(() =>
      rawPrisma.sapConnection.findFirst({ where: { clientId: 'CLT-0001' }, omit: { wrappedDataKey: false } }));
    expect(await decryptSecrets(reloaded)).toEqual({ username: 'RFCUSER', password: 'hunter2' });
    expect(await secretNames(reloaded)).toEqual(['password', 'username']);
  });

  it('cannot decrypt a connection loaded without its wrapped key', async () => {
    const connection = await withoutTenantScope(() => rawPrisma.sapConnection.create({
      data: { clientId: 'CLT-0001', environment: 'sandbox', driver: 's4_odata' },
      omit: { wrappedDataKey: false },
    }));
    const wrappedDataKey = await setSecrets(connection, { password: 'hunter2' });
    await withoutTenantScope(() => rawPrisma.sapConnection.update({ where: { pk: connection.pk }, data: { wrappedDataKey } }));

    // The default fetch omits wrappedDataKey — decryptSecrets() needs it and
    // has nothing to work with.
    const forDisplay = await withoutTenantScope(() => prisma.sapConnection.findFirst({ where: { clientId: 'CLT-0001' } }));
    expect(await decryptSecrets(forDisplay)).toEqual({});
  });

  it('clears a credential when it is set to empty, and leaves untouched ones alone', async () => {
    const connection = await withoutTenantScope(() => rawPrisma.sapConnection.create({
      data: { clientId: 'CLT-0001', environment: 'sandbox', driver: 's4_odata' },
      omit: { wrappedDataKey: false },
    }));
    const wrappedDataKey = await setSecrets(connection, { username: 'RFCUSER', password: 'hunter2' });
    const updated = { ...connection, wrappedDataKey };
    await setSecrets(updated, { password: '' });

    expect(await secretNames(updated)).toEqual(['username']);
  });
});

describe('the circuit breaker', () => {
  const failing = () => Promise.reject(new Error('gateway down'));

  it('opens after the threshold and then refuses without calling through', async () => {
    const breaker = createCircuitBreaker({ label: 'test', failureThreshold: 3, resetAfterMs: 10_000 });

    for (let attempt = 0; attempt < 3; attempt += 1) {
      await expect(breaker.run(failing)).rejects.toThrow('gateway down');
    }

    expect(breaker.state).toBe('open');

    const call = jest.fn();
    await expect(breaker.run(call)).rejects.toMatchObject({ code: 'sap_circuit_open' });
    expect(call).not.toHaveBeenCalled();
  });

  it('half-opens after the cooldown, and one success closes it', async () => {
    const breaker = createCircuitBreaker({ label: 'test', failureThreshold: 1, resetAfterMs: 0 });

    await expect(breaker.run(failing)).rejects.toThrow();
    expect(breaker.state).toBe('half-open');

    await expect(breaker.run(async () => 'ok')).resolves.toBe('ok');
    expect(breaker.state).toBe('closed');
    expect(breaker.snapshot().failures).toBe(0);
  });

  it('re-opens immediately when the half-open probe fails', async () => {
    const breaker = createCircuitBreaker({ label: 'test', failureThreshold: 1, resetAfterMs: 20 });

    await expect(breaker.run(failing)).rejects.toThrow();
    expect(breaker.state).toBe('open');

    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(breaker.state).toBe('half-open');

    // The probe fails, and the cooldown starts again from now — one failure
    // against a threshold of one is enough because the system has just said it
    // is still down.
    await expect(breaker.run(failing)).rejects.toThrow();
    expect(breaker.state).toBe('open');
  });

  // Issue #70: not_implemented is thrown *inside* the wrapped call, before
  // sap/index.js's wrapImmediate ever gets a chance to re-throw it unwrapped
  // — so, before this fix, calling an unbuilt driver method counted the same
  // as a real transport failure, and five of them tripped the breaker for
  // every other method on that tenant.
  const notImplemented = () => {
    const error = new Error('not_implemented: the ecc_rfc driver does not implement getPoStatus() yet');
    error.code = 'not_implemented';
    return Promise.reject(error);
  };

  it('ten not_implemented calls leave the breaker closed', async () => {
    const breaker = createCircuitBreaker({ label: 'test', failureThreshold: 5, resetAfterMs: 10_000 });

    for (let attempt = 0; attempt < 10; attempt += 1) {
      // eslint-disable-next-line no-await-in-loop
      await expect(breaker.run(notImplemented)).rejects.toMatchObject({ code: 'not_implemented' });
    }

    expect(breaker.state).toBe('closed');
    expect(breaker.snapshot().failures).toBe(0);

    // A real method on the same tenant still gets to call through — the
    // self-inflicted outage this issue describes never happens.
    const call = jest.fn(() => Promise.resolve('ok'));
    await expect(breaker.run(call)).resolves.toBe('ok');
    expect(call).toHaveBeenCalledTimes(1);
  });

  // A driver's honest "SAP has nothing here" (contract.js's SapNotFoundError)
  // is a business answer, not an outage, and must not count either.
  const sapNotFound = () => {
    const error = new Error('sap_not_found: no purchase order 4500000001 for this vendor');
    error.code = 'sap_not_found';
    return Promise.reject(error);
  };

  it('a sap_not_found error does not count toward the failure threshold', async () => {
    const breaker = createCircuitBreaker({ label: 'test', failureThreshold: 3, resetAfterMs: 10_000 });

    for (let attempt = 0; attempt < 10; attempt += 1) {
      // eslint-disable-next-line no-await-in-loop
      await expect(breaker.run(sapNotFound)).rejects.toMatchObject({ code: 'sap_not_found' });
    }

    expect(breaker.state).toBe('closed');
    expect(breaker.snapshot().failures).toBe(0);
  });

  it('still trips on a genuine failure even after exempt errors in between', async () => {
    const breaker = createCircuitBreaker({ label: 'test', failureThreshold: 2, resetAfterMs: 10_000 });

    await expect(breaker.run(notImplemented)).rejects.toMatchObject({ code: 'not_implemented' });
    await expect(breaker.run(failing)).rejects.toThrow('gateway down');
    await expect(breaker.run(sapNotFound)).rejects.toMatchObject({ code: 'sap_not_found' });
    await expect(breaker.run(failing)).rejects.toThrow('gateway down');

    // Two real failures against a threshold of two — the exempt calls in
    // between never counted, but genuine ones still do.
    expect(breaker.state).toBe('open');
  });
});

describe('getSapAdapterForClient', () => {
  it('gives an unconfigured tenant the mock driver rather than failing', async () => {
    const adapter = await getSapAdapterForClient('CLT-0001');
    expect(adapter.driver).toBe('mock');
    expect(adapter.environment).toBe('sandbox');
  });

  it('caches per client and re-reads after a configuration change', async () => {
    const first = await getSapAdapterForClient('CLT-0001');
    expect(await getSapAdapterForClient('CLT-0001')).toBe(first);

    await withoutTenantScope(() => prisma.sapConnection.create({
      data: { clientId: 'CLT-0001', environment: 'sandbox', driver: 's4_odata', config: { baseUrl: 'https://s4.example.com', sapClient: '100' } },
    }));

    const second = await getSapAdapterForClient('CLT-0001');
    expect(second).not.toBe(first);
    expect(second.driver).toBe('s4_odata');
  });

  it('follows the tenant onto production once it has been promoted', async () => {
    await withoutTenantScope(async () => {
      await prisma.sapConnection.create({ data: { clientId: 'CLT-0001', environment: 'sandbox', driver: 'mock' } });
      await prisma.sapConnection.create({ data: { clientId: 'CLT-0001', environment: 'production', driver: 'ecc_rfc', config: { ashost: 'sap.example.com', sysnr: '00', sapClient: '100' } } });
      await rawPrisma.client.updateMany({ where: { clientId: 'CLT-0001' }, data: { sapEnvironment: 'production' } });
    });

    const adapter = await getSapAdapterForClient('CLT-0001');
    expect(adapter.driver).toBe('ecc_rfc');
    expect(adapter.environment).toBe('production');
  });

  it('never hands two tenants the same adapter', async () => {
    await seedClient({ clientId: 'CLT-0002', slug: 'rival', companyName: 'Rival' });

    const a = await getSapAdapterForClient('CLT-0001');
    const b = await getSapAdapterForClient('CLT-0002');

    expect(a.clientId).toBe('CLT-0001');
    expect(b.clientId).toBe('CLT-0002');
    expect(a).not.toBe(b);
  });

  it('refuses to build an adapter with no tenant', async () => {
    await expect(getSapAdapterForClient(null)).rejects.toThrow(/requires a clientId/);
  });
});

describe('the mock driver', () => {
  it('logs a call under the transaction registry’s own code and direction', async () => {
    const adapter = await getSapAdapterForClient('CLT-0001');

    await runWithTenant('CLT-0001', () => adapter.quotationUpdatePrice({
      vendor: { vendorId: 'vendor_1' }, sapRfqNumber: '6000000072', items: [],
    }));

    const entry = await runWithTenant('CLT-0001', () => prisma.sapLog.findFirst({ where: { documentRef: '6000000072' } }));
    expect(entry).toMatchObject({
      name: SAP_TRANSACTIONS.QUOTATION_PRICE_UPDATE.code,
      type: SAP_TRANSACTIONS.QUOTATION_PRICE_UPDATE.type,
      direction: SAP_TRANSACTIONS.QUOTATION_PRICE_UPDATE.direction,
      status: 'SUCCESS',
      clientId: 'CLT-0001',
    });
  });

  it('takes its timings from configuration rather than a literal in a controller', async () => {
    const fast = buildTransientAdapter({
      clientId: 'CLT-0001', driver: 'mock', secrets: {},
      config: { timings: { goodsReceiptMs: 0 } },
    });

    const handler = jest.fn(async (receipt) => ({ id: receipt.grnId, items: receipt.items, sapMigoDoc: receipt.sapMigoDoc }));
    await fast.awaitGoodsReceipt({ asn: { id: 'ASN-1', vendorId: 'vendor_1', items: [{ line: 10, shippedQuantity: 100, materialCode: 'MAT-1', description: 'x', uom: 'EA' }] }, po: { id: 'PO-1' }, vendorId: 'vendor_1' }, handler);

    expect(handler).toHaveBeenCalledTimes(1);

    const [receipt] = handler.mock.calls[0];
    // 95% accepted by default — the rejected remainder is what exercises the
    // three-way match downstream.
    expect(receipt.items[0]).toMatchObject({ receivedQuantity: 100, acceptedQuantity: 95, rejectedQuantity: 5 });
    expect(receipt.source).toBe('mock');
  });

  it('honours a driver behaviour override', async () => {
    const strict = buildTransientAdapter({
      clientId: 'CLT-0001', driver: 'mock', secrets: {},
      config: { timings: { goodsReceiptMs: 0 }, behaviour: { grnAcceptanceRate: 1 } },
    });

    const handler = jest.fn(async (receipt) => ({ id: receipt.grnId }));
    await strict.awaitGoodsReceipt({ asn: { id: 'ASN-1', vendorId: 'v', items: [{ line: 10, shippedQuantity: 100 }] }, po: { id: 'PO-1' }, vendorId: 'v' }, handler);

    expect(handler.mock.calls[0][0].items[0].rejectedQuantity).toBe(0);
  });

  it('writes no log and resolves nothing when the handler declines the answer', async () => {
    const adapter = await getSapAdapterForClient('CLT-0001');

    await adapter.awaitGoodsReceipt(
      { asn: { id: 'ASN-1', vendorId: 'v', items: [{ line: 10, shippedQuantity: 10 }] }, po: { id: 'PO-1' }, vendorId: 'v' },
      async () => null,
    );

    const logs = await runWithTenant('CLT-0001', () => prisma.sapLog.count({}));
    expect(logs).toBe(0);
  });

  it('binds the tenant around a deferred answer without the caller doing it', async () => {
    const adapter = await getSapAdapterForClient('CLT-0001');
    let boundInsideHandler = null;

    await adapter.awaitPaymentRun(
      { invoice: { id: 'INV-1', vendorId: 'v', totalAmount: 1000 }, vendorId: 'v' },
      async () => {
        // A query here would throw if the tenant were not bound.
        boundInsideHandler = await prisma.sapLog.count({});
        return { id: 'PMT-1' };
      },
    );

    expect(boundInsideHandler).toBe(0);

    const entry = await runWithTenant('CLT-0001', () => prisma.sapLog.findFirst({ where: { documentRef: 'PMT-1' } }));
    expect(entry.name).toBe(SAP_TRANSACTIONS.PAYMENT_RUN.code);
  });

  it('records a failed call rather than losing it', async () => {
    const adapter = buildTransientAdapter({ clientId: 'CLT-0001', driver: 'ecc_rfc', config: {}, secrets: {} });

    await expect(runWithTenant('CLT-0001', () => adapter.vendorCreate({ vendor: { vendorId: 'v' } })))
      .rejects.toMatchObject({ code: 'not_implemented' });

    const entry = await runWithTenant('CLT-0001', () => prisma.sapLog.findFirst({ where: { name: SAP_TRANSACTIONS.VENDOR_CREATE.code } }));
    expect(entry.status).toBe('FAILED');
    expect(entry.errorMessage).toMatch(/not_implemented/);
  });

  // Phase 7: VENDOR_CR contract — mock accepts the { vendor, settings } args
  // the real driver now needs and logs the tenant's account group alongside
  // the vendor's own fields.
  it('vendorCreate accepts the tenant sapVendorCreate settings and returns a code on the spot', async () => {
    const adapter = await getSapAdapterForClient('CLT-0001');
    const vendor = { pk: 'v1', vendorId: 'vendor_1', companyName: 'Acme Pvt Ltd', gstin: '27AAAPL1234C1ZE', pan: 'AAAPL1234C', email: 'a@b.com' };

    const result = await runWithTenant('CLT-0001', () => adapter.vendorCreate({ vendor, settings: { accountGroup: 'LIEF' } }));
    expect(result.sapVendorCode).toMatch(/^VND-\d{5}$/);

    const entry = await runWithTenant('CLT-0001', () => prisma.sapLog.findFirst({ where: { documentRef: 'v1' } }));
    expect(entry.status).toBe('SUCCESS');
    expect(JSON.parse(entry.payload).accountGroup).toBe('LIEF');
  });
});

describe('the SAP field codec (sap/mappings/fields.js, applied by the wrapper)', () => {
  it('a method declared with `fields` receives encoded args, not what the caller passed', async () => {
    // vendorMiroDisplay declares { 'vendor.sapVendorCode': 'LIFNR' } in
    // contract.js. Patch the driver registry's own `create` (what
    // sap/index.js's buildAdapter actually calls) so the built driver's
    // vendorMiroDisplay records exactly what args it received, then restore
    // it — this mutates the shared DRIVERS singleton, so other tests must
    // see it put back regardless of outcome.
    const { DRIVERS } = require('../sap/drivers');
    const originalCreate = DRIVERS.mock.create;
    let capturedArgs = null;

    DRIVERS.mock.create = (opts) => {
      const driver = originalCreate(opts);
      const originalMethod = driver.vendorMiroDisplay;
      driver.vendorMiroDisplay = (args) => {
        capturedArgs = args;
        return originalMethod(args);
      };
      return driver;
    };

    try {
      const adapter = buildTransientAdapter({ clientId: 'CLT-0001', driver: 'mock', config: {}, secrets: {} });
      await runWithTenant('CLT-0001', () => adapter.vendorMiroDisplay({
        vendor: { sapVendorCode: '10423' },
        invoices: [],
      }));
    } finally {
      DRIVERS.mock.create = originalCreate;
    }

    expect(capturedArgs.vendor.sapVendorCode).toBe('0000010423');
  });

  it('rejects an over-length LIFNR (which is never truncated) before the driver is called', async () => {
    const adapter = buildTransientAdapter({ clientId: 'CLT-0001', driver: 'mock', config: {}, secrets: {} });

    await expect(runWithTenant('CLT-0001', () => adapter.vendorMiroDisplay({
      vendor: { sapVendorCode: '1'.repeat(11) }, // 11 digits — exceeds LIFNR's 10-char max
      invoices: [],
    }))).rejects.toMatchObject({ code: 'sap_field_invalid' });
  });

  it('a SapFieldError does not increment the circuit breaker\'s failure count', async () => {
    const adapter = buildTransientAdapter({ clientId: 'CLT-0001', driver: 'mock', config: {}, secrets: {} });

    await expect(runWithTenant('CLT-0001', () => adapter.vendorMiroDisplay({
      vendor: { sapVendorCode: '1'.repeat(11) },
      invoices: [],
    }))).rejects.toMatchObject({ code: 'sap_field_invalid' });

    expect(adapter.circuit().failures).toBe(0);
  });

  it('an unmapped unit of measure rejects with a message an operator can act on', async () => {
    // The mock driver's own methods never carry a MEINS-declared field today
    // (contract.js only declares LIFNR/EBELN fields — see its comments), so
    // this exercises the registry directly, the same way a future write
    // would reach it via applyFieldEncoding.
    const { encodeForSap, SapFieldError } = require('../sap/mappings/fields');
    expect(() => encodeForSap('MEINS', 'Cartons')).toThrow(SapFieldError);
  });
});

describe('s4_odata vendorCreate (VENDOR_CR)', () => {
  it('is a plain POST built from the mapping table, and fails honestly with no reachable gateway', async () => {
    // A loopback gateway is exactly what the SAP network guard refuses unless
    // an on-premises address is allow-listed; this test needs the connection
    // itself to be refused, so it lists the address (sap/networkGuard.js).
    process.env.SAP_ALLOWED_PRIVATE_HOSTS = '127.0.0.1';
    const adapter = buildTransientAdapter({
      clientId: 'CLT-0001', driver: 's4_odata', secrets: {},
      config: { baseUrl: 'http://127.0.0.1:1', timeoutMs: 200 },
    });
    const vendor = { pk: 'v1', vendorId: 'vendor_1', companyName: 'Acme Pvt Ltd', gstin: '27AAAPL1234C1ZE', pan: 'AAAPL1234C', email: 'a@b.com' };

    await expect(runWithTenant('CLT-0001', () => adapter.vendorCreate({ vendor, settings: { accountGroup: 'LIEF' } })))
      .rejects.toMatchObject({ code: 'sap_call_failed' });
    delete process.env.SAP_ALLOWED_PRIVATE_HOSTS;
  });
});

describe('s4_odata vendorReject (issue #59)', () => {
  it('throws not_implemented rather than logging a call it never made', async () => {
    const adapter = buildTransientAdapter({ clientId: 'CLT-0001', driver: 's4_odata', config: {}, secrets: {} });
    const vendor = { pk: 'v1', vendorId: 'vendor_1' };

    // No confirmed SAP endpoint exists for this yet (unlike vendorCreate's
    // VENDOR_CR), and VENDOR_REJECT is registered as a real OData transaction
    // — so, unlike vendorVerifyKyc (a genuine third-party check, just not to
    // SAP), there is nothing honest this method could log here.
    await expect(runWithTenant('CLT-0001', () => adapter.vendorReject({ vendor, reason: 'test' })))
      .rejects.toMatchObject({ code: 'not_implemented' });

    const entry = await runWithTenant('CLT-0001', () => prisma.sapLog.findFirst({ where: { name: SAP_TRANSACTIONS.VENDOR_REJECT.code } }));
    expect(entry.status).toBe('FAILED');
    expect(entry.errorMessage).toMatch(/not_implemented/);
  });
});

describe('platform SAP configuration', () => {
  const configure = (token, environment, body) =>
    request(app).put(`/api/platform/tenants/CLT-0001/sap/${environment}`).set(bearer(token)).send(body);

  const s4Body = (overrides = {}) => ({
    driver: 's4_odata',
    config: { baseUrl: 'https://s4.example.com', sapClient: '100', companyCode: '1000' },
    secrets: { username: 'RFCUSER', password: 'hunter2' },
    ...overrides,
  });

  it('returns the driver catalogue and both environments', async () => {
    const { token } = await createOperatorSession();

    const res = await request(app).get('/api/platform/tenants/CLT-0001/sap').set(bearer(token));

    expect(res.status).toBe(200);
    expect(res.body.activeEnvironment).toBe('sandbox');
    expect(res.body.drivers.map((entry) => entry.key).sort()).toEqual([...DRIVER_KEYS].sort());
    expect(res.body.connections.map((entry) => entry.environment)).toEqual(['sandbox', 'production']);
    expect(res.body.connections.every((entry) => entry.connection === null)).toBe(true);
  });

  it('the catalogue carries field names but no values', () => {
    const catalogue = driverCatalogue();
    const serialised = JSON.stringify(catalogue);

    // A credential's *name* is public; its value never is.
    expect(serialised).toContain('password');

    // The registry's internals — the driver factory and its validator — must
    // not be serialised out to the console. Asserted on the keys rather than as
    // a substring of the JSON: config field names and their defaults legitimately
    // contain these words (vendorCrPath defaults to "/zvendor_create/VENDOR_CR"),
    // and a substring check reads that as a leak.
    for (const entry of catalogue) {
      expect(Object.keys(entry)).not.toContain('create');
      expect(Object.keys(entry)).not.toContain('validateConfig');
    }
  });

  it('stores a connection, and never returns the credentials', async () => {
    const { token } = await createOperatorSession();

    const res = await configure(token, 'sandbox', s4Body());

    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).not.toContain('hunter2');
    expect(res.body.connection.configuredSecrets).toEqual(['password', 'username']);
    expect(res.body.connection.config).toEqual({ baseUrl: 'https://s4.example.com', sapClient: '100', companyCode: '1000' });

    const reread = await request(app).get('/api/platform/tenants/CLT-0001/sap').set(bearer(token));
    expect(JSON.stringify(reread.body)).not.toContain('hunter2');
  });

  it('refuses a configuration the driver considers incomplete', async () => {
    const { token } = await createOperatorSession();

    const res = await configure(token, 'sandbox', s4Body({ config: { sapClient: '100' } }));

    expect(res.status).toBe(400);
    expect(res.body.errors.baseUrl).toMatch(/required/i);
  });

  it('refuses a credential the driver does not have', async () => {
    const { token } = await createOperatorSession();

    const res = await configure(token, 'sandbox', s4Body({ secrets: { apiKey: 'x' } }));

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/no credential named apiKey/);
  });

  // Issue #79: this driver's Z endpoints are documented as reachable with no
  // authentication at all when no technical-user credentials are configured
  // (see the driver's own authHeader). A sandbox can run that way; a
  // production connection must not be savable without credentials.
  it('refuses a production connection with no credentials', async () => {
    const { token } = await createOperatorSession();

    const res = await configure(token, 'production', s4Body({ secrets: {} }));

    expect(res.status).toBe(400);
    expect(res.body.errors.credentials).toMatch(/production requires/i);
  });

  it('refuses a production connection missing just one of two required credentials', async () => {
    const { token } = await createOperatorSession();

    const res = await configure(token, 'production', s4Body({ secrets: { username: 'RFCUSER' } }));

    expect(res.status).toBe(400);
    expect(res.body.errors.credentials).toMatch(/password/i);
  });

  it('accepts a sandbox connection with no credentials — only production requires them', async () => {
    const { token } = await createOperatorSession();

    const res = await configure(token, 'sandbox', s4Body({ secrets: {} }));

    expect(res.status).toBe(200);
  });

  it('accepts a production connection once both credentials are configured', async () => {
    const { token } = await createOperatorSession();

    const res = await configure(token, 'production', s4Body());

    expect(res.status).toBe(200);
  });

  // Credentials are write-only: the console never has them to send back, so
  // an edit that omits them means "keep what is stored". Judging only the
  // request's own secrets refused every later edit of a production connection.
  it('accepts an edit of a production connection that leaves its stored credentials alone', async () => {
    const { token } = await createOperatorSession();
    await configure(token, 'production', s4Body());

    const res = await configure(token, 'production', s4Body({
      config: { baseUrl: 'https://s4.example.com', sapClient: '100', companyCode: '1000', timeoutMs: 15000 },
      secrets: {},
    }));

    expect(res.status).toBe(200);
    expect(res.body.connection.config.timeoutMs).toBe(15000);
    expect(res.body.connection.configuredSecrets).toEqual(['password', 'username']);
  });

  it('still refuses a production edit that clears a stored credential', async () => {
    const { token } = await createOperatorSession();
    await configure(token, 'production', s4Body());

    const res = await configure(token, 'production', s4Body({ secrets: { password: '' } }));

    expect(res.status).toBe(400);
    expect(res.body.errors.credentials).toMatch(/password/i);
  });

  it('does not count another driver\'s stored credentials towards production', async () => {
    const { token } = await createOperatorSession();
    await configure(token, 'production', s4Body());

    const res = await configure(token, 'production', {
      driver: 'ecc_rfc',
      config: { ashost: 'ecc.example.com', sysnr: '00', client: '100' },
      secrets: {},
    });

    expect(res.status).toBe(400);
    expect(res.body.errors.credentials).toMatch(/production requires/i);
  });

  it('refuses an unknown driver and an unknown environment', async () => {
    const { token } = await createOperatorSession();

    expect((await configure(token, 'sandbox', s4Body({ driver: 'hana_dreams' }))).status).toBe(400);
    expect((await configure(token, 'staging', s4Body())).status).toBe(400);
  });

  it('drops the previous test result when the configuration changes', async () => {
    const { token } = await createOperatorSession();

    await configure(token, 'sandbox', { driver: 'mock', config: {}, secrets: {} });
    const tested = await request(app).post('/api/platform/tenants/CLT-0001/sap/sandbox/test').set(bearer(token));
    expect(tested.body.result.ok).toBe(true);

    const changed = await configure(token, 'sandbox', { driver: 'mock', config: { timings: { goodsReceiptMs: 0 } }, secrets: {} });
    expect(changed.body.connection.lastTest).toBeNull();
  });

  it('tests a connection and records the outcome on both trails', async () => {
    const { token, operator } = await createOperatorSession();
    await configure(token, 'sandbox', { driver: 'mock', config: {}, secrets: {} });

    const res = await request(app).post('/api/platform/tenants/CLT-0001/sap/sandbox/test').set(bearer(token));

    expect(res.status).toBe(200);
    expect(res.body.result).toMatchObject({ ok: true, driver: 'mock', testedBy: operator.email });

    const trail = await withoutTenantScope(() => rawPrisma.sapConnectionAudit.findFirst({ where: { action: AUDIT_ACTIONS.SAP_CONNECTION_TESTED } }));
    expect(trail).toMatchObject({ clientId: 'CLT-0001', environment: 'sandbox', actorEmail: operator.email });
    expect(trail.result.ok).toBe(true);

    const audit = await withoutTenantScope(() => rawPrisma.auditLog.findFirst({ where: { action: AUDIT_ACTIONS.SAP_CONNECTION_TESTED } }));
    expect(audit.clientId).toBe('CLT-0001');
  });

  it('records field-level changes and credential names, but never a credential', async () => {
    const { token } = await createOperatorSession();

    await configure(token, 'sandbox', s4Body());
    await configure(token, 'sandbox', s4Body({ config: { baseUrl: 'https://s4-new.example.com', sapClient: '200', companyCode: '1000' }, secrets: { password: 'newpass' } }));

    const entries = await withoutTenantScope(() => rawPrisma.sapConnectionAudit.findMany({ where: { clientId: 'CLT-0001' }, orderBy: { at: 'asc' } }));

    expect(entries.map((entry) => entry.action)).toEqual([
      AUDIT_ACTIONS.SAP_CONNECTION_CREATED,
      AUDIT_ACTIONS.SAP_CONNECTION_UPDATED,
    ]);
    expect(entries[1].changes.baseUrl).toMatchObject({ from: 'https://s4.example.com', to: 'https://s4-new.example.com' });
    expect(entries[1].secretsChanged).toEqual(['password']);
    expect(JSON.stringify(entries)).not.toContain('newpass');
    expect(JSON.stringify(entries)).not.toContain('hunter2');
  });

  it('keeps the connection trail append-only', async () => {
    const { token } = await createOperatorSession();
    await configure(token, 'sandbox', { driver: 'mock', config: {}, secrets: {} });

    const entry = await withoutTenantScope(() => rawPrisma.sapConnectionAudit.findFirst({ where: { clientId: 'CLT-0001' } }));

    await expect(withoutTenantScope(() => prisma.sapConnectionAudit.update({ where: { pk: entry.pk }, data: { actorEmail: 'someone.else@example.com' } }))).rejects.toThrow(/append-only/);
    await expect(withoutTenantScope(() => prisma.sapConnectionAudit.deleteMany({}))).rejects.toThrow(/append-only/);
  });
});

describe('promotion to production', () => {
  const promote = (token, environment, reason = 'go live') =>
    request(app).post('/api/platform/tenants/CLT-0001/sap/promote').set(bearer(token)).send({ environment, reason });

  it('refuses to promote onto an environment that has no connection', async () => {
    const { token } = await createOperatorSession();

    const res = await promote(token, 'production');
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/No production connection/);
  });

  it('refuses to promote onto a connection that has not passed a test', async () => {
    const { token } = await createOperatorSession();
    await request(app).put('/api/platform/tenants/CLT-0001/sap/production').set(bearer(token))
      .send({ driver: 'mock', config: {}, secrets: {} });

    const res = await promote(token, 'production');
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/Test the production connection/);

    const client = await withoutTenantScope(() => rawPrisma.client.findFirst({ where: { clientId: 'CLT-0001' } }));
    expect(client.sapEnvironment).toBe('sandbox');
  });

  it('promotes once the test passes, and the tenant’s traffic follows', async () => {
    const { token, operator } = await createOperatorSession();
    await request(app).put('/api/platform/tenants/CLT-0001/sap/production').set(bearer(token))
      .send({ driver: 'mock', config: { timings: { paymentRunMs: 1 } }, secrets: {} });
    await request(app).post('/api/platform/tenants/CLT-0001/sap/production/test').set(bearer(token));

    const res = await promote(token, 'production');

    expect(res.status).toBe(200);
    expect(res.body.activeEnvironment).toBe('production');

    const adapter = await getSapAdapterForClient('CLT-0001');
    expect(adapter.environment).toBe('production');

    const trail = await withoutTenantScope(() => rawPrisma.sapConnectionAudit.findFirst({ where: { action: AUDIT_ACTIONS.SAP_CONNECTION_PROMOTED } }));
    expect(trail.changes.activeEnvironment).toMatchObject({ from: 'sandbox', to: 'production' });
    expect(trail.actorEmail).toBe(operator.email);
  });

  it('lets a tenant be rolled back to sandbox without qualifying for it', async () => {
    const { token } = await createOperatorSession();
    await withoutTenantScope(async () => {
      await prisma.sapConnection.create({ data: { clientId: 'CLT-0001', environment: 'sandbox', driver: 'mock' } });
      await rawPrisma.client.updateMany({ where: { clientId: 'CLT-0001' }, data: { sapEnvironment: 'production' } });
    });

    const res = await promote(token, 'sandbox', 'incident rollback');
    expect(res.status).toBe(200);
    expect(res.body.activeEnvironment).toBe('sandbox');
  });

  it('refuses to promote onto the environment the tenant is already on', async () => {
    const { token } = await createOperatorSession();
    const res = await promote(token, 'sandbox');

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/already running/);
  });
});

describe('who may configure SAP', () => {
  it('an sap_manager may configure, and never sees tenant business data', async () => {
    const { token } = await createOperatorSession({ role: ROLES.SAP_MANAGER });

    expect((await request(app).get('/api/platform/tenants/CLT-0001/sap').set(bearer(token))).status).toBe(200);
    // tenant:manage is not theirs — the export is the console's only route to a
    // tenant's documents, and it stays shut.
    expect((await request(app).get('/api/platform/tenants/CLT-0001/export').set(bearer(token))).status).toBe(403);
  });

  it('a tenant administrator cannot reach the SAP screens at all', async () => {
    const { createTenantUser } = require('./helpers');
    const { token } = await createTenantUser({ role: ROLES.CLIENT_ADMIN });

    const res = await request(app).get('/api/platform/tenants/CLT-0001/sap').set(bearer(token));
    // 404, not 403: a tenant account must not learn the console exists.
    expect(res.status).toBe(404);
  });

  it('answers 404 for a tenant that does not exist, rather than confirming it', async () => {
    const { token } = await createOperatorSession();

    const res = await request(app).get('/api/platform/tenants/CLT-9999/sap').set(bearer(token));
    expect(res.status).toBe(404);
  });
});

describe('one tenant’s SAP configuration is invisible to another', () => {
  beforeEach(() => seedClient({ clientId: 'CLT-0002', slug: 'rival', companyName: 'Rival Manufacturing' }));

  it('keeps connections, adapters and change history apart', async () => {
    const { token } = await createOperatorSession();

    await request(app).put('/api/platform/tenants/CLT-0001/sap/sandbox').set(bearer(token))
      .send({ driver: 'mock', config: { timings: { paymentRunMs: 1 } }, secrets: {} });
    await request(app).put('/api/platform/tenants/CLT-0002/sap/sandbox').set(bearer(token))
      .send({ driver: 's4_odata', config: { baseUrl: 'https://rival.example.com', sapClient: '900', companyCode: '2000' }, secrets: { password: 'rival-secret' } });

    const first = await request(app).get('/api/platform/tenants/CLT-0001/sap').set(bearer(token));
    expect(JSON.stringify(first.body)).not.toContain('rival.example.com');
    expect(JSON.stringify(first.body)).not.toContain('rival-secret');

    expect((await getSapAdapterForClient('CLT-0001')).driver).toBe('mock');
    expect((await getSapAdapterForClient('CLT-0002')).driver).toBe('s4_odata');

    const trail = await request(app).get('/api/platform/tenants/CLT-0001/sap/audit').set(bearer(token));
    expect(trail.body.entries).toHaveLength(1);
    expect(trail.body.entries.every((entry) => entry.clientId === 'CLT-0001')).toBe(true);
  });

  it('keeps each tenant’s SAP log to itself', async () => {
    const a = await getSapAdapterForClient('CLT-0001');
    const b = await getSapAdapterForClient('CLT-0002');

    await runWithTenant('CLT-0001', () => a.quotationUpdatePrice({ vendor: { vendorId: 'v' }, sapRfqNumber: '6000000001', items: [] }));
    await runWithTenant('CLT-0002', () => b.quotationUpdatePrice({ vendor: { vendorId: 'v' }, sapRfqNumber: '6000000002', items: [] }));

    const seenByA = await runWithTenant('CLT-0001', () => prisma.sapLog.findMany({}));
    expect(seenByA).toHaveLength(1);
    expect(seenByA[0].documentRef).toBe('6000000001');
  });
});
