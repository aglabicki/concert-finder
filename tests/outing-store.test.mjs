import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {
  existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs';
import {join} from 'node:path';
import test from 'node:test';
import {createOutingStore} from '../lib/outing/store.mjs';
import {resolveContext} from '../lib/outing/context.mjs';
import {createFiles, hash} from '../lib/watchlist/files.mjs';
import {readCompleted} from '../lib/watchlist/evidence.mjs';
import {selectWatchlist} from '../lib/watchlist/model.mjs';
import {createWatchlistStore} from '../lib/watchlist/store.mjs';
import {estimate, outingProject as project, verifiedObservation} from './outing-fixtures.mjs';

const clock = '2026-12-02T15:00:00.000Z';
const later = '2026-12-02T15:30:00.000Z';
const read = path => JSON.parse(readFileSync(path, 'utf8'));
const write = (path, data) => writeFileSync(path, JSON.stringify(data));
const confirm = {date: '2026-12-12', showTime: '20:00', timezone: 'America/Detroit', assumption: 'Confirmed by the listener'};

function edit(path, change) {
  const request = read(path);
  change(request);
  write(path, request);
}

function saveRefresh({root, key}, overrides, time = clock, finishTime = time) {
  let now = time;
  const store = createWatchlistStore(root, {now: () => new Date(now)});
  const {id, workspacePath} = store.start();
  const workspace = read(workspacePath);
  workspace.observations = [verifiedObservation(key, time, overrides)];
  write(workspacePath, workspace);
  now = finishTime;
  store.approve(id, store.review(id).draftHash);
  return store.finish(id);
}

function evidenceTree(path) {
  const stat = lstatSync(path, {bigint: true});
  return [stat.ino, stat.mtimeNs, stat.ctimeNs, stat.isDirectory() ?
    readdirSync(path).sort().map(name => [name, evidenceTree(join(path, name))]) : readFileSync(path)];
}

test('a changed food estimate invalidates approval of the original outing', t => {
  const {store, key} = project(t);
  const {id, requestPath} = store.init(key);
  edit(requestPath, request => { request.costs.food = estimate(18, 'User lunch allowance'); request.eventConfirmation = confirm; });
  const before = store.preview(id);
  edit(before.requestPath, request => { request.costs.food = estimate(25, 'User food allowance'); });
  assert.throws(() => store.exportPlan(id, before.previewHash), /approv|changed|hash/i);
});

test('separate validated locks preserve the watchlist default and refuse overlap', t => {
  const {root} = project(t);
  const original = createFiles(root);
  const outing = createFiles(root, {lockPath: ['outings', '.command-lock']});
  original.locked(() => outing.locked(() => {
    assert.ok(existsSync(join(root, 'outings', '.command-lock')));
    assert.ok(existsSync(join(root, 'watchlist', '.command-lock')));
    assert.throws(() => outing.locked(() => {}), /lock/i);
  }));
  for (const lockPath of [[], ['/tmp'], ['..'], [''], ['a/b'], 'outings']) {
    assert.throws(() => createFiles(root, {lockPath}), /lock|path/i);
  }
});

test('past selection is opt-in, and a later human pass makes a current draft ineligible', t => {
  const {root, key, store, setTime, addRun} = project(t);
  const entries = readCompleted(root);
  const future = new Date('2027-01-01');
  assert.equal(selectWatchlist(entries, [], future).items.length, 0);
  assert.equal(selectWatchlist(entries, [], future, {includePast: true}).items.length, 1);
  const {id} = store.init(key);
  const before = store.preview(id);
  setTime(future);
  const past = store.preview(id);
  assert.equal(past.calendar, null);
  assert.match(past.report, /past|already started/i);
  assert.throws(() => store.exportPlan(id, before.previewHash), /approval/i);
  addRun({at: '2026-11-20T00:00:00Z', status: 'pass'});
  assert.throws(() => store.preview(id), /pass/i);
});

test('inspection, seed, preview and export preserve the discovery and watchlist evidence', t => {
  const p = project(t);
  const saved = saveRefresh(p, {fields: {price: {amount: 68, fees: 'included'}}});
  const {store, key, root, setTime} = p;
  const evidence = () => ['examples', 'runs', 'watchlist'].map(name => evidenceTree(join(root, name)));
  const before = evidence();
  const inspected = store.inspect(key);
  assert.equal(existsSync(join(root, 'outings')), false);
  assert.equal(inspected.historicalCosts.parking.amount, 10);
  const {id, request, requestPath, sources} = store.init(key);
  assert.deepEqual(sources, inspected.sources);
  assert.equal(request.costs.ticket.amount, 68);
  assert.equal(request.costs.fees.basis, 'included');
  assert.deepEqual(request.costs.fees.sourceIds, request.costs.ticket.sourceIds);
  assert.match(request.costs.ticket.sourceIds[0], /^saved-[a-f0-9]{64}$/);
  for (const name of ['food', 'parking', 'transport', 'lodging']) assert.equal(request.costs[name].basis, 'unknown');
  assert.equal(request.travel.minutes, null);
  assert.equal(request.eventConfirmation, null);
  assert.equal(request.observation, null);
  const requestTree = evidenceTree(join(root, 'outings'));
  const beforeClock = store.preview(id);
  setTime(later);
  const preview = store.preview(id);
  assert.deepEqual(beforeClock, preview);
  assert.deepEqual(evidenceTree(join(root, 'outings')), requestTree);
  assert.match(preview.report, /No fresh event check/);
  assert.match(preview.report, /Unknown categories — transport, parking, food, lodging/);
  assert.doesNotMatch(preview.report, /within.*budget/i);
  assert.match(preview.calendar.replaceAll('\r\n ', ''), /No fresh event check/);
  assert.match(preview.calendar.replaceAll('\r\n ', ''), /2026-12-02T15:00:00/);
  assert.equal(preview.requestPath, requestPath);
  const result = store.exportPlan(id, preview.previewHash);
  assert.equal(read(result.planPath).context.references.history[0].refreshHash, saved.refreshHash);
  assert.deepEqual(store.show(preview.previewHash), result);
  assert.deepEqual(evidence(), before);
});

const unknownFact = {value: null, sourceIds: [], unknownReason: 'No current verification'};
const failure = {outcome: 'unavailable', fields: null, identity: {explanation: null, sourceIds: []},
  sources: [], reason: 'The official page could not be reached.'};

test('later human choices preserve a sourced discovery cancellation until a newer sourced reopening', t => {
  const p = project(t);
  function discover(at, availability, status) {
    const concert = structuredClone(p.original.input.candidate);
    concert.availability = availability === null ? unknownFact : {...concert.availability, value: availability};
    concert.sources[0] = {...concert.sources[0], retrievedAt: at, excerpt: `Synthetic listing: ${availability ?? 'status unknown'}.`};
    return p.addRun({at, concert, status});
  }
  const cancelled = discover('2026-11-12T12:00:00Z', 'cancelled', 'pass');
  const latest = discover('2026-11-15T12:00:00Z', null, 'maybe');
  const {id} = p.store.init(p.key);
  const blocked = p.store.preview(id);
  const {item, sources, references} = p.store.inspect(p.key);
  assert.equal(item.original.runId, latest.runId);
  assert.equal(item.decision.status, 'maybe');
  assert.equal(item.baseline.availability.origin.runId, cancelled.runId);
  assert.equal(item.baseline.availability.fact.value, 'cancelled');
  const originalRef = references.discoveries.find(record => record.runId === cancelled.runId);
  assert.equal(originalRef.inputHash, hash(cancelled.input));
  assert.equal(originalRef.outputHash, hash(cancelled.output));
  assert.ok(sources.find(source => source.id === item.baseline.availability.fact.sourceIds[0])
    .origins.some(origin => origin.id === cancelled.runId));
  assert.match(blocked.report, /Status — cancelled/);
  assert.equal(blocked.calendar, null);
  const reopened = discover('2026-11-17T12:00:00Z', 'available', 'interested');
  const active = p.store.preview(id);
  assert.ok(active.calendar);
  assert.match(active.report, /Status — available/);
  assert.equal(p.store.inspect(p.key).item.baseline.availability.origin.runId, reopened.runId);
  assert.notEqual(active.previewHash, blocked.previewHash);
  assert.throws(() => p.store.exportPlan(id, blocked.previewHash), /approval/i);
});

test('a date-only reschedule retains the historical clock and withholds action until the revised schedule is confirmed', t => {
  const p = project(t);
  const {id, requestPath} = p.store.init(p.key);
  const revised = '2026-12-19';
  edit(requestPath, draft => {
    draft.travel = {minutes: 45, sourceIds: [], assumption: 'Listener drive estimate', unknownReason: null};
    draft.observation = verifiedObservation(p.key, clock, {fields: {showTime: unknownFact, timezone: unknownFact}});
  });
  const unchanged = p.store.preview(id);
  assert.ok(unchanged.calendar);
  assert.ok(unchanged.timing.departureUtc);
  edit(requestPath, draft => {
    draft.observation.fields.date.value = revised;
    draft.observation.sources[0].excerpt = 'The December 12 performance moved to December 19. New show time to be announced.';
  });
  const changed = p.store.preview(id);
  assert.equal(changed.calendar, null);
  assert.equal(changed.timing.startUtc, null);
  assert.equal(changed.timing.departureUtc, null);
  assert.match(changed.report, /showTime — 20:00/);
  assert.match(changed.report, /Show — 2026-12-19 · time unknown/);
  assert.throws(() => p.store.exportPlan(id, unchanged.previewHash), /approval/i);
  edit(requestPath, draft => { draft.eventConfirmation = {...confirm, date: revised, showTime: '21:00'}; });
  const confirmed = p.store.preview(id);
  assert.match(confirmed.calendar, /DTSTART:20261220T020000Z/);
  assert.equal(confirmed.timing.departureUtc, '2026-12-20T00:45:00.000Z');
  edit(requestPath, draft => {
    draft.eventConfirmation = null;
    draft.observation = verifiedObservation(p.key, clock, {fields: {date: {value: revised}, showTime: {value: '21:00'}}});
    draft.observation.sources[0].excerpt = 'The rescheduled December 19 show starts at 21:00 in Detroit.';
  });
  assert.equal(p.store.preview(id).timing.departureUtc, confirmed.timing.departureUtc);
});

test('returning to the original date after a saved reschedule needs a new clock confirmation', t => {
  const p = project(t);
  saveRefresh(p, {fields: {date: {value: '2026-12-19'}, showTime: unknownFact, timezone: unknownFact}});
  const {id, requestPath} = p.store.init(p.key);
  p.setTime(later);
  edit(requestPath, draft => {
    draft.observation = verifiedObservation(p.key, later, {fields: {showTime: unknownFact, timezone: unknownFact}});
  });
  assert.equal(p.store.preview(id).calendar, null);
  edit(requestPath, draft => { draft.observation = verifiedObservation(p.key, later); });
  assert.match(p.store.preview(id).calendar, /DTSTART:20261213T010000Z/);
});

test('a sourced ticket must match the currency, amount and basis of its structured evidence', t => {
  const {store, key} = project(t);
  const {id, requestPath, request} = store.init(key);
  const originalTicket = request.costs.ticket;
  edit(requestPath, draft => {
    draft.observation = verifiedObservation(key, clock, {fields: {price: {amount: 80, currency: 'CAD'}}});
    draft.observation.sources[0].excerpt = 'Synthetic admission costs exactly CAD 80 before fees.';
    draft.costs.ticket = {...originalTicket, amount: 80, sourceIds: ['research-synthetic']};
  });
  assert.throws(() => store.preview(id), /ticket.*quote/i);
  edit(requestPath, draft => {
    draft.sources = [{...draft.observation.sources[0], id: 'copy'}];
    draft.costs.ticket.sourceIds = ['plan-copy'];
  });
  assert.throws(() => store.preview(id), /ticket.*quote/i);
  edit(requestPath, draft => { draft.sources[0].retrievedAt = '2026-12-02T10:00:00-05:00'; });
  assert.throws(() => store.preview(id), /ticket.*quote/i);
  edit(requestPath, draft => {
    draft.costs.ticket.sourceIds = ['research-synthetic'];
    draft.observation.fields.price.currency = 'USD';
    draft.observation.fields.price.basis = 'lower-bound';
    draft.observation.sources[0].excerpt = 'Synthetic tickets start at USD 80 before fees.';
  });
  assert.throws(() => store.preview(id), /ticket.*quote/i);
  edit(requestPath, draft => { draft.costs.ticket.basis = 'lower-bound'; });
  assert.deepEqual(store.preview(id).costs.minimumCategories, ['ticket']);
  edit(requestPath, draft => { draft.costs.ticket.amount = 90; });
  assert.throws(() => store.preview(id), /ticket.*quote/i);
  edit(requestPath, draft => { draft.costs.ticket = estimate(75, 'Listener ticket allowance'); });
  assert.equal(store.preview(id).costs.estimatedSubtotal, 75);
  edit(requestPath, draft => { draft.costs.ticket = originalTicket; });
  assert.equal(store.preview(id).costs.sourcedSubtotal, 100);
  edit(requestPath, draft => {
    draft.sources = [{id: 'other-offer', url: 'https://example.com/box-office', retrievedAt: clock,
      excerpt: 'Synthetic box office alternate offer: exactly USD 85.'}];
    draft.costs.ticket = {...originalTicket, amount: 85, sourceIds: ['plan-other-offer']};
  });
  assert.equal(store.preview(id).costs.sourcedSubtotal, 85);
  edit(requestPath, draft => {
    draft.settings.currency = 'CAD';
    draft.costs.ticket = originalTicket;
    for (const row of Object.values(draft.costs)) row.currency = 'CAD';
  });
  assert.throws(() => store.preview(id), /ticket.*quote/i);
});

test('citation identity preserves sub-millisecond precision, URL distinctions and provenance', t => {
  const {store, key, setTime} = project(t);
  const {id, requestPath, request} = store.init(key);
  const url = 'https://example.com/synthetic/~sale%2Foffer?section=A';
  const retrievedAt = '2026-12-02T15:00:00.000120Z';
  const alternateUrl = 'https://EXAMPLE.COM:443/synthetic/%7esale%2foffer?section=%41';
  const alternateTime = '2026-12-02T10:00:00.00012-05:00';
  setTime(later);
  edit(requestPath, draft => {
    draft.observation = verifiedObservation(key, later, {fields: {
      price: {amount: 80, currency: 'CAD', category: 'balcony', fees: 'excluded'},
    }});
    Object.assign(draft.observation.sources[0], {url, retrievedAt, excerpt: 'Synthetic balcony ticket costs CAD 80.'});
    draft.costs.ticket = {...request.costs.ticket, amount: 80, sourceIds: ['plan-copy']};
  });
  for (const spelling of [{retrievedAt: alternateTime}, {url: alternateUrl}]) {
    edit(requestPath, draft => {
      draft.sources = [{...draft.observation.sources[0], id: 'copy', ...spelling}];
    });
    assert.throws(() => store.preview(id), /ticket.*quote/i);
  }
  edit(requestPath, draft => {
    draft.observation.fields.price.currency = 'USD';
    draft.observation.sources[0].excerpt = 'Synthetic balcony ticket costs USD 80.';
    draft.sources = [{id: 'copy', url: alternateUrl, retrievedAt: alternateTime,
      excerpt: draft.observation.sources[0].excerpt}];
  });
  const same = store.preview(id);
  const quoteTerms = /^- ticket .*balcony, fees excluded/m;
  assert.match(same.report, quoteTerms);
  const {planPath} = store.exportPlan(id, same.previewHash);
  const sources = read(planPath).context.sources;
  for (const [id, expectedUrl, expectedTime] of [
    ['research-synthetic', url, retrievedAt],
    ['plan-copy', alternateUrl, alternateTime],
  ]) {
    const source = sources.find(source => source.id === id);
    assert.equal(source.url, expectedUrl);
    assert.equal(source.retrievedAt, expectedTime);
  }
  for (const difference of [
    {retrievedAt: '2026-12-02T15:00:00.000121Z'},
    {url: 'https://example.com/synthetic/~sale/offer?section=A'},
  ]) {
    edit(requestPath, draft => {
      Object.assign(draft.sources[0], {url: alternateUrl, retrievedAt: alternateTime}, difference);
    });
    const distinct = store.preview(id);
    assert.equal(distinct.costs.sourcedSubtotal, 80);
    assert.doesNotMatch(distinct.report, quoteTerms);
  }
});

test('preview prints the same integer cents in report and calendar rows, budget and totals', t => {
  const {store, key} = project(t);
  const {id, requestPath} = store.init(key);
  edit(requestPath, draft => {
    draft.costs.ticket = {...draft.costs.food, unknownReason: 'Ticket has no chosen quote'};
    draft.costs.food = estimate(2.675, 'Listener food allowance');
    draft.settings.budget = 2.675;
  });
  const preview = store.preview(id);
  assert.equal(preview.costs.overBudget, false);
  for (const text of [preview.report, preview.calendar.replaceAll('\r\n ', '')]) {
    assert.match(text, /food — estimate · USD 2\.68/);
    assert.match(text, /Budget per person — USD 2\.68/);
    assert.match(text, /Estimated subtotal[^\n]*?USD 2\.68/);
    assert.match(text, /Planning subtotal[^\n]*?USD 2\.68/);
  }
  edit(requestPath, draft => {
    draft.costs.food = estimate(90071992547409.80, 'Synthetic boundary amount');
    draft.costs.transport = estimate(0.02, 'Synthetic additional amount');
  });
  const large = store.preview(id);
  for (const text of [large.report, large.calendar.replaceAll('\r\n ', '')]) {
    assert.match(text, /food — estimate · USD 90071992547409\.80/);
    assert.match(text, /Planning subtotal[^\n]*?USD 90071992547409\.82/);
  }
});

for (const status of ['cancelled', 'postponed']) {
  test(`${status} survives both failed and unknown current checks and a human timing confirmation`, t => {
    const p = project(t);
    saveRefresh(p, {fields: {availability: {value: status}}});
    const {id, requestPath} = p.store.init(p.key);
    for (const overrides of [failure, {fields: {availability: unknownFact}}]) {
      edit(requestPath, request => {
        request.eventConfirmation = confirm;
        request.observation = verifiedObservation(p.key, clock, overrides);
        request.travel = {minutes: 30, sourceIds: [], assumption: 'User trip estimate', unknownReason: null};
      });
      const preview = p.store.preview(id);
      assert.equal(preview.calendar, null);
      assert.equal(preview.timing.departureUtc, null);
      assert.match(preview.report, new RegExp(`Status — ${status}`));
      const result = p.store.exportPlan(id, preview.previewHash);
      assert.equal(result.calendarPath, null);
      assert.equal(read(result.receiptPath).calendarHash, null);
    }
    p.setTime(later);
    edit(requestPath, request => { request.observation = verifiedObservation(p.key, later); });
    assert.match(p.store.preview(id).report, /Status — available/);
  });
}

test('same source ID in three files is qualified separately and pairing requires a common check', t => {
  const p = project(t);
  const raw = p.original.input.candidate.sources[0];
  const {id, requestPath} = p.store.init(p.key);
  edit(requestPath, request => {
    request.observation = verifiedObservation(p.key, clock, {fields: {showTime: unknownFact}});
    request.sources = [{...raw, retrievedAt: clock, excerpt: '<script> **untrusted**\n# text'}];
    request.costs.parking = {amount: 12, currency: 'USD', basis: 'sourced', sourceIds: ['plan-synthetic'],
      assumption: null, unknownReason: null};
    request.travel = {minutes: 20, sourceIds: ['research-synthetic'], assumption: null, unknownReason: null};
  });
  const context = resolveContext(p.root, read(requestPath), new Date(clock));
  const ids = context.sources.map(source => source.id).sort();
  assert.deepEqual(ids, [`saved-${hash(raw)}`, 'research-synthetic', 'plan-synthetic'].sort());
  assert.deepEqual(context.references.fresh.identity.sourceIds, ['research-synthetic']);
  assert.deepEqual(context.originalInput.candidate.travel.sourceIds, [`saved-${hash(raw)}`]);
  assert.deepEqual(context.item.baseline.timezone.fact.sourceIds, ['research-synthetic']);
  const {calendar, report} = p.store.preview(id);
  assert.equal(calendar, null);
  assert.match(report, /common check|explicit confirmation/);
  assert.doesNotMatch(report, /<script>|\n# text/);
  assert.match(report, /&lt;script&gt;/);
  edit(requestPath, request => { request.eventConfirmation = confirm; });
  assert.ok(p.store.preview(id).calendar);
});

test('unknown keys, unverified identity, unresolved IDs and timestamps outside the window reject a draft', t => {
  const {store, key, setTime} = project(t);
  const {id, requestPath, request} = store.init(key);
  setTime(later);
  const source = {id: 'x', url: 'https://example.com/parking', excerpt: 'Example parking', retrievedAt: later};
  const cases = [
    [r => { r.extra = true; }, /exactly/],
    [r => { r.id = 'other'; }, /ID/],
    [r => { r.createdAt = '2026-12-31T00:00:00.000Z'; }, /time/],
    [r => { r.settings.extra = true; }, /exactly/],
    [r => { r.costs.food.sourceIds = ['unresolved']; }, /source/],
    [r => { r.travel = {minutes: 10, assumption: null, unknownReason: null, sourceIds: ['lost']}; }, /source/],
    [r => { r.eventConfirmation = {...confirm, date: '2026-02-30'}; }, /date/],
    [r => { r.eventConfirmation = {...confirm, assumption: ''}; }, /confirmation/],
    [r => { r.sources = [{...source, extra: true}]; }, /exactly/],
    [r => { r.sources = [{...source, retrievedAt: '2026-12-02T15:30:00.00001Z'}]; }, /retrievedAt/],
    [r => { r.sources = [{...source, retrievedAt: '2026-12-02T14:59:59Z'}]; }, /retrievedAt/],
    [r => { r.sources = [{...source, retrievedAt: '2026-11-31T14:59:59Z'}]; }, /retrievedAt/],
    [r => { r.sources = [source, source]; }, /duplicate/],
    [r => { r.sources = [{...source, url: 'file:///etc/passwd'}]; }, /HTTP/],
    [r => { r.observation = verifiedObservation('different-show', later); }, /watch key/],
    [r => { r.observation = verifiedObservation(key, later, {identity: {sourceIds: []}}); }, /identity/],
    [r => { r.observation = verifiedObservation(key, later, {attemptedUrls: []}); }, /attempted/],
    [r => { r.observation = verifiedObservation(key, '2026-12-01T12:00:00Z'); }, /between/],
  ];
  for (const [change, error] of cases) {
    const draft = structuredClone(request);
    change(draft);
    write(requestPath, draft);
    assert.throws(() => store.preview(id), error);
  }
});

test('a new saved refresh invalidates approval even when its fact values match', t => {
  const p = project(t);
  saveRefresh(p, {});
  const {id} = p.store.init(p.key);
  const first = p.store.preview(id);
  p.setTime(later);
  saveRefresh(p, {}, later);
  assert.throws(() => p.store.exportPlan(id, first.previewHash), /approval/i);
  const next = p.store.preview(id);
  assert.notEqual(next.previewHash, first.previewHash);
  assert.notEqual(next.calendar, first.calendar);
});

test('completed bundles stay verifiable after original and request changes; edited artifacts are refused', t => {
  const {store, key, root, original} = project(t);
  const {id, requestPath} = store.init(key);
  const first = store.preview(id);
  const saved = store.exportPlan(id, first.previewHash);
  edit(requestPath, draft => { draft.costs.food = estimate(25, 'Listener meal allowance'); });
  const second = store.preview(id);
  const next = store.exportPlan(id, second.previewHash);
  assert.notEqual(next.planPath, saved.planPath);
  assert.deepEqual(store.show(first.previewHash), saved);
  write(join(root, 'runs', `${original.runId}.json`), {});
  unlinkSync(requestPath);
  assert.deepEqual(store.exportPlan(id, first.previewHash), saved);
  assert.throws(() => store.exportPlan('wrong-id', first.previewHash), /different request/);
  for (const [path, value] of [[saved.receiptPath, '{}'], [saved.planPath, '{}'], [saved.reportPath, 'edited'], [saved.calendarPath, 'edited']]) {
    const before = readFileSync(path);
    writeFileSync(path, value);
    assert.throws(() => store.show(first.previewHash));
    writeFileSync(path, before);
  }
});

test('unpublished history is ignored; malformed receipted observations cannot enter the baseline', t => {
  const p = project(t);
  mkdirSync(join(p.root, 'watchlist', 'history', 'partial'), {recursive: true});
  write(join(p.root, 'watchlist', 'history', 'partial', 'refresh.json'), {});
  assert.equal(p.store.inspect(p.key).references.history.length, 0);
  const saved = saveRefresh(p, {});
  const refresh = read(saved.refreshPath);
  refresh.observations[0].identity.sourceIds = [];
  write(saved.refreshPath, refresh);
  assert.throws(() => p.store.inspect(p.key), /hash/i);
  edit(saved.receiptPath, receipt => { receipt.refreshHash = hash(refresh); });
  assert.throws(() => p.store.inspect(p.key), /identity/i);
  write(saved.receiptPath, {});
  assert.throws(() => p.store.inspect(p.key), /receipt/i);
});

test('confined interfaces reject traversal and symlinked evidence, requests and outputs', t => {
  const p = project(t);
  const {store, root, key} = p;
  const {id, requestPath} = store.init(key);
  const preview = store.preview(id);
  for (const operation of [() => store.init('../other'), () => store.inspect('../other'),
    () => store.preview('../other'), () => store.show('../other'), () => store.exportPlan('../other', preview.previewHash)]) {
    assert.throws(operation, /invalid/i);
  }
  symlinkSync(join(root, 'examples'), join(root, 'outings', 'plans'));
  assert.throws(() => store.exportPlan(id, preview.previewHash), /symlink/);
  unlinkSync(requestPath);
  symlinkSync(join(root, 'profile.json'), requestPath);
  assert.throws(() => store.preview(id), /symlink/);
  const saved = saveRefresh(p, {});
  unlinkSync(saved.refreshPath);
  symlinkSync(join(root, 'profile.json'), saved.refreshPath);
  assert.throws(() => store.inspect(key), /symlink/);
  const input = join(root, 'examples', `${p.original.runId}-${key}`, 'input.json');
  unlinkSync(input);
  symlinkSync(join(root, 'profile.json'), input);
  assert.throws(() => store.inspect(key), /symlink/);
});

for (const [index, file] of ['plan.json', 'report.md', 'event.ics', 'complete.json'].entries()) {
  test(`process exit before publishing ${file} leaves a retryable, uncommitted bundle`, t => {
    const {store, root, key, setTime} = project(t);
    const {id, requestPath} = store.init(key);
    const {previewHash} = store.preview(id);
    const dir = join(root, 'outings', 'plans', previewHash);
    const child = `
      import fs from 'node:fs';
      import {syncBuiltinESMExports} from 'node:module';
      import {createOutingStore} from ${JSON.stringify(new URL('../lib/outing/store.mjs', import.meta.url).href)};
      const [target, root, id, key, clock] = process.argv.slice(1);
      const link = fs.linkSync;
      fs.linkSync = (temp, path) => { if (path === target) process.exit(86); return link(temp, path); };
      syncBuiltinESMExports();
      createOutingStore(root, {now: () => new Date(clock)}).exportPlan(id, key);`;
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', child, join(dir, file), root, id, previewHash, clock],
      {encoding: 'utf8'});
    assert.equal(result.status, 86, result.stderr);
    for (const [n, name] of ['plan.json', 'report.md', 'event.ics', 'complete.json'].entries()) {
      assert.equal(existsSync(join(dir, name)), n < index);
    }
    assert.throws(() => store.show(previewHash), /complete/i);
    assert.throws(() => store.exportPlan(id, previewHash), /lock/i);
    unlinkSync(join(root, 'outings', '.command-lock')); // Child is known to have exited.
    const initial = read(requestPath);
    edit(requestPath, draft => { draft.costs.food = estimate(15, 'Listener allowance'); });
    assert.throws(() => store.exportPlan(id, previewHash), /approval/i);
    write(requestPath, initial);
    setTime(later);
    const completed = store.exportPlan(id, previewHash);
    assert.equal(completed.approvedAt, index === 0 ? later : clock);
    assert.deepEqual(store.show(previewHash), completed);
  });
}

test('partial exports leave conflicts untouched and never receipt unexpected calendars', t => {
  const p = project(t);
  saveRefresh(p, {fields: {availability: {value: 'cancelled'}}});
  const {id} = p.store.init(p.key);
  const {previewHash} = p.store.preview(id);
  const dir = join(p.root, 'outings', 'plans', previewHash);
  mkdirSync(dir, {recursive: true});
  writeFileSync(join(dir, 'event.ics'), 'conflict');
  assert.throws(() => p.store.exportPlan(id, previewHash), /conflict/i);
  assert.equal(readFileSync(join(dir, 'event.ics'), 'utf8'), 'conflict');
  assert.equal(existsSync(join(dir, 'complete.json')), false);
  writeFileSync(join(dir, 'report.md'), 'different report');
  assert.throws(() => p.store.exportPlan(id, previewHash), /immutable/i);
  assert.equal(readFileSync(join(dir, 'report.md'), 'utf8'), 'different report');
});

test('the same preview survives ordinary review time and changes at the precise event start', t => {
  const {store, setTime, key} = project(t);
  const {id} = store.init(key);
  setTime('2026-12-13T00:59:50.000Z');
  const earlier = store.preview(id);
  setTime('2026-12-13T00:59:59.999Z');
  assert.deepEqual(store.preview(id), earlier);
  setTime('2026-12-13T01:00:00.000Z');
  const started = store.preview(id);
  assert.equal(started.calendar, null);
  assert.notEqual(started.previewHash, earlier.previewHash);
  assert.throws(() => store.exportPlan(id, earlier.previewHash), /approval/i);
});

test('a timing confirmation cannot reschedule a tracked performance without same-performance event evidence', t => {
  const {store, key} = project(t);
  const {id, requestPath} = store.init(key);
  edit(requestPath, draft => { draft.eventConfirmation = {...confirm, date: '2027-01-01'}; });
  assert.throws(() => store.preview(id), /date|reschedul/i);
  edit(requestPath, draft => {
    draft.observation = verifiedObservation(key, clock, {fields: {date: {value: '2027-01-01'}}});
  });
  assert.ok(store.preview(id).calendar);
});

test('sourced fee inclusion cannot move to an incompatible ticket quote', t => {
  const p = project(t);
  saveRefresh(p, {fields: {price: {amount: 68, fees: 'included'}}});
  const {id, requestPath} = p.store.init(p.key);
  edit(requestPath, draft => { draft.costs.ticket = estimate(40, 'Listener estimate for a different ticket'); });
  assert.throws(() => p.store.preview(id), /includ|quote/i);
  edit(requestPath, draft => { draft.costs.fees.assumption = 'Listener assumes the estimated ticket allowance includes fees'; });
  assert.ok(p.store.preview(id).costs.includedCategories.includes('fees'));
  const originalTicket = p.store.init(p.key).request.costs.ticket;
  edit(requestPath, draft => {
    draft.costs.ticket = originalTicket;
    draft.costs.fees = estimate(5, 'User estimate for mandatory fees');
  });
  assert.throws(() => p.store.preview(id), /counted twice/i);
});

test('interleaved outing and watchlist checks retain the newest known fact and its provenance per field', t => {
  const p = project(t);
  const {id, requestPath} = p.store.init(p.key);
  const last = '2026-12-02T16:00:00.000Z';
  const newest = '2026-12-02T16:01:00.000Z';
  const old = verifiedObservation(p.key, clock, {fields: {venue: {value: 'Earlier verified venue'}}});
  edit(requestPath, request => { request.observation = old; });
  const saved = saveRefresh(p, {fields: {availability: {value: 'cancelled'}, venue: unknownFact}}, last);
  p.setTime(newest);
  const current = () => resolveContext(p.root, read(requestPath), new Date(newest)).item;
  let item = current();
  assert.equal(item.baseline.availability.fact.value, 'cancelled');
  assert.equal(item.baseline.availability.origin, saved.id);
  assert.equal(item.baseline.availability.checkedAt, last);
  assert.match(item.baseline.availability.fact.sourceIds[0], /^saved-/);
  assert.deepEqual(item.baseline.availability.fact.sourceIds, item.baseline.availability.sources.map(source => source.id));
  assert.equal(item.baseline.venue.fact.value, 'Earlier verified venue');
  assert.deepEqual(item.baseline.venue.origin, {requestId: id});
  assert.deepEqual(item.baseline.venue.fact.sourceIds, ['research-synthetic']);
  assert.equal(item.lastAttemptAt, last);
  assert.equal(item.lastVerifiedAt, last);
  assert.equal(p.store.preview(id).calendar, null);
  edit(requestPath, request => { request.observation = verifiedObservation(p.key, clock, failure); });
  item = current();
  assert.equal(item.lastAttemptAt, last);
  assert.equal(item.lastVerifiedAt, last);
  assert.equal(item.baseline.availability.origin, saved.id);
  edit(requestPath, request => { request.observation = verifiedObservation(p.key, newest); });
  item = current();
  assert.equal(item.lastAttemptAt, newest);
  assert.equal(item.lastVerifiedAt, newest);
  assert.deepEqual(item.baseline.availability.origin, {requestId: id});
  assert.equal(item.baseline.availability.fact.value, 'available');
  assert.ok(p.store.preview(id).calendar);
});

test('equivalent offsets and sub-millisecond timestamps order evidence, retaining inactive status on a tie', t => {
  const p = project(t);
  const {id, requestPath} = p.store.init(p.key);
  const savedTime = '2026-12-02T15:01:00.000010Z';
  const finish = '2026-12-02T15:01:01.000Z';
  const saved = saveRefresh(p, {checkedAt: savedTime, fields: {availability: {value: 'postponed'}}}, clock, finish);
  p.setTime(finish);
  for (const [time, eligible] of [
    ['2026-12-02T10:01:00.000009999-05:00', false],
    ['2026-12-02T10:01:00.00001-05:00', false],
    ['2026-12-02T10:01:00.000010001-05:00', true],
  ]) {
    edit(requestPath, request => { request.observation = verifiedObservation(p.key, time); });
    const {item} = resolveContext(p.root, read(requestPath), new Date(finish));
    const fact = item.baseline.availability;
    assert.equal(fact.fact.value, eligible ? 'available' : 'postponed', time);
    assert.deepEqual(fact.origin, eligible ? {requestId: id} : saved.id);
    assert.equal(fact.checkedAt, eligible ? time : savedTime);
    assert.equal(p.store.preview(id).timing.calendarEligible, eligible);
  }
});

test('late publication cannot displace newer known checks, and an incoming cancellation wins a tied availability', t => {
  const p = project(t);
  const {id, requestPath} = p.store.init(p.key);
  const checkedAt = '2026-12-02T15:10:00.000Z';
  const save = (check, completion, value) => saveRefresh(p,
    {checkedAt: check, fields: {availability: {value}}}, clock, completion);
  const newer = save(checkedAt, later, 'available');
  save(clock, '2026-12-02T15:45:00.000Z', 'cancelled');
  const finish = new Date('2026-12-02T16:00:00Z');
  p.setTime(finish);
  let item = p.store.inspect(p.key).item;
  assert.equal(item.lastAttemptAt, checkedAt);
  assert.equal(item.baseline.availability.origin, newer.id);
  edit(requestPath, request => {
    request.observation = verifiedObservation(p.key, checkedAt, {fields: {availability: {value: 'cancelled'}}});
  });
  item = resolveContext(p.root, read(requestPath), finish).item;
  assert.equal(item.baseline.availability.fact.value, 'cancelled');
  assert.deepEqual(item.baseline.availability.origin, {requestId: id});
  assert.equal(p.store.preview(id).calendar, null);
});

test('discovery source retrieval orders each original field without changing its discovery-start provenance', t => {
  const p = project(t);
  const {id, requestPath} = p.store.init(p.key);
  edit(requestPath, request => {
    request.observation = verifiedObservation(p.key, clock, {fields: {venue: {value: 'Outing venue'}}});
    request.costs.ticket = {...request.costs.ticket, amount: null, basis: 'unknown', sourceIds: [],
      unknownReason: 'No outing ticket quote selected'};
  });
  saveRefresh(p, {fields: {venue: unknownFact}}, later);
  const concert = structuredClone(p.original.input.candidate);
  concert.availability.value = 'cancelled';
  concert.sources[0].retrievedAt = '2026-12-02T16:00:00.000010Z';
  concert.sources.push({...concert.sources[0], id: 'earlier-venue', retrievedAt: '2026-12-02T14:30:00Z'});
  concert.venue.sourceIds = ['earlier-venue'];
  const original = p.addRun({at: '2026-12-02T14:00:00Z', concert});
  const finish = '2026-12-02T16:01:00.000Z';
  p.setTime(finish);
  const {item} = resolveContext(p.root, read(requestPath), new Date(finish));
  const status = item.baseline.availability;
  assert.equal(status.fact.value, 'cancelled');
  assert.equal(status.checkedAt, '2026-12-02T14:00:00.000Z');
  assert.equal(status.origin.runId, original.runId);
  assert.equal(status.sources[0].retrievedAt, '2026-12-02T16:00:00.000010Z');
  assert.equal(item.baseline.venue.fact.value, 'Outing venue');
  assert.deepEqual(item.baseline.venue.origin, {requestId: id});
  assert.equal(p.store.preview(id).calendar, null);
  edit(requestPath, request => { request.observation = verifiedObservation(p.key, finish); });
  assert.ok(p.store.preview(id).calendar);
});
