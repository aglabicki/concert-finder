const categories = ['ticket', 'fees', 'transport', 'parking', 'food', 'lodging'];
const rowKeys = ['amount', 'currency', 'basis', 'sourceIds', 'assumption', 'unknownReason'];
const basisLabels = {
  sourced: 'sourced amount',
  'lower-bound': 'advertised minimum',
  estimate: 'estimate',
  unknown: 'unknown',
  included: 'included in ticket',
};

function requireValue(condition, message) {
  if (!condition) throw new Error(message);
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function requireKeys(value, keys, label) {
  requireValue(isRecord(value) && Object.keys(value).length === keys.length &&
    keys.every(key => Object.hasOwn(value, key)), `${label} must have exactly these keys: ${keys.join(', ')}`);
}

function nonblank(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

export function toCents(amount, label = 'amount') {
  requireValue(Number.isFinite(amount) && amount >= 0, `${label} must be a finite nonnegative number`);
  const cents = Math.round(amount * 100);
  requireValue(Number.isSafeInteger(cents), `${label} exceeds safe integer cents`);
  return cents;
}

export function formatMoney(currency, cents) {
  const digits = String(cents).padStart(3, '0');
  return `${currency} ${digits.slice(0, -2)}.${digits.slice(-2)}`;
}

function addCents(first, second) {
  const total = first + second;
  requireValue(Number.isSafeInteger(total), 'Unsafe cost sum');
  return total;
}

function validateSources(sources) {
  requireValue(Array.isArray(sources), 'sources must be an array');
  const ids = new Set();
  for (const source of sources) {
    requireValue(isRecord(source) && nonblank(source.id), 'Source ID must be a nonblank string');
    requireValue(!ids.has(source.id), `Duplicate source ID: ${source.id}`);
    let parsed;
    if (nonblank(source.url)) {
      try {
        parsed = new URL(source.url);
      } catch {
        // Report malformed URLs and unsupported protocols with the same field error.
      }
    }
    requireValue(parsed?.protocol === 'http:' || parsed?.protocol === 'https:',
      `Source ${source.id} must have an HTTP(S) URL`);
    ids.add(source.id);
  }
  return ids;
}

function validateRow(row, category, currency, sourceIds) {
  const field = `costs.${category}`;
  requireKeys(row, rowKeys, field);
  requireValue(row.currency === currency, `${field}.currency must match ${currency}`);
  requireValue(typeof row.basis === 'string' && Object.hasOwn(basisLabels, row.basis),
    `${field}.basis is unsupported`);
  requireValue(row.assumption === null || typeof row.assumption === 'string',
    `${field}.assumption must be text or null`);
  requireValue(Array.isArray(row.sourceIds), `${field}.sourceIds must be an array`);
  for (const id of row.sourceIds) {
    requireValue(sourceIds.has(id), `${field} has an unresolved source reference`);
  }

  const hasSource = row.sourceIds.length > 0;
  if (row.basis === 'unknown') {
    requireValue(row.amount === null && !hasSource && nonblank(row.unknownReason),
      `${field} must have a null amount, no sources, and a reason when unknown`);
    return null;
  }

  requireValue(row.unknownReason === null, `${field}.unknownReason must be null when the basis is ${row.basis}`);
  if (row.basis === 'included') {
    requireValue(category === 'fees' && row.amount === null, 'Only fees with a null amount can be included in ticket');
    requireValue(hasSource || nonblank(row.assumption), `${field} needs a source or an assumption for fee inclusion`);
    return null;
  }

  if (row.basis === 'estimate') {
    requireValue(hasSource || nonblank(row.assumption), `${field} needs a source or an assumption for the estimate`);
  } else {
    requireValue(hasSource, `${field} needs a source for the ${row.basis} amount`);
  }
  return toCents(row.amount, `${field}.amount`);
}

export function calculateCosts(costs, budget, currency, sources) {
  requireKeys(costs, categories, 'costs');
  requireValue(typeof currency === 'string' && /^[A-Z]{3}$/.test(currency),
    'currency must be a three-letter uppercase code');
  const budgetCents = toCents(budget, 'budget');
  const sourceIds = validateSources(sources);

  const rows = [];
  const unknownCategories = [];
  const minimumCategories = [];
  const includedCategories = [];
  let sourcedCents = 0;
  let estimatedCents = 0;
  for (const category of categories) {
    const row = costs[category];
    const cents = validateRow(row, category, currency, sourceIds);
    rows.push({category, label: basisLabels[row.basis], ...row, sourceIds: [...row.sourceIds]});
    switch (row.basis) {
      case 'unknown':
        unknownCategories.push(category);
        break;
      case 'included':
        requireValue(costs.ticket.basis !== 'unknown', 'Fees can only be included in a known ticket quote');
        includedCategories.push(category);
        break;
      case 'estimate':
        estimatedCents = addCents(estimatedCents, cents);
        break;
      default:
        sourcedCents = addCents(sourcedCents, cents);
        if (row.basis === 'lower-bound') minimumCategories.push(category);
    }
  }

  const planningCents = addCents(sourcedCents, estimatedCents);
  return {
    rows,
    cents: {budget: budgetCents, sourcedSubtotal: sourcedCents, estimatedSubtotal: estimatedCents, planningSubtotal: planningCents},
    sourcedSubtotal: sourcedCents / 100,
    estimatedSubtotal: estimatedCents / 100,
    planningSubtotal: planningCents / 100,
    unknownCategories,
    minimumCategories,
    includedCategories,
    complete: unknownCategories.length === 0 && minimumCategories.length === 0,
    overBudget: planningCents > budgetCents,
  };
}
