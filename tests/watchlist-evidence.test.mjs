import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {candidate} from './fixtures.mjs';
import {syntheticProject, verifiedObservation} from './watchlist-fixtures.mjs';
import {createStore} from '../lib/store.mjs';
import {baseItem, readCompleted} from '../lib/watchlist/evidence.mjs';
import {hash} from '../lib/watchlist/files.mjs';
import {selectWatchlist} from '../lib/watchlist/model.mjs';

const now = new Date('2026-11-29T17:00:00Z');
const manifestPath = (root, run) => join(root, 'runs', `${run.runId}.json`);
const evidencePath = (root, run, file) => join(root, 'examples', `${run.runId}-${run.eventId}`, `${file}.json`);

function updateJson(path, edit) {
  const value = JSON.parse(readFileSync(path, 'utf8'));
  edit(value);
  writeFileSync(path, JSON.stringify(value));
  return value;
}

function updateInputAndHashes(root, run, edit) {
  const input = updateJson(evidencePath(root, run, 'input'), edit);
  updateJson(manifestPath(root, run), manifest => {
    manifest.ingestion.inputHashes[run.eventId] = hash(input);
  });
  updateJson(evidencePath(root, run, 'output'), output => {
    output.inputHash = hash(input);
  });
}

function refresh(id, completedAt, observation) {
  return {snapshot: {id}, completedAt, observations: [observation]};
}

test('latest human pass removes an earlier maybe despite agent interest', t => {
  const fixture = syntheticProject(t);
  fixture.addRun({status: 'maybe'});
  fixture.addRun({status: 'pass', at: '2026-11-11T17:00:00Z'});

  const selected = selectWatchlist(readCompleted(fixture.root), [], now);
  assert.equal(selected.items.length, 0);
  assert.ok(selected.excluded.some(entry => entry.reason.includes('pass')));
});

test('rejects an impossible manifest start date before it can override a valid pass', t => {
  const fixture = syntheticProject(t);
  const earlier = fixture.addRun({status: 'maybe'});
  fixture.addRun({status: 'pass', at: '2026-11-11T17:00:00Z'});
  updateJson(manifestPath(fixture.root, earlier), manifest => {
    manifest.startedAt = '2026-11-31T17:00:00.000Z';
  });

  assert.throws(() => readCompleted(fixture.root), /invalid start timestamp/i);
});

test('loads only complete runs and never depends on the mutable staging file', t => {
  const fixture = syntheticProject(t);
  const complete = fixture.addRun();
  const store = createStore(fixture.root);
  const incomplete = store.start(now);
  rmSync(join(fixture.root, 'staging'), {recursive: true});

  const [entry, ...extra] = readCompleted(fixture.root);
  assert.deepEqual(extra, []);
  assert.notEqual(entry.runId, incomplete.id);
  assert.equal(entry.runId, complete.runId);
  assert.equal(entry.eventId, complete.eventId);
  assert.equal(entry.inputHash, hash(complete.input));
  assert.equal(entry.outputHash, hash(complete.output));
});

test('completed empty runs validate saved counts and contribute no entries', t => {
  const fixture = syntheticProject(t);
  const store = createStore(fixture.root);
  const {id: runId} = store.start(now);
  store.ingest(runId);
  assert.deepEqual(readCompleted(fixture.root), []);

  updateJson(manifestPath(fixture.root, {runId}), manifest => {
    manifest.counts.savedOutputs++;
  });
  assert.throws(() => readCompleted(fixture.root), /saved output count/i);
  updateJson(manifestPath(fixture.root, {runId}), manifest => {
    manifest.counts.savedOutputs--;
    manifest.counts.savedInputs++;
  });
  assert.throws(() => readCompleted(fixture.root), /saved input count/i);
});

