import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createStore} from '../lib/store.mjs';
import {candidate, profile} from './fixtures.mjs';

// Synthetic test data. Each test owns and cleans up its temporary project.
export function syntheticProject(t) {
  const root = mkdtempSync(join(tmpdir(), 'watchlist-project-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const readJson = path => JSON.parse(readFileSync(path, 'utf8'));
  const writeJson = (path, value) => writeFileSync(path, JSON.stringify(value));
  writeJson(join(root, 'profile.json'), profile());
  const store = createStore(root);

  function addRun({status = 'maybe', at = '2026-11-10T17:00:00Z', concert = candidate()} = {}) {
    const {id: runId} = store.start(new Date(at));
    const stagePath = join(root, 'staging', `${runId}.json`);
    const discovery = readJson(stagePath);
    discovery.candidates = [concert];
    discovery.searchLog = ['Synthetic watchlist fixture search'];
    writeJson(stagePath, discovery);

    const review = store.ingest(runId);
    const [{eventId}] = review.records;
    review.assessments[eventId] = {
      recommendation: 'interested',
      musicFit: 'Synthetic indie connection',
      tradeoffs: ['Synthetic trip to the venue'],
      uncertainties: [],
      sourceIds: concert.sources.map(source => source.id),
    };
    writeJson(stagePath, review);
    store.decide(runId, eventId, status, 'Synthetic human decision');
    store.finish(runId);

    const evidence = join(root, 'examples', `${runId}-${eventId}`);
    const input = readJson(join(evidence, 'input.json'));
    const output = readJson(join(evidence, 'output.json'));
    return {runId, eventId, input, output};
  }

  return {root, addRun};
}

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function merge(base, overrides) {
  if (!isRecord(base) || !isRecord(overrides)) return structuredClone(overrides);
  return Object.fromEntries(Object.entries({...base, ...overrides}).map(([key, value]) => [
    key, Object.hasOwn(overrides, key) ? merge(base[key], value) : value,
  ]));
}

export function verifiedObservation(watchKey, checkedAt, overrides = {}) {
  const sourceId = 'synthetic';
  const ticketUrl = 'https://example.com/tickets';
  const fact = value => ({value, sourceIds: [sourceId], unknownReason: null});
  return merge({
    watchKey,
    checkedAt,
    outcome: 'verified',
    attemptedUrls: [ticketUrl],
    identity: {
      explanation: 'The listing matches the synthetic artist, venue, and show date.',
      sourceIds: [sourceId],
    },
    fields: {
      date: fact('2026-12-12'),
      showTime: fact('20:00'),
      timezone: fact('America/Detroit'),
      venue: fact('Synthetic Hall'),
      ticketUrl: fact(ticketUrl),
      availability: fact('available'),
      price: {
        amount: 100,
        currency: 'USD',
        basis: 'exact',
        category: 'general admission',
        fees: 'excluded',
        sourceIds: [sourceId],
        unknownReason: null,
      },
    },
    sources: [{
      id: sourceId,
      url: ticketUrl,
      retrievedAt: checkedAt,
      excerpt: 'Synthetic fixture only. Synthetic Artist plays Synthetic Hall on 2026-12-12 at 20:00 America/Detroit. General admission tickets are available for exactly USD 100, excluding fees, at https://example.com/tickets.',
    }],
    reason: null,
  }, overrides);
}
