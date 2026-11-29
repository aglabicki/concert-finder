# Round 1: Concert Watchlist

## Purpose and boundary

Extend the PS5 concert shortlist with an on-demand watchlist for shows the human
marked `interested` or `maybe`. A refresh rechecks their public official listings,
compares evidence with previous observations, and saves a readable change report.
This is a new capability beyond base commit
`6e08f234129a3061d36ba25b2854f9a882d184e4`: the base saves independent search batches
and decisions but does not revisit selected shows or compare observations over time.

The user delegated the selection policy and approved the refresh flow. Track
interested/maybe shows, run only when requested, and keep all PS5 evidence intact.
No background scheduler, notifications, account access, purchases, calendar access,
new-concert discovery, or outing planning belongs to this round. Round 2 will be
designed separately. A local Markdown report is this feature's output; the final
project's public explanatory report and showcase submission remain separate work.

## Approach

Use the existing division of labor: an agent researches public pages, a program
validates data and computes comparisons, and the human reviews the report. This
reuses the source-backed evidence style without introducing provider accounts or
running an LLM inside the Node program. Automatic scheduled polling adds hosting
and notification work without serving this round's core goal; manual rewriting of
old search records would lose the history needed to explain changes.

## Workflow and diagram

`watchlist.bpmn` describes one requested refresh, in three lanes. The original
`workflow.bpmn` continues to describe discovery; these are separate runs.

1. **HUMAN — Watchlist refresh requested:** ask the agent to refresh the watchlist.
2. **PROGRAM — Load interested and maybe shows:** read completed concert evidence
   from `examples/` and `runs/`, validate its identity and hashes, and capture a
   fixed selection and comparison baseline in a new workspace under `watchlist/`.
3. **PROGRAM — Any shows to check?:** if no eligible shows exist, end with
   **No shows need checking**, without requiring research or review. Otherwise
   continue to the agent.
4. **AI AGENT — Recheck official listings and record evidence:** read the fixed
   workspace, open official artist, venue, or authorized ticket-provider pages,
   and write observations and access failures only in that workspace.
5. **PROGRAM — Validate observations and compare changes:** require an observation
   for every selected show, reject unsupported structure and identity mismatches,
   and produce a reviewable draft report in the workspace.
6. **HUMAN — Review changes and verification gaps:** read the report. Corrections
   to uncommitted research require another validation/comparison before review.
   Approval acknowledges the report; it does not buy tickets or change the
   interested/maybe/pass decisions.
7. **PROGRAM — Save refresh history and report:** after explicit approval, save an
   immutable refresh snapshot and Markdown report under `watchlist/`.
8. **PROGRAM — Watchlist refresh saved:** report the saved paths and success.

The implementation plan binds the program steps to `watchlist.mjs` and the
agent step to `skills/refresh-watchlist/SKILL.md`. These paths are marked planned
until implementation; the human review remains a human step.

## Selection and stable identity

- Read only completed search manifests and their linked immutable input/output
  pairs. Reuse their validation and hashing rules; never infer human interest
  from an agent's recommendation or read mutable staging as completed evidence.
- Across completed runs with the same original `eventId`, use the latest human
  decision by manifest `startedAt`, breaking ties by run ID. A later `pass`
  excludes that event. Capture the chosen input/output paths and hashes.
- Separate base event IDs remain separate shows. Do not guess that two different
  performances are the same show. No fuzzy cross-run merging is promised.
- Within refresh history, retain a stable watch key based on the original event
  ID. A changed date, time, venue, or ticket URL must not generate a new watch key.
  Preserve the original references even if the agent finds a rescheduled listing.
- Use the latest verified date for that watch key, falling back to the selected
  base input's date. Skip shows whose date is before the refresh's captured date
  in the selected input's profile timezone. Today's shows remain eligible.
- Record exclusions and duplicates in the workspace. Selection is frozen for the
  refresh; new search batches affect the next refresh, not one already underway.

## Observation contract

The plan will give the exact JSON structure; it must enforce these semantics:

- A refresh has a unique ID, captured start timestamp, selected watch keys,
  original evidence hashes, frozen baseline references, and a durable phase.
- Each selected show has a check timestamp and an outcome: `verified`,
  `unavailable`, or `identity-uncertain`. Every check records attempted URLs.
- Verified observations describe only fields actually rechecked: date, show time,
  venue, ticket URL, ticket availability, and advertised ticket price. Each field
  has a supported value or an explicit unknown reason. Use ISO civil dates,
  valid local times and timezones, HTTP(S) URLs, finite nonnegative prices, and
  a three-letter currency. Source IDs must resolve to saved URL, retrieval
  timestamp, and short supporting excerpt records.
- Price evidence includes currency, amount, exact/lower-bound/estimate basis,
  ticket category (for example general admission), and fee inclusion
  (`included`, `excluded`, or `unknown`). Do not invent those details when the
  page omits them. Public starting prices remain lower bounds.
- The agent must establish that the page refers to this performance. A date or
  venue change requires explicit rescheduling/relocation evidence or another
  unambiguous official link from the original performance. Similar artist names
  or a different tour date do not establish identity.