test('discovery duplicates do not require reconstructing the staging hash', t => {
  const fixture = syntheticProject(t);
  const store = createStore(fixture.root);
  const {id: runId} = store.start(now);
  const staging = join(fixture.root, 'staging', `${runId}.json`);
  updateJson(staging, stage => { stage.candidates = [candidate(), candidate()]; });
  const {records: [{eventId}]} = store.ingest(runId);
  updateJson(staging, stage => {
    stage.assessments[eventId] = {
      recommendation: 'maybe', musicFit: 'Synthetic match', tradeoffs: [], uncertainties: [], sourceIds: ['synthetic'],
    };
  });
  store.decide(runId, eventId, 'maybe');
  store.finish(runId);
  rmSync(staging);

  assert.equal(readCompleted(fixture.root).length, 1);
});

test('rejects a corrupt manifest input hash and output input-hash reference', async t => {
  await t.test('manifest reference', t => {
    const fixture = syntheticProject(t);
    const run = fixture.addRun();
    updateJson(manifestPath(fixture.root, run), manifest => {
      manifest.ingestion.inputHashes[run.eventId] = '0'.repeat(64);
    });
    assert.throws(() => readCompleted(fixture.root), /input hash/i);
  });

  await t.test('output reference', t => {
    const fixture = syntheticProject(t);
    const run = fixture.addRun();
    updateJson(evidencePath(fixture.root, run, 'output'), output => {
      output.inputHash = '0'.repeat(64);
    });
    assert.throws(() => readCompleted(fixture.root), /output input hash/i);
  });
});

test('rejects calculated facts tampered in either immutable file', async t => {
  await t.test('input with internally consistent hashes', t => {
    const fixture = syntheticProject(t);
    const run = fixture.addRun();
    updateInputAndHashes(fixture.root, run, input => { input.calculated.knownSubtotal = 0; });
    assert.throws(() => readCompleted(fixture.root), /calculated input/i);
  });

  await t.test('output', t => {
    const fixture = syntheticProject(t);
    const run = fixture.addRun();
    updateJson(evidencePath(fixture.root, run, 'output'), output => { output.calculated.knownSubtotal = 0; });
    assert.throws(() => readCompleted(fixture.root), /calculated output/i);
  });
});

test('rejects input profile or date range inconsistent with its manifest even with matching hashes', async t => {
  for (const [field, edit] of [
    ['profile', input => { input.profileSnapshot.origin = 'Synthetic diversion'; }],
    ['date range', input => { input.dateRange.end = '2027-02-11'; }],
  ]) {
    await t.test(field, t => {
      const fixture = syntheticProject(t);
      const run = fixture.addRun();
      updateInputAndHashes(fixture.root, run, edit);
      assert.throws(() => readCompleted(fixture.root), new RegExp(field, 'i'));
    });
  }
});

test('rejects event path traversal and rechecks immutable identities and decisions', async t => {
  for (const [name, edit, message] of [
    ['invalid run ID', (root, run) => {
      updateJson(manifestPath(root, run), manifest => { manifest.id = '../outside'; });
    }, /run ID/i],
    ['invalid event ID', (root, run) => {
      updateJson(manifestPath(root, run), manifest => { manifest.ingestion.eventIds[0] = '../outside'; });
    }, /event ID/i],
    ['recomputed event ID', (root, run) => {
      updateInputAndHashes(root, run, input => { input.candidate.artist.value = 'Different Synthetic Artist'; });
    }, /event ID/i],
    ['invalid decision', (root, run) => {
      updateJson(evidencePath(root, run, 'output'), output => { delete output.decision; });
    }, /human decision/i],
  ]) {
    await t.test(name, t => {
      const fixture = syntheticProject(t);
      const run = fixture.addRun();
      edit(fixture.root, run);
      assert.throws(() => readCompleted(fixture.root), message);
    });
  }
});

test('rejects missing and symlinked immutable evidence', async t => {
  for (const file of ['input', 'output']) {
    await t.test(`missing ${file}`, t => {
      const fixture = syntheticProject(t);
      const run = fixture.addRun();
      rmSync(evidencePath(fixture.root, run, file));
      assert.throws(() => readCompleted(fixture.root), /ENOENT/);
    });
  }
  await t.test('symlinked output', t => {
    const fixture = syntheticProject(t);
    const run = fixture.addRun();
    const output = evidencePath(fixture.root, run, 'output');
    rmSync(output);
    symlinkSync(manifestPath(fixture.root, run), output);
    assert.throws(() => readCompleted(fixture.root), /symlink/i);
  });
});

