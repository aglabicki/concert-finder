import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import {outingProject, estimate, verifiedObservation} from './outing-fixtures.mjs';
import {createWatchlistStore} from '../lib/watchlist/store.mjs';
import {validateObservations} from '../lib/watchlist/model.mjs';

const projectRoot = fileURLToPath(new URL('../', import.meta.url));
const clock = '2026-12-02T15:00:00.000Z';
const read = path => JSON.parse(readFileSync(path, 'utf8'));
const write = (path, value) => writeFileSync(path, JSON.stringify(value));

// Raw bytes, directory entries, object types and metadata, deliberately excluding atime.
function tree(path) {
  const stat = lstatSync(path, {bigint: true});
  const type = stat.isDirectory() ? 'directory' : stat.isFile() ? 'file' : 'other';
  return {type, dev: stat.dev, ino: stat.ino, mtimeNs: stat.mtimeNs, ctimeNs: stat.ctimeNs,
    data: type === 'directory' ? readdirSync(path).sort().map(name => [name, tree(join(path, name))]) : readFileSync(path)};
}

function setup(t) {
  const p = outingProject(t);
  p.root = realpathSync(p.root);
  cpSync(join(projectRoot, 'lib'), join(p.root, 'lib'), {recursive: true});
  // Before implementation, let the subprocess itself expose the missing CLI (RED).
  if (existsSync(join(projectRoot, 'outing.mjs'))) cpSync(join(projectRoot, 'outing.mjs'), join(p.root, 'outing.mjs'));
  const preload = join(p.root, 'test-clock.mjs');
  writeFileSync(preload, `const RealDate = Date; globalThis.Date = class extends RealDate {
    constructor(...args) { super(...(args.length ? args : ['${clock}'])); }
    static now() { return new RealDate('${clock}').getTime(); }
  };`);
  const cwd = join(p.root, 'different-cwd');
  mkdirSync(cwd);
  const watchlist = createWatchlistStore(p.root, {now: () => new Date(clock)});
  const refresh = watchlist.start();
  const workspace = read(refresh.workspacePath);
  workspace.observations = [verifiedObservation(p.key, clock)];
  write(refresh.workspacePath, workspace);
  watchlist.approve(refresh.id, watchlist.review(refresh.id).draftHash);
  watchlist.finish(refresh.id);
  const cli = (...args) => spawnSync(process.execPath, ['--import', preload, join(p.root, 'outing.mjs'), ...args], {cwd, encoding: 'utf8'});
  const ok = (...args) => {
    const result = cli(...args);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, '');
    return result.stdout;
  };
  return {...p, cli, ok, evidence: () => ['examples', 'runs', 'watchlist'].map(name => [name, tree(join(p.root, name))])};
}

function preview(p, id) {
  const output = p.ok('preview', id);
  const match = output.match(/\*\*Preview hash\*\* `([a-f0-9]{64})`/);
  assert.ok(match, output);
  return {output, hash: match[1]};
}

