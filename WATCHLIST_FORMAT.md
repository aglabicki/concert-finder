# Watchlist data format

Paths in this guide are relative to the concert-finder project. The CLI prints
absolute paths for files it returns. `watchlist.mjs` resolves the project from
its own location, so the shell's working directory does not change the data root.

## Observation input

Edit only the `observations` property in `watchlist/work/<id>/workspace.json`.
That file has exactly `snapshot` and `observations`. The program freezes the
snapshot at start. Use one observation for each selected `snapshot.items[].watchKey`.
Every JSON object in an observation must include exactly the keys listed here.

| Object | Keys and values |
| --- | --- |
| Observation | `watchKey`, `checkedAt`, `outcome`, `attemptedUrls`, `identity`, `fields`, `sources`, `reason`. `outcome` is `verified`, `unavailable`, or `identity-uncertain`. For every outcome, `attemptedUrls` must contain at least one HTTP(S) URL actually attempted during the check. Include blocked listings even when `sources` is empty. |
| Identity | `explanation`, `sourceIds`. A verified observation needs a nonblank explanation and at least one source ID. For other outcomes, the explanation may be text or `null`, and the IDs may be empty. |
| Fields | `date`, `showTime`, `timezone`, `venue`, `ticketUrl`, `availability`, `price`. A verified observation has all seven keys, at least one source, and `reason: null`. The other outcomes use `fields: null` and a nonblank `reason`. |
| Fact | `value`, `sourceIds`, `unknownReason`. Use a supported string value, at least one source ID, and `unknownReason: null` for a known fact. Use `value: null`, `sourceIds: []`, and a nonblank reason for an unknown fact. |
| Price | `amount`, `currency`, `basis`, `category`, `fees`, `sourceIds`, `unknownReason`. A known amount is a finite nonnegative number with `Math.round(amount * 100)` in the safe integer range, and a basis of `exact`, `lower-bound`, or `estimate`. Use `amount: null` and `basis: "unknown"` for an unknown amount. The same sourcing rules apply as for a fact. `currency` is always three uppercase letters. `category` is nonblank text or `null`. `fees` is `included`, `excluded`, or `unknown`. |
| Source | `id`, `url`, `retrievedAt`, `excerpt`. Use a unique nonblank `id` within the observation, an HTTP(S) URL, and a short nonblank excerpt. Every `sourceIds` array refers to IDs in that same observation. |

`date` uses a real calendar date in `YYYY-MM-DD`. `showTime` uses local `HH:MM` in
24-hour time. `timezone` uses a valid timezone identifier such as `America/Detroit`.
`ticketUrl` uses HTTP(S). A known `availability` uses `available`, `sold-out`,
`cancelled`, or `postponed`. Record unknown availability as an unknown fact with
a `null` value. Supply `checkedAt` and every `retrievedAt` as real ISO timestamps
with `Z` or a UTC offset. Both must fall between `snapshot.startedAt` and the
program's current time when validating the workspace.

### Synthetic verified observation with a known price

Documentation example only. Use the active snapshot's actual watch key, live
timestamps, and evidence from the pages you opened for a real refresh.

```json
{
  "watchKey": "synthetic-show",
  "checkedAt": "2030-05-01T15:01:00Z",
  "outcome": "verified",
  "attemptedUrls": ["https://example.com/synthetic-show"],
  "identity": {
    "explanation": "The original venue listing identifies the same artist and performance.",
    "sourceIds": ["venue"]
  },
  "fields": {
    "date": {"value": "2030-06-15", "sourceIds": ["venue"], "unknownReason": null},
    "showTime": {"value": "20:00", "sourceIds": ["venue"], "unknownReason": null},
    "timezone": {"value": "America/Detroit", "sourceIds": ["venue"], "unknownReason": null},
    "venue": {"value": "Synthetic Hall", "sourceIds": ["venue"], "unknownReason": null},
    "ticketUrl": {"value": "https://example.com/synthetic-show", "sourceIds": ["venue"], "unknownReason": null},
    "availability": {"value": "available", "sourceIds": ["venue"], "unknownReason": null},
    "price": {
      "amount": 45,
      "currency": "USD",
      "basis": "lower-bound",
      "category": "general admission",
      "fees": "excluded",
      "sourceIds": ["venue"],
      "unknownReason": null
    }
  },
  "sources": [
    {
      "id": "venue",
      "url": "https://example.com/synthetic-show",
      "retrievedAt": "2030-05-01T15:00:00Z",
      "excerpt": "Synthetic Artist at Synthetic Hall on June 15, 2030 at 8:00 pm Eastern. Tickets available. General admission starts at USD 45 plus fees."
    }
  ],
  "reason": null
}
```