test('same-time decisions break ties by run ID and log superseded entries', t => {
  const fixture = syntheticProject(t);
  const earlier = fixture.addRun({status: 'pass', at: '2026-11-09T17:00:00Z'});
  const tied = [fixture.addRun(), fixture.addRun({status: 'interested'})].sort((a, b) =>
    a.runId < b.runId ? -1 : 1);

  const entries = readCompleted(fixture.root);
  assert.deepEqual(entries.map(entry => entry.runId), [earlier.runId, ...tied.map(run => run.runId)]);
  const {items, excluded} = selectWatchlist(entries, [], now);
  assert.equal(items.length, 1);
  assert.equal(items[0].original.runId, tied[1].runId);
  assert.deepEqual(items[0].decision, tied[1].output.decision);
  assert.deepEqual(excluded.map(entry => entry.runId), [earlier.runId, tied[0].runId]);
  assert.ok(excluded.every(entry => /superseded/i.test(entry.reason)));
});

test('date eligibility uses the input profile timezone and includes today', t => {
  const fixture = syntheticProject(t);
  const concert = candidate();
  concert.date.value = '2026-11-28';
  concert.timezone.value = 'UTC';
  const {eventId} = fixture.addRun({concert});
  const entries = readCompleted(fixture.root);

  const beforeDetroitMidnight = selectWatchlist(entries, [], new Date('2026-11-29T04:59:59Z'));
  assert.equal(beforeDetroitMidnight.items[0].watchKey, eventId);
  const afterDetroitMidnight = selectWatchlist(entries, [], new Date('2026-11-29T05:00:00Z'));
  assert.deepEqual(afterDetroitMidnight.items, []);
  assert.match(afterDetroitMidnight.excluded[0].reason, /past/i);
});

test('rescheduling keeps its watch key and uses latest known fields and timestamps', t => {
  const fixture = syntheticProject(t);
  const concert = candidate();
  concert.date.value = '2026-11-25';
  const {eventId} = fixture.addRun({concert});
  const first = verifiedObservation(eventId, '2026-11-20T18:00:00Z', {
    fields: {date: {value: '2026-12-20'}, venue: {value: 'Moved Hall'}, availability: {value: 'sold-out'}},
  });
  const verified = verifiedObservation(eventId, '2026-11-21T18:00:00Z', {
    fields: {
      date: {value: null, sourceIds: [], unknownReason: 'No date listed'},
      venue: {value: null, sourceIds: [], unknownReason: 'No venue listed'},
      availability: {value: null, sourceIds: [], unknownReason: 'No current ticket inventory listed'},
      showTime: {value: '21:00'},
      price: {amount: null, basis: 'unknown', category: null, fees: 'unknown', sourceIds: [], unknownReason: 'No amount listed'},
    },
    sources: [{...first.sources[0], retrievedAt: '2026-11-21T18:00:00Z', excerpt: 'Moved show starts at 21:00.'}],
  });
  const failed = {
    watchKey: eventId, checkedAt: '2026-11-22T18:00:00Z', outcome: 'unavailable', fields: null,
    attemptedUrls: ['https://example.com/tickets'], sources: [], reason: 'Listing inaccessible',
    identity: {explanation: 'Could not access the listing', sourceIds: []},
  };
  const completionTie = '2026-11-21T19:00:00Z';
  const history = [
    refresh('refresh-b', completionTie, verified),
    refresh('refresh-a', completionTie, first),
    refresh('refresh-c', '2026-11-22T19:00:00Z', failed),
  ];
  const entries = readCompleted(fixture.root);
  const [item] = selectWatchlist(entries, history, now).items;
  assert.equal(item.watchKey, eventId);
  assert.equal(item.original.eventId, eventId);
  assert.equal(item.baseline.date.fact.value, '2026-12-20');
  assert.equal(item.baseline.venue.fact.value, 'Moved Hall');
  assert.deepEqual(item.baseline.availability, {
    fact: first.fields.availability, sources: first.sources, checkedAt: first.checkedAt, origin: 'refresh-a',
  });
  assert.deepEqual(item.baseline.price, {
    fact: first.fields.price, sources: first.sources, checkedAt: first.checkedAt, origin: 'refresh-a',
  });
  assert.deepEqual(item.baseline.showTime, {
    fact: verified.fields.showTime, sources: verified.sources, checkedAt: verified.checkedAt, origin: 'refresh-b',
  });
  assert.equal(item.lastVerifiedAt, verified.checkedAt);
  assert.equal(item.lastAttemptAt, failed.checkedAt);
});

