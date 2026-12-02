# Concert shortlist

## What it does

Build a source-backed concert shortlist for one person on demand. An agent finds
public listings, a local program validates and saves them, and the agent explains
musical fit and practical trade-offs. You choose interested, maybe or pass for each
concert. Check its date and weekday against your own schedule.

Defaults in `profile.json`: Ann Arbor, Michigan; driving; at most 120 minutes each
way; USD 500 total outing cost per person; Florence + the Machine, Mt. Joy and
Lana Del Rey as favorites; unfamiliar artists welcome. The inclusive search window
runs from today in America/Detroit through three calendar months later, clamped
to the last day of the end month. Set `dateRange` to `{"start":"YYYY-MM-DD",
"end":"YYYY-MM-DD"}` to override it, or `null` for the default.

Discovery requires browser/search access in the agent's host session. The Node
program neither searches the web nor calls an LLM. No purchases, account login,
messages, calendar integration or background scheduling are included.

## How to run

Use Node.js 22 or later. No npm packages are required. Run these commands from
the repository root.

```sh
node --test tests/*.test.mjs
node concert.mjs start
```

Review/edit `profile.json` before starting. `start` returns a unique run ID and a
profile/date-window snapshot. Copy the returned run ID wherever `RUN_ID` appears
below. Commands resolve data relative to `concert.mjs`, even when you invoke it
from another directory.

Ask your agent to “Follow `skills/find-concerts/SKILL.md` for run RUN_ID. Read its
captured preferences, discover real events, and write only candidates and searchLog
in its staging file using `DATA_FORMAT.md`. Then ingest the batch.” This aims
for ten distinct events but records fewer or zero honestly.

```sh
node concert.mjs ingest RUN_ID
```

Ingest validates the whole batch, retains the first candidate for each event ID,
logs duplicate/conflict warnings, saves immutable inputs and calculates facts.
Zero results complete immediately. Otherwise ask your agent to “Follow
`skills/assess-concerts/SKILL.md` for run RUN_ID. Read the saved inputs, write
only assessments in staging using `DATA_FORMAT.md`, and present the review.
Wait for my explicit decisions.”

```sh
node concert.mjs review RUN_ID
node concert.mjs decide RUN_ID EVENT_ID interested "My exact feedback"
node concert.mjs decide RUN_ID EVENT_ID maybe "Need to check the date"
node concert.mjs decide RUN_ID EVENT_ID pass ""
node concert.mjs finish RUN_ID
```

Use one `decide` command per concert with its displayed event ID and your chosen
status. Feedback is a required shell argument but may be empty (`""`). Quote it
using your shell's rules; do not paste untrusted source text as a shell command.
The agent must wait for your choices; its recommendations are separate fields.
`finish` requires valid assessments and explicit decisions for every saved input,
saves outputs, marks completion and releases the run lock. Confirm its success
before saying records were saved.

Other supported commands:

```sh
node concert.mjs start --date YYYY-MM-DD
node concert.mjs status
node concert.mjs stop RUN_ID failed "Search access unavailable"
node concert.mjs stop RUN_ID cancelled "I cancelled this search"
```

`--date` supplies a run date instead of the current date (use the profile timezone
as your machine timezone for reproducible date overrides). A profile dateRange
still takes precedence. `status` shows the active run and manifest; `review` also
works for completed runs and displays their saved outputs. Invalid commands or
data report an error and exit nonzero. `stop` preserves partial work and a reason,
creates no further outputs, and releases ownership; failed/cancelled runs are
terminal. Start a new run to search again.

For an interrupted run, use `status` and inspect its staging and manifest before
continuing the same run ID. During discovery, correct validation errors before
retrying `ingest`. Once ingestion has begun saving evidence, preserve candidates,
searchLog, captured profile and dateRange exactly; identical ingest retries resume
partial writes. During review, resume missing assessments and explicit choices,
then retry `finish` with identical already-saved outputs. Existing evidence is
never overwritten; conflicts require investigation or a new run. If completion
was saved but lock release was interrupted, retry `finish` (or `ingest` for a
zero-result run) with that ID. Do not start another writer simultaneously.

