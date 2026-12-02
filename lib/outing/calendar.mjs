import {formatMoney, toCents} from './costs.mjs';

const minuteMs = 60_000;
const searchMinutes = 16 * 60;
const clockTime = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const statuses = ['available', 'sold-out', 'cancelled', 'postponed'];
const travelKeys = ['minutes', 'sourceIds', 'assumption', 'unknownReason'];

function requireValue(condition, message) {
  if (!condition) throw new Error(message);
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function nonblank(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function civilDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000-')) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function showTime(value) {
  return typeof value === 'string' && clockTime.test(value);
}

function zoneFormatter(timeZone, timeZoneName) {
  // Intl also accepts numeric UTC offsets, which are not IANA timezone identifiers.
  if (typeof timeZone !== 'string' || !/^[A-Za-z][A-Za-z0-9_+/-]*$/.test(timeZone)) return null;
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone, timeZoneName, hourCycle: 'h23', calendar: 'iso8601', numberingSystem: 'latn',
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    });
  } catch (error) {
    if (error instanceof RangeError) return null;
    throw error;
  }
}

function localParts(formatter, milliseconds) {
  const {year, month, day, hour, minute, timeZoneName} = Object.fromEntries(
    formatter.formatToParts(milliseconds).map(part => [part.type, part.value]),
  );
  return {date: `${year.padStart(4, '0')}-${month}-${day}`, time: `${hour}:${minute}`, timeZoneName};
}

function findInstants(date, time, formatter) {
  const civilMs = Date.parse(`${date}T${time}:00.000Z`);
  const matches = [];
  // Check every modern UTC minute within the possible range of IANA offsets.
  for (let offset = -searchMinutes; offset <= searchMinutes; offset += 1) {
    const candidate = civilMs + offset * minuteMs;
    const local = localParts(formatter, candidate);
    if (local.date === date && local.time === time) {
      matches.push(new Date(candidate).toISOString());
    }
  }
  return matches;
}

export function resolveLocal(date, time, timezone) {
  if (!civilDate(date) || !showTime(time)) return [];
  const formatter = zoneFormatter(timezone);
  return formatter ? findInstants(date, time, formatter) : [];
}

function validateTravel(travel) {
  requireValue(isRecord(travel) && Object.keys(travel).length === travelKeys.length &&
    travelKeys.every(key => Object.hasOwn(travel, key)), 'travel must have minutes, sourceIds, assumption, and unknownReason');
  const {minutes, sourceIds, assumption, unknownReason} = travel;
  requireValue(Array.isArray(sourceIds) && Array.from(sourceIds).every(nonblank),
    'travel.sourceIds must be an array of nonblank source IDs');
  requireValue(assumption === null || typeof assumption === 'string', 'travel.assumption must be text or null');
  if (minutes === null) {
    requireValue(sourceIds.length === 0 && nonblank(unknownReason),
      'Unknown travel needs a reason and an empty travel.sourceIds array');
    return;
  }
  requireValue(Number.isSafeInteger(minutes) && minutes >= 0, 'travel.minutes must be a nonnegative safe integer or null');
  requireValue((sourceIds.length > 0 || nonblank(assumption)) && unknownReason === null,
    'Known travel needs a source or assumption and a null travel.unknownReason');
}

function validateEvent(event) {
  requireValue(isRecord(event) && nonblank(event.artist), 'event.artist must be nonblank text');
  for (const field of ['date', 'showTime', 'timezone', 'venue', 'ticketUrl']) {
    requireValue(event[field] === null || typeof event[field] === 'string', `event.${field} must be text or null`);
  }
  requireValue(event.status === null || statuses.includes(event.status), 'event.status must be a canonical status or null');
  requireValue(typeof event.timingPaired === 'boolean', 'event.timingPaired must be a boolean');
}