For a verified show whose price is missing, a synthetic `fields.price` could be
the following object. Choose currency from the captured evidence when available.

```json
{
  "amount": null,
  "currency": "USD",
  "basis": "unknown",
  "category": null,
  "fees": "unknown",
  "sourceIds": [],
  "unknownReason": "The listing does not display a ticket price."
}
```

### Synthetic unavailable observation

This is a separate example for a check that could retrieve no usable evidence.
If you retrieve evidence but cannot confirm the show identity, use
`identity-uncertain` with the same keys and explain the ambiguity in `reason`.

```json
{
  "watchKey": "synthetic-show",
  "checkedAt": "2030-05-01T15:01:00Z",
  "outcome": "unavailable",
  "attemptedUrls": ["https://example.com/synthetic-show"],
  "identity": {"explanation": null, "sourceIds": []},
  "fields": null,
  "sources": [],
  "reason": "The original venue listing returned an access error."
}
```

## Program-owned records

The watch key is the original concert event ID, including when the verified
date or venue changes. Selection uses the latest completed human decision for
that event ID. It includes `interested` and `maybe` shows with a baseline date
on or after the refresh date in the selected input's profile timezone. See
[DATA_FORMAT.md](DATA_FORMAT.md) for the original search evidence schema.

| Record | JSON keys |
| --- | --- |
| Completed entry, in memory | `runId`, `eventId`, `startedAt`, `input`, `output`, `inputPath`, `outputPath`, `inputHash`, `outputHash`. `input` and `output` are the original evidence objects. |
| Snapshot | `id`, `startedAt`, `items`, `excluded`, `historyRefs`. `historyRefs` contains completion receipts. |
| Selected item | `watchKey`, `artist`, `decision`, `original`, `baseline`, `lastVerifiedAt`, `lastAttemptAt`. `decision` has `status` and `feedback`. Both timestamps start at `null` before any saved refresh for that item. |
| Original evidence reference | `runId`, `eventId`, `inputPath`, `outputPath`, `inputHash`, `outputHash`. The paths are relative to the project. |
| Excluded item | `watchKey`, `runId`, `artist`, `reason`. |
| Baseline | The seven field keys with a baseline field at each key. Each baseline field has `fact`, `sources`, `checkedAt`, `origin`. `fact` is a price for the `price` key and a fact for the other six. `origin` is an original evidence reference or the saved refresh ID. |
| Manifest | `id`, `phase`, `snapshot`, `snapshotHash`, `draftHash`, `approvedHash`, `approvedAt`, `pending`, `startedAt`, `finishedAt`, `reason`. Phases are `researching`, `awaiting-review`, `complete`, `empty`, and `cancelled`. `pending` starts at `null`. On finalization it contains every saved refresh key plus `refreshHash` and `reportHash`. |
| Draft | `inputHash`, `comparisons`, `markdown`. `inputHash` hashes `{snapshot, observations}`. `draftHash` hashes the complete draft. |
| Comparison | `watchKey`, `changes`, `newlyVerified`, `gaps`, `unchanged`, `lastVerifiedAt`, `lastAttemptAt`. Entries in the four arrays have `field`, `previous`, `current`, and `reason`. `previous` and `current` hold baseline-field records, with `current: null` for a failed observation. A comparable price change also has a signed `delta` in currency units, computed from integer cents. |
| Saved refresh | `snapshot`, `observations`, `draft`, `approvedAt`, `completedAt`. |
| Completion receipt | `id`, `refreshHash`, `reportHash`. The hashes cover the saved refresh object and the Markdown string, respectively. |
| Active ownership | `id`. |

