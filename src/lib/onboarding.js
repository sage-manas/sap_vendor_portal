// Whether a supplier has finished onboarding, and what the portal shows them
// until they have.
//
// The server is the boundary — backend/middleware/requireOnboarded.js refuses
// the transacting modules outright — and this is the matching UX: a supplier who
// cannot bid should not be shown a bidding tab. The lists are checked against
// their backend counterparts in onboarding.test.js, the same way the nav
// registries are, so hiding a tab and refusing the request stay one rule.

// Mirrors VENDOR_PRE_SUBMISSION in backend/config/statuses.js.
export const PRE_SUBMISSION_STATUSES = ['Draft', 'Pending', 'Rejected'];

// Mirrors VENDOR_AWAITING_DECISION in backend/config/statuses.js.
export const AWAITING_APPROVAL_STATUSES = ['Under Review', 'Pending Approval'];

// The one module a supplier their buyer has not approved yet may reach.
export const ONBOARDING_MODULE = 'registration';

// True while the supplier still has to complete and submit the form. An unknown
// or absent status reads as "not yet onboarding-gated": the profile has not
// loaded, and blanking the navigation on every page load would be worse than
// showing a tab whose request the server will refuse anyway.
export const isOnboarding = (profile) =>
  Boolean(profile?.status) && PRE_SUBMISSION_STATUSES.includes(profile.status);

// True once the supplier has submitted and is waiting on their buyer. Their
// part is done, but the transacting modules stay closed until approval —
// submitting is not the buyer accepting them.
export const isAwaitingApproval = (profile) =>
  Boolean(profile?.status) && AWAITING_APPROVAL_STATUSES.includes(profile.status);

// True once a supplier's vendor master exists in SAP.
export const isRegistrationComplete = (profile) => profile?.status === 'Approved';

// The modules to show. Suppliers their buyer has not approved get the
// registration tab alone; everyone else — approved suppliers and all tenant
// staff — gets the full list.
//
// Approved suppliers used to lose the registration tab ("nothing left to do
// there"). It stays: it is their company profile — bank details, documents,
// the record their buyer approved — and the redesign gives it a permanent
// place at the foot of the sidebar (product decision, 2026-10-16).
//
// `features` is useWorkspaceFeatures(): with shipment notices on hold
// (ADR-0052) the ASN tab goes too. What was already sent stays on each order.
export const modulesFor = (modules, { isSupplier, profile, features }) => {
  if (isSupplier && (isOnboarding(profile) || isAwaitingApproval(profile))) {
    return modules.filter((item) => item.id === ONBOARDING_MODULE);
  }
  if (features && !features.asn) return modules.filter((item) => item.id !== 'asn');
  return modules;
};
