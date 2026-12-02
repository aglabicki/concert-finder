import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmdirSync, symlinkSync, unlinkSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import {hash} from '../lib/watchlist/files.mjs';
import {createWatchlistStore} from '../lib/watchlist/store.mjs';
import {candidate} from './fixtures.mjs';
import {syntheticProject, verifiedObservation} from './watchlist-fixtures.mjs';

const startedAt = '2026-11-29T17:00:00.000Z';
const later = '2026-11-29T18:00:00.000Z';
const readJson = path => JSON.parse(readFileSync(path, 'utf8'));
const writeJson = (path, value) => writeFileSync(path, JSON.stringify(value));

function project(t, {withRun = true} = {}) {
  const {root, addRun} = syntheticProject(t);
  if (withRun) addRun();
  let clock = startedAt;
  const store = createWatchlistStore(root, {now: () => new Date(clock)});
  return {
    store, root, addRun,
    setClock: value => { clock = value; },
    activePath: join(root, 'watchlist', '.active.json'),
    lockPath: join(root, 'watchlist', '.command-lock'),
    historyPath: (id, file) => join(root, 'watchlist', 'history', id, file),
  };
}

function research(store, overrides = {}) {
  const started = store.start();
  const workspace = readJson(started.workspacePath);
  workspace.observations = [verifiedObservation(workspace.snapshot.items[0].watchKey, started.startedAt, overrides)];
  writeJson(started.workspacePath, workspace);
  return {...started, workspace};
}

function approve(store, id) {
  const draft = store.review(id);
  return store.approve(id, draft.draftHash);
}

test('changing research after approval cannot finalize', t => {
  const fixture = syntheticProject(t);
  fixture.addRun({status: 'maybe'});
  const store = createWatchlistStore(fixture.root, {now: () => new Date(startedAt)});
  const started = store.start();
  const workspace = readJson(started.workspacePath);
  workspace.observations = [verifiedObservation(workspace.snapshot.items[0].watchKey, startedAt)];
  writeJson(started.workspacePath, workspace);

  const draft = store.review(started.id);
  store.approve(started.id, draft.draftHash);
  workspace.observations[0].fields.venue.value = 'Synthetic Changed Hall';
  writeJson(started.workspacePath, workspace);
  assert.throws(() => store.finish(started.id), /approv|draft|changed/i);
});

test('review and exact current approval are required, even when reviewing identical observations again', t => {
  const {store, activePath} = project(t);
  const {id, workspacePath, workspace} = research(store);
  assert.deepEqual(readJson(activePath), {id});
  assert.throws(() => store.finish(id), /approval/i);

  const first = store.review(id);
  assert.equal(first.phase, 'awaiting-review');
  assert.equal(first.approvedHash, null);
  assert.equal(first.report, readJson(first.draftPath).markdown);
  assert.throws(() => store.approve(id, 'a'.repeat(64)), /exact current draft hash/i);
  assert.throws(() => store.finish(id), /approval/i);
  workspace.observations[0].fields.price.amount = 117;
  writeJson(workspacePath, workspace);
  assert.throws(() => store.approve(id, first.draftHash), /draft changed/i);

  const updated = approve(store, id);
  assert.notEqual(updated.draftHash, first.draftHash);
  assert.equal(updated.approvedHash, updated.draftHash);
  const reviewedAgain = store.review(id);
  assert.equal(reviewedAgain.draftHash, updated.draftHash);
  assert.equal(reviewedAgain.approvedAt, null);
  assert.throws(() => store.finish(id), /approval/i);
});

test('changing the stored draft cannot substitute the report for approval or finish', t => {
  const {store} = project(t);
  const {id} = research(store);
  const {draftHash, draftPath} = store.review(id);
  store.approve(id, draftHash);
  const draft = readJson(draftPath);
  writeJson(draftPath, {...draft, markdown: 'Synthetic replaced report'});
  assert.throws(() => store.approve(id, draftHash), /draft changed/i);
  assert.throws(() => store.finish(id), /draft changed/i);
  assert.equal(store.review(id).draftHash, draftHash);
  assert.equal(store.status().approvedHash, null);
});

