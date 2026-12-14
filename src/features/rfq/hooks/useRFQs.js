'use client';

import { useState, useEffect } from 'react';
import { hasOwnChrome } from '../../../lib/planes';
import { fetchAllPages } from '../../../lib/fetchAllPages';
import { rfqService } from '../services/rfqService';

export function useRFQs(profile) {
  const [rfqs, setRfqs] = useState([]);
  // Whether the first fetch has settled: `rfqs` is [] both before it and
  // after one that found nothing, so it cannot be asked (as posLoaded).
  const [rfqsLoaded, setRfqsLoaded] = useState(false);

  const persistLocally = (updated) => {
    try {
      localStorage.setItem('sap_vendor_portal_rfqs', JSON.stringify(updated));
    } catch (e) {}
  };

  const refreshRFQs = async () => {
    if (typeof window !== 'undefined' && (!localStorage.getItem('jwt_token') || hasOwnChrome(window.location.pathname))) {
      // Nothing will be fetched, so nothing is pending — a screen waiting on
      // `rfqsLoaded` must not wait forever.
      setRfqsLoaded(true);
      return;
    }
    try {
      // Every page: an RFQ the supplier has not quoted on yet is the one most
      // worth seeing, and it is the oldest — so it was exactly what fell off
      // the end of the single page this used to read (issue #280).
      const result = await fetchAllPages((params) => rfqService.getRFQs(params), 'rfqs');
      if (result) {
        setRfqs(result.rows);
        persistLocally(result.rows);
      }
    } catch (e) {
      console.error(e);
    } finally {
      setRfqsLoaded(true);
    }
  };

  useEffect(() => {
    void (async () => {
      await refreshRFQs();
    })();
  }, [profile]);

  // `bid` is the quotation as the RFQ screen holds it: unitPrices keyed by
  // line, deliveryLeadTimeDays, gstRate, validityDate, freight, and the
  // supplier's own quoteRef / discountPct / incoterms (their own columns now,
  // no longer packed into `remarks`). `moq` is deliberately not sent: the bid
  // API has no such field and refuses keys it does not declare.
  const submitBid = async (rfqId, bid) => {
    try {
      const bidData = {
        unitPrices: bid.unitPrices,
        deliveryLeadTimeDays: bid.deliveryLeadTimeDays,
        gstRate: bid.gstRate,
        freight: bid.freight ?? 0,
        validityDate: bid.validityDate,
        uploadedDocs: [],
      };
      // Optional terms are left out when blank rather than sent empty: the
      // API stores what it is given, and an absent key reads as "not stated".
      if (bid.quoteRef) bidData.quoteRef = bid.quoteRef;
      if (bid.discountPct != null && bid.discountPct !== '') bidData.discountPct = Number(bid.discountPct);
      if (bid.incoterms) bidData.incoterms = bid.incoterms;
      const res = await rfqService.submitBid(rfqId, bidData);
      await refreshRFQs();
      // sapSync (rfq.controller.js's submitBid) says whether the same prices
      // also reached SAP's own quotation record — the only place a supplier
      // learns that, now that the separate Update price action is gone.
      return { success: true, sapSync: res?.sapSync };
    } catch (e) {
      console.error(e);
      return { success: false, error: e.message };
    }
  };

  const createRFQ = async (rfqData) => {
    try {
      const res = await rfqService.createRFQ(rfqData);
      await refreshRFQs();
      return { success: true, data: res };
    } catch (e) {
      console.error(e);
      return { success: false, error: e.message };
    }
  };

  const awardVendorBid = async (rfqId, vendorId) => {
    try {
      const res = await rfqService.awardBid(rfqId, vendorId);
      await refreshRFQs();
      return { success: true, po: res?.po || null };
    } catch (e) {
      console.error(e);
      return { success: false, error: e.message, po: null };
    }
  };

  const reissueRFQ = async (rfqId, newDeadline) => {
    try {
      await rfqService.reissueRFQ(rfqId, newDeadline);
      await refreshRFQs();
      return { success: true };
    } catch (e) {
      console.error(e);
      return { success: false, error: e.message };
    }
  };

  const cancelRFQ = async (rfqId) => {
    try {
      await rfqService.cancelRFQ(rfqId);
      await refreshRFQs();
      return { success: true };
    } catch (e) {
      console.error(e);
      return { success: false, error: e.message };
    }
  };

  return {
    rfqs,
    rfqsLoaded,
    submitBid,
    createRFQ,
    awardVendorBid,
    reissueRFQ,
    cancelRFQ,
    refreshRFQs
  };
}
