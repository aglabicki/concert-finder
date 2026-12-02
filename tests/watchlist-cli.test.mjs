import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {
  cpSync, lstatSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, utimesSync, writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {candidate} from './fixtures.mjs';
import {syntheticProject, verifiedObservation} from './watchlist-fixtures.mjs';

function cliProject(t) {
  const project = syntheticProject(t);
  const cwd = mkdtempSync(join(tmpdir(), 'watchlist-cwd-'));
  t.after(() => rmSync(cwd, {recursive: true, force: true}));
  for (const part of ['watchlist.mjs', 'lib']) {
    cpSync(new URL(`../${part}`, import.meta.url), join(project.root, part), {recursive: true});
  }

  function run(...args) {
    const result = spawnSync(process.execPath, [join(project.root, 'watchlist.mjs'), ...args], {
      cwd, encoding: 'utf8',
    });
    assert.ifError(result.error);
    return result;
  }

  return {...project, cwd, run};
}

function output(result) {
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  return result.stdout;
}

function expectError(result, message) {
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, message);
}

function projectWithShow(t) {
  const project = cliProject(t);
  const now = new Date();
  const concert = candidate();
  concert.date.value = new Date(now.getTime() + 7 * 86_400_000).toISOString().slice(0, 10);
  concert.sources[0].retrievedAt = now.toISOString();
  const {eventId} = project.addRun({at: now.toISOString(), concert});
  return {...project, eventId};
}

function snapshotEvidence(path) {
  const entry = lstatSync(path, {bigint: true});
  // Allowed reads can change atime.
  const {dev, ino, mtimeNs, ctimeNs} = entry;
  const metadata = {dev, ino, mtimeNs, ctimeNs};
  if (entry.isFile()) return {type: 'file', metadata, bytes: readFileSync(path)};
  assert.ok(entry.isDirectory(), `Unexpected evidence entry: ${path}`);
  const children = Object.fromEntries(readdirSync(path).sort().map(name => [name, snapshotEvidence(join(path, name))]));
  return {type: 'directory', metadata, children};
}

test('start uses evidence beside the CLI when run from another directory', t => {
  const {root, cwd, run} = projectWithShow(t);
  const started = JSON.parse(output(run('start')));
  assert.equal(started.phase, 'researching');
  assert.equal(started.selectedCount, 1);
  assert.equal(started.workspacePath, join(realpathSync(root), 'watchlist', 'work', started.id, 'workspace.json'));
  assert.deepEqual(JSON.parse(output(run('status'))), started);
  assert.deepEqual(readdirSync(cwd), []);
});

