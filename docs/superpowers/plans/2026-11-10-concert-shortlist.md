# Concert Shortlist Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Implement the frozen PS5 concert workflow locally and prepare it for real, human-reviewed runs.

**Architecture:** A dependency-free Node.js CLI validates structured records and stores evidence. An agent follows the existing discovery and assessment skills; the person provides decisions. Sequential stages and exclusive local locks protect immutable input/output records.

**Tech Stack:** Node.js 24 installed locally, JavaScript ES modules, node:test, JSON files, existing course BPMN tools.

**Spec:** ../specs/2026-11-10-concert-shortlist-design.md (baseline commit cb70bec2a9550bc7122f04c85e503d3b96949292).

## Global Constraints

- One editable profile per local copy; no accounts or shared database.
- Default origin: Ann Arbor, Michigan; transportation: driving.
- Maximum travel: 120 minutes each way, including for unfamiliar artists.
- Maximum total outing cost: USD 500 per person, not just the ticket price.
- Favorite artists: Florence + the Machine, Mt. Joy, and Lana Del Rey.
- New artists are welcome; the agent must explain the musical connection.
- The agent discovers concerts rather than requiring manually supplied listings.
- The person reviews date and weekday for schedule fit. Automatic availability filtering is outside this initial version.
- Unknown values are null with a reason, never zero or invented facts.
- No purchases, account login, messages, calendar integration, or background scheduling.
- CHANGES.md is managed using the course tool. Do not invent entries or human feedback.
- Test fixtures are synthetic and belong in tests, never examples.

## Files and contracts

Paths below are relative to assignments/ps5. Keep existing diagram IDs and layout.

