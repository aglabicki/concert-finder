import {isDeepStrictEqual} from 'node:util';
import {baseItem, captureField} from './evidence.mjs';
import {hash} from './files.mjs';

const fieldLabels = {
  date: 'Date', showTime: 'Show time', timezone: 'Timezone', venue: 'Venue',
  ticketUrl: 'Ticket URL', availability: 'Availability', price: 'Price',
};
const fieldNames = Object.keys(fieldLabels);
const availability = ['available', 'sold-out', 'cancelled', 'postponed'];
const priceBases = ['exact', 'lower-bound', 'estimate'];
const feeStates = ['included', 'excluded', 'unknown'];
const outcomes = {verified: 'Verified', unavailable: 'Unavailable', 'identity-uncertain': 'Identity uncertain'};
const nonempty = value => typeof value === 'string' && value.trim().length > 0;
const known = (field, fact) => (field === 'price' ? fact.amount : fact.value) !== null;
const cents = amount => Math.round(amount * 100);

function dateInTimezone(now, timeZone) {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
  });
  const parts = Object.fromEntries(formatter.formatToParts(now).map(part => [part.type, part.value]));
  return `${parts.year.padStart(4, '0')}-${parts.month}-${parts.day}`;
}

function foldHistory(items, history) {
  const ordered = [...history].sort((a, b) => Date.parse(a.completedAt) - Date.parse(b.completedAt) ||
    a.snapshot.id.localeCompare(b.snapshot.id));
  for (const refresh of ordered) {
    for (const observation of refresh.observations) {
      const item = items.get(observation.watchKey);
      if (!item) continue;

      item.lastAttemptAt = observation.checkedAt;
      if (observation.outcome !== 'verified') continue;

      item.lastVerifiedAt = observation.checkedAt;
      for (const [name, fact] of Object.entries(observation.fields)) {
        if (known(name, fact)) {
          item.baseline[name] = captureField(fact, observation.sources, observation.checkedAt, refresh.snapshot.id);
        }
      }
    }
  }
}

function exclusion(entry, reason) {
  return {watchKey: entry.eventId, runId: entry.runId, artist: entry.input.candidate.artist.value, reason};
}

export function selectWatchlist(entries, history, now, {includePast = false} = {}) {
  const latest = new Map();
  const excluded = [];
  for (const entry of entries) {
    const previous = latest.get(entry.eventId);
    if (previous) excluded.push(exclusion(previous, `Superseded by a human decision in ${entry.runId}`));
    latest.set(entry.eventId, entry);
  }

  const selected = new Map();
  for (const entry of latest.values()) {
    if (entry.output.decision.status === 'pass') {
      excluded.push(exclusion(entry, 'Latest human decision is pass'));
    } else {
      selected.set(entry.eventId, baseItem(entry));
    }
  }
  foldHistory(selected, history);

  const items = [];
  for (const item of selected.values()) {
    const entry = latest.get(item.watchKey);
    const timezone = entry.input.profileSnapshot.timezone;
    const date = item.baseline.date.fact.value;
    if (!includePast && date < dateInTimezone(now, timezone)) {
      excluded.push(exclusion(entry, `Show date ${date} is in the past in ${timezone}`));
    } else {
      items.push(item);
    }
  }
  return {items, excluded};
}

function requireValue(condition, message) {
  if (!condition) throw new Error(message);
}

function requireKeys(value, keys, label) {
  requireValue(value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key)),
  `${label} must contain exactly ${keys.join(', ')}`);
}

function civilDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function timestamp(value, label) {
  const parts = typeof value === 'string' && value.match(
    /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.(\d+))?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/,
  );
  const milliseconds = parts && civilDate(parts[1]) ? Date.parse(value) : NaN;
  requireValue(Number.isFinite(milliseconds), `${label} must be a valid ISO timestamp with an offset or Z`);
  // Date.parse drops precision below a millisecond. Keep it for the boundary checks.
  const remainder = (parts[2] ?? '').slice(3).replace(/0+$/, '');
  return {milliseconds, remainder};
}

function compareTimestamps(a, b) {
  return a.milliseconds - b.milliseconds || (a.remainder > b.remainder) - (a.remainder < b.remainder);
}

function inWindow(value, label, start, end) {
  const time = timestamp(value, label);
  requireValue(compareTimestamps(time, start) >= 0 && compareTimestamps(time, end) <= 0,
    `${label} must be between refresh start and the validation clock`);
}

function httpUrl(value, label) {
  let parsed;
  if (nonempty(value)) {
    try { parsed = new URL(value); } catch { /* Report an invalid URL below. */ }
  }
  requireValue(parsed?.protocol === 'http:' || parsed?.protocol === 'https:', `${label} must be an HTTP(S) URL`);
  return parsed;
}