test('CLI runs the complete approved flow from another cwd without changing saved evidence', t => {
  const p = setup(t);
  const before = p.evidence();
  const inspected = JSON.parse(p.ok('inspect', p.key));
  assert.equal(existsSync(join(p.root, 'outings')), false);
  assert.match(inspected.sources[0].id, /^saved-[a-f0-9]{64}$/);
  const draft = JSON.parse(p.ok('init', p.key));
  assert.equal(draft.requestPath, join(p.root, 'outings', 'requests', `${draft.id}.json`));
  const request = read(draft.requestPath);
  request.costs.food = estimate(17, 'Synthetic listener supplied a food allowance');
  request.costs.transport = estimate(25, 'Synthetic listener supplied round-trip transport');
  request.costs.lodging = estimate(0, 'Synthetic listener will return the same night');
  request.travel = {minutes: 45, sourceIds: [], assumption: 'Synthetic listener supplied one-way travel', unknownReason: null};
  request.sources = [{id: 'parking', url: 'https://example.com/synthetic-parking', retrievedAt: clock, excerpt: 'Synthetic parking is USD 12.'}];
  request.costs.parking = {amount: 12, currency: 'USD', basis: 'sourced', sourceIds: ['plan-parking'], assumption: null, unknownReason: null};
  write(draft.requestPath, request);
  const requestsBefore = tree(join(p.root, 'outings', 'requests'));
  const reviewed = preview(p, draft.id);
  assert.match(reviewed.output, /food.*17\.00/);
  assert.match(reviewed.output, /plan-parking/);
  assert.match(reviewed.output, /Suggested departure.*18:45/);
  assert.match(reviewed.output, /No fresh event check supplied/);
  assert.match(reviewed.output, /Incomplete planning subtotal/);
  assert.deepEqual(tree(join(p.root, 'outings', 'requests')), requestsBefore);
  const wrong = p.cli('export', draft.id, '0'.repeat(64));
  assert.notEqual(wrong.status, 0);
  assert.equal(wrong.stdout, '');
  assert.match(wrong.stderr, /exact current preview hash/);
  const exported = JSON.parse(p.ok('export', draft.id, reviewed.hash));
  const bundle = join(p.root, 'outings', 'plans', reviewed.hash);
  assert.deepEqual(readdirSync(bundle).sort(), ['complete.json', 'event.ics', 'plan.json', 'report.md']);
  for (const [key, file] of [['planPath', 'plan.json'], ['reportPath', 'report.md'], ['calendarPath', 'event.ics'], ['receiptPath', 'complete.json']]) {
    assert.equal(exported[key], join(bundle, file));
  }
  assert.match(readFileSync(exported.calendarPath, 'utf8'), /STATUS:TENTATIVE/);
  assert.equal(p.ok('show', reviewed.hash), exported.report);
  assert.equal(reviewed.output, `${exported.report}\n**Preview hash** \`${reviewed.hash}\`\n`);
  const saved = tree(bundle);
  assert.deepEqual(JSON.parse(p.ok('export', draft.id, reviewed.hash)), exported);
  assert.deepEqual(tree(bundle), saved);
  request.costs.food = estimate(29, 'Synthetic listener revised food allowance');
  write(draft.requestPath, request);
  assert.notEqual(preview(p, draft.id).hash, reviewed.hash);
  assert.equal(p.ok('show', reviewed.hash), exported.report);
  assert.deepEqual(p.evidence(), before);
});

test('changed drafts require a new exact approval before any export', t => {
  const p = setup(t);
  const {id, requestPath} = JSON.parse(p.ok('init', p.key));
  const reviewed = preview(p, id);
  const request = read(requestPath);
  request.costs.food = estimate(17, 'Synthetic listener supplied food');
  write(requestPath, request);
  const result = p.cli('export', id, reviewed.hash);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /exact current preview hash/);
  assert.equal(existsSync(join(p.root, 'outings', 'plans')), false);
});

test('cancelled and unpaired shows export warning reports without calendars; unknown travel withholds only departure', t => {
  const p = setup(t);
  const before = p.evidence();
  const draft = JSON.parse(p.ok('init', p.key));
  const initial = preview(p, draft.id);
  assert.match(initial.output, /Suggested departure.*withheld/);
  assert.match(initial.output, /Tentative calendar.*available/);
  for (const status of ['cancelled', 'postponed']) {
    const request = read(draft.requestPath);
    request.observation = verifiedObservation(p.key, clock, {fields: {availability: {value: status}}});
    write(draft.requestPath, request);
    const reviewed = preview(p, draft.id);
    assert.match(reviewed.output, new RegExp(`Status.*${status}`));
    const saved = JSON.parse(p.ok('export', draft.id, reviewed.hash));
    assert.equal(saved.calendarPath, null);
    assert.equal(saved.calendar, null);
    assert.deepEqual(readdirSync(join(p.root, 'outings', 'plans', reviewed.hash)).sort(), ['complete.json', 'plan.json', 'report.md']);
    assert.match(p.ok('show', reviewed.hash), /Tentative calendar.*withheld/);
  }
  const unpaired = JSON.parse(p.ok('init', p.key));
  const request = read(unpaired.requestPath);
  request.observation = verifiedObservation(p.key, clock, {fields: {
    showTime: {value: null, sourceIds: [], unknownReason: 'No clock verified in this synthetic check'},
  }});
  write(unpaired.requestPath, request);
  const reviewed = preview(p, unpaired.id);
  assert.match(reviewed.output, /Tentative calendar.*withheld/);
  assert.equal(JSON.parse(p.ok('export', unpaired.id, reviewed.hash)).calendarPath, null);
  assert.deepEqual(p.evidence(), before);
});