- profile.json: editable default profile.
- lib/model.mjs: pure validation, date windows, event identity and calculations.
- lib/store.mjs: locked run lifecycle, immutable inputs/outputs and manifests.
- concert.mjs: CLI routing and readable review output; no web scraping or model calls.
- tests/model.test.mjs and tests/store.test.mjs: isolated tests using temporary directories.
- tests/fixtures.mjs: clearly synthetic inputs, not submission evidence.
- README.md: actual commands, agent handoffs, permissions and data locations.
- skills/*/SKILL.md: add exact command/schema references without changing decisions.
- workflow.bpmn and design spec: add implementation bindings and update implementation status together.
- staging/, runs/, examples/: actual run data only; .run-lock and temporary files ignored.

### Data contract

Profile:

```json
{"origin":"Ann Arbor, MI","timezone":"America/Detroit","travelMode":"driving","maxOneWayMinutes":120,"maxOutingCost":500,"currency":"USD","favorites":["Florence + the Machine","Mt. Joy","Lana Del Rey"],"discoverNewArtists":true,"dateRange":null}
```

Each source has `id`, HTTPS/HTTP `url`, ISO `retrievedAt`, and a short `excerpt`.
Every uncertain factual field uses:

```js
// Exactly one of a supported value or an unknown reason.
{ value: null, sourceIds: [], unknownReason: 'Fees not shown publicly' }
{ value: '2026-12-12', sourceIds: ['venue'], unknownReason: null }
```

Candidate fields: artist, venue, city, date, showTime, doorsTime, timezone,
ticketUrl, availability, agePolicy and styleEvidence use this fact shape.
Costs contain ticket, fees, transport, parking and lodging, each with `amount`
(nonnegative number or null), `currency`, `basis` (exact/estimate/lower-bound/unknown),
`sourceIds`, `assumption` and `unknownReason`. Zero requires a source or explicit
assumption (e.g. no overnight stay). An amount requires evidence or an assumption;
null requires an unknownReason. Required cost components cannot be omitted.
Travel has minutes (number or null), mode, sourceIds, assumption, unknownReason.
Sources are listed once per candidate. Invalid source references fail validation.
Essential event identity (artist, venue, date, timezone) must be known and sourced;
unknown optional fields remain representable. Store discovery conflicts as warnings.

Run staging has id, phase, profileSnapshot, dateRange, candidates, searchLog,
records, assessments and decisions. Program-owned records contain eventId and
calculated facts; program derives them from immutable inputs after ingestion.
Agent assessments map eventId to recommendation, musicFit, tradeoffs,
uncertainties and sourceIds. Human decisions map eventId to status and feedback.
Statuses are interested/maybe/pass. Missing human decisions block finalization.

Run phases: discovering -> awaiting-review -> complete, with failed/cancelled as
terminal alternatives. Assessment and human review share awaiting-review but use
separate fields and sequential ownership. A persistent active-run lock holds runId;
a short-lived exclusive command lock protects each program mutation. These are
coordination measures, not OS-level permission enforcement against arbitrary code.

### Task 1: Pure validation and calculations

**Files:** Create profile.json, lib/model.mjs, tests/fixtures.mjs, tests/model.test.mjs.

**Interfaces:** Export `validateProfile(profile)`, `dateWindow(profile, now)`,
`validateCandidate(candidate)`, `eventId(candidate)`, and
`calculate(candidate, profile, range)`. Validators throw descriptive errors;
calculate returns weekday, knownSubtotal, missingCosts, estimatedCosts,
violations and uncertainties. eventId is a 16-character SHA-256 prefix over
normalized artist, venue, date and show time (or explicit unknown marker).

- [ ] Write these failing tests using a complete synthetic fixture factory:

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { dateWindow, calculate, validateCandidate, eventId } from '../lib/model.mjs';
import { profile, candidate } from './fixtures.mjs';
test('three calendar months clamp month end', () => {
  assert.deepEqual(dateWindow(profile(), new Date('2026-11-30T17:00:00Z')),
    {start:'2026-11-30',end:'2027-02-28'});
});
test('unknown fees never become a complete total', () => {
  const c=candidate(); c.costs.fees={amount:null,currency:'USD',basis:'unknown',sourceIds:[],assumption:null,unknownReason:'Not listed'};
  const result=calculate(c,profile(),{start:'2026-11-10',end:'2027-02-10'});
  assert.ok(result.missingCosts.includes('fees'));
  assert.ok(Number.isFinite(result.knownSubtotal));
});
test('invalid date and unsupported source fail', () => {
  const c=candidate(); c.date.value='2026-02-30';
  assert.throws(()=>validateCandidate(c), /date/i);
  c.date.value='2026-12-12'; c.date.sourceIds=['missing'];
  assert.throws(()=>validateCandidate(c), /source/i);
});
test('identity normalizes case and whitespace', () => {
  const a=candidate(), b=candidate(); b.artist.value='  '+a.artist.value.toUpperCase()+'  ';
  assert.equal(eventId(a),eventId(b));
});
```

- [ ] Run `node --test tests/model.test.mjs` from ps5; confirm missing module failure.
- [ ] Implement strict ISO civil-date validation, timezone validation with Intl,
  inclusive range overrides, and month-end clamping:

```js
const end=new Date(Date.UTC(year, monthIndex+3, 1));
const lastDay=new Date(Date.UTC(end.getUTCFullYear(),end.getUTCMonth()+1,0)).getUTCDate();
end.setUTCDate(Math.min(day,lastDay));
```

Use Intl.DateTimeFormat formatToParts to get the run date in the profile timezone.
Use integer cents for summation (`Math.round(amount*100)`), excluding foreign-currency
components and recording them as unknown conversion needs. Mark lower bounds and
estimates explicitly; an estimated subtotal above budget is a warning, while a
verified exact/lower-bound known subtotal above budget is a violation. Compare
one-way travel only when the mode matches. Never interpret null as numeric zero.
Return date, sold-out and supported travel/budget violations as explicit messages.
Validate every known value's type, source links and required evidence.

- [ ] Add tests for exact boundary dates, negative/nonfinite costs, foreign currency,
  transport-mode mismatch, unknown travel, over-budget exact costs, lower bounds,
  invalid timezone and two performances of one artist on different dates.
- [ ] Run tests until green; commit profile, model and tests.

### Task 2: Storage and CLI lifecycle

**Files:** Create lib/store.mjs, concert.mjs, tests/store.test.mjs, .gitignore.

**Interfaces:** `createStore(root)` returns `start(now)`, `ingest(runId)`,
`review(runId)`, `decide(runId,eventId,status,feedback)`, `finish(runId)`,
`stop(runId,status,reason)` and `status()`; all synchronous. CLI accepts the same
verbs, resolves project root from import.meta.url and never from untrusted input.
start accepts optional `--date YYYY-MM-DD` for reproducible tests; normal execution
uses current local date. Restrict all run/event IDs to lowercase letters/digits/hyphens.

- [ ] Write tests using mkdtempSync and cleanup in test.after:

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createStore} from '../lib/store.mjs';
import {profile} from './fixtures.mjs';
test('only one run is active and traversal is rejected',t=>{
 const root=mkdtempSync(join(tmpdir(),'ps5-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 writeFileSync(join(root,'profile.json'),JSON.stringify(profile()));
 const store=createStore(root); const run=store.start(new Date('2026-11-10T17:00:00Z'));
 assert.throws(()=>store.start(new Date()),/active/i);
 assert.throws(()=>store.ingest('../outside'),/id/i);
 store.stop(run.id,'cancelled','Test cleanup');
 assert.equal(store.status().activeRun,null);
});
```

- [ ] Run `node --test tests/store.test.mjs` and confirm missing module failure.
- [ ] Implement locks, JSON persistence and run transitions. For each mutating
  operation acquire command lock with openSync(path,'wx') and release in finally.
  Refuse a second active run; do not silently clear a possibly active lock.
  Use randomUUID-derived IDs. For immutable evidence write with flag `wx`;
  for staging/manifest use a same-directory unique temporary file followed by rename.
  Refuse symlinked data directories/files and paths outside the project.

```js
function atomicJson(path,value) {
 const tmp=path+'.'+randomUUID()+'.tmp';
 try { writeFileSync(tmp,JSON.stringify(value,null,2)+'\n',{flag:'wx'}); renameSync(tmp,path); }
 finally { if(existsSync(tmp)) unlinkSync(tmp); }
}
```

Validate the whole batch before saving any input. Deduplicate by eventId; retain
warnings/counts in manifest. Snapshot profile at start and copy into inputs.
An interrupted partial save may resume only if existing immutable content exactly
matches the intended payload; otherwise refuse. Do not silently overwrite it.
Zero candidates save a complete zero-result manifest and release active run.
Before finish, reload immutable inputs, validate every assessment and require an
explicit human decision for every event. Preserve input hashes in output; reject
staging changes to previously ingested candidates/profile. Keep derived facts
program-owned. finish writes each output exclusively, marks complete only after
all writes succeed, then releases active lock. stop records reason/partial counts
and releases the active lock without manufacturing completed outputs.

- [ ] Implement CLI argument routing with usage/errors and nonzero exit status:

```text
node concert.mjs start
node concert.mjs status
node concert.mjs ingest RUN_ID
node concert.mjs review RUN_ID
node concert.mjs decide RUN_ID EVENT_ID interested "Human feedback"
node concert.mjs finish RUN_ID
node concert.mjs stop RUN_ID cancelled "Reason"
```

review prints date/weekday, artist, venue, travel mode/time, subtotal with
unknown/estimated components, agent recommendation/reasons, ticket sources and
human decision if present. No new report file is introduced.

- [ ] Add tests covering duplicate ingestion, profile changes after start, empty
  results, incomplete human review, differing agent/human decisions, malformed
  assessments, overwrite refusal, failed-write resumption, symlink refusal and
  literal feedback with shell punctuation. CLI arguments are never shell-evaluated.
- [ ] Run `node --test tests/*.test.mjs`; commit store, CLI and tests.

### Task 3: Integrate documentation, skills and diagram

**Files:** Modify README.md, both skills, workflow.bpmn and design spec; create DATA_FORMAT.md.

**Interfaces:** Document the precise schema from Task 1 and CLI from Task 2.
Bind program tasks to ps5/concert.mjs and agent tasks to their ps5/skills paths.

- [ ] Write DATA_FORMAT.md with a complete synthetic candidate and assessment,
  clearly labeled synthetic and stored only in documentation. Explain costs and
  sources, ownership of staging fields, null reasons and phases.
- [ ] Preserve README headings. Document Node requirement, defaults, all CLI commands,
  data locations, agent handoff prompts, human decision entry and interrupted-run
  recovery. Explain that the agent needs browser/search access in its host session;
  the Node program itself neither searches nor calls an LLM.
- [ ] Add exact command and DATA_FORMAT references to the two skills; replace draft
  status statements after tests pass. Preserve initial judgment rules. Do not
  classify command binding or implementation status as a qualifying change.
- [ ] Read workflow.bpmn fresh. Keep every ID and all existing positions. Add
  documentation paths and second-line short filenames to the four leaf agent/program
  tasks. Mark stores as implemented, preserving associations. Update the spec's
  implementation status and concrete paths in the same commit.
- [ ] Run course layout.mjs, check-di.mjs and bpmnlint with the course config; fix
  failures. Run `git diff --check` and all Node tests. Inspect diagram/spec agreement.
- [ ] Commit the integrated implementation. Show the updated diagram to the user.
  Do not touch CHANGES.md for self-directed implementation work.

### Task 4: First real batch and human review

**Files:** Actual staging, run manifest and examples created by the program only.

- [ ] Start a real run using the current client date and existing profile; do not
  expand the three-month window silently. Read the find-concerts skill and search
  actual public sources. Capture only short supporting excerpts and URLs.
- [ ] Aim for ten unique concerts; use the first three verified listings as an
  early review batch if enough evidence exists, then collect additional batches.
  Report insufficient results honestly. No test fixture counts as real input.
- [ ] Ingest via CLI; read the assessment skill and produce source-backed assessments.
  Display the review output and ask the student to decide and identify any mistakes.
  Stop dependent work until the student replies; never invent feedback or decisions.
- [ ] Save supplied decisions exactly, finish the batch and commit its evidence.
  Follow record-change only if the student identifies/guides a qualifying workflow
  or skill change. Continue until at least ten distinct real input/output pairs
  exist when the user is ready to review them.

## Verification and handoff

Plan-to-spec review: Task 1 covers profile, facts, cost/travel/date calculations;
Task 2 covers persistence, collisions, failure recovery and human review;
Task 3 covers runnable documentation and diagram bindings; Task 4 covers real
sources and student judgment. No implementation claims or change-record entries
are created by this plan. The initial hash remains unchanged.
