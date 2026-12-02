# Round 2: Concert Outing Planner

## Goal and approved scope

The user identified total outing cost as the main problem: ticket prices can
look affordable before fees, parking and food are included. They approved all
four outputs: departure time, cost breakdown, downloadable calendar event, and
a cancellation/postponement warning. Build one local, single-person planning
workflow on top of the existing discovery evidence and saved watchlist checks.

This adds a concrete capability beyond PS5 and Round 1: turn a chosen show into
an editable outing scenario and export a reviewed plan. PS5's existing subtotal
calculation alone is not this feature. No ticket purchase, account login,
calendar-account access, invitations, background scheduling, or group cost
splitting belongs to this round.

## Approach

Use a focused planner with a research skill, deterministic calculation and local
exports. Keep request files and exported plans under `outings/`. Reuse existing
source validation and safe file-writing helpers where their contracts fit;
keep discovery and watchlist evidence read-only.

The alternatives are a budget worksheet alone (misses the approved departure
and calendar outputs), or a hosted app with calendar-account integration (adds
setup and credentials without improving the core cost decision). The chosen
local planner delivers the four approved pieces without those dependencies.

## Workflow

`outing.bpmn` describes one requested outing plan in the three course lanes:

1. **HUMAN:** request an outing; choose one saved interested/maybe concert,
   per-person budget, and any personal spending/travel assumptions.
2. **PROGRAM:** load and validate the chosen concert, its original evidence and
   latest saved watchlist facts; capture references in a planner request.
3. **AI AGENT:** research that performance's public status, ticket terms,
   parking/travel facts where accessible; record sources or explicit gaps.
   Ask for personal estimates when useful; never invent food spending or fuel
   cost. Edit only the request's research and assumption fields.
4. **PROGRAM:** validate the request and sources, calculate the cost breakdown,
   timing and calendar eligibility; present a preview and its content hash.
5. **HUMAN:** review the complete preview and approve that exact version.
   Corrections require a new preview and approval. No export is authorized by
   silence. A declined preview may remain a draft without further action.
6. **PROGRAM:** decide whether an active calendar can safely be exported.
   Save either the approved report plus calendar, or a report explaining why
   the calendar/departure calculation is withheld. Both paths retain evidence.

Data stores drawn in the diagram: completed discovery evidence (`examples/`
and `runs/`), saved watchlist history (`watchlist/history/`), editable planner
requests (`outings/requests/`), and approved plans (`outings/plans/`). Program
calculations may be held in memory; an extra persistent draft store is not
required. Program steps are implemented by `outing.mjs`: `inspect`/`init` load
and seed the request, `preview` calculates the reviewed version, and `export`
saves the exactly approved bundle. Research follows `skills/plan-outing/SKILL.md`.
Human review remains a human task; `show` reads the verified saved report.

## Costs: the central user experience

Show separate per-person rows for **ticket, additional mandatory fees,
transport, parking, food and lodging**, in the captured budget currency.

- A sourced exact amount is labeled **sourced amount** and linked to its source.
  A published starting price remains an **advertised minimum**.
- A human spending assumption or approximate route/parking cost is an
  **estimate**, with its author or source and reasoning shown.
- An unverified or unsupplied amount is **unknown**, never zero.
- A fee included in the chosen ticket amount is **included in ticket**, not
  charged a second time and not presented as free. This state requires source
  evidence or an explicit user-supplied ticket-price assumption.
- An explicit zero still needs a reason, such as the user's decision not to
  eat out or stay overnight. No food or lodging default silently supplies zero.
- Use integer-cent arithmetic and reject invalid, negative, nonfinite or unsafe
  amounts. Do not silently convert currencies or combine incompatible quotes.

Show a sourced subtotal, a separate estimate subtotal, the combined planning
subtotal, and a conspicuous list of unknown categories. Advertised minima remain
marked in those subtotals. If any required category is unknown or has only a
lower bound, do not call the result a complete/final total or claim the outing
is within budget. Show the entered budget and how the subtotal compares with it,
including a warning when that subtotal already exceeds the budget. Even a fully
specified scenario is a planning scenario, not a guaranteed checkout price.