function resolvedTimezone(value) {
  try {
    return new Intl.DateTimeFormat('en', {timeZone: value}).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}

function validateReferences(ids, sources, label) {
  requireValue(Array.isArray(ids), `${label}.sourceIds must be an array`);
  for (const id of ids) requireValue(sources.has(id), `${label} has an unresolved source reference`);
}

function validateSourcing(field, fact, sources) {
  validateReferences(fact.sourceIds, sources, field);
  if (known(field, fact)) {
    requireValue(fact.sourceIds.length > 0 && fact.unknownReason === null,
      `${field} needs supporting sources and a null unknownReason when known`);
  } else {
    requireValue(fact.sourceIds.length === 0 && nonempty(fact.unknownReason),
      `${field} needs no supporting sources and a reason when unknown`);
  }
}

const factValidators = {
  date: civilDate,
  showTime: value => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value),
  timezone: resolvedTimezone,
  venue: nonempty,
  ticketUrl: value => httpUrl(value, 'ticketUrl'),
  availability: value => availability.includes(value),
};

function validateFields(fields, sources) {
  requireKeys(fields, fieldNames, 'fields');
  for (const [field, validValue] of Object.entries(factValidators)) {
    const fact = fields[field];
    requireKeys(fact, ['value', 'sourceIds', 'unknownReason'], field);
    validateSourcing(field, fact, sources);
    if (known(field, fact)) requireValue(nonempty(fact.value) && validValue(fact.value), `Invalid ${field} value`);
  }

  const price = fields.price;
  requireKeys(price, ['amount', 'currency', 'basis', 'category', 'fees', 'sourceIds', 'unknownReason'], 'price');
  validateSourcing('price', price, sources);
  requireValue(typeof price.currency === 'string' && /^[A-Z]{3}$/.test(price.currency), 'Invalid price currency');
  requireValue(price.category === null || nonempty(price.category), 'Invalid price category');
  requireValue(feeStates.includes(price.fees), 'Invalid price fees');
  if (known('price', price)) {
    requireValue(Number.isFinite(price.amount) && price.amount >= 0, 'Invalid price amount');
    requireValue(Number.isSafeInteger(cents(price.amount)), 'Price amount exceeds safe integer cents');
    requireValue(priceBases.includes(price.basis), 'Invalid known price basis');
  } else {
    requireValue(price.basis === 'unknown', 'Unknown price must have an unknown basis');
  }
}

function validateSources(records, start, end) {
  requireValue(Array.isArray(records), 'sources must be an array');
  const ids = new Set();
  for (const source of records) {
    requireKeys(source, ['id', 'url', 'retrievedAt', 'excerpt'], 'source');
    requireValue(nonempty(source.id) && nonempty(source.excerpt), 'Source ID and excerpt are required');
    requireValue(!ids.has(source.id), 'Duplicate source ID');
    ids.add(source.id);
    httpUrl(source.url, 'sources.url');
    inWindow(source.retrievedAt, 'sources.retrievedAt', start, end);
  }
  return ids;
}

export function validateObservations(snapshot, observations, now) {
  requireValue(Array.isArray(observations), 'observations must be an array');
  requireValue(now instanceof Date && Number.isFinite(now.getTime()), 'Validation clock must be a valid Date');
  const start = timestamp(snapshot.startedAt, 'snapshot.startedAt');
  const end = {milliseconds: now.getTime(), remainder: ''};
  requireValue(compareTimestamps(start, end) <= 0, 'Refresh start cannot exceed the validation clock');
  const remaining = new Set(snapshot.items.map(item => item.watchKey));
  const seen = new Set();
  for (const observation of observations) {
    requireKeys(observation, ['watchKey', 'checkedAt', 'outcome', 'attemptedUrls', 'identity', 'fields', 'sources', 'reason'], 'observation');
    const {watchKey, checkedAt, outcome, attemptedUrls, identity, fields, sources, reason} = observation;
    requireValue(!seen.has(watchKey), 'Duplicate observation for watch key');
    requireValue(remaining.delete(watchKey), 'Unexpected observation watch key');
    seen.add(watchKey);
    inWindow(checkedAt, 'checkedAt', start, end);
    requireValue(typeof outcome === 'string' && Object.hasOwn(outcomes, outcome), 'Unsupported observation outcome');
    requireValue(Array.isArray(attemptedUrls) && attemptedUrls.length > 0,
      'attemptedUrls must contain at least one attempted HTTP(S) URL');
    for (const url of attemptedUrls) httpUrl(url, 'attemptedUrls');
    const ids = validateSources(sources, start, end);
    if (outcome === 'verified') requireValue(ids.size > 0, 'Verified observation requires sources');
    requireKeys(identity, ['explanation', 'sourceIds'], 'identity');
    validateReferences(identity.sourceIds, ids, 'identity');

    if (outcome === 'verified') {
      requireValue(reason === null, 'Verified observation reason must be null');
      requireValue(nonempty(identity.explanation) && identity.sourceIds.length > 0,
        'Verified identity needs an explanation and supporting sources');
      validateFields(fields, ids);
    } else {
      requireValue(fields === null, 'Unverified observation fields must be null');
      requireValue(nonempty(reason), 'Unverified observation needs a reason');
      requireValue(identity.explanation === null || typeof identity.explanation === 'string',
        'Unverified identity explanation must be text or null');
    }
  }
  requireValue(remaining.size === 0, `Missing observations for watch keys ${[...remaining].join(', ')}`);
}

