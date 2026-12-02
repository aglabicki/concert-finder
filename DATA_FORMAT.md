# Concert data format

All records are UTF-8 JSON. Paths are relative to the repository root. The
implementation is `lib/model.mjs` (facts/calculations) and `lib/store.mjs` (run lifecycle).

`profile.json` has `origin`, IANA `timezone`, `travelMode`, nonnegative
`maxOneWayMinutes` and `maxOutingCost`, three-letter uppercase `currency`, a
`favorites` string array, boolean `discoverNewArtists`, and `dateRange` (null or
inclusive `{start,end}` civil dates in `YYYY-MM-DD`). Start snapshots the profile;
later profile edits affect future runs only.

Each candidate requires all eleven fact fields shown below, all five cost
components, travel and sources. Known facts are nonempty strings with source IDs
and null unknownReason. Unknown optional facts have null value, no source IDs and
a nonempty reason. Artist, venue, date and timezone must be known and sourced.
Times use local 24-hour `HH:mm`; ticket/source URLs use HTTP(S). Each source has a
unique ID, URL, ISO retrieval timestamp with offset or Z, and short excerpt. All
source references must resolve within this candidate; structural validation
cannot determine whether a page actually substantiates a claim.

Costs are per person, covering ticket, mandatory fees, transport, parking and
lodging. Each amount is finite and nonnegative or null. Known amounts require a
source or explicit assumption, a basis of exact/estimate/lower-bound, and null
unknownReason. Zero requires the same evidence or assumption as any other amount.
Unknown amounts require basis unknown and a nonempty reason. Currency, sourceIds,
assumption and unknownReason are always present. A starting ticket price is a
lower bound. Estimates and assumptions must remain visibly labeled.

Travel is one-way minutes for its named mode, with sourceIds, assumption and
unknownReason. Known minutes require evidence or an explicit assumption; null
minutes require a reason. Distance alone cannot establish driving minutes.

The following candidate and assessment are **entirely synthetic documentation**.
The artist, event, prices, source excerpts and URLs are fictional. They are not
run evidence and must never be copied into staging, runs or examples.

```json
{
  "artist": {"value":"Synthetic Meadow Choir","sourceIds":["listing"],"unknownReason":null},
  "venue": {"value":"Synthetic Hall","sourceIds":["listing"],"unknownReason":null},
  "city": {"value":"Ann Arbor, MI","sourceIds":["listing"],"unknownReason":null},
  "date": {"value":"2026-12-12","sourceIds":["listing"],"unknownReason":null},
  "showTime": {"value":"20:00","sourceIds":["listing"],"unknownReason":null},
  "doorsTime": {"value":null,"sourceIds":[],"unknownReason":"Doors time not published"},
  "timezone": {"value":"America/Detroit","sourceIds":["listing"],"unknownReason":null},
  "ticketUrl": {"value":"https://example.com/synthetic-tickets","sourceIds":["listing"],"unknownReason":null},
  "availability": {"value":"available","sourceIds":["listing"],"unknownReason":null},
  "agePolicy": {"value":null,"sourceIds":[],"unknownReason":"Age restriction not published"},
  "styleEvidence": {"value":"Layered folk harmonies and expansive art-pop arrangements","sourceIds":["style"],"unknownReason":null},
  "costs": {
    "ticket": {"amount":40,"currency":"USD","basis":"lower-bound","sourceIds":["listing"],"assumption":null,"unknownReason":null},
    "fees": {"amount":null,"currency":"USD","basis":"unknown","sourceIds":[],"assumption":null,"unknownReason":"Mandatory fees not shown publicly"},
    "transport": {"amount":12,"currency":"USD","basis":"estimate","sourceIds":[],"assumption":"Synthetic planning estimate for round-trip fuel per person","unknownReason":null},
    "parking": {"amount":10,"currency":"USD","basis":"exact","sourceIds":["route"],"assumption":null,"unknownReason":null},
    "lodging": {"amount":0,"currency":"USD","basis":"exact","sourceIds":[],"assumption":"Return home after this local show; no overnight stay","unknownReason":null}
  },
  "travel": {"minutes":20,"mode":"driving","sourceIds":["route"],"assumption":null,"unknownReason":null},
  "sources": [
    {"id":"listing","url":"https://example.com/synthetic-listing","retrievedAt":"2026-11-10T15:00:00Z","excerpt":"Fictional listing: Synthetic Meadow Choir at Synthetic Hall, Ann Arbor, December 12 2026, 20:00 America/Detroit; tickets available from USD 40 at https://example.com/synthetic-tickets."},
    {"id":"style","url":"https://example.com/synthetic-style","retrievedAt":"2026-11-10T15:01:00Z","excerpt":"Fictional artist description: layered folk harmonies, expansive art-pop arrangements and theatrical vocals, suggesting connections to Mt. Joy and Florence + the Machine."},
    {"id":"route","url":"https://example.com/synthetic-route","retrievedAt":"2026-11-10T15:02:00Z","excerpt":"Fictional route: Ann Arbor origin to Synthetic Hall, 20 minutes one-way driving; event parking USD 10 per person."}
  ]
}
```

