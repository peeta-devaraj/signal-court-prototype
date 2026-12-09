import { readFileSync } from 'node:fs';
import { dataset, examples } from '../fixtures/synthetic.mjs';
import { interpretInput, parseCanonical } from '../fixtures/claim-language.mjs';

function freeze(value) {
  if (value && typeof value === 'object') {
    for (const item of Object.values(value)) freeze(item);
    Object.freeze(value);
  }
  return value;
}

export function readPolicy(path = new URL('../fixtures/policy.json', import.meta.url)) {
  const policy = JSON.parse(readFileSync(path, 'utf8'));
  const limits = [
    'issuerCapBps', 'sectorCapBps', 'grossCapBps', 'stressCeilingBps', 'drawdownTriggerBps',
    'broadShockBps', 'issuerShockBps', 'sectorShockBps', 'forecastMoveCapBps',
  ];
  if (typeof policy.version !== 'string' || limits.some((key) =>
    !Number.isInteger(policy[key]) || policy[key] < 0 || policy[key] > 10000
  ) || policy.drawdownTriggerBps === 0) {
    throw new Error('Invalid policy. Supply integer basis-point limits and a positive drawdown trigger.');
  }
  return freeze(policy);
}

// A replacement adapter returns this normalized desk input from local, trusted files.
// Its mapping must be verified against the real organizer data before use.
export function loadFixture() {
  return { dataset: freeze(structuredClone(dataset)), examples: freeze(structuredClone(examples)), interpretInput, parseCanonical };
}
