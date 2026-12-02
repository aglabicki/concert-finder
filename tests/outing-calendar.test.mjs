import assert from 'node:assert/strict';
import test from 'node:test';
import {buildCalendar, calculateTiming, resolveLocal} from '../lib/outing/calendar.mjs';
import {calculateCosts} from '../lib/outing/costs.mjs';
import {costs, known, source} from './outing-fixtures.mjs';

const now = new Date('2026-12-04T12:00:00.000Z');
const settings = {
  budget: 500, currency: 'USD', originTimezone: 'America/Chicago',
  bufferMinutes: 30, durationMinutes: 120,
};
const event = {
  artist: 'Synthetic Band', date: '2026-12-05', showTime: '00:30', timezone: 'America/Detroit',
  venue: 'Synthetic Hall', ticketUrl: 'https://example.com/tickets', status: 'available', timingPaired: true,
};
const travel = {minutes: 45, sourceIds: [], assumption: 'Planner supplied a 45-minute estimate', unknownReason: null};
const unknownTravel = {minutes: null, sourceIds: [], assumption: null, unknownReason: 'Route has not been checked'};
const costSummary = calculateCosts({...costs(), ticket: known(35, 'lower-bound')}, 500, 'USD', [source()]);
const calendarInput = {
  uid: 'test-outing-v1@example.com', stamp: '2026-12-04T10:01:02.345Z', event, costSummary,
  notes: ['Source checked at 2026-12-04T09:15:00.000Z.'],
};

test('DST gaps and repeated local times are not guessed', () => {
  assert.deepEqual(resolveLocal('2026-03-08', '02:30', 'America/New_York'), []);
  assert.deepEqual(resolveLocal('2026-11-01', '01:30', 'America/New_York'), [
    '2026-11-01T05:30:00.000Z', '2026-11-01T06:30:00.000Z',
  ]);
  assert.deepEqual(resolveLocal('2026-12-05', '20:00', 'America/Detroit'), ['2026-12-06T01:00:00.000Z']);
});

test('resolves midnight and non-hour offsets, rejects invalid civil dates, times and timezone names', () => {
  assert.deepEqual(resolveLocal('2028-02-29', '00:00', 'Asia/Kathmandu'), ['2028-02-28T18:15:00.000Z']);
  assert.deepEqual(resolveLocal('2026-12-05', '00:00', 'UTC'), ['2026-12-05T00:00:00.000Z']);
  for (const [date, time, timezone] of [
    ['2026-02-29', '20:00', 'UTC'],
    ['2026-12-05', '24:00', 'UTC'],
    ['2026-12-05', '8:00', 'UTC'],
    ['2026-12-05', '20:00', 'America/Invalid'],
    ['2026-12-05', '20:00', '+05:45'],
    ['2026-12-05', '20:00', null],
  ]) {
    assert.deepEqual(resolveLocal(date, time, timezone), []);
  }
});

test('departure uses elapsed UTC minutes with midnight crossing in the origin zone', () => {
  const timing = calculateTiming(event, travel, settings, now);
  assert.equal(timing.calendarEligible, true);
  assert.equal(timing.startUtc, '2026-12-05T05:30:00.000Z');
  assert.equal(timing.endUtc, '2026-12-05T07:30:00.000Z');
  assert.equal(timing.departureUtc, '2026-12-05T04:15:00.000Z');
  assert.equal(timing.departureLocal, '2026-12-04 22:15 America/Chicago (UTC-06:00)');
  assert.match(timing.warnings.join('\n'), /120-minute.*assumption/i);
});

test('departure subtraction crosses the daylight-saving jump in elapsed minutes', () => {
  const timing = calculateTiming(
    {...event, date: '2026-03-08', showTime: '03:15', timezone: 'America/New_York'},
    {...travel, minutes: 30},
    {...settings, originTimezone: 'America/New_York'},
    new Date('2026-03-07T12:00:00.000Z'),
  );
  assert.equal(timing.startUtc, '2026-03-08T07:15:00.000Z');
  assert.equal(timing.departureUtc, '2026-03-08T06:15:00.000Z');
  assert.equal(timing.departureLocal, '2026-03-08 01:15 America/New_York (UTC-05:00)');
});