For this candidate, eventId is derived by the program (never assigned by the
agent). It is the first 16 SHA-256 hex characters of the JSON array of normalized
artist, venue, date and show time; normalization trims/collapses whitespace and
lowercases text, with `[unknown]` for unknown time. Duplicates within a batch
retain the first candidate and log conflicts. Across runs, observations are kept
separately. Program records contain `{eventId,weekday,knownSubtotal,missingCosts,
estimatedCosts,violations,uncertainties}`. This example yields Saturday, known
subtotal USD 62, missing fees and estimated transport. A subtotal is never a
guaranteed total. Foreign-currency costs are excluded and flagged for conversion.
Only sourced exact/lower-bound costs establish a budget violation; estimates or
assumptions over budget produce uncertainty. Sourced, mode-matched travel can
establish a travel violation. The program flags out-of-window dates and canonical
sold-out availability; other availability prose needs agent review.

A complete synthetic assessment value for this event is:

```json
{
  "recommendation":"maybe",
  "musicFit":"The fictional style source connects layered folk harmonies to Mt. Joy and theatrical art-pop arrangements to Florence + the Machine; enjoyment remains uncertain.",
  "tradeoffs":["The synthetic 20-minute drive fits the travel limit, but USD 62 is only a known subtotal."],
  "uncertainties":["Mandatory fees and age eligibility need checking; confirm the Saturday date against your schedule."],
  "sourceIds":["listing","style","route"]
}
```

Assessments are keyed by program event ID, not an array. Recommendation is exactly
interested/maybe/pass; musicFit is nonempty text. For unfamiliar artists, musicFit
also contains a suggested song, direct verified YouTube URL, verification source
and date, and a short introduction rationale (or an explicit verification failure).
These listening references are saved in assessment text; sourceIds still reference
the immutable candidate's sources and must not invent new IDs. Tradeoffs and uncertainties are
arrays of nonempty strings (empty arrays allowed), and sourceIds references this
event's sources. Human choices are a separate map keyed by event ID, with values
such as `{"status":"pass","feedback":"I cannot attend that Saturday"}`. Feedback
must be a string, possibly empty. Never derive a human choice from a recommendation.

Run staging initially has `id`, `phase`, `profileSnapshot`, `dateRange`,
`candidates: []`, `searchLog: []`, `records: []`, `assessments: {}` and
`decisions: {}`. Discovery owns candidates/searchLog while discovering. SearchLog
is a JSON array; log queries, checked URLs and failures honestly (no additional
entry schema is enforced). The discovery skill requires coverage entries for
each favorite artist, at least two larger venues, and smaller-venue discovery
(or an explicit preference-based skip). Each entry records category, artist/venue,
source URLs, retrieval date, outcome and exclusion reasons. These are agent
instructions, not program-enforced schema checks. Keep factual disagreements in source evidence/logs;
program duplicate warnings appear in the manifest. The program owns IDs, phase,
snapshots, dates and calculated records. Once ingest begins saving evidence, the
discovery payload is fixed and hash-checked on retry. Assessment owns only
assessments after ingestion, then human review owns decisions via `decide`.
Writers must finish sequentially. Do not edit the other writer's fields.

Phases are discovering → awaiting-review → complete, or terminal failed/cancelled
via `stop`. Assessment and human choice share awaiting-review with sequential
ownership. Ingest completes an empty batch immediately; otherwise finish requires
one valid assessment and explicit choice for every input and rejects unknown
assessment/decision IDs. A terminal run cannot restart. See README recovery steps
for retries of interrupted commands.

The program writes `runs/<run-id>.json`: ID, phase, startedAt, captured profile and
date range, searchLog, warnings, counts and (after ingestion begins) ingestion
hashes/event IDs; stopped runs also have a reason. Counts are candidates,
uniqueCandidates, duplicates, savedInputs and savedOutputs. The manifest owns the
durable phase when staging/manifest writes were interrupted.

Immutable `examples/<run-id>-<event-id>/input.json` contains
`{runId,eventId,profileSnapshot,dateRange,candidate,calculated}`. Output alongside
it contains `{runId,eventId,inputHash,calculated,assessment,decision}`. InputHash is
SHA-256 of recursively key-sorted JSON serialization of the whole input. Existing
evidence must match on retry and is never overwritten. `.run-lock` stores runId;
`.command-lock` exclusively guards program mutations. These are cooperation
mechanisms, not OS-level access enforcement.