function resolveEventStart(event, formatter, warnings) {
  const fields = [
    ['Event date', event.date, civilDate(event.date)],
    ['Event show time', event.showTime, showTime(event.showTime)],
    ['Event timezone', event.timezone, formatter !== null],
  ];
  for (const [label, value, valid] of fields) {
    if (value === null) warnings.push(`${label} is unknown.`);
    else if (!valid) warnings.push(`Invalid ${label.toLowerCase()}.`);
  }
  if (fields.some(([, , valid]) => !valid)) return null;
  if (!event.timingPaired) {
    warnings.push('Event show time and timezone need a common check or explicit confirmation.');
    return null;
  }

  const matches = findInstants(event.date, event.showTime, formatter);
  if (matches.length === 1) return matches[0];
  const local = `${event.date} ${event.showTime} ${event.timezone}`;
  warnings.push(matches.length === 0 ?
    `Local show time ${local} does not exist.` :
    `Local show time ${local} is ambiguous.`);
  return null;
}

function dateAt(milliseconds, label) {
  const date = new Date(milliseconds);
  requireValue(Number.isFinite(date.getTime()) && date.getUTCFullYear() >= 1 && date.getUTCFullYear() <= 9999,
    `${label} produces an instant outside the supported date range`);
  return date;
}

function isPast(event, venueZone, startMs, nowMs) {
  if (Number.isFinite(startMs)) return startMs <= nowMs;
  if (venueZone === null || !civilDate(event.date)) return false;
  const today = localParts(venueZone, nowMs);
  return event.date < today.date;
}

export function calculateTiming(event, travel, settings, now) {
  validateEvent(event);
  validateTravel(travel);
  requireValue(isRecord(settings), 'settings must be an object');
  const {originTimezone, bufferMinutes, durationMinutes} = settings;
  const originZone = zoneFormatter(originTimezone, 'longOffset');
  requireValue(originZone !== null, 'settings.originTimezone must be a valid IANA timezone');
  requireValue(Number.isSafeInteger(bufferMinutes) && bufferMinutes >= 0,
    'settings.bufferMinutes must be a nonnegative safe integer');
  requireValue(Number.isSafeInteger(durationMinutes) && durationMinutes > 0,
    'settings.durationMinutes must be a positive safe integer');
  requireValue(now instanceof Date && Number.isFinite(now.getTime()), 'now must be a valid Date');

  const warnings = [];
  const venueZone = zoneFormatter(event.timezone);
  const startUtc = resolveEventStart(event, venueZone, warnings);
  const startMs = startUtc === null ? NaN : Date.parse(startUtc);
  const inactive = event.status === 'cancelled' || event.status === 'postponed';
  if (inactive) warnings.push(`The show is ${event.status}. Calendar and departure are withheld.`);
  if (event.status === null) warnings.push('Ticket inventory is unknown.');
  if (event.status === 'sold-out') warnings.push('Ticket inventory was last reported sold out.');
  if (travel.minutes === null) warnings.push(`Travel duration is unknown. ${travel.unknownReason}`);
  const past = isPast(event, venueZone, startMs, now.getTime());
  if (past) warnings.push('The show date is past or the show has already started. Calendar and departure are withheld.');

  const calendarEligible = startUtc !== null && !inactive && !past;
  let endUtc = null;
  let departureUtc = null;
  let departureLocal = null;
  if (calendarEligible) {
    endUtc = dateAt(startMs + durationMinutes * minuteMs, 'settings.durationMinutes').toISOString();
    warnings.push(`The ${durationMinutes}-minute calendar block is a planning assumption. The concert end time is unverified.`);
    if (travel.minutes !== null) {
      const departure = dateAt(startMs - (travel.minutes + bufferMinutes) * minuteMs, 'Travel and buffer departure');
      departureUtc = departure.toISOString();
      const local = localParts(originZone, departure);
      const offset = local.timeZoneName === 'GMT' ? '+00:00' : local.timeZoneName.slice(3);
      departureLocal = `${local.date} ${local.time} ${originTimezone} (UTC${offset})`;
    }
  }
  return {startUtc, endUtc, departureUtc, departureLocal, calendarEligible, warnings};
}

function icsUtc(iso, label) {
  const milliseconds = typeof iso === 'string' ? Date.parse(iso) : NaN;
  const date = dateAt(milliseconds, label);
  requireValue(date.toISOString() === iso, `${label} must be a canonical UTC ISO timestamp`);
  return iso.replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

function text(value) {
  return String(value).toWellFormed()
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '\uFFFD')
    .replace(/\\/g, '\\\\')
    .replace(/\r\n|\r|\n/g, '\\n')
    .replace(/,/g, '\\,')
    .replace(/;/g, '\\;');
}