test('departure display and calendar distinguish both instants in a repeated origin hour', () => {
  const updatedEvent = {...event, date: '2026-11-01', showTime: '08:00', timezone: 'UTC'};
  const clock = new Date('2026-10-31T12:00:00.000Z');
  for (const [minutes, utc, offset] of [[120, '05:30', 'UTC-04:00'], [60, '06:30', 'UTC-05:00']]) {
    const timing = calculateTiming(updatedEvent, {...travel, minutes},
      {...settings, originTimezone: 'America/New_York'}, clock);
    const departure = `2026-11-01 01:30 America/New_York (${offset})`;
    assert.equal(timing.departureUtc, `2026-11-01T${utc}:00.000Z`);
    assert.equal(timing.departureLocal, departure);
    const calendar = buildCalendar({...calendarInput, event: updatedEvent, timing});
    assert.ok(calendar.replace(/\r\n[ \t]/g, '').includes(`Suggested departure: ${departure}.`));
  }
});

test('unknown travel withholds only departure and keeps its reason', () => {
  const timing = calculateTiming(event, unknownTravel, settings, now);
  assert.equal(timing.calendarEligible, true);
  assert.equal(timing.departureUtc, null);
  assert.equal(timing.departureLocal, null);
  assert.match(timing.warnings.join('\n'), /Route has not been checked/);
  assert.match(buildCalendar({...calendarInput, timing}), /STATUS:TENTATIVE/);
});

test('missing, invalid, unpaired and ambiguous timing withhold both outputs', () => {
  for (const [changes, warning] of [
    [{showTime: null}, /show time/i],
    [{timezone: null}, /timezone/i],
    [{date: null}, /date/i],
    [{timezone: 'Invalid/Zone'}, /invalid.*timezone/i],
    [{timingPaired: false}, /common check|same check|paired/i],
    [{date: '2027-03-14', showTime: '02:30'}, /does not exist/i],
    [{date: '2027-11-07', showTime: '01:30'}, /ambiguous/i],
  ]) {
    const updatedEvent = {...event, ...changes};
    const timing = calculateTiming(updatedEvent, travel, settings, now);
    assert.equal(timing.startUtc, null);
    assert.equal(timing.endUtc, null);
    assert.equal(timing.departureUtc, null);
    assert.equal(timing.departureLocal, null);
    assert.equal(timing.calendarEligible, false);
    assert.match(timing.warnings.join('\n'), warning);
    assert.equal(buildCalendar({...calendarInput, event: updatedEvent, timing}), null);
  }
});

test('cancelled, postponed, and already-started shows preserve the reviewed start and withhold action', () => {
  for (const [status, clock, warning] of [
    ['cancelled', now, /cancelled/i],
    ['postponed', now, /postponed/i],
    ['available', new Date('2026-12-05T05:30:00.000Z'), /already started|past/i],
  ]) {
    const updatedEvent = {...event, status};
    const timing = calculateTiming(updatedEvent, travel, settings, clock);
    assert.equal(timing.startUtc, '2026-12-05T05:30:00.000Z');
    assert.equal(timing.endUtc, null);
    assert.equal(timing.departureUtc, null);
    assert.equal(timing.departureLocal, null);
    assert.equal(timing.calendarEligible, false);
    assert.match(timing.warnings.join('\n'), warning);
    assert.equal(buildCalendar({...calendarInput, event: updatedEvent, timing}), null);
  }
  const recent = {...event, showTime: null};
  const timing = calculateTiming(recent, travel, settings, new Date('2026-12-06T05:00:00.000Z'));
  assert.match(timing.warnings.join('\n'), /past/i);
});