test('workspace snapshot, manifest snapshot hash, and manifest snapshot are each checked', t => {
  const {store} = project(t);
  const {id, workspace, workspacePath, manifestPath} = research(store);
  const {draftHash} = approve(store, id);
  const manifest = readJson(manifestPath);

  writeJson(workspacePath, {...workspace, snapshot: {...workspace.snapshot, excluded: [{reason: 'Synthetic edit'}]}});
  for (const command of [
    () => store.status(), () => store.review(id), () => store.approve(id, draftHash),
    () => store.finish(id), () => store.stop(id, 'Synthetic interruption'),
  ]) assert.throws(command, /workspace snapshot changed/i);

  writeJson(workspacePath, workspace);
  writeJson(manifestPath, {...manifest, snapshotHash: 'a'.repeat(64)});
  assert.throws(() => store.review(id), /protected snapshot hash changed/i);
  writeJson(manifestPath, {...manifest, snapshot: {...manifest.snapshot, items: []}});
  assert.throws(() => store.finish(id), /protected snapshot hash changed/i);

  writeJson(manifestPath, manifest);
  assert.equal(store.finish(id).phase, 'complete');
});

test('review, approval and finalization detect changed original input and output evidence', t => {
  const {store, root} = project(t);
  const {id, workspace} = research(store);
  const {draftHash} = approve(store, id);
  const {inputPath, outputPath} = workspace.snapshot.items[0].original;
  for (const path of [inputPath, outputPath]) {
    const absolute = join(root, path);
    const original = readFileSync(absolute, 'utf8');
    writeJson(absolute, {...JSON.parse(original), syntheticEdit: true});
    assert.throws(() => store.review(id), /original evidence hash changed/i);
    assert.throws(() => store.approve(id, draftHash), /original evidence hash changed/i);
    assert.throws(() => store.finish(id), /original evidence hash changed/i);
    writeFileSync(absolute, original);
  }
  assert.equal(store.finish(id).phase, 'complete');
});

test('selection stays fixed when another completed search arrives during research', t => {
  const {store, addRun} = project(t);
  const {id} = research(store);
  addRun({status: 'pass', at: '2026-11-11T17:00:00Z'});
  assert.equal(store.status().selectedCount, 1);
  approve(store, id);
  store.finish(id);
  assert.equal(store.start().phase, 'empty');
});

test('saved price changes become the next baseline and source failures preserve it', t => {
  const {store, setClock} = project(t);
  const first = research(store);
  approve(store, first.id);
  const firstSaved = store.finish(first.id);
  const firstBytes = readFileSync(firstSaved.refreshPath, 'utf8');

  setClock(later);
  const second = research(store, {fields: {price: {amount: 127.50}}});
  const draft = store.review(second.id);
  const [price] = readJson(draft.draftPath).comparisons[0].changes;
  assert.equal(price.field, 'price');
  assert.equal(price.previous.origin, first.id);
  assert.equal(price.previous.fact.amount, 100);
  assert.equal(price.current.fact.amount, 127.5);
  assert.equal(price.delta, 27.5);
  store.approve(second.id, draft.draftHash);
  store.finish(second.id);

  const failedAt = '2026-11-29T19:00:00.000Z';
  setClock(failedAt);
  const failed = research(store, {
    outcome: 'unavailable', fields: null, sources: [],
    identity: {explanation: 'Unable to load the synthetic ticket page', sourceIds: []},
    reason: 'Synthetic source failed to load',
  });
  approve(store, failed.id);
  assert.match(store.finish(failed.id).report, /Synthetic source failed to load/);

  setClock('2026-11-29T20:00:00.000Z');
  const fourth = research(store, {fields: {price: {amount: 130}}});
  const [item] = fourth.workspace.snapshot.items;
  assert.equal(item.baseline.price.fact.amount, 127.5);
  assert.equal(item.baseline.price.origin, second.id);
  assert.equal(item.lastVerifiedAt, later);
  assert.equal(item.lastAttemptAt, failedAt);
  const fourthDraft = store.review(fourth.id);
  assert.equal(readJson(fourthDraft.draftPath).comparisons[0].changes[0].delta, 2.5);
  assert.equal(readFileSync(firstSaved.refreshPath, 'utf8'), firstBytes);
});

