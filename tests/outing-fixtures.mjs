import {syntheticProject} from './watchlist-fixtures.mjs';
import {createOutingStore} from '../lib/outing/store.mjs';

// Entirely synthetic data for automated tests, never submission evidence.
export function costs() {
  return Object.fromEntries(
    ['ticket', 'fees', 'transport', 'parking', 'food', 'lodging'].map(category => [
      category, unknown('No synthetic quote supplied'),
    ]),
  );
}

export function known(amount, basis = 'sourced') {
  return {amount, currency: 'USD', basis, sourceIds: ['plan-test'], assumption: null, unknownReason: null};
}

export function estimate(amount, assumption) {
  return {amount, currency: 'USD', basis: 'estimate', sourceIds: [], assumption, unknownReason: null};
}

export function unknown(reason) {
  return {amount: null, currency: 'USD', basis: 'unknown', sourceIds: [], assumption: null, unknownReason: reason};
}

export function included(assumption) {
  return {amount: null, currency: 'USD', basis: 'included', sourceIds: [], assumption, unknownReason: null};
}

export function source() {
  return {
    id: 'plan-test', url: 'https://example.com/synthetic-outing-costs',
    retrievedAt: '2026-12-02T15:00:00.000Z', excerpt: 'Synthetic cost evidence for tests only.',
  };
}

export {verifiedObservation} from './watchlist-fixtures.mjs';

export function outingProject(t) {
  const {root, addRun} = syntheticProject(t);
  const original = addRun();
  let time = '2026-12-02T15:00:00.000Z';
  const store = createOutingStore(root, {now: () => new Date(time)});
  return {root, addRun, store, key: original.eventId, original, setTime: value => { time = value; }};
}