test('unknown inventory produces a warning and leaves a tentative event eligible', () => {
  const uncertain = {...event, status: null};
  const timing = calculateTiming(uncertain, travel, settings, now);
  assert.equal(timing.calendarEligible, true);
  assert.match(timing.warnings.join('\n'), /inventory is unknown/i);
  assert.match(buildCalendar({...calendarInput, event: uncertain, timing}), /STATUS:TENTATIVE/);
});

test('rejects unsafe minute arithmetic and malformed travel evidence', () => {
  for (const minutes of [-1, 1.5, NaN, Infinity, '45', Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => calculateTiming(event, {...travel, minutes}, settings, now), /travel.minutes/);
  }
  for (const unsupportedTravel of [
    {...travel, assumption: null},
    {...travel, sourceIds: [' '], assumption: null},
    {...travel, unknownReason: 'Incompatible with known minutes'},
    {...unknownTravel, sourceIds: ['plan-test']},
    {...unknownTravel, unknownReason: null},
    {...travel, extra: 0},
  ]) {
    assert.throws(() => calculateTiming(event, unsupportedTravel, settings, now), /travel/);
  }
  for (const [field, value] of [
    ['originTimezone', 'Invalid/Zone'], ['bufferMinutes', null], ['durationMinutes', 0],
    ['durationMinutes', Number.MAX_SAFE_INTEGER],
  ]) {
    assert.throws(() => calculateTiming(event, travel, {...settings, [field]: value}, now), new RegExp(field));
  }
  assert.throws(() => calculateTiming(event, {...travel, minutes: Number.MAX_SAFE_INTEGER}, settings, now), /departure/i);
  const zeroMinutes = {...travel, minutes: 0, sourceIds: ['plan-test'], assumption: null};
  const timing = calculateTiming(event, zeroMinutes, {...settings, bufferMinutes: 0}, now);
  assert.equal(timing.departureUtc, timing.startUtc);
});

test('calendar uses stable identity, UTC dates, and explicitly assumed duration', () => {
  const timing = calculateTiming(event, travel, {...settings, durationMinutes: 105}, now);
  const calendar = buildCalendar({...calendarInput, timing});
  assert.equal(calendar, buildCalendar({...calendarInput, timing}));
  const lines = calendar.replace(/\r\n[ \t]/g, '').split('\r\n');
  assert.deepEqual(lines.slice(0, 5), [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Concert Finder//Outing Planner//EN',
    'BEGIN:VEVENT', 'UID:test-outing-v1@example.com',
  ]);
  assert.ok(lines.includes('DTSTAMP:20261204T100102Z'));
  assert.ok(lines.includes('DTSTART:20261205T053000Z'));
  assert.ok(lines.includes('DTEND:20261205T071500Z'));
  assert.ok(lines.includes('STATUS:TENTATIVE'));
  assert.ok(lines.includes('SUMMARY:Synthetic Band'));
  assert.ok(lines.includes('LOCATION:Synthetic Hall'));
  assert.ok(lines.includes('URL:https://example.com/tickets'));
  const description = lines.find(line => line.startsWith('DESCRIPTION:'));
  assert.match(description, /105-minute.*assumption/i);
  assert.match(description, /concert end time is unverified/i);
  assert.match(description, /Source checked at 2026-12-04T09:15:00.000Z/);
  assert.match(description, /Planning subtotal.*USD 35\.00/i);
  assert.match(description, /Unknown costs.*food/i);
  assert.match(description, /Advertised minimum.*ticket/i);
  assert.match(description, /2026-12-05 00:30 America\/Detroit/);
  assert.match(description, /2026-12-04 22:15 America\/Chicago/);
  assert.match(description, /does not reserve tickets/i);
  assert.deepEqual(lines.slice(-3), ['END:VEVENT', 'END:VCALENDAR', '']);
});

