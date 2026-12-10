const { panOfGstin } = require('./gstin');
const { statesForGstin } = require('../config/indianStates');

// What a GSTIN already says about its holder, so nobody is asked to type it
// again (issue #367). Characters 3–12 are the holder's PAN, and the first two
// digits are the GST state code of the one state the registration belongs to.
//
// The PAN is derived, never trusted: one that is sent and disagrees is
// refused, since a GSTIN and PAN that name two different taxpayers would
// otherwise only be caught at approval, by verification.service.js.
//
// The state is the registry's own spelling (config/indianStates.js) — the
// vocabulary gst.service.js compares — and only when the code names exactly one
// state: 26 covers two pre-merger names, and 97/99 (non-resident, OIDAR) name
// none. Neither is guessed.

const PAN_MISMATCH = 'PAN does not match the GSTIN (characters 3 to 12 of a GSTIN are the PAN)';

const identityOfGstin = (gstin) => {
  const states = statesForGstin(gstin);
  return { pan: panOfGstin(gstin), state: states.length === 1 ? states[0].name : null };
};

/**
 * `data` with `pan` (and `state`) taken from its GSTIN, or `{ errors }` when a
 * PAN was sent that the GSTIN contradicts. `stored` is the row being updated,
 * for a partial write that sends a PAN without its GSTIN.
 *
 * Only fields the write touches are filled: a profile save that sends neither
 * GSTIN nor PAN changes neither.
 */
const withGstinIdentity = (data, stored = {}) => {
  const gstin = data.gstin || stored.gstin;
  if (!gstin || (data.gstin === undefined && data.pan === undefined)) return { data };

  const { pan, state } = identityOfGstin(gstin);
  if (data.pan && String(data.pan).trim().toUpperCase() !== pan) {
    return { errors: { pan: PAN_MISMATCH } };
  }

  return {
    data: {
      ...data,
      pan,
      ...(data.gstin !== undefined && state && { state }),
    },
  };
};

module.exports = { identityOfGstin, withGstinIdentity, PAN_MISMATCH };
