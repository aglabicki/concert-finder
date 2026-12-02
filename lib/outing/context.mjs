import {baseItem, captureField, readCompleted} from '../watchlist/evidence.mjs';
import {createFiles, hash} from '../watchlist/files.mjs';
import {validateObservations} from '../watchlist/model.mjs';
import {createWatchlistStore} from '../watchlist/store.mjs';

export function requireValue(condition, message) {
  if (!condition) throw new Error(message);
}

export function exactKeys(value, names, label) {
  requireValue(value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === names.length && names.every(name => Object.hasOwn(value, name)),
  `${label} must have exactly these keys: ${names.join(', ')}`);
}

export function validId(id) {
  return typeof id === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id);
}

export function canonicalInstant(value) {
  return typeof value === 'string' && /^\d{4}-/.test(value) && Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString() === value;
}

function practicalSources(records, createdAt, now) {
  requireValue(Array.isArray(records), 'sources must be an array');
  const ids = new Set();
  for (const record of records) {
    exactKeys(record, ['id', 'url', 'retrievedAt', 'excerpt'], 'practical source');
    const {id, url, retrievedAt, excerpt} = record;
    requireValue(typeof id === 'string' && id.trim() && !ids.has(id), 'Invalid or duplicate practical source ID');
    ids.add(id);
    requireValue(typeof excerpt === 'string' && excerpt.trim(), 'Practical source needs an excerpt');
    requireValue(typeof url === 'string' && URL.canParse(url) && ['http:', 'https:'].includes(new URL(url).protocol),
      'Practical source needs an HTTP(S) URL');
    const stamp = typeof retrievedAt === 'string' && retrievedAt.match(
      /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.(\d+))?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/,
    );
    const time = Date.parse(retrievedAt);
    const civil = stamp && new Date(`${stamp[1]}T00:00:00Z`);
    requireValue(stamp && Number.isFinite(civil.getTime()) && civil.toISOString().slice(0, 10) === stamp[1] &&
      time >= Date.parse(createdAt) && time <= now.getTime() &&
      (time < now.getTime() || !/[1-9]/.test((stamp[2] ?? '').slice(3))),
    'Practical source retrievedAt must be a real timestamp between request creation and the validation clock');
  }
}

function readHistory(root, watchKey) {
  const files = createFiles(root);
  const watchlist = createWatchlistStore(root);
  const history = [];
  for (const id of files.list('watchlist', 'history').sort()) {
    const parts = ['watchlist', 'history', id];
    if (!files.exists(...parts, 'complete.json')) continue;
    const saved = watchlist.show(id);
    const refresh = files.readJson(...parts, 'refresh.json');
    const receipt = files.readJson(...parts, 'complete.json');
    requireValue(hash(refresh) === saved.refreshHash &&
      hash(receipt) === hash({id, refreshHash: saved.refreshHash, reportHash: saved.reportHash}),
    `Saved watchlist evidence changed for ${id}`);
    validateObservations(refresh.snapshot, refresh.observations, new Date(refresh.completedAt));
    const observation = refresh.observations.find(record => record.watchKey === watchKey);
    if (observation) history.push({id, completedAt: refresh.completedAt, observation, receipt});
  }
  return history.sort((a, b) => Date.parse(a.completedAt) - Date.parse(b.completedAt) || a.id.localeCompare(b.id));
}

// IDs inside each evidence file are local to that file. Keep the original bytes
// represented by the references while assigning stable IDs to the working copies.
function normalizeSources(records, prefix, origin, pool) {
  const ids = new Map();
  const sources = records.map(source => {
    const id = prefix === 'saved' ? `saved-${hash(source)}` : `${prefix}-${source.id}`;
    ids.set(source.id, id);
    const normalized = {...source, id};
    if (!pool.has(id)) pool.set(id, {...normalized, origins: []});
    pool.get(id).origins.push(origin);
    return normalized;
  });
  return {ids, sources};
}

function rewrite(record, ids) {
  return {...record, sourceIds: record.sourceIds.map(id => ids.get(id))};
}

function normalizedOriginal(entry, pool) {
  const input = structuredClone(entry.input);
  const candidate = input.candidate;
  const {ids, sources} = normalizeSources(candidate.sources, 'saved',
    {kind: 'discovery', id: entry.runId, checkedAt: entry.startedAt}, pool);
  candidate.sources = sources;
  for (const [name, record] of Object.entries(candidate)) {
    if (Array.isArray(record?.sourceIds)) candidate[name] = rewrite(record, ids);
  }
  for (const [name, row] of Object.entries(candidate.costs)) candidate.costs[name] = rewrite(row, ids);
  return input;
}

function normalizeObservation(observation, prefix, origin, pool) {
  const {ids, sources} = normalizeSources(observation.sources, prefix, origin, pool);
  const fields = observation.fields && Object.fromEntries(Object.entries(observation.fields).map(
    ([name, fact]) => [name, rewrite(fact, ids)],
  ));
  return {...observation, identity: rewrite(observation.identity, ids), fields, sources};
}

// Date.parse handles offsets but drops sub-millisecond digits. Use the remaining
// digits for equality and ordering, after trimming insignificant zeros.
export function subMillisecondDigits(value) {
  return (value.match(/\.(\d+)(?:Z|[+-]\d{2}:\d{2})$/)?.[1] ?? '').slice(3).replace(/0+$/, '');
}

