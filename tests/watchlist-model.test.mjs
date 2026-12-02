import assert from 'node:assert/strict';
import test from 'node:test';
import {baseItem, readCompleted} from '../lib/watchlist/evidence.mjs';
import {hash} from '../lib/watchlist/files.mjs';
import {buildDraft, compareItem, selectWatchlist, validateObservations} from '../lib/watchlist/model.mjs';
import {syntheticProject, verifiedObservation} from './watchlist-fixtures.mjs';

const startedAt = '2026-11-29T17:00:00.000Z';
const checkedAt = '2026-11-29T17:15:00Z';
const now = new Date('2026-11-29T18:00:00Z');
const price = {amount: 100, currency: 'USD', basis: 'exact', category: 'GA', fees: 'excluded'};
const unknown = reason => ({value: null, sourceIds: [], unknownReason: reason});

function fixture(t) {
  const project = syntheticProject(t);
  project.addRun();
  const [entry] = readCompleted(project.root);
  const item = baseItem(entry);
  const snapshot = {id: 'refresh-test', startedAt, items: [item], excluded: [], historyRefs: []};
  return {entry, item, snapshot, watchKey: item.watchKey};
}

function itemWithPrice(entry, overrides) {
  const item = baseItem(entry);
  Object.assign(item.baseline.price.fact, price, overrides);
  return item;
}

function observationWithPrice(watchKey, overrides) {
  return verifiedObservation(watchKey, checkedAt, {fields: {price: {...price, ...overrides}}});
}

test('price differences use cents and retain and render both sets of field sources', t => {
  const {entry, snapshot, watchKey} = fixture(t);
  const item = itemWithPrice(entry);
  snapshot.items = [item];
  const observation = observationWithPrice(watchKey, {amount: 90, category: '  ga  '});
  const supporting = {
    id: 'provider', url: 'https://example.org/current', retrievedAt: checkedAt,
    excerpt: 'Synthetic offer of USD 90 before fees.',
  };
  observation.sources.push(supporting);
  observation.fields.price.sourceIds.push(supporting.id);

  const draft = buildDraft(snapshot, [observation], now);
  const change = draft.comparisons[0].changes.find(entry => entry.field === 'price');
  assert.equal(change.delta, -10);
  assert.deepEqual(change.previous, item.baseline.price);
  assert.deepEqual(change.current, {
    checkedAt, origin: 'refresh-test', fact: observation.fields.price, sources: observation.sources,
  });
  assert.equal(compareItem(item, observation).changes.find(entry => entry.field === 'price').current.origin, null);
  assert.match(draft.markdown, /USD 100/);
  assert.match(draft.markdown, /USD 90/);
  assert.match(draft.markdown, /-10/);
  assert.match(draft.markdown, /https:\/\/example\.org\/current/);
  assert.ok(draft.markdown.includes('Synthetic offer of USD 90 before fees'));
  assert.equal(draft.inputHash, hash({snapshot, observations: [observation]}));

  const cents = compareItem(itemWithPrice(entry, {amount: 100.30}), observationWithPrice(watchKey, {amount: 100.12}));
  assert.equal(cents.changes.find(entry => entry.field === 'price').delta, -0.18);
});

test('incompatible price facts are gaps that preserve both prices', t => {
  const {entry, watchKey} = fixture(t);
  for (const [before, after] of [
    [{}, {fees: 'included'}], [{}, {fees: 'unknown'}], [{fees: 'unknown'}, {fees: 'unknown'}],
    [{}, {category: null}], [{}, {category: 'VIP'}], [{}, {currency: 'CAD'}],
    [{basis: 'estimate'}, {basis: 'lower-bound'}],
  ]) {
    const item = itemWithPrice(entry, before);
    const observation = observationWithPrice(watchKey, {amount: 120, ...after});
    const result = compareItem(item, observation);
    assert.ok(!result.changes.some(entry => entry.field === 'price'));
    assert.ok(!result.unchanged.some(entry => entry.field === 'price'));
    const gap = result.gaps.find(entry => entry.field === 'price');
    assert.match(gap.reason, /compar/i);
    assert.deepEqual(gap.previous, item.baseline.price);
    assert.deepEqual(gap.current.fact, observation.fields.price);
    assert.equal(Object.hasOwn(gap, 'delta'), false);
  }
});