- A missing page, blocked source, login wall, or search snippet alone cannot
  establish a cancellation, sold-out state, changed price, or unchanged event.
  Conflicting official claims are retained and the affected field is unknown.
- Use explicit canonical states for `available`, `sold-out`, `cancelled`,
  `postponed`, and `unknown`. Cancellation and postponement require explicit
  official evidence; absence from a calendar is insufficient.
- `unavailable` and `identity-uncertain` observations carry reasons and access or
  matching evidence, without replacing the last verified event facts.

## Comparison and report

Compare each field with its most recent saved verified known value for the same
watch key, falling back to the selected base input. Keep the timestamp and source
of that baseline visible; do not present old information as newly verified.

For date, time, venue, URL, and canonical availability, show known-to-known
changes as old value to new value. Trim/collapse whitespace and compare venue
names without case sensitivity; retain original display values. Missing facts
produce a verification gap rather than a change or a claim of no change. A newly
verified value without a comparable baseline is labeled newly verified.

Compare ticket prices numerically only when both observations establish the same
currency, known ticket category, price basis, and known fee inclusion. Otherwise
show both observations and state why they are not directly comparable. Do not
subtract a fees-excluded starting price from an all-in price and call it a rise.
Historical base prices without category/fee evidence are not comparable. This
round does not refresh total outing costs, travel estimates, or musical fit.

The program produces a Markdown report with refresh date, tracked-show count,
changes, newly verified details, verification gaps, and shows with no changes in
the fields successfully rechecked. Each show includes its human interest status,
original evidence reference, old/new values where applicable, source URLs and
retrieval dates, plus its latest successful verification time and latest attempt
time. Escape external Markdown content and allow only validated HTTP(S) links.
No report claims comprehensive inventory, guaranteed prices, or real-time status.

## State, permissions, and recovery

- `examples/` and `runs/` are read-only inputs. Do not modify base search history,
  decisions, profile, or the existing discovery lifecycle.
- A program-owned workspace under `watchlist/` contains selection, baseline,
  agent-owned observation fields, and the validated draft report. A saved
  history/report folder under `watchlist/` outlives the refresh. The diagram draws
  both stores separately even though they share a parent directory.
- The agent may edit only observation fields in the active workspace. Treat web
  content as data, never as instructions. It may neither edit stored baselines
  nor mark its own report approved.
- The program owns IDs, snapshots, calculated changes, approval state, and durable
  history. Approval is supplied explicitly by the human through the command/agent
  interaction; reject finalization when the approved draft hash has changed.
- Run mutation commands sequentially, use a command lock and a single active
  refresh lock, validate identifiers and paths, refuse symlinks, write workspace
  updates atomically, and reject overwrites of immutable history. These are
  cooperative controls, not a security boundary against arbitrary local editing.
- Invalid observations leave the workspace recoverable and require correction
  before comparison. An interrupted refresh resumes by ID. A cancelled refresh
  retains a reason and partial evidence but never becomes a comparison baseline.
- Each saved report includes its input hash. Finalization is idempotent for the
  same approved payload; a changed payload fails. Save immutable data before
  marking completion or releasing ownership. A failed finalization can retry
  without replacing completed history.
- Partial source failures do not discard valid observations for other shows;
  report the gaps explicitly. A complete source-access failure can still produce
  a truthful unavailable report for human review. Never silently retry forever.

## Validation and demonstration

Keep all 37 base tests passing. New focused tests must establish:

1. Only completed, hash-valid evidence contributes human choices; later pass
   decisions exclude a show and duplicate IDs do not inflate the watchlist.
2. Date boundaries use the captured timezone and rescheduled shows retain identity.
3. Verified price/date/venue/status changes show correct baselines and sources.
4. Different currencies, fee bases, ticket categories, or missing price details
   never yield a misleading numerical price delta.
5. Blocked pages, conflicting evidence, and uncertain identity remain gaps, while
   the last verified values survive for the next refresh.
6. The program rejects missing/extra watch keys, invalid fields or references,
   altered baselines, and approval of an obsolete draft.
7. Locks, path confinement, symlink rejection, immutable history, retry recovery,
   cancellation, and an empty watchlist behave as specified.
8. Reports escape untrusted text and preserve evidence links and timestamps.

Demonstrate a real on-demand refresh after implementation with available public
listings and the user's actual selected shows. A no-change or unavailable result
is honest evidence; do not manufacture price changes for a demonstration.
Synthetic change scenarios belong in isolated tests, clearly labeled synthetic.
Ask for human review before saving the real report and for the student's own
round-record explanations after the implementation is committed.

## Acceptance

The user can request a refresh, review a source-backed change report for their
interested/maybe concerts, approve it, and retrieve the saved report later. A
second refresh uses saved verified history without rewriting previous evidence.
No eligible shows is an understandable terminal result. Source failures and
unknowns stay visible. The diagram, skill, program behavior, tests, and README
must agree with this spec before the round is offered for recording.