test('the CLI saves exactly the approved report without changing the original evidence', t => {
  const {root, cwd, run, eventId} = projectWithShow(t);
  const evidenceDirectories = ['examples', 'runs'].map(directory => join(root, directory));
  const beforeRefresh = evidenceDirectories.map(snapshotEvidence);
  const {id, workspacePath} = JSON.parse(output(run('start')));
  const workspace = JSON.parse(readFileSync(workspacePath, 'utf8'));
  const checkedAt = new Date().toISOString();
  workspace.observations = [verifiedObservation(eventId, checkedAt, {
    fields: {date: {value: workspace.snapshot.items[0].baseline.date.fact.value}},
    sources: [{
      id: 'synthetic', url: 'https://example.com/current-listing', retrievedAt: checkedAt,
      excerpt: 'Current synthetic listing with general admission for USD 100 plus fees.',
    }],
  })];
  writeFileSync(workspacePath, JSON.stringify(workspace));

  const review = output(run('review', id));
  assert.match(review, /^# Concert watchlist refresh\n/);
  assert.ok(review.includes(`Latest attempt — ${checkedAt}`));
  assert.ok(review.includes(`(https://example.com/current-listing) (retrieved ${checkedAt})`));
  assert.ok(review.includes('Current synthetic listing'));
  const draftHash = review.match(/\*\*Draft hash\*\* `([a-f0-9]{64})`\n$/)?.[1];
  assert.ok(draftHash, 'review displays the exact approval hash');

  expectError(run('finish', id), /Explicit approval/);
  const mismatchedHash = `${draftHash[0] === 'a' ? 'b' : 'a'}${draftHash.slice(1)}`;
  expectError(run('approve', id, mismatchedHash), /exact current draft hash/);
  const approved = JSON.parse(output(run('approve', id, draftHash)));
  assert.equal(approved.approvedHash, draftHash);

  const finished = JSON.parse(output(run('finish', id)));
  assert.equal(finished.phase, 'complete');
  assert.equal(finished.draftHash, draftHash);
  assert.equal(finished.reportPath, join(realpathSync(root), 'watchlist', 'history', id, 'report.md'));
  assert.equal(review, `${finished.report}\n**Draft hash** \`${draftHash}\`\n`);
  assert.equal(output(run('show', id)), finished.report);
  assert.equal(readFileSync(finished.reportPath, 'utf8'), finished.report);
  assert.deepEqual(JSON.parse(output(run('status'))), {id: null, phase: null});
  assert.deepEqual(readdirSync(cwd), []);
  assert.deepEqual(evidenceDirectories.map(snapshotEvidence), beforeRefresh);
});

test('evidence snapshots detect same-byte rewrites and transient directory entries', t => {
  const {root, addRun} = syntheticProject(t);
  const {runId, eventId} = addRun();
  const examples = join(root, 'examples');
  const eventDirectory = join(examples, `${runId}-${eventId}`);
  const inputPath = join(eventDirectory, 'input.json');
  const earlier = new Date('2020-01-01T00:00:00Z');
  // Backdate each target so the write is detectable even on a coarse filesystem clock.
  utimesSync(inputPath, earlier, earlier);
  const beforeRewrite = snapshotEvidence(examples);
  const originalBytes = readFileSync(inputPath);
  writeFileSync(inputPath, originalBytes);
  assert.deepEqual(readFileSync(inputPath), originalBytes);
  assert.notDeepEqual(snapshotEvidence(examples), beforeRewrite, 'detects an identical-byte rewrite');

  utimesSync(eventDirectory, earlier, earlier);
  const beforeCreateDelete = snapshotEvidence(examples);
  const originalNames = readdirSync(eventDirectory).sort();
  const temporaryPath = join(eventDirectory, 'temporary.json');
  writeFileSync(temporaryPath, '{}', {flag: 'wx'});
  rmSync(temporaryPath);
  assert.deepEqual(readdirSync(eventDirectory).sort(), originalNames);
  assert.notDeepEqual(snapshotEvidence(examples), beforeCreateDelete, 'detects a transient directory entry');
});

test('the CLI rejects unknown commands, IDs, and unsupported argument counts', t => {
  const {run} = cliProject(t);
  expectError(run(), /Usage:/);
  expectError(run('unknown'), /Usage:/);
  expectError(run('constructor'), /Usage:/);
  expectError(run('start', 'extra'), /Usage:/);
  expectError(run('status', 'extra'), /Usage:/);
  expectError(run('review'), /Usage:/);
  expectError(run('approve', 'unknown'), /Usage:/);
  expectError(run('finish', 'unknown', 'extra'), /Usage:/);
  expectError(run('show', 'unknown', 'extra'), /Usage:/);
  expectError(run('stop', 'unknown', 'A reason', 'extra'), /Usage:/);
  expectError(run('review', '../escape'), /Invalid refresh ID/);
  expectError(run('review', 'unknown'), /Unknown refresh ID/);
  expectError(run('show', 'unknown'), /No completed history/);
});

test('stop preserves the reason and releases active ownership', t => {
  const {cwd, run} = projectWithShow(t);
  const {id} = JSON.parse(output(run('start')));
  const stopped = JSON.parse(output(run('stop', id, 'Synthetic request to cancel')));
  assert.equal(stopped.phase, 'cancelled');
  assert.equal(stopped.reason, 'Synthetic request to cancel');
  assert.deepEqual(JSON.parse(output(run('status'))), {id: null, phase: null});
  expectError(run('show', id), /No completed history/);
  assert.deepEqual(readdirSync(cwd), []);
});