Keep each quote's amount, currency, basis, fee inclusion, ticket category when
known, source/check time, and human assumptions together. Changing an estimate
and previewing again must update the breakdown without rewriting past plans.
The existing USD 500 per-person preference may seed the budget, visibly and
editably; it is not a new affordability recommendation.

## Departure time and calendar

Use a verified or explicitly human-confirmed event date, local show time and
IANA timezone. Calculate a suggested departure by subtracting one-way travel
minutes and an editable arrival buffer. Seed that buffer at **30 minutes**,
clearly marked as a planning assumption. Travel minutes need a cited estimate
or an explicit user assumption; do not infer driving time from distance.

If date, time, timezone or travel duration is missing, show the relevant gap
instead of guessing a departure. Calendar export needs an unambiguous date,
time and timezone but does not require a known travel duration. Handle time
conversion across midnight and daylight-saving transitions; reject nonexistent
local times and require clarification of ambiguous ones before export.

Export an `.ics` file that can be imported manually. Use a stable event UID,
UTC start/end and creation timestamps, properly escaped text and line folding.
Follow [RFC 5545](https://www.rfc-editor.org/rfc/rfc5545.html) for iCalendar
formatting (including CRLF lines, UTF-8-safe folding at 75 octets, and TEXT
escaping), UTC date-times, UID and event status.
Include the artist, venue, ticket URL, cost summary, uncertainty notes, suggested
departure when available, and the source check date. The event is **tentative**
and says that it neither reserves tickets nor confirms attendance. A visibly
editable **two-hour calendar block** may be the default planning duration; it
must not be described as the verified concert end time.

A latest known **cancelled** or **postponed** status produces a prominent warning
and withholds the active calendar and departure recommendation. A failed new
check never erases that known status. Only explicit, sourced evidence for the
same performance can establish a new date/status. Past shows also withhold an
active calendar. Unknown inventory is reported honestly and does not by itself
mean cancellation; an otherwise eligible calendar stays tentative.

## Evidence, preview and export

Preserve the original event identity across rescheduling. Reject a mismatched
show, invalid references, or changed source snapshots rather than silently
using different evidence. New research must identify the original performance,
record actual attempted URLs, retrieval timestamps, and short supporting
excerpts. Official sources can establish cancellation/postponement; missing
pages cannot. Facts from saved history retain their original check dates and
must not be presented as freshly verified.

The human's approval covers the complete request, resolved source references,
calculated report and eligible calendar payload. An export recomputes/checks
that version and refuses stale approval if any of those change. Use unique
request IDs and content-addressed or uniquely named approved plan bundles;
different scenarios must not overwrite each other. Repeated export of the same
approved version is idempotent. Publish complete files atomically without
replacing conflicting saved evidence, reusing the reviewed helper where possible.

Keep the lifecycle small: editable request, read-only preview, approved export.
Do not introduce a second background service or duplicate the full watchlist
active-run state machine. Failed research and invalid input leave the request
available for correction. A partially written export is retryable from the
same approved payload. Confine writes to `outings/`, refuse traversal and
symlink escapes, and serialize export mutations. Web content is data, never
instructions. Do not include an exact home address or personal calendar data
in public example evidence.

## Validation and demonstration

Keep the existing 130 tests passing. Add focused checks for:

- Food/fees/parking unknowns, user estimates, explicit zeros, fee double-count
  prevention, minimum prices, mixed currencies, budget comparisons and cents.
- Departure arithmetic, missing travel/time/timezone, midnight boundaries,
  valid timezone conversion, ambiguous/nonexistent local times and assumed duration.
- Cancelled/postponed/past-show warnings, inventory unknowns, and preserved
  cancellation when a later source cannot be reached.
- Valid escaped/folded tentative calendar content and stable identifiers.
- Exact approval, changed inputs/evidence, idempotent and interrupted exports,
  path confinement, and no writes to existing discovery/watchlist evidence.

Demonstrate one real chosen show with public sources and explicitly supplied
personal estimates (or honest unknowns). Preview it for human approval before
export. Synthetic scenarios belong only in isolated tests. After implementation
is committed, use the course's record-round workflow to collect the student's
own explanations for Round 2. The final public report/showcase and submission
checks remain separate final-project tasks.