Hashes use SHA-256 over canonical JSON with object keys sorted recursively.
Baselines carry the sources for each field. For original evidence, `checkedAt`
holds the discovery run's start time, labeled “discovery started” in the report.
For refresh evidence, it holds the observation's check time, labeled “checked.”
Each source retains its own retrieval timestamp. A failed verification leaves its
previous known values available for future comparison. Price differences require
matching currency, basis, known category, and known fee inclusion. A refresh
without selected shows ends in phase `empty` and releases the command lock.

| Location | Owner and purpose |
| --- | --- |
| `watchlist/work/<id>/workspace.json` | Program owns the snapshot. Research agent owns observations. |
| `watchlist/work/<id>/manifest.json` | Program owns phase, approval, and recovery state. |
| `watchlist/work/<id>/draft.json` | Program writes the validated comparison and Markdown. |
| `watchlist/history/<id>/refresh.json` and `report.md` | Program writes immutable approved evidence and the report. |
| `watchlist/history/<id>/complete.json` | Program publishes the receipt last. Only valid receipted history becomes a future baseline. |
| `watchlist/.active.json` | Program records the current refresh owner across commands. |
| `watchlist/.command-lock` and `watchlist/**/*.tmp` | Transient coordination and file-write artifacts. |

## Approval, cancellation, and recovery

Run mutating commands and observation edits sequentially. The exclusive command
lock coordinates concurrent mutating commands. Active ownership persists across
commands and prevents a second refresh from starting. These locks coordinate
cooperating writers. Each writer is responsible for respecting file ownership.

1. Use `node watchlist.mjs status` to find the active ID and phase. If there is
   no active ID, use `start` for a new refresh. If an active ID remains, use the
   command for its phase.

   | Active phase | Next step |
   | --- | --- |
   | `researching` | Resume research for the same ID. |
   | `awaiting-review`, `pending: false` | Resume the human review handoff for the same ID. |
   | `awaiting-review`, `pending: true` | Retry `node watchlist.mjs finish REFRESH_ID` for the same ID. The approved payload is frozen. |
   | `complete` | Retry `node watchlist.mjs finish REFRESH_ID` for the same ID to release any remaining ownership. |
   | `cancelled` | Retry `node watchlist.mjs stop REFRESH_ID "Saved reason"` for the same ID with the saved reason from `status` to release ownership. |

   Keep terminal refreshes closed to research. An `empty` run never claims
   active ownership.
2. `review` displays the draft and the exact hash to present to the human.
   Request approval after each review. Reviewing again clears any prior approval,
   even when the draft hash stays the same. Run `approve` with that exact hash and
   `finish` with that ID only after the human explicitly approves the draft.
3. To abandon a refresh, run `node watchlist.mjs stop REFRESH_ID "Reason"` before
   its receipt is published. This preserves the workspace and reason and releases
   ownership. Partial history without a receipt is excluded from future baselines.
   If cancellation was recorded but release was interrupted, repeat `stop` for the
   same ID with the saved reason. The store retains the original reason on a retry.
4. If finalization is interrupted, retry `node watchlist.mjs finish REFRESH_ID`
   with the same ID using the recorded approval. Each history file is published
   only after its sibling temporary file has been fully written. An interruption
   can leave a `.tmp` file that the retry ignores. Before the receipt is published,
   the retry validates the approved workspace, draft, and evidence references.
   If a frozen payload exists, the retry also checks that it matches. Preserve
   those files and investigate any content conflict. Once the receipt is
   published, `finish` recovers from the frozen payload and verified history even
   if the workspace or original evidence has changed. If `status` fails because
   the workspace is missing or malformed after receipt publication, use the known
   refresh ID or read the `id` from `watchlist/.active.json` without editing it.
   Retry `finish` with that ID to release any remaining ownership. `show` can read
   the verified saved report independently of the work files.
5. If a command lock was abandoned, first confirm that no CLI command or agent
   writer is running. Inspect and back up affected files, then remove only
   `watchlist/.command-lock` and retry by ID. Leave `watchlist/.active.json` to
   the program to release. If `start` was interrupted before publishing an active
   ID, it may have left an unclaimed workspace. After clearing the confirmed
   stale command lock, start a fresh refresh and leave the unclaimed files intact.
