import { apiClient } from '../../../lib/api-client';

const saveFile = async (endpoint) => {
  const { blob, filename } = await apiClient.getBlob(endpoint);
  if (typeof window === 'undefined') return;
  const url = window.URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.URL.revokeObjectURL(url);
};

export const rfqService = {
  async getRFQs(params = {}) {
    const qs = new URLSearchParams({ all: 'true', ...params }).toString();
    return apiClient.get(`/rfqs?${qs}`).catch(() => null);
  },

  async getRFQById(rfqId) {
    return apiClient.get(`/rfqs/${rfqId}`).catch(() => null);
  },

  async createRFQ(rfqData) {
    return apiClient.post('/rfqs', rfqData);
  },

  async submitBid(rfqId, bidData) {
    return apiClient.post(`/rfqs/${rfqId}/bid`, bidData);
  },

  async awardBid(rfqId, vendorId) {
    return apiClient.post(`/rfqs/${rfqId}/award`, { vendorId });
  },

  async reissueRFQ(rfqId, newDeadline) {
    return apiClient.put(`/rfqs/${rfqId}/reissue`, { deadlineDate: newDeadline });
  },

  async cancelRFQ(rfqId) {
    return apiClient.put(`/rfqs/${rfqId}/cancel`, {});
  },

  /** The request itself, as a PDF. */
  async downloadRfqPdf(rfqId) {
    return saveFile(`/rfqs/${rfqId}/pdf`);
  },

  /**
   * The export bridge (Phase 5.2): a downloadable file for the awarded PO —
   * csv | xlsx | json | idoc — for the buyer's own team to import into SAP
   * on their own schedule. Not a live SAP write.
   */
  async downloadPoExport(rfqId, format = 'csv') {
    return saveFile(`/rfqs/${rfqId}/export?format=${format}`);
  }
};