test('known-to-unknown and unknown-to-known fields leave the original baseline intact', t => {
  const {item, snapshot, watchKey} = fixture(t);
  const originalTime = item.baseline.showTime.fact.value;
  item.baseline.showTime.fact = unknown('No prior public show time');
  item.baseline.showTime.sources = [];
  const observation = verifiedObservation(watchKey, checkedAt, {fields: {
    showTime: {value: originalTime},
    venue: unknown('Official listings disagree about the venue'),
    price: {
      amount: null, basis: 'unknown', category: null, fees: 'unknown',
      sourceIds: [], unknownReason: 'No amount listed',
    },
  }});
  observation.sources.push({
    id: 'other', url: 'https://example.org/official', retrievedAt: checkedAt,
    excerpt: 'Synthetic evidence lists a different venue.',
  });
  const baseline = structuredClone(item);
  const observed = structuredClone(observation);
  const draft = buildDraft(snapshot, [observation], now);
  const [result] = draft.comparisons;

  assert.equal(result.newlyVerified.find(entry => entry.field === 'showTime').current.fact.value, originalTime);
  assert.equal(result.gaps.find(entry => entry.field === 'venue').previous.fact.value, 'Synthetic Hall');
  assert.equal(result.gaps.find(entry => entry.field === 'venue').current.fact.value, null);
  assert.equal(result.gaps.find(entry => entry.field === 'price').current.fact.amount, null);
  assert.ok(draft.markdown.includes('Official listings disagree about the venue'));
  assert.ok(draft.markdown.includes('Synthetic evidence lists a different venue'));
  assert.deepEqual(item, baseline);
  assert.deepEqual(observation, observed);
});

test('a clock time with a changed or missing timezone cannot be verified unchanged', t => {
  const {item, watchKey} = fixture(t);
  const observation = verifiedObservation(watchKey, checkedAt, {fields: {
    showTime: {value: item.baseline.showTime.fact.value},
    timezone: {value: 'America/Chicago'},
  }});
  const result = compareItem(item, observation);
  assert.ok(result.changes.some(entry => entry.field === 'timezone'));
  assert.match(result.changes.find(entry => entry.field === 'showTime').reason, /timezone/i);

  observation.fields.timezone = unknown('Listing did not specify the zone');
  const missingZone = compareItem(item, observation);
  assert.ok(!missingZone.unchanged.some(entry => entry.field === 'showTime'));
  assert.match(missingZone.gaps.find(entry => entry.field === 'showTime').reason, /timezone/i);
});

test('a partial refresh cannot pair a prior show time with a timezone from another check', t => {
  const {entry, snapshot, watchKey} = fixture(t);
  const lastCheck = verifiedObservation(watchKey, '2026-11-28T17:00:00Z', {fields: {
    showTime: unknown('No clock time listed'), timezone: {value: 'America/Chicago'},
  }});
  const history = [{
    snapshot: {id: 'refresh-partial'}, completedAt: '2026-11-28T18:00:00Z', observations: [lastCheck],
  }];
  const selected = {...snapshot, ...selectWatchlist([entry], history, now)};
  const observation = verifiedObservation(watchKey, checkedAt, {fields: {timezone: {value: 'America/Chicago'}}});
  const draft = buildDraft(selected, [observation], now);
  const [comparison] = draft.comparisons;

  assert.equal(selected.items[0].baseline.showTime.fact.value, '20:00');
  assert.equal(selected.items[0].baseline.timezone.fact.value, 'America/Chicago');
  assert.ok(comparison.unchanged.some(entry => entry.field === 'timezone'));
  assert.ok(!comparison.unchanged.some(entry => entry.field === 'showTime'));
  assert.ok(!comparison.changes.some(entry => entry.field === 'showTime'));
  assert.match(comparison.gaps.find(entry => entry.field === 'showTime').reason, /timezone.*same check/i);
  assert.match(draft.markdown, /timezone.*same check/i);
});

