import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {createFiles, hash} from '../watchlist/files.mjs';
import {buildCalendar, calculateTiming} from './calendar.mjs';
import {calculateCosts, formatMoney, toCents} from './costs.mjs';
import {canonicalInstant, exactKeys, requireValue, resolveContext, subMillisecondDigits, validId} from './context.mjs';

const categories = ['ticket', 'fees', 'transport', 'parking', 'food', 'lodging'];
const requestParts = id => ['outings', 'requests', `${id}.json`];
const planParts = (key, name) => ['outings', 'plans', key, name];
const validHash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const requestKeys = ['version', 'id', 'createdAt', 'watchKey', 'settings', 'costs', 'travel', 'eventConfirmation', 'observation', 'sources'];

function validateRequest(request, id) {
  exactKeys(request, requestKeys, 'request');
  requireValue(request.version === 1 && validId(id) && request.id === id, 'Invalid request version or ID');
  exactKeys(request.settings, ['budget', 'currency', 'originTimezone', 'bufferMinutes', 'durationMinutes'], 'settings');
  const confirmation = request.eventConfirmation;
  if (confirmation === null) return;
  exactKeys(confirmation, ['date', 'showTime', 'timezone', 'assumption'], 'eventConfirmation');
  const {date, showTime, timezone, assumption} = confirmation;
  const day = new Date(`${date}T00:00:00Z`);
  requireValue(typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) && !date.startsWith('0000') &&
    Number.isFinite(day.getTime()) && day.toISOString().slice(0, 10) === date &&
    typeof showTime === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(showTime), 'Invalid eventConfirmation date or time');
  requireValue(typeof timezone === 'string' && /^[A-Za-z][A-Za-z0-9_+/-]*$/.test(timezone), 'Invalid eventConfirmation timezone');
  new Intl.DateTimeFormat('en', {timeZone: timezone});
  requireValue(typeof assumption === 'string' && assumption.trim(), 'eventConfirmation requires a human confirmation statement');
}

function initialCosts(item, currency) {
  const costs = Object.fromEntries(categories.map(category => [category, {
    amount: null, currency, basis: 'unknown', sourceIds: [], assumption: null,
    unknownReason: `No ${category} amount supplied for this outing.`,
  }]));
  const price = item.baseline.price.fact;
  if (price.amount !== null && price.currency !== currency) {
    costs.ticket.unknownReason = `Saved quote is in ${price.currency}; no compatible ${currency} quote supplied.`;
  } else if (price.amount !== null) {
    costs.ticket = {amount: price.amount, currency, basis: price.basis === 'exact' ? 'sourced' : price.basis,
      sourceIds: [...price.sourceIds], assumption: null, unknownReason: null};
    if (price.fees === 'included') costs.fees = {...costs.fees, basis: 'included', sourceIds: [...price.sourceIds], unknownReason: null};
  }
  return costs;
}

function eventFor(item, confirmation) {
  const {baseline} = item;
  const event = {artist: item.artist, status: baseline.availability.fact.value};
  for (const name of ['date', 'showTime', 'timezone', 'venue', 'ticketUrl']) event[name] = baseline[name].fact.value;
  const {showTime, timezone} = baseline;
  if (!item.clockAppliesToDate) event.showTime = null;
  event.timingPaired = showTime.checkedAt === timezone.checkedAt && isDeepStrictEqual(showTime.origin, timezone.origin);
  if (confirmation) {
    requireValue(!event.date || event.date === confirmation.date,
      'Confirmed date differs from the tracked show. A reschedule needs same-performance event evidence.');
    for (const name of ['date', 'showTime', 'timezone']) event[name] = confirmation[name];
    event.timingPaired = true;
  }
  return event;
}