test('an altered receipt remains invalid against the captured history even if it matches the altered payload', t => {
  const {store} = project(t);
  const first = research(store);
  approve(store, first.id);
  const saved = store.finish(first.id);
  const next = research(store);
  const nextApproval = approve(store, next.id);
  const receipt = readJson(saved.receiptPath);
  assert.deepEqual(next.workspace.snapshot.historyRefs, [receipt]);

  const original = readJson(saved.refreshPath);
  const altered = {...original, approvedAt: later};
  writeJson(saved.refreshPath, altered);
  writeJson(saved.receiptPath, {...receipt, refreshHash: hash(altered)});
  assert.equal(store.show(first.id).refreshHash, hash(altered));
  assert.throws(() => store.review(next.id), /history receipt changed/i);
  assert.throws(() => store.approve(next.id, nextApproval.draftHash), /history receipt changed/i);
  assert.throws(() => store.finish(next.id), /history receipt changed/i);

  writeJson(saved.refreshPath, original);
  writeJson(saved.receiptPath, receipt);
  assert.equal(store.finish(next.id).phase, 'complete');
});

for (const damaged of ['refreshPath', 'reportPath', 'receiptPath']) {
  test(`show and start reject history when ${damaged} is corrupted`, t => {
    const {store, activePath} = project(t);
    const {id} = research(store);
    approve(store, id);
    const saved = store.finish(id);
    if (damaged === 'reportPath') writeFileSync(saved.reportPath, saved.report + '\n');
    else writeJson(saved[damaged], {...readJson(saved[damaged]), changed: true});
    assert.throws(() => store.show(id), /hash|receipt/i);
    assert.throws(() => store.start(), /hash|receipt/i);
    assert.equal(existsSync(activePath), false);
  });
}

test('a malformed UTF-8 report cannot match a saved literal replacement character', t => {
  const {store} = project(t);
  const {id} = research(store, {fields: {venue: {value: 'Synthetic Hall �'}}});
  approve(store, id);
  const saved = store.finish(id);
  const expected = Buffer.from(saved.report);
  const replacement = Buffer.from('�');
  const offset = expected.indexOf(replacement);
  assert.ok(offset >= 0);
  const malformed = Buffer.concat([expected.subarray(0, offset), Buffer.from([0xff]),
    expected.subarray(offset + replacement.length)]);
  writeFileSync(saved.reportPath, malformed);
  assert.throws(() => store.show(id), /utf-8/i);
});

for (const origin of ['original evidence', 'observations']) {
  test(`lone UTF-16 surrogates from ${origin} produce a reviewable and receipted UTF-8 report`, t => {
    const {store, addRun} = project(t, {withRun: false});
    const unusualVenue = 'Synthetic Hall \ud800';
    const concert = candidate();
    if (origin === 'original evidence') concert.venue.value = unusualVenue;
    addRun({concert});
    const overrides = origin === 'observations' ? {fields: {venue: {value: unusualVenue}}} : {};
    const {id} = research(store, overrides);
    const draft = store.review(id);
    assert.ok(draft.report.isWellFormed());
    assert.match(draft.report, /Synthetic Hall �/);
    store.approve(id, draft.draftHash);
    const saved = store.finish(id);
    assert.equal(readFileSync(saved.reportPath, 'utf8'), draft.report);
    assert.equal(saved.reportHash, hash(draft.report));
    assert.deepEqual(store.show(id), saved);
  });
}