test('equivalent timezone identifiers preserve observed spellings without reporting a change', t => {
  const {entry, snapshot, watchKey} = fixture(t);
  const selected = {...snapshot, ...selectWatchlist([entry], [], now)};
  const observation = verifiedObservation(watchKey, checkedAt, {fields: {timezone: {value: 'US/Michigan'}}});
  const draft = buildDraft(selected, [observation], now);
  const [comparison] = draft.comparisons;

  assert.ok(!comparison.changes.some(entry => entry.field === 'showTime' || entry.field === 'timezone'));
  assert.ok(comparison.unchanged.some(entry => entry.field === 'showTime'));
  const timezone = comparison.unchanged.find(entry => entry.field === 'timezone');
  assert.equal(timezone.previous.fact.value, 'America/Detroit');
  assert.equal(timezone.current.fact.value, 'US/Michigan');
  assert.match(draft.markdown, /America\/Detroit/);
  assert.match(draft.markdown, /US\/Michigan/);
});

test('canonical availability changes and normalized known venue names compare independently', t => {
  const {item, snapshot, watchKey} = fixture(t);
  for (const status of ['sold-out', 'cancelled', 'postponed']) {
    const observation = verifiedObservation(watchKey, checkedAt, {fields: {
      availability: {value: status}, venue: {value: '  SYNTHETIC  HALL  '},
    }});
    const draft = buildDraft(snapshot, [observation], now);
    const [result] = draft.comparisons;
    const availability = result.changes.find(entry => entry.field === 'availability');
    assert.equal(availability.previous.fact.value, 'available');
    assert.equal(availability.current.fact.value, status);
    assert.equal(result.unchanged.find(entry => entry.field === 'venue').current.fact.value, '  SYNTHETIC  HALL  ');
    assert.equal(result.lastVerifiedAt, checkedAt);
    assert.equal(result.lastAttemptAt, checkedAt);
  }
});

test('a failed or uncertain check preserves the last verified timestamp and displays the attempt evidence', t => {
  const {item, snapshot, watchKey} = fixture(t);
  item.lastVerifiedAt = '2026-11-20T18:00:00Z';
  for (const [outcome, reason] of [
    ['identity-uncertain', 'May be a different show'], ['unavailable', 'The listing is blocked'],
  ]) {
    const observation = verifiedObservation(watchKey, checkedAt, {outcome, reason, fields: null});
    const draft = buildDraft(snapshot, [observation], now);
    const [result] = draft.comparisons;
    assert.deepEqual(result.unchanged, []);
    assert.deepEqual(result.changes, []);
    assert.ok(result.gaps.some(entry => entry.reason.includes(reason)));
    assert.equal(result.lastVerifiedAt, item.lastVerifiedAt);
    assert.equal(result.lastAttemptAt, checkedAt);
    assert.ok(draft.markdown.includes(reason));
    assert.ok(draft.markdown.includes('Synthetic fixture only'));
    assert.doesNotMatch(draft.markdown, /Verified unchanged/i);
  }
});

test('every observation requires an attempted URL, including a blocked listing', t => {
  const {snapshot, watchKey} = fixture(t);
  const blockedUrl = 'https://example.org/blocked';
  for (const outcome of ['verified', 'unavailable', 'identity-uncertain']) {
    const failure = outcome === 'verified' ? {} : {
      outcome, fields: null, sources: [], identity: {explanation: null, sourceIds: []},
      reason: 'The listing returned HTTP 403.',
    };
    const observation = verifiedObservation(watchKey, checkedAt, {...failure, attemptedUrls: []});
    assert.throws(() => validateObservations(snapshot, [observation], now), /attemptedUrls/i, outcome);
    if (outcome === 'unavailable') {
      observation.attemptedUrls = [blockedUrl];
      const {markdown} = buildDraft(snapshot, [observation], now);
      assert.ok(markdown.includes(`- Attempted URLs — [https://example\\.org/blocked](${blockedUrl})`));
    }
  }
});