function ticketUri(value) {
  if (typeof value !== 'string' || !/^https?:\/\//i.test(value) || /[\s\u0000-\u001F\u007F]/u.test(value)) return null;
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (/%(?![A-Fa-f\d]{2})/.test(url.href)) return null;
  if (!url.hostname.startsWith('[') && /[^A-Za-z\d!$&'()*+,;=._~%\-]/u.test(url.hostname)) return null;
  // The URL parser validates IPv6 brackets in the hostname. Encode the URI data
  // separately so only the delimiter before the fragment remains a raw hash.
  const [, authority, pathAndQuery, fragment] = /^(https?:\/\/[^/?#]+)(\/[^#]*)(?:#(.*))?$/u.exec(url.href);
  const encodeData = data => data.replace(/[^A-Za-z\d:/?@!$&'()*+,;=._~%\-]/gu, encodeURIComponent);
  const suffix = fragment === undefined ? '' : `#${encodeData(fragment)}`;
  return `${authority}${encodeData(pathAndQuery)}${suffix}`;
}

function foldLine(line) {
  let result = '';
  let bytes = 0;
  for (const character of line) {
    const size = Buffer.byteLength(character);
    if (bytes + size > 75) {
      result += '\r\n ';
      bytes = 1;
    }
    result += character;
    bytes += size;
  }
  return result;
}

function costNotes(costSummary) {
  const {rows, unknownCategories, minimumCategories, complete, overBudget} = costSummary;
  const currency = rows[0].currency;
  const money = key => formatMoney(currency, costSummary.cents?.[key] ?? toCents(costSummary[key], key));
  const lines = [
    `Sourced subtotal per person: ${money('sourcedSubtotal')}.`,
    `Estimated subtotal per person: ${money('estimatedSubtotal')}.`,
    `Planning subtotal per person: ${money('planningSubtotal')}.`,
  ];
  if (unknownCategories.length > 0) lines.push(`Unknown costs: ${unknownCategories.join(', ')}.`);
  if (minimumCategories.length > 0) lines.push(`Advertised minimum costs: ${minimumCategories.join(', ')}.`);
  if (!complete) lines.push('The cost breakdown is incomplete.');
  if (overBudget) lines.push('The planning subtotal already exceeds the entered budget.');
  return lines;
}

export function buildCalendar({uid, stamp, event, timing, costSummary, notes = []}) {
  if (!timing.calendarEligible) return null;
  requireValue(nonblank(uid) && !/[\u0000-\u001F\u007F]/.test(uid), 'uid must be nonblank and contain no ASCII controls');
  requireValue(Array.isArray(notes) && Array.from(notes).every(note => typeof note === 'string'),
    'notes must be an array of text strings');
  const dtstamp = icsUtc(stamp, 'stamp');
  const dtstart = icsUtc(timing.startUtc, 'timing.startUtc');
  const dtend = icsUtc(timing.endUtc, 'timing.endUtc');
  requireValue(dtstart < dtend, 'timing.endUtc must be after timing.startUtc');

  const description = [
    'Tentative outing. This calendar entry does not reserve tickets or confirm attendance.',
    `Show time: ${event.date} ${event.showTime} ${event.timezone}.`,
  ];
  if (timing.departureLocal !== null) description.push(`Suggested departure: ${timing.departureLocal}.`);
  description.push(...costNotes(costSummary), ...timing.warnings, ...notes);

  const url = ticketUri(event.ticketUrl);
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Concert Finder//Outing Planner//EN',
    'BEGIN:VEVENT',
    `UID:${text(uid)}`,
    `DTSTAMP:${dtstamp}`,
    `DTSTART:${dtstart}`,
    `DTEND:${dtend}`,
    'STATUS:TENTATIVE',
    `SUMMARY:${text(event.artist)}`,
    `LOCATION:${text(event.venue ?? 'Venue unknown')}`,
  ];
  if (url !== null) lines.push(`URL:${url}`);
  lines.push(`DESCRIPTION:${text(description.join('\n'))}`, 'END:VEVENT', 'END:VCALENDAR', '');
  return lines.map(foldLine).join('\r\n');
}