function escapeMd(value) {
  const entities = {'<': '&lt;', '>': '&gt;', '&': '&amp;'};
  return String(value).toWellFormed().replace(/[\p{Cc}\p{Cf}]/gu, ' ')
    .replace(/[<>&\\`*_{}\[\]()#+!|~]/g, ch => entities[ch] ?? `\\${ch}`);
}

function sourceLink(source) {
  const url = new URL(source.url).href.replace(/[()<>\\]/g, character =>
    `%${character.charCodeAt(0).toString(16).toUpperCase()}`).replace(/&/g, '&amp;');
  return `[${escapeMd(source.id)}](${url})`;
}

function describeResearch({item, references}) {
  const {fresh} = references;
  const notes = [];
  if (fresh === null) notes.push('No fresh event check supplied for this outing. Saved facts retain their original check dates.');
  else {
    notes.push(`Outing event check ${fresh.checkedAt} — ${fresh.outcome}. ${fresh.reason ?? fresh.identity.explanation}`);
    notes.push(`Attempted URLs — ${fresh.attemptedUrls.join(', ')}`);
    if (fresh.outcome === 'verified') {
      for (const [name, fact] of Object.entries(fresh.fields)) {
        if (fact.unknownReason) notes.push(`Current ${name} unverified — ${fact.unknownReason}. Prior known facts are retained.`);
      }
    } else notes.push('The outing check did not verify this performance. Prior known facts are retained.');
  }
  for (const ref of references.history) {
    notes.push(`Saved watchlist check ${ref.checkedAt} — ${ref.outcome}${ref.reason ? `: ${ref.reason}` : ''}.`);
  }
  for (const [name, record] of Object.entries(item.baseline)) {
    const {fact, checkedAt, origin} = record;
    const value = name === 'price' && fact.amount !== null
      ? `${formatMoney(fact.currency, toCents(fact.amount))} (${fact.basis}, ${fact.category ?? 'category unknown'}, fees ${fact.fees})`
      : fact.value ?? `unknown (${fact.unknownReason})`;
    const label = typeof origin === 'string' ? 'watchlist check' : origin.requestId ? 'outing check' : 'discovery started';
    notes.push(`${name} — ${value}; ${label} ${checkedAt}${fact.sourceIds.length ? `; ${fact.sourceIds.join(', ')}` : ''}`);
  }
  return notes;
}

function matchesQuote(ticket, price) {
  return ticket.amount !== null && price.amount !== null && price.currency === ticket.currency &&
    toCents(price.amount) === toCents(ticket.amount) &&
    (price.basis === 'exact' ? 'sourced' : price.basis) === ticket.basis &&
    price.sourceIds.some(id => ticket.sourceIds.includes(id));
}

function citationUrl(url) {
  // Decode unreserved characters and keep reserved characters escaped.
  return new URL(url).href.replace(/%([\da-f]{2})/gi, (escape, hex) => {
    const character = String.fromCharCode(Number.parseInt(hex, 16));
    return /^[A-Za-z0-9._~-]$/.test(character) ? character : escape.toUpperCase();
  });
}

function structuredQuotes({discoveries, history, fresh}, sources) {
  // A practical citation can copy structured evidence under a new ID.
  // Compare citation identity for quote terms and preserve the saved provenance.
  const groups = new Map();
  const equivalentIds = new Map();
  for (const {id, url, retrievedAt, excerpt} of sources) {
    const key = JSON.stringify([citationUrl(url), Date.parse(retrievedAt), subMillisecondDigits(retrievedAt), excerpt]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(id);
    equivalentIds.set(id, groups.get(key));
  }
  return [...discoveries.map(record => record.price), ...history.map(record => record.price), fresh?.fields?.price]
    .filter(price => price?.amount != null)
    .map(price => ({...price, sourceIds: price.sourceIds.flatMap(id => equivalentIds.get(id))}));
}

function validateTicketQuote(ticket, quotes) {
  if (!['sourced', 'lower-bound'].includes(ticket.basis)) return;
  if (ticket.sourceIds.every(id => quotes.some(price => price.sourceIds.includes(id)))) {
    requireValue(quotes.some(price => matchesQuote(ticket, price)),
      'Ticket amount, currency and basis need a matching ticket quote or independent evidence for another offer');
  }
}

// A structured fee term belongs to its specific ticket quote. Other supporting
// sources (for example a venue fee policy) and human assumptions remain usable.
function validateFeeTerms({ticket, fees}, structured) {
  const quotes = structured.filter(price => price.fees !== 'unknown');

  if (fees.basis === 'included' && !fees.assumption?.trim()) {
    const attached = quotes.filter(price => price.sourceIds.some(id => fees.sourceIds.includes(id)));
    if (attached.length && fees.sourceIds.every(id => attached.some(price => price.sourceIds.includes(id)))) {
      requireValue(attached.some(price => price.fees === 'included' && matchesQuote(ticket, price)),
        'Fee inclusion evidence is for a different ticket quote or explicitly excludes fees');
    }
  }
  if (fees.amount > 0) {
    const selected = quotes.filter(price => matchesQuote(ticket, price));
    if (selected.length && selected.every(price => price.fees === 'included') &&
      ticket.sourceIds.every(id => selected.some(price => price.sourceIds.includes(id)))) {
      throw new Error('This ticket quote already includes fees; a separate mandatory fee would be counted twice');
    }
  }
}

function render(request, context, now) {
  const {item, sources} = context;
  const {settings, travel, eventConfirmation} = request;
  const costs = calculateCosts(request.costs, settings.budget, settings.currency, sources);
  const structured = structuredQuotes(context.references, sources);
  validateTicketQuote(request.costs.ticket, structured);
  validateFeeTerms(request.costs, structured);
  const sourceMap = new Map(sources.map(source => [source.id, source]));
  const event = eventFor(item, eventConfirmation);
  const timing = calculateTiming(event, travel, settings, now);
  if (!item.clockAppliesToDate && !eventConfirmation && item.baseline.showTime.fact.value !== null) {
    timing.warnings.push('The retained clock is historical. The revised performance date needs a confirmed show time and timezone.');
  }
  requireValue(travel.sourceIds.every(id => sourceMap.has(id)), 'Travel has an unresolved source reference');
  const money = cents => formatMoney(settings.currency, cents);
  function sourceNotes(ids, markdown = false) {
    return ids.map(id => {
      const source = sourceMap.get(id);
      const checks = source.origins.map(origin => `${origin.kind} ${origin.checkedAt}`).join(', ');
      const dates = `retrieved ${source.retrievedAt}; ${checks}`;
      return markdown ? `${sourceLink(source)} (${escapeMd(dates)})` : `${id} (${dates})`;
    });
  }
  const research = describeResearch(context);
  const latestPrice = item.baseline.price.fact;
  if (request.costs.ticket.amount !== null && latestPrice.amount !== null && !matchesQuote(request.costs.ticket, latestPrice)) {
    research.push('The scenario ticket row differs from the latest recorded ticket quote. Review the amount and fee terms before export.');
  }
  const quotes = structured.filter(price => matchesQuote(request.costs.ticket, price));
  function costRows(markdown) {
    return costs.rows.map(row => {
      const details = [`${row.category} — ${row.label}`, row.amount === null ? null : money(toCents(row.amount)),
        row.assumption, row.unknownReason].filter(Boolean);
      if (row.category === 'ticket') {
        for (const term of new Set(quotes.map(price => `${price.category ?? 'category unknown'}, fees ${price.fees}`))) {
          details.push(term);
        }
      }
      return [...details.map(detail => markdown ? escapeMd(detail) : detail), ...sourceNotes(row.sourceIds, markdown)].join(' · ');
    });
  }
  const budget = [`Budget per person — ${money(costs.cents.budget)}.`];
  if (!costs.complete) budget.push('Incomplete planning subtotal. Unknown costs or advertised minimums leave the final amount open.');
  if (costs.overBudget) budget.push('The planning subtotal exceeds the entered budget.');
  else if (costs.complete) budget.push('The planning scenario is within the entered budget.');
  budget.push('Final checkout charges may differ.');
  const assumptions = [
    `Travel — ${travel.minutes === null ? 'unknown' : `${travel.minutes} minutes`}. ${[travel.unknownReason, travel.assumption,
      ...sourceNotes(travel.sourceIds)].filter(Boolean).join(' · ')}`,
    `Arrival buffer assumption — ${settings.bufferMinutes} minutes. Origin timezone — ${settings.originTimezone}.`,
    `Calendar duration assumption — ${settings.durationMinutes} minutes. Concert end time is unverified.`,
    'Travel planning uses no live traffic. This plan does not purchase or reserve tickets or confirm attendance.',
  ];
  if (eventConfirmation) assumptions.push(`Human event timing confirmation — ${eventConfirmation.assumption}`);
  const notes = [...budget, ...costRows(false), ...assumptions, ...research];
  const calendar = buildCalendar({uid: `${hash({request, contextHash: context.contextHash})}@concert-finder`,
    stamp: request.createdAt, event, timing, costSummary: costs, notes});
  const lines = [`# Outing plan for ${escapeMd(event.artist)}`, '',
    `Human decision — ${escapeMd(item.decision.status)}. Performance key — ${escapeMd(item.watchKey)}.`, '',
    `Show — ${escapeMd(event.date ?? 'date unknown')} · ${escapeMd(event.showTime ?? 'time unknown')} · ${escapeMd(event.timezone ?? 'timezone unknown')} · ${escapeMd(event.venue ?? 'venue unknown')}`,
    '', `**Status — ${escapeMd(event.status ?? 'inventory unknown')}.**`, '', escapeMd(research[0]),
    '', '## Per-person costs', '', ...costRows(true).map(row => `- ${row}`), '',
    `Sourced subtotal (including any advertised minimums) — ${money(costs.cents.sourcedSubtotal)}.`,
    `Estimated subtotal — ${money(costs.cents.estimatedSubtotal)}.`, `Planning subtotal — ${money(costs.cents.planningSubtotal)}.`,
    ...budget,
    `Unknown categories — ${costs.unknownCategories.join(', ') || 'none'}.`,
    `Advertised minimum categories — ${costs.minimumCategories.join(', ') || 'none'}.`,
    '', '## Timing and assumptions', '',
    `Suggested departure — ${escapeMd(timing.departureLocal ?? 'withheld')}.`,
    `Tentative calendar — ${timing.calendarEligible ? 'available' : 'withheld'}.`, '',
    ...[...assumptions, ...timing.warnings].map(line => `- ${escapeMd(line)}`), '', '## Event evidence', '',
    ...research.slice(1).map(line => `- ${escapeMd(line)}`), '', '## Sources', '',
    ...sources.map(source => `- ${sourceLink(source)} · retrieved ${escapeMd(source.retrievedAt)} · ` +
      `${escapeMd(source.origins.map(o => `${o.kind} ${o.id} (${o.checkedAt})`).join(', '))} · ${escapeMd(source.excerpt)}`)];
  const report = `${lines.join('\n')}\n`.toWellFormed();
  return {report, calendar, timing, costs};
}

function previewKey(request, contextHash, {report, calendar, timing, costs}) {
  return hash({requestHash: hash(request), contextHash, report, calendar, timing, costs});
}

function verifyFrozen(plan, key) {
  exactKeys(plan, ['version', 'approvedAt', 'request', 'context', 'preview'], 'frozen plan');
  const {request, context, preview, approvedAt} = plan;
  const {contextHash, ...body} = context;
  exactKeys(preview, ['id', 'previewHash', 'requestPath', 'report', 'calendar', 'timing', 'costs'], 'frozen preview');
  requireValue(plan.version === 1 && canonicalInstant(approvedAt) && Date.parse(approvedAt) >= Date.parse(request.createdAt) &&
    validId(request.id) && request.id === preview.id && preview.requestPath === requestParts(request.id).join('/') &&
    hash(body) === contextHash && preview.previewHash === key && previewKey(request, contextHash, preview) === key,
  'Frozen plan differs from the approved preview');
}

export function createOutingStore(root, {now = () => new Date()} = {}) {
  const files = createFiles(root, {lockPath: ['outings', '.command-lock']});

  function emptyResearch(watchKey, clock, id) {
    return {id, watchKey, createdAt: clock.toISOString(), observation: null, sources: []};
  }

  function prepared(id, clock) {
    requireValue(validId(id), 'Invalid request ID');
    const request = files.readJson(...requestParts(id));
    validateRequest(request, id);
    const context = resolveContext(root, request, clock);
    const result = render(request, context, clock);
    const preview = {id, previewHash: previewKey(request, context.contextHash, result),
      requestPath: requestParts(id).join('/'), ...result};
    return {request, context, preview};
  }

  function receiptFor(plan) {
    const {id, previewHash, report, calendar} = plan.preview;
    return {version: 1, id, previewHash, planHash: hash(plan), reportHash: hash(report),
      calendarHash: calendar === null ? null : hash(calendar)};
  }

  function show(key) {
    requireValue(validHash(key), 'Invalid approved plan hash');
    const parts = name => planParts(key, name);
    requireValue(files.exists(...parts('complete.json')), 'No complete outing plan for this hash');
    const receipt = files.readJson(...parts('complete.json'));
    const plan = files.readJson(...parts('plan.json'));
    verifyFrozen(plan, key);
    requireValue(isDeepStrictEqual(receipt, receiptFor(plan)), 'Completion receipt differs from the frozen plan');
    const {id, report, calendar} = plan.preview;
    requireValue(files.readText(...parts('report.md')) === report, 'Saved report differs from frozen plan');
    requireValue(calendar === null ? !files.exists(...parts('event.ics')) : files.readText(...parts('event.ics')) === calendar,
      'Saved calendar differs from frozen plan');
    return {id, previewHash: key, approvedAt: plan.approvedAt, planPath: files.path(...parts('plan.json')),
      reportPath: files.path(...parts('report.md')), calendarPath: calendar === null ? null : files.path(...parts('event.ics')),
      receiptPath: files.path(...parts('complete.json')), report, calendar};
  }

  return {
    inspect(watchKey) {
      const clock = now();
      const {item, sources, originalInput, references} = resolveContext(root, emptyResearch(watchKey, clock, null), clock);
      return {item, sources, references, historicalCosts: originalInput.candidate.costs};
    },

    init(watchKey) {
      return files.locked(() => {
        const clock = now();
        const id = `outing-${randomUUID()}`;
        const seed = emptyResearch(watchKey, clock, id);
        const {item, sources, originalInput} = resolveContext(root, seed, clock);
        const profile = originalInput.profileSnapshot;
        const request = {version: 1, ...seed,
          settings: {budget: profile.maxOutingCost, currency: profile.currency, originTimezone: profile.timezone,
            bufferMinutes: 30, durationMinutes: 120},
          costs: initialCosts(item, profile.currency),
          travel: {minutes: null, sourceIds: [], assumption: null, unknownReason: 'No one-way travel duration supplied.'},
          eventConfirmation: null};
        validateRequest(request, id);
        calculateCosts(request.costs, request.settings.budget, profile.currency, sources);
        const parts = requestParts(id);
        requireValue(!files.exists(...parts), 'Request ID already exists');
        files.immutableJson(parts, request);
        return {id, requestPath: files.path(...parts), request, sources};
      });
    },

    preview(id) {
      const {preview} = prepared(id, now());
      return {...preview, requestPath: files.path(...requestParts(id))};
    },

    exportPlan(id, approvedHash) {
      requireValue(validId(id) && validHash(approvedHash), 'Invalid request ID or approval hash');
      return files.locked(() => {
        const parts = name => planParts(approvedHash, name);
        if (files.exists(...parts('complete.json'))) {
          const saved = show(approvedHash);
          requireValue(saved.id === id, 'Approved plan belongs to a different request');
          return saved;
        }
        const clock = now();
        const current = prepared(id, clock);
        requireValue(current.preview.previewHash === approvedHash, 'Approval requires the exact current preview hash');
        let plan = {version: 1, approvedAt: clock.toISOString(), ...current};
        if (files.exists(...parts('plan.json'))) {
          const frozen = files.readJson(...parts('plan.json'));
          verifyFrozen(frozen, approvedHash);
          requireValue(isDeepStrictEqual(frozen, {...plan, approvedAt: frozen.approvedAt}), 'Partial plan differs from approval');
          plan = frozen;
        } else files.immutableJson(parts('plan.json'), plan);
        files.immutableText(parts('report.md'), plan.preview.report);
        if (plan.preview.calendar !== null) files.immutableText(parts('event.ics'), plan.preview.calendar);
        else requireValue(!files.exists(...parts('event.ics')), 'Conflicting calendar in report-only bundle');
        files.immutableJson(parts('complete.json'), receiptFor(plan));
        return show(approvedHash);
      });
    },

    show,
  };
}