test('observation validation checks coverage and exact nested keys', t => {
  const {snapshot, watchKey} = fixture(t);
  const observation = verifiedObservation(watchKey, checkedAt);
  assert.doesNotThrow(() => validateObservations(snapshot, [observation], now));
  assert.throws(() => validateObservations(snapshot, [], now), /missing/i);
  assert.throws(() => validateObservations(snapshot, [observation, observation], now), /duplicate/i);
  assert.throws(() => validateObservations(snapshot, [{...observation, watchKey: 'stray'}], now), /watch key/i);
  for (const [path, edit] of [
    ['observation', input => { input.extra = true; }],
    ['identity', input => { delete input.identity.explanation; }],
    ['fields', input => { delete input.fields.showTime; }],
    ['venue', input => { input.fields.venue.extra = true; }],
    ['price', input => { delete input.fields.price.fees; }],
    ['source', input => { input.sources[0].extra = true; }],
  ]) {
    const invalid = structuredClone(observation);
    edit(invalid);
    assert.throws(() => buildDraft(snapshot, [invalid], now), new RegExp(path, 'i'));
  }
});

test('timestamps must be real, explicitly zoned, and within the refresh window', t => {
  const {snapshot, watchKey} = fixture(t);
  const rangedSnapshot = {...snapshot, startedAt: '2026-02-01T00:00:00Z'};
  for (const invalidAt of [
    '2026-02-29T10:00:00+01:00', '2026-10-31T24:00:00Z', '2026-11-20T10:00:00',
    '2026-11-20T10:00:00+24:00', '2026-11-20T10:00:00+04:60', '2026-02-01T00:00:00+00:01',
    '2026-11-29T18:00:00.001Z', '2026-11-29T18:00:00.0001Z',
  ]) {
    const invalidCheck = verifiedObservation(watchKey, invalidAt);
    assert.throws(() => validateObservations(rangedSnapshot, [invalidCheck], now), /checkedAt/i, invalidAt);
    const invalidSource = verifiedObservation(watchKey, checkedAt);
    invalidSource.sources[0].retrievedAt = invalidAt;
    assert.throws(() => validateObservations(rangedSnapshot, [invalidSource], now), /retrievedAt/i, invalidAt);
  }
  assert.doesNotThrow(() => validateObservations(snapshot, [
    verifiedObservation(watchKey, '2026-11-29T12:00:00-05:00'),
  ], now));
  assert.doesNotThrow(() => validateObservations(rangedSnapshot, [
    verifiedObservation(watchKey, '2026-11-29T19:00:00+01:00'),
  ], now));
});

test('verified observations require well-formed known facts and unambiguous unknowns', t => {
  const {snapshot, watchKey} = fixture(t);
  for (const [label, overrides] of [
    ['date', {fields: {date: {value: '2026-02-29'}}}],
    ['showTime', {fields: {showTime: {value: '24:00'}}}],
    ['timezone', {fields: {timezone: {value: 'North/Nowhere'}}}],
    ['availability', {fields: {availability: {value: 'unknown'}}}],
    ['venue', {fields: {venue: {sourceIds: []}}}],
    ['venue', {fields: {venue: {sourceIds: ['missing']}}}],
    ['venue', {fields: {venue: {unknownReason: 'Known values cannot have reasons'}}}],
    ['venue', {fields: {venue: {value: null, unknownReason: 'Unknown values cannot claim sources'}}}],
    ['venue', {fields: {venue: unknown('  ')}}],
    ['amount', {fields: {price: {amount: Infinity}}}],
    ['amount', {fields: {price: {amount: -1}}}],
    ['amount', {fields: {price: {amount: Number.MAX_SAFE_INTEGER}}}],
    ['currency', {fields: {price: {currency: 'usd'}}}],
    ['category', {fields: {price: {category: '  '}}}],
    ['fees', {fields: {price: {fees: 'sometimes included'}}}],
    ['basis', {fields: {price: {basis: 'average'}}}],
    ['price', {fields: {price: {sourceIds: []}}}],
    ['price', {fields: {price: {amount: null, basis: 'unknown', sourceIds: []}}}],
    ['identity', {identity: {explanation: ' '}}],
    ['identity', {identity: {sourceIds: []}}],
    ['identity', {identity: {sourceIds: ['missing']}}],
    ['sources', {sources: []}],
    ['reason', {reason: 'A verified observation must have a null reason'}],
    ['outcome', {outcome: 'blocked'}],
    ['fields', {outcome: 'unavailable', reason: 'Access blocked'}],
    ['reason', {outcome: 'identity-uncertain', fields: null}],
  ]) {
    const observation = verifiedObservation(watchKey, checkedAt, overrides);
    assert.throws(() => validateObservations(snapshot, [observation], now), new RegExp(label, 'i'),
      `${label} ${JSON.stringify(overrides)}`);
  }
  const duplicate = verifiedObservation(watchKey, checkedAt);
  duplicate.sources.push({...duplicate.sources[0]});
  assert.throws(() => validateObservations(snapshot, [duplicate], now), /duplicate source/i);
});

