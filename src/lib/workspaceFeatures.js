'use client';

import { useWhoami } from './whoami';

// The workspace's switchable modules, as GET /api/auth/me reports them
// (backend/config/tenantSettings.js, group `features`).
//
// Shipment notices (`asn`) and PO acknowledgement (`poAcknowledgement`) are on
// hold and off unless a workspace turns them on. Off, the API refuses anything
// that would create or change one, so a screen hides those actions and keeps
// showing what already exists. Until the session answers, both read as off:
// an action that appears and then vanishes is worse than one that appears
// late.
export function useWorkspaceFeatures() {
  const { workspace } = useWhoami();
  const features = workspace?.features || {};
  const asn = features.asn === true;
  const poAcknowledgement = features.poAcknowledgement === true;
  return {
    asn,
    poAcknowledgement,
    // Whether a shipment acknowledges its order (ADR-0051), which takes both:
    // with shipment notices off nothing can acknowledge an order, so no screen
    // should ask the supplier to.
    acknowledgement: asn && poAcknowledgement,
  };
}