test('invalid observations preserve the work and cancellation records a reason without saving history', t => {
  const {store, activePath} = project(t);
  const started = store.start();
  const original = readFileSync(started.workspacePath, 'utf8');
  assert.throws(() => store.review(started.id), /observations|watch key/i);
  assert.equal(readFileSync(started.workspacePath, 'utf8'), original);
  assert.equal(store.status().phase, 'researching');
  assert.throws(() => store.stop(started.id, '  '), /reason/i);
  const cancelled = store.stop(started.id, '  The synthetic show needs another source  ');
  assert.equal(cancelled.phase, 'cancelled');
  assert.equal(cancelled.reason, 'The synthetic show needs another source');
  assert.equal(existsSync(activePath), false);
  assert.equal(readFileSync(started.workspacePath, 'utf8'), original);
  assert.throws(() => store.finish(started.id), /cancelled/i);
  assert.throws(() => store.review(started.id), /cancelled/i);
  assert.throws(() => store.show(started.id), /no completed history/i);
  assert.notEqual(store.start().id, started.id);
});

test('stop can release a cancelled refresh still holding its own active lock', t => {
  const {store, activePath} = project(t);
  const {id, manifestPath} = store.start();
  const cancelled = store.stop(id, 'Synthetic original reason');
  const original = readFileSync(manifestPath, 'utf8');
  writeJson(activePath, {id});
  assert.deepEqual(store.stop(id, 'Synthetic cleanup attempt'), cancelled);
  assert.equal(readFileSync(manifestPath, 'utf8'), original);
  assert.equal(existsSync(activePath), false);
  const next = store.start();
  assert.throws(() => store.stop(id, 'Synthetic stale cleanup attempt'), /cancelled/i);
  assert.deepEqual(readJson(activePath), {id: next.id});
});

test('an empty selection writes terminal work files and leaves no active refresh', t => {
  const {store, addRun, activePath} = project(t, {withRun: false});
  addRun({status: 'pass'});
  const result = store.start();
  assert.equal(result.phase, 'empty');
  assert.equal(result.finishedAt, result.startedAt);
  assert.equal(result.selectedCount, 0);
  assert.equal(result.excludedCount, 1);
  const manifest = readJson(result.manifestPath);
  assert.equal(manifest.snapshotHash, hash(readJson(result.workspacePath).snapshot));
  assert.deepEqual(store.status(), {id: null, phase: null});
  assert.equal(existsSync(activePath), false);
  assert.throws(() => store.show(result.id), /no completed history/i);
  assert.notEqual(store.start().id, result.id);
});

test('interrupted startup before claiming an active ID does not block a new start', t => {
  const {store, activePath} = project(t);
  const unclaimed = store.start();
  unlinkSync(activePath);
  const work = readFileSync(unclaimed.workspacePath, 'utf8');
  unlinkSync(unclaimed.workspacePath);
  assert.deepEqual(store.status(), {id: null, phase: null});
  const fresh = store.start();
  assert.notEqual(fresh.id, unclaimed.id);
  assert.equal(readJson(unclaimed.manifestPath).phase, 'researching');
  writeFileSync(unclaimed.workspacePath, work);
  assert.throws(() => store.review(unclaimed.id), /not active/i);
  assert.throws(() => store.stop(unclaimed.id, 'Synthetic old workspace'), /not active/i);
  assert.deepEqual(readJson(activePath), {id: fresh.id});
});

