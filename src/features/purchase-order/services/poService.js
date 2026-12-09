import { apiClient } from '../../../lib/api-client';

export const poService = {
  async getPOs(params = {}) {
    const qs = new URLSearchParams(params).toString();
    return apiClient.get(`/pos${qs ? `?${qs}` : ''}`).catch(() => null);
  },

  async getPOById(poId) {
    return apiClient.get(`/pos/${poId}`).catch(() => null);
  },

  async acknowledgePO(poId) {
    return apiClient.put(`/pos/${poId}/acknowledge`, {});
  },

  /**
   * Raise an asset purchase order (account assignment A) in SAP.
   *
   * The only call in this application that creates a document in SAP rather
   * than reading or annotating one SAP already owns — see DECISIONS.md
   * ADR-0042. Deliberately not `.catch(() => null)` like the reads above: a
   * failure here has to reach the caller so the operator learns the order was
   * not created, instead of a silent null that looks like an empty result.
   */
  async createAssetPo(payload) {
    return apiClient.post('/pos/asset', payload);
  },


  // Withdraws a shipment notice that has not been received. The reason is
  // required — the buyer may already have planned a receipt around it.
  async cancelASN(poId, asnId, reason) {
    return apiClient.post(`/pos/${poId}/asn/${asnId}/cancel`, { reason });
  },

  // A shipment across one or more orders: every line names its poId.
  async submitShipment(body) {
    return apiClient.post('/asns', body);
  },
  // The whole shipment again, as submitShipment takes it (ASN design D6).
  async updateShipment(asnId, body) {
    return apiClient.put(`/asns/${asnId}`, body);
  },
  async cancelShipment(asnId, reason) {
    return apiClient.post(`/asns/${asnId}/cancel`, { reason });
  },
  // The tenant admin's decision (asn:approve).
  async approveShipment(asnId) {
    return apiClient.post(`/asns/${asnId}/approve`, {});
  },
  async rejectShipment(asnId, reason) {
    return apiClient.post(`/asns/${asnId}/reject`, { reason });
  },
  // The workspace's ASN monitor (ASN design B1). `query` is a ready query
  // string: plant and date.
  async getAsnMonitor(query = '') {
    return apiClient.get(`/asns/monitor${query ? `?${query}` : ''}`);
  },
  async retryShipmentSap(asnId) {
    return apiClient.post(`/asns/${asnId}/retry`, {});
  },

  // Shipment notice drafts: the supplier's own, with no ASN number until
  // submitted. `pk` is the draft's id.
  async listAsnDrafts() {
    return apiClient.get('/asn-drafts');
  },
  async saveAsnDraft(pk, draft) {
    return pk ? apiClient.put(`/asn-drafts/${pk}`, draft) : apiClient.post('/asn-drafts', draft);
  },
  async deleteAsnDraft(pk) {
    return apiClient.delete(`/asn-drafts/${pk}`);
  },
  async submitAsnDraft(pk) {
    return apiClient.post(`/asn-drafts/${pk}/submit`, {});
  },

  // Answers `{ asns, pagination }` as of finding 4.1. It used to be a bare
  // array of every row — the only list endpoint shaped that way, which
  // src/test/fixtures.js noted in a comment, and one of those issue #186
  // lists. Takes `params` like getPOs now that there are pages to ask for.
  async getASNs(params = {}) {
    const qs = new URLSearchParams(params).toString();
    return apiClient.get(`/asns${qs ? `?${qs}` : ''}`).catch(() => null);
  },

  // Takes `params` for the same reason getPOs does: the supplier's screens
  // read every page (lib/fetchAllPages.js), and this used to be the one call
  // with no way to ask for the second one (issue #280).
  async getGRNs(params = {}) {
    const qs = new URLSearchParams(params).toString();
    return apiClient.get(`/grns${qs ? `?${qs}` : ''}`).catch(() => null);
  },

  /** Every PO SAP itself has for this vendor, with line items and GRNs nested in */
  async getSapStatus() {
    return apiClient.get('/pos/sap-status').catch(() => null);
  },

  /** Everything SAP reports about one order, read live (zpo_grn/Detail). Keyed by portal id or SAP number. */
  async getSapDetail(poId) {
    return apiClient.get(`/pos/${encodeURIComponent(poId)}/sap-detail`);
  },

  // --- Invoicing plans (FPLA/FPLT) -----------------------------------------
  //
  // Reading a plan is part of reading the order, so every signed-in principal
  // who can see the PO can see it. Configuring (dates only — the API enforces
  // it, same rule a supplier's own proposal is held to) and blocking a date
  // need `po:manage`, which suppliers do not hold — the UI hides them, and the
  // API refuses them. There is no way to remove a plan: it is SAP's own
  // record, and nothing here can tell SAP to delete one. Proposing a change
  // is the one write a supplier does hold (`po:invoice-plan:propose`), and it
  // never reaches SAP on its own — see the propose/approve/reject trio at the
  // bottom of this block.

  /** The invoicing plans on one order, with what is billable today */
  async getInvoicePlan(poId) {
    return apiClient.get(`/pos/${poId}/invoice-plan`);
  },

  async saveInvoicePlan(poId, line, plan) {
    return apiClient.put(`/pos/${poId}/items/${line}/invoice-plan`, plan);
  },

  async setInvoicePlanLineBlock(poId, line, planLineNumber, blocked) {
    return apiClient.put(`/pos/${poId}/items/${line}/invoice-plan/lines/${planLineNumber}/block`, { blocked });
  },

  /** Re-read the plans SAP holds for this order and adopt them */
  async syncInvoicePlan(poId) {
    return apiClient.post(`/pos/${poId}/invoice-plan/sync`, {});
  },

  // A supplier proposing a change to a plan already on their own order.
  // Never reaches SAP on its own — po:invoice-plan:propose only stores it for
  // the buyer to approve or reject, which is what the two calls below do.

  async proposeInvoicePlanChange(poId, line, plan) {
    return apiClient.put(`/pos/${poId}/items/${line}/invoice-plan/propose`, plan);
  },

  async approveInvoicePlanChange(poId, line) {
    return apiClient.put(`/pos/${poId}/items/${line}/invoice-plan/propose/approve`, {});
  },

  async rejectInvoicePlanChange(poId, line, reason) {
    return apiClient.put(`/pos/${poId}/items/${line}/invoice-plan/propose/reject`, { reason });
  }
};
