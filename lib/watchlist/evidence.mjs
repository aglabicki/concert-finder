import {isDeepStrictEqual} from 'node:util';
import {calculate, eventId, validateProfile} from '../model.mjs';
import {createFiles, hash} from './files.mjs';

const decisionStatuses = ['interested', 'maybe', 'pass'];
const availabilityValues = ['available', 'sold-out', 'cancelled', 'postponed'];
const baseFactNames = ['date', 'showTime', 'timezone', 'venue', 'ticketUrl', 'availability'];
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const validId = value => typeof value === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value);
const nonempty = value => typeof value === 'string' && value.trim().length > 0;

function requireEvidence(condition, message) {
  if (!condition) throw new Error(message);
}

function completedEvents(manifest, runId) {
  requireEvidence(validId(runId) && manifest.id === runId, `Invalid or mismatched run ID: ${runId}`);
  const {startedAt} = manifest;
  const startedTime = typeof startedAt === 'string' ? Date.parse(startedAt) : NaN;
  requireEvidence(Number.isFinite(startedTime) && new Date(startedTime).toISOString() === startedAt,
    `Invalid start timestamp for ${runId}`);
  validateProfile(manifest.profileSnapshot);
  requireEvidence(isRecord(manifest.dateRange), `Missing date range for ${runId}`);
  validateProfile({...manifest.profileSnapshot, dateRange: manifest.dateRange});

  const {eventIds, inputHashes} = manifest.ingestion ?? {};
  requireEvidence(Array.isArray(eventIds) && eventIds.every(validId), `Invalid event IDs for ${runId}`);
  requireEvidence(new Set(eventIds).size === eventIds.length, `Duplicate event IDs for ${runId}`);
  requireEvidence(isRecord(inputHashes) && Object.keys(inputHashes).length === eventIds.length &&
    eventIds.every(event => Object.hasOwn(inputHashes, event)), `Invalid ingestion input hashes for ${runId}`);
  requireEvidence(manifest.counts?.savedInputs === eventIds.length, `Incorrect saved input count for ${runId}`);
  requireEvidence(manifest.counts?.savedOutputs === eventIds.length, `Incorrect saved output count for ${runId}`);

  return eventIds;
}

function validateOutput(output, candidate, label) {
  const {decision, assessment} = output;
  requireEvidence(isRecord(decision) && decisionStatuses.includes(decision.status) &&
    typeof decision.feedback === 'string', `Invalid human decision for ${label}`);

  requireEvidence(isRecord(assessment) && decisionStatuses.includes(assessment.recommendation) &&
    nonempty(assessment.musicFit), `Invalid assessment for ${label}`);
  for (const field of ['tradeoffs', 'uncertainties']) {
    requireEvidence(Array.isArray(assessment[field]) && assessment[field].every(nonempty),
      `Invalid assessment ${field} for ${label}`);
  }
  const sourceIds = new Set(candidate.sources.map(source => source.id));
  requireEvidence(Array.isArray(assessment.sourceIds) && assessment.sourceIds.every(id => sourceIds.has(id)),
    `Invalid assessment sources for ${label}`);
}

function readEntry(files, manifest, event) {
  const {id: runId, startedAt} = manifest;
  const label = `${runId}/${event}`;
  const inputParts = ['examples', `${runId}-${event}`, 'input.json'];
  const outputParts = ['examples', `${runId}-${event}`, 'output.json'];
  const input = files.readJson(...inputParts);
  const output = files.readJson(...outputParts);
  const inputHash = hash(input);

  requireEvidence(inputHash === manifest.ingestion.inputHashes[event], `Ingestion input hash mismatch for ${label}`);
  requireEvidence(input?.runId === runId && input.eventId === event, `Input run/event ID mismatch for ${label}`);
  requireEvidence(output?.runId === runId && output.eventId === event, `Output run/event ID mismatch for ${label}`);
  requireEvidence(output.inputHash === inputHash, `Output input hash mismatch for ${label}`);
  requireEvidence(isDeepStrictEqual(input.profileSnapshot, manifest.profileSnapshot), `Input profile mismatch for ${label}`);
  requireEvidence(isDeepStrictEqual(input.dateRange, manifest.dateRange), `Input date range mismatch for ${label}`);
  requireEvidence(eventId(input.candidate) === event, `Recomputed event ID mismatch for ${label}`);
  const calculated = calculate(input.candidate, input.profileSnapshot, input.dateRange);
  requireEvidence(isDeepStrictEqual(input.calculated, calculated), `Invalid calculated input for ${label}`);
  requireEvidence(isDeepStrictEqual(output.calculated, calculated), `Invalid calculated output for ${label}`);
  validateOutput(output, input.candidate, label);

  return {
    runId, eventId: event, startedAt, input, output,
    inputPath: inputParts.join('/'), outputPath: outputParts.join('/'), inputHash, outputHash: hash(output),
  };
}

export function readCompleted(root) {
  const files = createFiles(root);
  const entries = [];
  for (const name of files.list('runs')) {
    if (!name.endsWith('.json')) continue;
    const manifest = files.readJson('runs', name);
    if (manifest?.phase !== 'complete') continue;

    const runId = name.slice(0, -'.json'.length);
    for (const event of completedEvents(manifest, runId)) {
      entries.push(readEntry(files, manifest, event));
    }
  }
  return entries.sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt) ||
    a.runId.localeCompare(b.runId) || a.eventId.localeCompare(b.eventId));
}

export function captureField(fact, sources, checkedAt, origin) {
  const supporting = sources.filter(source => fact.sourceIds.includes(source.id));
  return {fact: structuredClone(fact), sources: structuredClone(supporting), checkedAt, origin};
}

function baseAvailability({value, sourceIds, unknownReason}) {
  if (value === null || availabilityValues.includes(value)) return {value, sourceIds, unknownReason};
  if (/^(?:sold-out|sold out|soldout)$/.test(value.trim().toLowerCase())) {
    return {value: 'sold-out', sourceIds, unknownReason: null};
  }
  return {value: null, sourceIds: [], unknownReason: 'Base evidence has no canonical availability value'};
}

function basePrice(ticket) {
  const {amount, currency, basis, sourceIds, unknownReason} = ticket;
  if (amount === null || sourceIds.length === 0) {
    return {
      amount: null, currency, basis: 'unknown', category: null, fees: 'unknown', sourceIds: [],
      unknownReason: unknownReason ?? 'Base ticket price has no supporting source',
    };
  }
  return {amount, currency, basis, category: null, fees: 'unknown', sourceIds, unknownReason};
}

export function baseItem(entry) {
  const {eventId, runId, input, output, startedAt, inputPath, outputPath, inputHash, outputHash} = entry;
  const {candidate} = input;
  const original = {runId, eventId, inputPath, outputPath, inputHash, outputHash};
  const facts = baseFactNames.map(name => {
    if (name === 'availability') return [name, baseAvailability(candidate.availability)];
    const {value, sourceIds, unknownReason} = candidate[name];
    return [name, {value, sourceIds, unknownReason}];
  });
  facts.push(['price', basePrice(candidate.costs.ticket)]);

  const baseline = Object.fromEntries(facts.map(([name, fact]) => [name,
    captureField(fact, candidate.sources, startedAt, original),
  ]));
  const {status, feedback} = output.decision;

  return {
    watchKey: eventId, artist: candidate.artist.value, decision: {status, feedback}, original, baseline,
    lastVerifiedAt: null, lastAttemptAt: null,
  };
}