test('every mutation respects the command lock and start refuses a second active refresh', t => {
  const {store, activePath, lockPath} = project(t);
  const {id} = research(store);
  assert.throws(() => store.start(), /already active/i);
  const {draftHash} = approve(store, id);
  writeFileSync(lockPath, 'synthetic held command lock');
  for (const command of [
    () => store.start(), () => store.review(id), () => store.approve(id, draftHash),
    () => store.finish(id), () => store.stop(id, 'This command should refuse'),
  ]) assert.throws(command, /command lock/i);
  assert.equal(store.status().id, id);
  assert.deepEqual(readJson(activePath), {id});
  assert.equal(readFileSync(lockPath, 'utf8'), 'synthetic held command lock');
  unlinkSync(lockPath);
  assert.equal(store.finish(id).phase, 'complete');
});

test('explicit commands reject traversal IDs without changing the active workspace', t => {
  const {store} = project(t);
  const started = store.start();
  for (const id of ['../work', '..', '/tmp', 'entry/other', '']) {
    for (const command of [
      () => store.review(id), () => store.approve(id, 'a'.repeat(64)), () => store.finish(id),
      () => store.stop(id, 'Traversal should fail'), () => store.show(id),
    ]) assert.throws(command, /invalid refresh ID/i);
  }
  assert.equal(store.status().id, started.id);
  assert.deepEqual(readJson(started.workspacePath).observations, []);
});

test('a symlink in the work directory is refused for startup and active commands', t => {
  const {store, root, activePath} = project(t);
  const outside = syntheticProject(t).root;
  const outsideFiles = readdirSync(outside);
  const path = join(root, 'watchlist', 'work');
  mkdirSync(join(root, 'watchlist'));
  symlinkSync(outside, path, 'dir');
  assert.throws(() => store.start(), /symlink/i);
  assert.equal(existsSync(activePath), false);
  unlinkSync(path);
  const {id, manifestPath} = research(store);
  const runPath = join(path, id);
  renameSync(runPath, join(path, 'backup'));
  symlinkSync(outside, runPath, 'dir');
  assert.throws(() => store.status(), /symlink/i);
  assert.throws(() => store.review(id), /symlink/i);
  assert.deepEqual(readdirSync(outside), outsideFiles);
  unlinkSync(runPath);
  renameSync(join(path, 'backup'), runPath);
  assert.equal(readJson(manifestPath).phase, 'researching');
});

test('a history symlink is refused when loading or publishing evidence', t => {
  const {store, root, activePath} = project(t);
  const outside = syntheticProject(t).root;
  const outsideFiles = readdirSync(outside);
  const path = join(root, 'watchlist', 'history');
  mkdirSync(join(root, 'watchlist'));
  symlinkSync(outside, path, 'dir');
  assert.throws(() => store.start(), /symlink/i);
  unlinkSync(path);
  const {id} = research(store);
  approve(store, id);
  mkdirSync(path);
  symlinkSync(outside, join(path, id), 'dir');
  assert.throws(() => store.finish(id), /symlink/i);
  assert.throws(() => store.show(id), /symlink/i);
  assert.deepEqual(readJson(activePath), {id});
  assert.deepEqual(readdirSync(outside), outsideFiles);
});

const historyFiles = ['refresh.json', 'report.md', 'complete.json'];
for (const [index, file] of historyFiles.entries()) {
  test(`process exit mid-write leaves ${file} unpublished and finish can recover`, t => {
    const {root, store, historyPath, lockPath} = project(t);
    const {id, manifestPath} = research(store);
    approve(store, id);
    const child = fileURLToPath(new URL('./watchlist-interrupt-finish.mjs', import.meta.url));
    const result = spawnSync(process.execPath, [child, root, id, String(index + 1), later], {encoding: 'utf8'});
    assert.equal(result.status, 86, result.stderr);
    for (const [position, name] of historyFiles.entries()) {
      assert.equal(existsSync(historyPath(id, name)), position < index, name);
    }
    const {pending} = readJson(manifestPath);
    assert.equal(pending.completedAt, later);
    assert.throws(() => store.show(id), /no completed history/i);
    unlinkSync(lockPath); // The child has exited and can no longer own the command lock.
    const saved = store.finish(id);
    assert.equal(saved.finishedAt, later);
    assert.equal(saved.refreshHash, pending.refreshHash);
    assert.equal(saved.reportHash, pending.reportHash);
    assert.deepEqual(store.show(id), saved);
  });
}

