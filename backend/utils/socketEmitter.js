const logger = require('./logger');

const EVENTS = {
  PO_NEW:           'po:new',
  PO_UPDATED:       'po:updated',
  PO_DELETED:       'po:deleted',
  INVOICE_NEW:      'invoice:new',
  GRN_RECEIVED:     'grn:received',
  ASN_CANCELLED:    'asn:cancelled',
  ASN_APPROVED:     'asn:approved',
  ASN_REJECTED:     'asn:rejected',
  ASN_CHANGED:      'asn:changed',
  // SAP answered about a shipment's inbound delivery: created, or refused.
  ASN_SAP_UPDATED:  'asn:sap_updated',
  PAYMENT_CLEARED:  'payment:cleared',
  RFQ_AWARDED:      'rfq:awarded',
  BID_RECEIVED:     'rfq:bid_received',
  VENDOR_APPROVED:  'vendor:approved',
  LOG_NEW:          'log:new',
};

// Room names are the socket-layer equivalent of the tenant filter: a socket can
// only ever join rooms prefixed with its own JWT's clientId.
const vendorRoom      = (clientId, vendorId) => `client:${clientId}:vendor:${vendorId}`;
const procurementRoom = (clientId) => `client:${clientId}:procurement`;

// clientId is required — an emit without one would cross tenants.
const emitToVendor = (io, clientId, vendorId, event, data) => {
  if (!clientId) {
    throw new Error(`emitToVendor requires a clientId (event: ${event})`);
  }
  if (io && vendorId) {
    const room = vendorRoom(clientId, vendorId);
    logger.debug(`[SocketEmitter] "${event}" → ${room}`);
    io.to(room).emit(event, data);
  }
};

// Emit to all procurement staff of one tenant
const emitToProcurement = (io, clientId, event, data) => {
  if (!clientId) {
    throw new Error(`emitToProcurement requires a clientId (event: ${event})`);
  }
  if (io) {
    const room = procurementRoom(clientId);
    logger.debug(`[SocketEmitter] "${event}" → ${room}`);
    io.to(room).emit(event, data);
  }
};

module.exports = { EVENTS, emitToVendor, emitToProcurement, vendorRoom, procurementRoom };