function compareInstants(a, b) {
  const milliseconds = Date.parse(a) - Date.parse(b);
  if (milliseconds) return milliseconds;
  const left = subMillisecondDigits(a);
  const right = subMillisecondDigits(b);
  return (left > right) - (left < right);
}

function latestInstant(a, b) {
  return a === null || compareInstants(b, a) > 0 ? b : a;
}

function fieldInstant(record) {
  // Original checkedAt records when discovery STARTED, not when its evidence
  // was retrieved. Use only this field's supporting sources for ordering and
  // leave the original provenance untouched for reports and frozen plans.
  if (record.origin?.runId && record.sources.length) {
    return record.sources.reduce((latest, source) => latestInstant(latest, source.retrievedAt), null);
  }
  return record.checkedAt;
}

const known = (name, fact) => (name === 'price' ? fact.amount : fact.value) !== null;
const inactive = fact => ['cancelled', 'postponed'].includes(fact.value);

function foldFields(item, fields, dateChecks) {
  const checkedDate = fields.date.fact.value;
  if (checkedDate !== null) dateChecks.push(fields.date);
  for (const [name, record] of Object.entries(fields)) {
    const {fact} = record;
    if (!known(name, fact)) continue;
    const previous = item.baseline[name];
    const order = known(name, previous.fact) ? compareInstants(fieldInstant(record), fieldInstant(previous)) : 1;
    if (order < 0 || (order === 0 && name === 'availability' && inactive(previous.fact) && !inactive(fact))) continue;
    item.baseline[name] = name === 'showTime' ? {...record, checkedDate} : record;
  }
}

function foldObservation(item, observation, origin, dateChecks) {
  item.lastAttemptAt = latestInstant(item.lastAttemptAt, observation.checkedAt);
  if (observation.outcome !== 'verified') return;
  item.lastVerifiedAt = latestInstant(item.lastVerifiedAt, observation.checkedAt);
  const records = Object.fromEntries(Object.entries(observation.fields).map(([name, fact]) =>
    [name, captureField(fact, observation.sources, observation.checkedAt, origin)]));
  foldFields(item, records, dateChecks);
}

function clockAppliesToDate({date, showTime}, dateChecks) {
  const otherDates = dateChecks.filter(record => record.fact.value !== date.fact.value);
  if (otherDates.length === 0) return true;
  // A return to a previously advertised date still needs a new clock check.
  return showTime.checkedDate === date.fact.value && otherDates.every(record =>
    compareInstants(fieldInstant(showTime), fieldInstant(record)) > 0);
}

export function resolveContext(root, request, now) {
  const {watchKey, createdAt} = request;
  requireValue(validId(watchKey), 'Invalid watch key');
  requireValue(now instanceof Date && Number.isFinite(now.getTime()) && canonicalInstant(createdAt) &&
    Date.parse(createdAt) <= now.getTime(), 'Invalid request creation time or validation clock');
  const entries = readCompleted(root).filter(record => record.eventId === watchKey);
  const entry = entries.at(-1);
  requireValue(entry, `No completed discovery for watch key ${watchKey}`);
  requireValue(entry.output.decision.status !== 'pass', 'Latest human decision is pass');
  const pool = new Map();
  const originals = entries.map(record => ({...record, input: normalizedOriginal(record, pool)}));
  const originalInput = originals.at(-1).input;
  const discoveries = originals.map(baseItem);
  const latest = discoveries.at(-1);
  const item = {...latest, baseline: {...latest.baseline}};
  const dateChecks = [];
  for (const discovery of discoveries) foldFields(item, discovery.baseline, dateChecks);
  const saved = readHistory(root, watchKey);
  const history = saved.map(({id, completedAt, observation}) => ({
    snapshot: {id}, completedAt, observations: [normalizeObservation(observation, 'saved',
      {kind: 'watchlist', id, checkedAt: observation.checkedAt}, pool)],
  }));
  for (const refresh of history) foldObservation(item, refresh.observations[0], refresh.snapshot.id, dateChecks);
  let fresh = null;
  if (request.observation !== null) {
    validateObservations({startedAt: createdAt, items: [item]}, [request.observation], now);
    const origin = {kind: 'outing research', id: request.id, checkedAt: request.observation.checkedAt};
    fresh = normalizeObservation(request.observation, 'research', origin, pool);
    foldObservation(item, fresh, {requestId: request.id}, dateChecks);
  }
  item.clockAppliesToDate = clockAppliesToDate(item.baseline, dateChecks);
  practicalSources(request.sources, createdAt, now);
  for (const source of request.sources) {
    normalizeSources([source], 'plan', {kind: 'practical', id: request.id, checkedAt: source.retrievedAt}, pool);
  }
  const references = {
    original: item.original,
    discoveries: discoveries.map(discovery => ({...discovery.original, price: discovery.baseline.price.fact})),
    history: saved.map(({id, completedAt, observation, receipt}, index) => ({
      id, completedAt, checkedAt: observation.checkedAt, outcome: observation.outcome, reason: observation.reason,
      price: history[index].observations[0].fields?.price ?? null,
      refreshHash: receipt.refreshHash, receiptHash: hash(receipt),
    })),
    fresh,
  };
  const context = {item, originalInput, sources: [...pool.values()], references};
  return {...context, contextHash: hash(context)};
}