for (const [block, existing] of [
  ['refresh.json', []], ['report.md', ['refresh.json']], ['complete.json', ['refresh.json', 'report.md']],
]) {
  test(`retry after an interrupted ${block} write preserves pending payload and timestamps`, t => {
    const {root, store, setClock, historyPath, activePath} = project(t);
    const {id, manifestPath, workspace, workspacePath} = research(store);
    approve(store, id);
    const obstacle = historyPath(id, block);
    mkdirSync(obstacle, {recursive: true});
    setClock(later);
    assert.throws(() => store.finish(id), /regular file/i);
    const {pending} = readJson(manifestPath);
    assert.equal(pending.completedAt, later);
    assert.equal(pending.approvedAt, startedAt);
    assert.equal(store.status().pending, true);
    const before = existing.map(name => readFileSync(historyPath(id, name), 'utf8'));
    rmdirSync(obstacle);
    assert.throws(() => store.show(id), /no completed history/i);

    workspace.observations[0].fields.price.amount = 198;
    writeJson(workspacePath, workspace);
    assert.throws(() => store.finish(id), /draft changed/i);
    writeJson(workspacePath, {...workspace, observations: pending.observations});
    const resumed = createWatchlistStore(root, {now: () => new Date('2026-11-29T19:00:00.000Z')});
    const saved = resumed.finish(id);
    assert.equal(saved.finishedAt, later);
    assert.equal(saved.approvedAt, startedAt);
    assert.equal(saved.refreshHash, pending.refreshHash);
    assert.equal(saved.reportHash, pending.reportHash);
    assert.deepEqual(existing.map(name => readFileSync(historyPath(id, name), 'utf8')), before);
    assert.deepEqual(store.finish(id), saved);
    assert.deepEqual(store.show(id), saved);
    assert.equal(existsSync(activePath), false);
  });
}

test('a pending refresh cancelled before its receipt leaves partial history out of the next baseline', t => {
  const {store, historyPath, setClock} = project(t);
  const {id} = research(store, {fields: {price: {amount: 188}}});
  approve(store, id);
  const obstacle = historyPath(id, 'complete.json');
  mkdirSync(obstacle, {recursive: true});
  assert.throws(() => store.finish(id), /regular file/i);
  rmdirSync(obstacle);
  assert.equal(existsSync(historyPath(id, 'refresh.json')), true);
  assert.equal(existsSync(historyPath(id, 'report.md')), true);
  assert.throws(() => store.show(id), /no completed history/i);
  assert.equal(store.stop(id, 'Do another synthetic check').phase, 'cancelled');
  assert.throws(() => store.finish(id), /cancelled/i);
  setClock(later);
  const next = research(store);
  assert.deepEqual(next.workspace.snapshot.historyRefs, []);
  assert.equal(next.workspace.snapshot.items[0].baseline.price.fact.amount, 100);
});

for (const [name, replace] of [
  ['refresh.json', path => writeJson(path, {...readJson(path), changed: true})],
  ['report.md', path => writeFileSync(path, 'Edited synthetic report')],
  ['complete.json', path => writeJson(path, {...readJson(path), refreshHash: 'a'.repeat(64)})],
]) {
  test(`finish never overwrites a differing immutable ${name}`, t => {
    const {store, historyPath, activePath} = project(t);
    const {id, manifestPath} = research(store);
    approve(store, id);
    const receipt = historyPath(id, 'complete.json');
    mkdirSync(receipt, {recursive: true});
    assert.throws(() => store.finish(id), /regular file/i);
    rmdirSync(receipt);
    const changed = historyPath(id, name);
    if (name === 'complete.json') writeJson(receipt, {id, refreshHash: '', reportHash: ''});
    replace(changed);
    const bytes = readFileSync(changed, 'utf8');
    const expected = name === 'complete.json' ? /invalid completion receipt/i : /immutable evidence differs/i;
    assert.throws(() => store.finish(id), expected);
    assert.equal(readFileSync(changed, 'utf8'), bytes);
    assert.equal(readJson(manifestPath).phase, 'awaiting-review');
    assert.deepEqual(readJson(activePath), {id});
  });
}