test('CLI rejects wrong arities, commands, IDs and hashes on stderr without evidence changes', t => {
  const p = setup(t);
  const before = p.evidence();
  const calls = [[], ['unknown'], ['inspect'], ['inspect', p.key, 'extra'], ['init'], ['init', p.key, 'extra'],
    ['preview'], ['preview', 'id', 'extra'], ['show'], ['show', 'hash', 'extra'], ['export'], ['export', 'id'], ['export', 'id', 'hash', 'extra'],
    ['inspect', '../escape'], ['init', '../escape'], ['preview', '../escape'], ['show', 'ABC'], ['export', '../escape', '0'.repeat(64)], ['export', 'valid-id', 'ABC']];
  for (const args of calls) {
    const result = p.cli(...args);
    assert.notEqual(result.status, 0, JSON.stringify(args));
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /Error:/);
  }
  assert.deepEqual(p.evidence(), before);
});

test('documented JSON examples validate against the real request and observation contracts', t => {
  const p = outingProject(t);
  const document = readFileSync(join(projectRoot, 'OUTING_FORMAT.md'), 'utf8');
  const examples = [...document.matchAll(/```json\n([\s\S]*?)\n```/g)].map(match => JSON.parse(match[1]));
  assert.equal(examples.length, 2);
  const [request, observation] = examples;
  request.watchKey = p.key;
  p.store.init(p.key); // Establish only the program-owned request directory.
  write(join(p.root, 'outings', 'requests', `${request.id}.json`), request);
  const reviewed = p.store.preview(request.id);
  assert.deepEqual(reviewed.costs.unknownCategories, ['parking']);
  assert.deepEqual(reviewed.costs.minimumCategories, ['ticket']);
  assert.deepEqual(reviewed.costs.includedCategories, ['fees']);
  assert.equal(reviewed.costs.planningSubtotal, 122);
  assert.equal(reviewed.timing.calendarEligible, true);
  observation.watchKey = p.key;
  validateObservations({startedAt: request.createdAt, items: [p.store.inspect(p.key).item]}, [observation], new Date(clock));
  request.observation = observation;
  write(join(p.root, 'outings', 'requests', `${request.id}.json`), request);
  assert.match(p.store.preview(request.id).report, /research-venue/);
});

test('new user documentation has valid local links and outing evidence is not ignored', () => {
  for (const filename of ['README.md', 'OUTING_FORMAT.md', 'skills/plan-outing/SKILL.md', 'docs/superpowers/specs/2026-12-02-outing-planner-design.md']) {
    const path = join(projectRoot, filename);
    const markdown = readFileSync(path, 'utf8');
    for (const [, target] of markdown.matchAll(/\[[^\]]*\]\(([^)]+)\)/g)) {
      if (/^[a-z]+:|^#/i.test(target)) continue;
      assert.ok(existsSync(resolve(dirname(path), decodeURIComponent(target.split('#')[0]))), `${filename}: ${target}`);
    }
  }
  const paths = ['outings/.command-lock', 'outings/plans/synthetic/write.tmp', 'outings/requests/synthetic.json',
    ...['plan.json', 'report.md', 'event.ics', 'complete.json'].map(name => `outings/plans/synthetic/${name}`)];
  const ignored = spawnSync('git', ['check-ignore', '--no-index', '--stdin'], {cwd: projectRoot, input: paths.join('\n'), encoding: 'utf8'});
  assert.equal(ignored.status, 0, ignored.stderr);
  assert.deepEqual(ignored.stdout.trim().split('\n'), paths.slice(0, 2));
});
