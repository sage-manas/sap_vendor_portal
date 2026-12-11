import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';
import { sapRegionForState, stateOfGstin } from './sapRegion';

const require = createRequire(import.meta.url);
// The live sandbox's own region catalogue, as the simulator mirrors it —
// misspellings, German "und" and SAP's 20-character cut-offs included.
const { createMockDriver } = require('../../backend/sap/drivers/mock.driver');
const { INDIAN_STATES } = require('../../backend/config/indianStates');

const sandboxRegions = async () => (await createMockDriver({ config: {} }).vendorRegionCatalogue()).data.regions;

describe('sapRegionForState', () => {
  it.each([
    ['Maharashtra', '13'],
    ['Andhra Pradesh', '01'], // SAP: "Andra Pradesh"
    ['Meghalaya', '15'], // SAP: "Megalaya"
    ['Odisha', '18'], // SAP: "Orissa"
    ['Puducherry', '32'], // SAP: "Pondicherry"
    ['Jammu & Kashmir', '09'], // SAP: "Jammu und Kashmir"
    ['Andaman & Nicobar Islands', '26'], // SAP: "Andaman und Nico.In."
    ['Daman & Diu', '29'],
    ['Goa', '05'],
  ])('finds %s as region %s', async (state, code) => {
    expect(sapRegionForState(state, await sandboxRegions())?.code).toBe(code);
  });

  it.each(['Telangana', 'Chhattisgarh', 'Jharkhand', 'Uttarakhand', 'Ladakh'])(
    'answers nothing for %s, which this SAP has no region for',
    async (state) => {
      expect(sapRegionForState(state, await sandboxRegions())).toBeNull();
    },
  );

  // Every state the registry knows either finds its own region or none — never
  // a neighbour's. A wrong region on a vendor master is worse than being asked.
  it('never maps two states to the same region', async () => {
    const regions = await sandboxRegions();
    const found = INDIAN_STATES
      .map(({ name }) => sapRegionForState(name, regions)?.code)
      .filter(Boolean);
    expect(new Set(found).size).toBe(found.length);
  });

  it('answers nothing without a catalogue', () => {
    expect(sapRegionForState('Maharashtra', null)).toBeNull();
    expect(sapRegionForState('Maharashtra', [])).toBeNull();
  });
});

describe('stateOfGstin', () => {
  const states = INDIAN_STATES;

  it('reads the state from the first two digits', () => {
    expect(stateOfGstin('27AAKCN4821P1ZV', states)?.name).toBe('Maharashtra');
  });

  it('answers nothing for a code that names two states, or none', () => {
    expect(stateOfGstin('26AAKCN4821P1ZV', states)).toBeNull();
    expect(stateOfGstin('99AAKCN4821P1ZV', states)).toBeNull();
  });
});
