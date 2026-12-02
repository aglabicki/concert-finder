import assert from 'node:assert/strict';
import test from 'node:test';
import {calculateCosts} from '../lib/outing/costs.mjs';
import {costs, estimate, included, known, source, unknown} from './outing-fixtures.mjs';

test('fees already in ticket are not counted twice; unknowns stay visible', () => {
  const rows = costs();
  rows.ticket = known(35);
  rows.fees = included('Ticket quote includes fees');
  rows.food = estimate(20, 'User food allowance');

  const result = calculateCosts(rows, 100, 'USD', [source()]);

  assert.equal(result.sourcedSubtotal, 35);
  assert.equal(result.estimatedSubtotal, 20);
  assert.equal(result.planningSubtotal, 55);
  assert.equal(result.complete, false);
  assert.deepEqual(result.unknownCategories, ['transport', 'parking', 'lodging']);
  assert.deepEqual(result.includedCategories, ['fees']);
  assert.deepEqual(result.rows[1], {category: 'fees', label: 'included in ticket', ...rows.fees});
});

test('advertised minima, exact quotes, and estimates use separate cent-based subtotals', () => {
  const rows = costs();
  rows.ticket = known(43.25, 'lower-bound');
  rows.fees = known(6.85);
  rows.transport = estimate(12.05, 'User allowance for fuel');
  rows.food = estimate(15.15, 'User allowance for food');

  const result = calculateCosts(rows, 75, 'USD', [source()]);

  assert.equal(result.sourcedSubtotal, 50.10);
  assert.equal(result.estimatedSubtotal, 27.20);
  assert.equal(result.planningSubtotal, 77.30);
  assert.deepEqual(result.minimumCategories, ['ticket']);
  assert.deepEqual(result.unknownCategories, ['parking', 'lodging']);
  assert.deepEqual(result.rows.map(row => [row.category, row.label]), [
    ['ticket', 'advertised minimum'], ['fees', 'sourced amount'], ['transport', 'estimate'],
    ['parking', 'unknown'], ['food', 'estimate'], ['lodging', 'unknown'],
  ]);
  assert.equal(result.complete, false);
  assert.equal(result.overBudget, true);
});

test('explicit zero needs evidence and stays distinguishable from an unknown charge', () => {
  const rows = costs();
  rows.parking = known(0);
  rows.lodging = estimate(0, 'User plans to return home after the concert');
  rows.fees = known(0, 'estimate');
  const result = calculateCosts(rows, 0, 'USD', [source()]);

  assert.deepEqual(result.unknownCategories, ['ticket', 'transport', 'food']);
  assert.equal(result.rows[3].amount, 0);
  assert.equal(result.rows[5].amount, 0);
  assert.equal(result.rows[0].amount, null);
  assert.equal(result.planningSubtotal, 0);
  assert.equal(result.overBudget, false);

  assert.throws(() => calculateCosts({...rows, parking: {...known(0), sourceIds: []}}, 0, 'USD', [source()]),
    /parking.*source/i);
  assert.throws(() => calculateCosts({...rows, lodging: estimate(0, '  ')}, 0, 'USD', [source()]),
    /lodging.*source or an assumption/i);
});

test('included amounts require a known ticket, the fees category, and inclusion evidence', () => {
  const rows = costs();
  rows.fees = included('User says the quote includes fees');
  assert.throws(() => calculateCosts(rows, 100, 'USD', [source()]), /known ticket quote/i);

  rows.ticket = known(35);
  assert.throws(() => calculateCosts({...rows, food: included('User says food is part of the ticket')}, 100, 'USD', [source()]),
    /only fees/i);
  assert.throws(() => calculateCosts({...rows, fees: included(null)}, 100, 'USD', [source()]), /inclusion/i);
  assert.throws(() => calculateCosts({...rows, fees: {...rows.fees, amount: 0}}, 100, 'USD', [source()]), /null amount/i);

  rows.fees = {...included(null), sourceIds: ['plan-test']};
  assert.equal(calculateCosts(rows, 100, 'USD', [source()]).planningSubtotal, 35);
});

test('categories and individual rows require exact keys', () => {
  const rows = costs();
  delete rows.lodging;
  assert.throws(() => calculateCosts(rows, 100, 'USD', []), /costs.*exactly/i);
  assert.throws(() => calculateCosts({...costs(), merchandise: unknown('Unpriced')}, 100, 'USD', []), /costs.*exactly/i);

  const ticket = known(35);
  delete ticket.assumption;
  assert.throws(() => calculateCosts({...costs(), ticket}, 100, 'USD', [source()]), /ticket.*exactly/i);
  assert.throws(() => calculateCosts({...costs(), ticket: {...known(35), label: 'extra'}}, 100, 'USD', [source()]),
    /ticket.*exactly/i);
});