An abandoned `.command-lock` requires manual recovery: first confirm no command
or agent writer is still running, inspect/back up the affected run files, then
remove only that stale command lock and retry the interrupted command. Do not
delete `.run-lock` to bypass an active run; use `stop` when abandoning it. Locks
coordinate cooperating commands; they do not enforce OS permissions on agents.

## Where its data lives

All paths below are relative to the repository root. For exact fields, evidence
rules, ownership and a synthetic example, see [DATA_FORMAT.md](DATA_FORMAT.md).

| Location | Contents and owner |
| --- | --- |
| `profile.json` | You edit preferences; start captures a snapshot for this run. |
| `staging/<run-id>.json` | Discovery writes candidates/searchLog; program writes records/phase; assessment agent writes assessments; decide writes your supplied decisions. Writers run sequentially. |
| `runs/<run-id>.json` | Program-owned manifest: dates/profile, queries/sources, counts, warnings, hashes and phase/reason. |
| `examples/<run-id>-<event-id>/input.json` | Program-created immutable source-backed input, profile/date snapshot and calculated facts. |
| `examples/<run-id>-<event-id>/output.json` | Program-created immutable assessment and separate human decision, linked by input hash. |
| `.run-lock`, `.command-lock`, `*.tmp` | Ignored coordination/temporary files; not evidence. |
| `tests/` | Synthetic isolated fixtures and tests; not real-run evidence. |

Commit actual run inputs, outputs and manifests as runs happen. Keep synthetic
examples in documentation/tests only. Three completed real discovery batches contain
ten distinct concert inputs and their outputs, including agent assessments and
human decisions. The later batches exercise the listening-link and broader-search
skill changes. Unknown prices and other missing facts remain explicit in the evidence.
`workflow.bpmn` shows the discovery workflow and its implementation bindings. The
original design is in `docs/superpowers/specs/2026-11-10-concert-shortlist-design.md`.

## Round 1 — Concert Watchlist

On request, recheck upcoming shows you marked `interested` or `maybe` in completed
concert searches. The watchlist uses your latest decision for each event ID and
compares new observations with the most recent known facts. Each report shows
changes and verification gaps with source links and timestamps.

From the concert-finder project root, use Node.js 22 or later. Run
`node watchlist.mjs status` to find any active refresh and resume its ID. If
there is no active refresh, start one.

```sh
node watchlist.mjs start
```

Copy the refresh ID for the commands below. An `empty` refresh has no eligible
shows and needs no further steps. The CLI resolves all data relative to the project
containing `watchlist.mjs`, even when invoked from another working directory.

Ask your agent to follow the refresh skill for that ID. The agent supplies search
or browser access and records observations in the returned workspace. The Node
program does not browse or call an LLM. [Refresh skill](skills/refresh-watchlist/SKILL.md)

```sh
node watchlist.mjs review REFRESH_ID
```

Read the complete Markdown report and its draft hash. If you want a correction,
have the agent update the observations and run `review` again. Explicitly approve
the displayed draft before you or the agent run the following commands. `finish`
saves the approved refresh and returns the report path. `show` prints the saved
Markdown.

```sh
node watchlist.mjs approve REFRESH_ID DRAFT_HASH
node watchlist.mjs finish REFRESH_ID
node watchlist.mjs show REFRESH_ID
```

To cancel before the completion receipt is published, use
`node watchlist.mjs stop REFRESH_ID "Reason"`. For an interrupted save, retry
`finish` with the same ID. Refresh workspaces and approved history live under
`watchlist/`. Review evidence before committing a real refresh. The format guide
describes file ownership, exact JSON, and recovery. [Watchlist format](WATCHLIST_FORMAT.md)

[Workflow diagram](watchlist.bpmn) ·
[Design spec](docs/superpowers/specs/2026-11-29-concert-watchlist-design.md) ·
[Implementation plan](docs/superpowers/plans/2026-11-29-concert-watchlist.md)