const normalized = value => value.trim().replace(/\s+/g, ' ').toLowerCase();

function priceDifferences(previous, current) {
  const gaps = [];
  if (previous.currency !== current.currency) gaps.push('currencies differ');
  if (previous.basis !== current.basis) gaps.push('price bases differ');
  if (previous.category === null || current.category === null) gaps.push('ticket category is missing');
  else if (normalized(previous.category) !== normalized(current.category)) gaps.push('ticket categories differ');
  if (previous.fees === 'unknown' || current.fees === 'unknown') gaps.push('fee inclusion is unknown');
  else if (previous.fees !== current.fees) gaps.push('fee inclusion differs');
  return gaps;
}

function compareKnown(entry, item, observation, result) {
  const {field, previous, current} = entry;
  if (field === 'price') {
    const gaps = priceDifferences(previous.fact, current.fact);
    if (gaps.length) {
      result.gaps.push({...entry, reason: `Price comparison unavailable because ${gaps.join(', ')}`});
    } else {
      const delta = (cents(current.fact.amount) - cents(previous.fact.amount)) / 100;
      if (delta === 0) result.unchanged.push({...entry, reason: 'Verified price matched the baseline'});
      else result.changes.push({...entry, reason: 'Comparable ticket price changed', delta});
    }
    return;
  }

  let before = previous.fact.value;
  let after = current.fact.value;
  if (field === 'venue') {
    before = normalized(before);
    after = normalized(after);
  } else if (field === 'timezone') {
    before = resolvedTimezone(before);
    after = resolvedTimezone(after);
  }
  if (field === 'showTime') {
    const timezoneBaseline = item.baseline.timezone;
    const previousTimezone = timezoneBaseline.fact.value;
    const currentTimezone = observation.fields.timezone.value;
    if (previousTimezone === null || currentTimezone === null) {
      result.gaps.push({...entry, reason: 'Show time comparison needs a verified timezone for both times'});
      return;
    }
    if (previous.checkedAt !== timezoneBaseline.checkedAt || !isDeepStrictEqual(previous.origin, timezoneBaseline.origin)) {
      result.gaps.push({...entry, reason: 'The prior show time and timezone were verified in different checks and need evidence from the same check'});
      return;
    }
    if (resolvedTimezone(previousTimezone) !== resolvedTimezone(currentTimezone)) {
      result.changes.push({...entry, reason: `Show time timezone changed from ${previousTimezone} to ${currentTimezone}`});
      return;
    }
  }
  if (before === after) result.unchanged.push({...entry, reason: 'Verified value matched the baseline'});
  else result.changes.push({...entry, reason: 'Verified value changed'});
}

function compare(item, observation, origin) {
  const verified = observation.outcome === 'verified';
  const result = {
    watchKey: item.watchKey, changes: [], newlyVerified: [], gaps: [], unchanged: [],
    lastVerifiedAt: verified ? observation.checkedAt : item.lastVerifiedAt,
    lastAttemptAt: observation.checkedAt,
  };
  for (const field of fieldNames) {
    const previous = structuredClone(item.baseline[field]);
    if (!verified) {
      result.gaps.push({field, previous, current: null, reason: observation.reason});
      continue;
    }
    const current = captureField(observation.fields[field], observation.sources, observation.checkedAt, origin);
    const entry = {field, previous, current};
    if (!known(field, current.fact)) result.gaps.push({...entry, reason: current.fact.unknownReason});
    else if (!known(field, previous.fact)) result.newlyVerified.push({...entry, reason: 'No prior verified value'});
    else compareKnown(entry, item, observation, result);
  }
  return result;
}

export function compareItem(item, observation) {
  return compare(item, observation, null);
}