test('the calendar formats near-limit totals directly from the calculated integer cents', () => {
  const rows = {...costs(), ticket: known(90071992547409.80), parking: known(0.02)};
  const summary = calculateCosts(rows, 500, 'USD', [source()]);
  const timing = calculateTiming(event, travel, settings, now);
  const calendar = buildCalendar({...calendarInput, costSummary: summary, timing}).replaceAll('\r\n ', '');
  assert.match(calendar, /Sourced subtotal per person: USD 90071992547409\.82/);
  assert.match(calendar, /Planning subtotal per person: USD 90071992547409\.82/);
});

test('escaped UTF-8 lines cannot inject properties and fold at 75 octets', () => {
  const special = {
    ...event, artist: 'A'.repeat(65) + '🎸'.repeat(40) + '雪🎵, Feature; Guest\\Act\r\nATTENDEE:fake',
    venue: 'Room\0 Café, Hall; Doors\\Stage\rInjected',
    ticketUrl: 'https://example.com/tickets\r\nATTENDEE:fake',
  };
  const timing = calculateTiming(special, travel, settings, now);
  const calendar = buildCalendar({...calendarInput, event: special, timing, notes: ['Review\nATTENDEE:fake\ud800']});
  const physical = calendar.split('\r\n');
  assert.ok(physical.some(line => line.startsWith(' ')));
  assert.ok(physical.every(line => Buffer.byteLength(line) <= 75));
  assert.ok(physical.every(line => !/[\r\n\u0000]/.test(line) && line.isWellFormed()));
  const lines = calendar.replace(/\r\n[ \t]/g, '').split('\r\n');
  assert.ok(!lines.some(line => /^(ATTENDEE|URL):/.test(line)));
  assert.ok(lines.includes('SUMMARY:' + 'A'.repeat(65) + '🎸'.repeat(40) +
    '雪🎵\\, Feature\\; Guest\\\\Act\\nATTENDEE:fake'));
  assert.match(lines.find(line => line.startsWith('LOCATION:')), /Café\\, Hall\\; Doors\\\\Stage\\nInjected/);
  assert.match(lines.find(line => line.startsWith('DESCRIPTION:')), /Review\\nATTENDEE:fake�/);
});

test('missing ticket URL is omitted and malformed calendar identity or instants fail safely', () => {
  const noTicket = {...event, ticketUrl: null};
  const timing = calculateTiming(noTicket, travel, settings, now);
  const calendar = buildCalendar({...calendarInput, event: noTicket, timing});
  assert.ok(!calendar.includes('\r\nURL:'));
  assert.throws(() => buildCalendar({...calendarInput, timing, stamp: '2026-02-30T00:00:00.000Z'}), /stamp/i);
  assert.throws(() => buildCalendar({...calendarInput, timing, uid: '  '}), /uid/i);
  assert.throws(() => buildCalendar({...calendarInput, timing, uid: 'show\r\nATTENDEE:fake'}), /uid/i);
  assert.throws(() => buildCalendar({...calendarInput, timing: {...timing, endUtc: timing.startUtc}}), /endUtc/i);
});

test('ticket URI encodes brackets and extra fragment hashes while preserving IPv6 and existing escapes', () => {
  const timing = calculateTiming(event, travel, settings, now);
  for (const [ticketUrl, expected] of [
    ['https://example.com/tickets?seat[]=1#time#details', 'https://example.com/tickets?seat%5B%5D=1#time%23details'],
    ['https://[2001:db8::1]:8443/t%2Ficket?seat=%5Bvip%5d%25#%23', 'https://[2001:db8::1]:8443/t%2Ficket?seat=%5Bvip%5d%25#%23'],
    ['https://example.com/a[b]?#', 'https://example.com/a%5Bb%5D?#'],
    ['https://example.com/tickets%GG', null],
  ]) {
    const calendar = buildCalendar({...calendarInput, event: {...event, ticketUrl}, timing});
    const urlLine = calendar.replace(/\r\n[ \t]/g, '').split('\r\n').find(line => line.startsWith('URL:'));
    assert.equal(urlLine, expected === null ? undefined : `URL:${expected}`);
  }
});