test('invalid bases, assumptions, currencies, and unknown evidence are rejected', () => {
  const rows = costs();
  assert.throws(() => calculateCosts({...rows, ticket: known(35, 'exact')}, 100, 'USD', [source()]), /basis/i);
  assert.throws(() => calculateCosts({...rows, ticket: estimate(35, 12)}, 100, 'USD', []), /assumption/i);
  assert.throws(() => calculateCosts({...rows, ticket: {...known(35), currency: 'CAD'}}, 100, 'USD', [source()]), /currency/i);
  assert.throws(() => calculateCosts({...rows, parking: {...rows.parking, currency: 'CAD'}}, 100, 'USD', []), /currency/i);
  assert.throws(() => calculateCosts(rows, 100, 'usd', []), /currency/i);
  assert.throws(() => calculateCosts({...rows, parking: unknown(' ')}, 100, 'USD', []), /reason/i);
  assert.throws(() => calculateCosts({...rows, parking: {...rows.parking, amount: 0}}, 100, 'USD', []), /null amount/i);
  assert.throws(() => calculateCosts({...rows, parking: {...rows.parking, sourceIds: ['plan-test']}}, 100, 'USD', [source()]),
    /no sources/i);
  assert.throws(() => calculateCosts({...rows, ticket: {...known(35), unknownReason: 'Missing'}}, 100, 'USD', [source()]),
    /unknownReason/i);
});

test('all source references must resolve and the source pool must have unique IDs and HTTP(S) URLs', () => {
  const rows = {...costs(), ticket: known(35)};
  assert.throws(() => calculateCosts(rows, 100, 'USD', []), /unresolved source reference/i);
  assert.throws(() => calculateCosts({...rows, ticket: {...rows.ticket, sourceIds: null}}, 100, 'USD', [source()]), /array/i);
  assert.throws(() => calculateCosts({...rows, ticket: {...rows.ticket, sourceIds: ['plan-test', 'missing']}}, 100, 'USD', [source()]),
    /unresolved source reference/i);
  assert.throws(() => calculateCosts(rows, 100, 'USD', [source(), source()]), /duplicate source id/i);
  assert.throws(() => calculateCosts(rows, 100, 'USD', [{...source(), id: '  '}]), /source id/i);
  for (const url of ['not a url', 'ftp://example.com/costs']) {
    assert.throws(() => calculateCosts(rows, 100, 'USD', [{...source(), url}]), /HTTP\(S\) URL/i);
  }

  const contextualSource = {...source(), url: 'http://example.com', origin: 'synthetic evidence'};
  assert.equal(calculateCosts(rows, 100, 'USD', [contextualSource]).sourcedSubtotal, 35);
});

test('negative, nonfinite, nonnumeric, and unsafe amounts and budgets are rejected', () => {
  for (const amount of [-1, NaN, Infinity, '35', null, 100_000_000_000_000]) {
    assert.throws(() => calculateCosts({...costs(), ticket: known(amount)}, 100, 'USD', [source()]), /ticket\.amount/i);
    assert.throws(() => calculateCosts(costs(), amount, 'USD', []), /budget/i);
  }
});

test('a complete plan retains its estimates and distinguishes budget equality from exceedance', () => {
  const rows = {
    ticket: known(35.12), fees: known(4.88), transport: estimate(20, 'User allowance for fuel'),
    parking: known(0), food: estimate(40, 'User meal allowance'),
    lodging: estimate(0, 'User plans to return home'),
  };
  const sources = [source()];
  const result = calculateCosts(rows, 100, 'USD', sources);
  assert.equal(result.planningSubtotal, 100);
  assert.equal(result.estimatedSubtotal, 60);
  assert.equal(result.complete, true);
  assert.equal(result.overBudget, false);
  assert.equal(calculateCosts(rows, 99.99, 'USD', sources).overBudget, true);

  const minimum = calculateCosts({...rows, ticket: known(35.12, 'lower-bound')}, 100, 'USD', sources);
  assert.deepEqual(minimum.unknownCategories, []);
  assert.equal(minimum.complete, false);
  assert.equal(minimum.overBudget, false);
});

test('cost comparisons retain the integer cents for each rounded row and combined total', () => {
  const rows = {...costs(), food: estimate(2.675, 'Synthetic allowance'), parking: known(2.675)};
  const result = calculateCosts(rows, 5.355, 'USD', [source()]);
  assert.deepEqual(result.cents, {budget: 536, sourcedSubtotal: 268, estimatedSubtotal: 268, planningSubtotal: 536});
  assert.equal(result.overBudget, false);
  assert.equal(calculateCosts(rows, 5.35, 'USD', [source()]).overBudget, true);
});

test('safe operands can overflow a subtotal or the combined planning subtotal', () => {
  const amount = 45_035_996_273_705;
  assert.ok(Number.isSafeInteger(Math.round(amount * 100)));
  const sourced = known(amount);
  const estimated = estimate(amount, 'Synthetic user allowance');
  for (const [ticket, food] of [[sourced, sourced], [estimated, estimated], [sourced, estimated]]) {
    assert.throws(() => calculateCosts({...costs(), ticket, food}, 100, 'USD', [source()]), /unsafe cost sum/i);
  }
});

test('result rows and their references are detached from the original inputs', () => {
  const rows = {...costs(), ticket: known(35)};
  const sources = [Object.freeze(source())];
  const before = structuredClone({rows, sources});
  for (const row of Object.values(rows)) {
    Object.freeze(row.sourceIds);
    Object.freeze(row);
  }
  Object.freeze(rows);
  Object.freeze(sources);

  const result = calculateCosts(rows, 100, 'USD', sources);
  result.rows[0].sourceIds.push('synthetic-detached');
  result.rows[0].amount = 10;
  assert.deepEqual({rows, sources}, before);
});
