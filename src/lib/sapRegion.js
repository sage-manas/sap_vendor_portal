// Which of SAP's regions (T005S, read from the tenant's own SAP through
// GET /vendors/sap-reference-data) is a given Indian state.
//
// The two lists do not spell states alike. The live sandbox's catalogue says
// "Andra Pradesh", "Megalaya", "Orissa", "Pondicherry", "Jammu und Kashmir" and
// "Andaman und Nico.In." — German-origin customizing, abbreviated to SAP's
// 20-character description and in places misspelled — and it has no entry at
// all for Chhattisgarh, Jharkhand, Uttarakhand, Telangana or Ladakh. Exact
// text matching found none of the first group and pretended about none of the
// second, which is right, but left a supplier from Odisha picking by hand.
//
// So a match is made on a normalised name, then on the first word allowing one
// wrong letter, and answers only when exactly one region fits. Anything less
// certain answers null and the person picks: a wrong region on a vendor master
// is worse than being asked (issue #367).

// States renamed since SAP's descriptions were written. Keyed by the current
// name, normalised.
const RENAMED = {
  odisha: 'orissa',
  puducherry: 'pondicherry',
  uttarakhand: 'uttaranchal',
};

const words = (value) => String(value ?? '')
  .toLowerCase()
  .replace(/&/g, ' and ')
  .replace(/\bund\b/g, ' and ')
  .split(/[^a-z]+/)
  .filter(Boolean);

const normalise = (value) => {
  const joined = words(value).join('');
  return RENAMED[joined] || joined;
};

// One insertion, deletion or substitution apart — "andra"/"andhra",
// "megalaya"/"meghalaya". Enough for SAP's typos, not for two different names.
const oneEditApart = (a, b) => {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i += 1; j += 1; continue; }
    edits += 1;
    if (edits > 1) return false;
    if (a.length > b.length) i += 1;
    else if (b.length > a.length) j += 1;
    else { i += 1; j += 1; }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
};

const firstWord = (value) => {
  const renamed = RENAMED[words(value).join('')];
  return renamed || words(value)[0] || '';
};

/**
 * The region in `regions` (`[{ code, label }]`) that is `stateName`, or null
 * when none is, or more than one might be.
 */
export const sapRegionForState = (stateName, regions) => {
  if (!stateName || !Array.isArray(regions) || !regions.length) return null;

  const target = normalise(stateName);
  const exact = regions.filter((region) => normalise(region.label) === target);
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) return null;

  // A short first word ("goa", "up") is too easy to land on by accident.
  const head = firstWord(stateName);
  if (head.length < 5) return null;
  const close = regions.filter((region) => oneEditApart(firstWord(region.label), head));
  return close.length === 1 ? close[0] : null;
};

/**
 * The state a GSTIN belongs to, from the served state registry
 * (`[{ gstCode, name }]`, GET /meta/indian-states). Null when its code names no
 * state, or more than one — 26 covers two pre-merger names.
 */
export const stateOfGstin = (gstin, states) => {
  const code = String(gstin ?? '').slice(0, 2);
  const matches = (states || []).filter((state) => state.gstCode === code);
  return matches.length === 1 ? matches[0] : null;
};