test('once a receipt is published, finish recovers the interrupted completion and releases only its own lock', t => {
  const {store, root, activePath} = project(t);
  const {id, manifestPath, workspace, workspacePath} = research(store);
  approve(store, id);
  const saved = store.finish(id);
  const completed = readJson(manifestPath);
  writeJson(manifestPath, {...completed, phase: 'awaiting-review', finishedAt: null});
  writeJson(activePath, {id});

  assert.throws(() => store.stop(id, 'Receipt already published'), /receipt already published/i);
  const outputPath = join(root, workspace.snapshot.items[0].original.outputPath);
  const originalOutput = readFileSync(outputPath, 'utf8');
  workspace.observations[0].fields.venue.value = 'Synthetic changed venue';
  writeJson(workspacePath, workspace);
  writeJson(outputPath, {...JSON.parse(originalOutput), syntheticEdit: true});
  assert.deepEqual(store.finish(id), saved);
  assert.equal(existsSync(activePath), false);
  assert.deepEqual(readJson(manifestPath), completed);
  writeFileSync(outputPath, originalOutput);

  writeJson(activePath, {id});
  unlinkSync(workspacePath);
  assert.deepEqual(store.finish(id), saved);
  assert.equal(existsSync(activePath), false);

  const next = store.start();
  assert.deepEqual(store.finish(id), saved);
  assert.deepEqual(readJson(activePath), {id: next.id});
});

test('post-receipt recovery requires valid history matching the frozen manifest payload', t => {
  const {store, activePath} = project(t);
  const {id, manifestPath, workspacePath} = research(store);
  approve(store, id);
  const saved = store.finish(id);
  const completed = readJson(manifestPath);
  const receipt = readJson(saved.receiptPath);
  const refresh = readJson(saved.refreshPath);
  writeJson(manifestPath, {...completed, phase: 'awaiting-review', finishedAt: null});
  writeJson(activePath, {id});
  writeFileSync(workspacePath, '{');

  writeFileSync(saved.reportPath, saved.report + '\n');
  assert.throws(() => store.finish(id), /saved report hash changed/i);
  writeFileSync(saved.reportPath, saved.report);

  const changed = {...refresh, approvedAt: later};
  writeJson(saved.refreshPath, changed);
  writeJson(saved.receiptPath, {...receipt, refreshHash: hash(changed)});
  assert.equal(store.show(id).refreshHash, hash(changed));
  assert.throws(() => store.finish(id), /completed history differs from the saved manifest/i);
  assert.deepEqual(readJson(activePath), {id});
  assert.equal(readJson(manifestPath).phase, 'awaiting-review');

  writeJson(saved.refreshPath, refresh);
  writeJson(saved.receiptPath, receipt);
  assert.throws(() => store.stop(id, 'Receipt already published'), /receipt already published/i);
  assert.deepEqual(store.finish(id), saved);
  assert.equal(existsSync(activePath), false);
});

test('show reads receipted history independently of workspace and command lock state', t => {
  const {store, lockPath} = project(t);
  const {id, workspacePath} = research(store);
  approve(store, id);
  const saved = store.finish(id);
  unlinkSync(workspacePath);
  writeFileSync(lockPath, 'synthetic held command lock');
  assert.deepEqual(store.show(id), saved);
  assert.equal(readFileSync(lockPath, 'utf8'), 'synthetic held command lock');
});