test('a folded date can also move an otherwise upcoming show into the past', t => {
  const fixture = syntheticProject(t);
  const {eventId} = fixture.addRun();
  const observation = verifiedObservation(eventId, '2026-11-20T18:00:00Z', {
    fields: {date: {value: '2026-11-28'}},
  });
  const history = [refresh('refresh-a', '2026-11-20T19:00:00Z', observation)];
  const {items, excluded} = selectWatchlist(readCompleted(fixture.root), history, now);
  assert.deepEqual(items, []);
  assert.match(excluded[0].reason, /past/i);
});

test('base availability accepts canonical states and the base sold-out spellings', t => {
  const fixture = syntheticProject(t);
  const expected = [
    ['available', 'available'], ['cancelled', 'cancelled'], ['postponed', 'postponed'],
    ['  SOLD OUT  ', 'sold-out'], ['soldout', 'sold-out'], ['sold-out', 'sold-out'],
    ['Available', null], ['Previously sold out', null],
  ];
  for (const [value] of expected) {
    const concert = candidate();
    concert.availability.value = value;
    fixture.addRun({concert});
  }
  const states = new Map(readCompleted(fixture.root).map(entry => [
    entry.input.candidate.availability.value, baseItem(entry).baseline.availability,
  ]));
  for (const [prose, value] of expected) {
    const field = states.get(prose);
    assert.equal(field.fact.value, value);
    assert.equal(field.sources.length, value === null ? 0 : 1);
    if (value === null) assert.ok(field.fact.unknownReason);
  }
});

test('base price preserves sourced ticket amount and basis without inferring category or fees', t => {
  const fixture = syntheticProject(t);
  const concert = candidate();
  Object.assign(concert.costs.ticket, {amount: 120, basis: 'lower-bound', category: 'general admission', fees: 'included'});
  fixture.addRun({concert});
  const [entry] = readCompleted(fixture.root);
  const item = baseItem(entry);

  assert.deepEqual(item.baseline.price.fact, {
    amount: 120, currency: 'USD', basis: 'lower-bound', category: null, fees: 'unknown',
    sourceIds: ['synthetic'], unknownReason: null,
  });
  assert.deepEqual(item.baseline.price.sources, concert.sources);
  assert.deepEqual(item.original, {
    runId: entry.runId, eventId: entry.eventId, inputPath: entry.inputPath, outputPath: entry.outputPath,
    inputHash: entry.inputHash, outputHash: entry.outputHash,
  });
  assert.deepEqual(item.baseline.price.origin, item.original);
  assert.equal(item.lastVerifiedAt, null);
  assert.equal(item.lastAttemptAt, null);
});

test('a base ticket estimate backed only by an assumption remains unknown', t => {
  const fixture = syntheticProject(t);
  const concert = candidate();
  Object.assign(concert.costs.ticket, {basis: 'estimate', sourceIds: [], assumption: 'Based on past shows'});
  fixture.addRun({concert});

  const [entry] = readCompleted(fixture.root);
  const price = baseItem(entry).baseline.price;
  assert.equal(price.fact.amount, null);
  assert.equal(price.fact.basis, 'unknown');
  assert.match(price.fact.unknownReason, /source/i);
  assert.deepEqual(price.sources, []);
});
