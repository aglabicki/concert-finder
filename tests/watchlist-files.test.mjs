import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {canonical, createFiles, hash} from '../lib/watchlist/files.mjs';
import {syntheticProject, verifiedObservation} from './watchlist-fixtures.mjs';

function tempRoot(t) {
  const root = mkdtempSync(join(tmpdir(), 'watch-files-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  return root;
}

test('confines writes and refuses replacing immutable evidence', t => {
  const root = tempRoot(t);
  const files = createFiles(root);

  assert.throws(() => files.atomicJson(['..', 'escape.json'], {}), /outside|path/i);
  files.immutableJson(['watchlist', 'history', 'one.json'], {x: 1});
  assert.throws(() => files.immutableJson(['watchlist', 'history', 'one.json'], {x: 2}), /immutable/i);
  assert.deepEqual(files.readJson('watchlist', 'history', 'one.json'), {x: 1});

  symlinkSync(tmpdir(), join(root, 'linked'));
  assert.throws(() => files.atomicJson(['linked', 'escape.json'], {}), /symlink/i);
});

test('rejects nested symlinks for reads, checks, writes and removals', t => {
  const root = tempRoot(t);
  const outside = tempRoot(t);
  const outsideFile = join(outside, 'input.json');
  writeFileSync(outsideFile, '{}');
  mkdirSync(join(root, 'watchlist'));
  symlinkSync(outside, join(root, 'watchlist', 'linked-directory'));
  symlinkSync(outsideFile, join(root, 'watchlist', 'linked-file'));
  const files = createFiles(root);

  for (const operation of [
    () => files.path('watchlist', 'linked-directory', 'input.json'),
    () => files.exists('watchlist', 'linked-file'),
    () => files.list('watchlist', 'linked-directory'),
    () => files.readJson('watchlist', 'linked-directory', 'input.json'),
    () => files.readText('watchlist', 'linked-file'),
    () => files.immutableJson(['watchlist', 'linked-directory', 'input.json'], {}),
    () => files.immutableText(['watchlist', 'linked-file'], '{}'),
    () => files.atomicJson(['watchlist', 'linked-file'], {}),
    () => files.remove('watchlist', 'linked-file'),
  ]) assert.throws(operation, /symlink/i);
  assert.equal(readFileSync(outsideFile, 'utf8'), '{}');
  assert.throws(() => files.path(outsideFile), /path/i);
  assert.throws(() => files.path('watchlist', 'linked-directory', '..', 'input.json'), /path|symlink/i);
});

test('distinguishes missing reads from directory listings and replaces workspace JSON', t => {
  const files = createFiles(tempRoot(t));
  const parts = ['watchlist', 'work', 'test.json'];
  assert.deepEqual(files.list('watchlist', 'work'), []);
  assert.equal(files.exists(...parts), false);
  assert.throws(() => files.readJson(...parts), {code: 'ENOENT'});

  files.atomicJson(parts, {version: 1});
  files.atomicJson(parts, {version: 2});
  assert.deepEqual(files.readJson(...parts), {version: 2});
  assert.deepEqual(files.list('watchlist', 'work'), ['test.json']);
  files.remove(...parts);
  assert.equal(files.exists(...parts), false);

  mkdirSync(files.path(...parts));
  assert.throws(() => files.atomicJson(parts, {version: 3}));
  assert.deepEqual(files.list('watchlist', 'work'), ['test.json']);
});

test('refuses an existing command lock and releases an acquired lock on errors', t => {
  const files = createFiles(tempRoot(t));
  const lockParts = ['watchlist', '.command-lock'];
  const lock = files.path(...lockParts);
  mkdirSync(files.path('watchlist'));
  writeFileSync(lock, 'occupied');

  assert.throws(() => files.locked(() => assert.fail('lock entered')), /lock/i);
  assert.equal(readFileSync(lock, 'utf8'), 'occupied');
  files.remove(...lockParts);

  const failure = new Error('Synthetic command failed');
  assert.throws(() => files.locked(() => {
    assert.equal(files.exists(...lockParts), true);
    assert.throws(() => files.locked(() => assert.fail('nested lock entered')), /lock/i);
    throw failure;
  }), error => error === failure);
  assert.equal(files.exists(...lockParts), false);
  assert.equal(files.locked(() => 'next command'), 'next command');
  assert.equal(files.exists(...lockParts), false);
});

test('leaves a replacement command lock in place', t => {
  const files = createFiles(tempRoot(t));
  const lockParts = ['watchlist', '.command-lock'];

  files.locked(() => {
    files.remove(...lockParts);
    writeFileSync(files.path(...lockParts), 'replacement');
  });
  assert.equal(files.readText(...lockParts), 'replacement');
});

test('allows only identical immutable text retries', t => {
  const files = createFiles(tempRoot(t));
  const parts = ['watchlist', 'history', 'report.md'];
  const report = 'Synthetic report\n';
  files.immutableText(parts, report);
  files.immutableText(parts, report);
  assert.throws(() => files.immutableText(parts, report.trim()), /immutable/i);
  assert.equal(files.readText(...parts), report);
});

test('canonical JSON preserves array order and ignores object key order', t => {
  const files = createFiles(tempRoot(t));
  const parts = ['watchlist', 'history', 'test.json'];
  const first = {z: 2, a: [{y: 3, x: 4}, 5]};
  const equivalent = {a: [{x: 4, y: 3}, 5], z: 2};

  assert.equal(JSON.stringify(canonical(first)), '{"a":[{"x":4,"y":3},5],"z":2}');
  assert.match(hash(first), /^[a-f0-9]{64}$/);
  assert.equal(hash(first), hash(equivalent));
  assert.notEqual(hash(first), hash({z: 2, a: [5, {y: 3, x: 4}]}));

  files.immutableJson(parts, first);
  const saved = files.readText(...parts);
  files.immutableJson(parts, equivalent);
  assert.equal(files.readText(...parts), saved);
});

test('synthetic fixtures complete a base run and merge isolated observation overrides', t => {
  const project = syntheticProject(t);
  const {runId, eventId, input, output} = project.addRun({status: 'pass'});
  assert.equal(input.runId, runId);
  assert.equal(output.eventId, eventId);
  assert.equal(output.inputHash, hash(input));
  assert.equal(output.decision.status, 'pass');
  assert.equal(output.assessment.recommendation, 'interested');
  assert.equal(createFiles(project.root).readJson('runs', `${runId}.json`).phase, 'complete');

  const checkedAt = '2026-11-29T17:00:00Z';
  const overrides = {
    fields: {price: {amount: 90, sourceIds: ['synthetic']}},
  };
  const observation = verifiedObservation(eventId, checkedAt, overrides);
  assert.equal(observation.fields.price.amount, 90);
  assert.equal(observation.fields.price.fees, 'excluded');
  assert.equal(observation.fields.showTime.value, '20:00');
  assert.equal(observation.sources[0].retrievedAt, checkedAt);
  assert.match(observation.sources[0].excerpt, /synthetic/i);
  observation.fields.price.sourceIds.push('added');
  assert.deepEqual(overrides, {fields: {price: {amount: 90, sourceIds: ['synthetic']}}});
  assert.equal(verifiedObservation(eventId, checkedAt).fields.price.amount, 100);
});