test('report labels distinguish discovery start, source retrieval and refresh check times', t => {
  const {entry, snapshot, watchKey} = fixture(t);
  const observation = verifiedObservation(watchKey, checkedAt);
  const {markdown} = buildDraft(snapshot, [observation], now);
  assert.ok(markdown.includes(`(discovery started ${entry.startedAt}, original evidence`));
  assert.ok(markdown.includes(`(retrieved ${entry.input.candidate.sources[0].retrievedAt})`));
  assert.ok(markdown.includes(`(checked ${checkedAt}, refresh `));
});

test('reports escape source text and artists while safely linking URLs containing punctuation', t => {
  const {item, snapshot, watchKey} = fixture(t);
  item.artist = '# [Singer]\n<script> & *';
  snapshot.excluded.push({watchKey: 'gone', runId: 'run-older', artist: '<fake>', reason: 'Earlier pass'});
  const url = 'https://example.com/listing(test)?q=1&x=2';
  const observation = verifiedObservation(watchKey, checkedAt, {
    attemptedUrls: [url], fields: {ticketUrl: {value: url}},
    identity: {explanation: 'Matched [artist](https://example.org)\n# false title'},
    sources: [{id: 'synthetic', url, retrievedAt: checkedAt, excerpt: '<b> & [evil](javascript:bad)\u0001'}],
  });
  const {markdown} = buildDraft(snapshot, [observation], now);
  assert.ok(markdown.includes('\\# \\[Singer\\]&lt;script&gt; &amp; \\*'));
  assert.ok(markdown.includes('&lt;b&gt; &amp; \\[evil\\]\\(javascript:bad\\)'));
  assert.ok(markdown.includes('](https://example.com/listing%28test%29?q=1&amp;x=2)'));
  assert.ok(markdown.includes('&lt;fake&gt;'));
  assert.match(markdown, /Tracked shows.+1/i);
  assert.match(markdown, /Excluded shows.+1/i);
  assert.match(markdown, /Interest.+maybe/i);
  assert.ok(markdown.includes(item.original.inputPath.replaceAll('-', '\\-').replaceAll('.', '\\.')));
  assert.match(markdown, /verified unchanged/i);
  assert.doesNotMatch(markdown, /<script>|<b>|]\(javascript:|\u0001|^# false title/m);
});

test('observation and original evidence links reject non-HTTP(S) destinations', t => {
  const {item, snapshot, watchKey} = fixture(t);
  const dangerous = 'javascript:alert(1)';
  const observation = verifiedObservation(watchKey, checkedAt);
  for (const [label, edit] of [
    ['ticketUrl', input => { input.fields.ticketUrl.value = dangerous; }],
    ['attemptedUrls', input => { input.attemptedUrls = [dangerous]; }],
    ['sources', input => { input.sources[0].url = dangerous; }],
  ]) {
    const invalid = structuredClone(observation);
    edit(invalid);
    assert.throws(() => buildDraft(snapshot, [invalid], now), new RegExp(label, 'i'));
  }
  item.baseline.date.sources[0].url = dangerous;
  assert.throws(() => buildDraft(snapshot, [observation], now), /HTTP/i);
});