const htmlEntities = {'<': '&lt;', '>': '&gt;', '&': '&amp;'};
const escapeText = value => String(value).replace(/[\p{Cc}\p{Cf}]/gu, '')
  .replace(/[<>&\\`*_{}\[\]()#+.!|~\-]/g, character => htmlEntities[character] ?? `\\${character}`);

function link(value) {
  const url = httpUrl(value, 'Report link');
  const destination = url.href.replace(/\(/g, '%28').replace(/\)/g, '%29').replace(/\\/g, '%5C').replace(/&/g, '&amp;');
  return `[${escapeText(value)}](${destination})`;
}

function fieldValue(field, fact) {
  if (!known(field, fact)) return `Unknown — ${escapeText(fact.unknownReason)}`;
  if (field === 'ticketUrl') return link(fact.value);
  if (field !== 'price') return escapeText(fact.value);
  return `${fact.currency} ${fact.amount} (${fact.basis}, ${escapeText(fact.category ?? 'category unknown')}, fees ${fact.fees})`;
}

function renderItem(item, observation, comparison) {
  const sources = new Map();
  function sourceLabel(source) {
    const key = JSON.stringify([source.id, source.url, source.retrievedAt, source.excerpt]);
    if (!sources.has(key)) sources.set(key, {source, label: `Source ${sources.size + 1}`});
    return sources.get(key).label;
  }
  observation.sources.forEach(sourceLabel);

  function renderField(field, record) {
    const provenance = typeof record.origin === 'string'
      ? `checked ${record.checkedAt}, refresh ${escapeText(record.origin)}`
      : `discovery started ${record.checkedAt}, original evidence`;
    const references = record.sources.map(sourceLabel).join(', ');
    return `${fieldValue(field, record.fact)} (${provenance}${references ? `, ${references}` : ''})`;
  }

  const lines = [
    `## ${escapeText(item.artist)}`, '',
    `- Interest — ${escapeText(item.decision.status)}`,
    `- Original input — ${escapeText(item.original.inputPath)}`,
    `- Original output — ${escapeText(item.original.outputPath)}`,
    `- Latest successful verification — ${comparison.lastVerifiedAt ?? 'None'}`,
    `- Latest attempt — ${comparison.lastAttemptAt}`,
    `- Outcome — ${outcomes[observation.outcome]}${observation.reason ? ` — ${escapeText(observation.reason)}` : ''}`,
  ];
  if (observation.identity.explanation) {
    const identityLabels = observation.sources.filter(source => observation.identity.sourceIds.includes(source.id)).map(sourceLabel);
    const references = identityLabels.length ? ` (${identityLabels.join(', ')})` : '';
    lines.push(`- Identity — ${escapeText(observation.identity.explanation)}${references}`);
  }
  lines.push(`- Attempted URLs — ${observation.attemptedUrls.map(link).join(', ')}`);

  for (const [title, entries] of [
    ['Changes', comparison.changes], ['Newly verified', comparison.newlyVerified],
    ['Verification gaps', comparison.gaps], ['Verified unchanged', comparison.unchanged],
  ]) {
    if (entries.length === 0) continue;
    lines.push('', `### ${title}`, '');
    for (const entry of entries) {
      const {field, previous, current, reason, delta} = entry;
      const difference = delta === undefined ? '' : ` (${delta > 0 ? '+' : ''}${delta} ${current.fact.currency})`;
      const explanation = observation.outcome === 'verified' ? ` — ${escapeText(reason)}` : '';
      lines.push(`- ${fieldLabels[field]}${difference}${explanation}`,
        `  - Previous — ${renderField(field, previous)}`,
        `  - Current — ${current ? renderField(field, current) : 'Unverified'}`);
    }
  }

  if (sources.size) {
    lines.push('', '### Sources', '');
    for (const {source, label} of sources.values()) {
      lines.push(`- ${label} (${escapeText(source.id)}) — ${link(source.url)} (retrieved ${source.retrievedAt}) — ${escapeText(source.excerpt)}`);
    }
  }
  return lines;
}

export function buildDraft(snapshot, observations, now) {
  validateObservations(snapshot, observations, now);
  const inputHash = hash({snapshot, observations});
  const byKey = new Map(observations.map(observation => [observation.watchKey, observation]));
  const lines = [
    '# Concert watchlist refresh', '',
    `- Refresh — ${escapeText(snapshot.id)}`,
    `- Started — ${snapshot.startedAt}`,
    `- Input hash — ${inputHash}`,
    `- Tracked shows — ${snapshot.items.length}`,
    `- Excluded shows — ${snapshot.excluded.length}`,
  ];
  if (snapshot.excluded.length) {
    lines.push('', '## Exclusions', '');
    for (const item of snapshot.excluded) {
      lines.push(`- ${escapeText(item.artist)} (${escapeText(item.runId)}) — ${escapeText(item.reason)}`);
    }
  }

  const comparisons = snapshot.items.map(item => {
    const observation = byKey.get(item.watchKey);
    const result = compare(item, observation, snapshot.id);
    lines.push('', ...renderItem(item, observation, result));
    return result;
  });
  // Normalize lone surrogates before review so UTF-8 storage preserves the approved report.
  const markdown = `${lines.join('\n')}\n`.toWellFormed();
  return {inputHash, comparisons, markdown};
}
