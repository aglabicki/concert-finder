#!/usr/bin/env node
import {fileURLToPath} from 'node:url';
import {createWatchlistStore} from './lib/watchlist/store.mjs';

const usage = `Usage: node watchlist.mjs start
       node watchlist.mjs status
       node watchlist.mjs review REFRESH_ID
       node watchlist.mjs approve REFRESH_ID DRAFT_HASH
       node watchlist.mjs finish REFRESH_ID
       node watchlist.mjs show REFRESH_ID
       node watchlist.mjs stop REFRESH_ID "Reason"`;

const arity = new Map([
  ['start', 0], ['status', 0], ['review', 1], ['approve', 2], ['finish', 1], ['show', 1], ['stop', 2],
]);

try {
  const [verb, ...args] = process.argv.slice(2);
  if (arity.get(verb) !== args.length) throw new Error(usage);

  const root = fileURLToPath(new URL('.', import.meta.url));
  const store = createWatchlistStore(root);
  const result = store[verb](...args);

  if (verb === 'review') {
    process.stdout.write(`${result.report}\n**Draft hash** \`${result.draftHash}\`\n`);
  } else if (verb === 'show') {
    process.stdout.write(result.report);
  } else {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  }
} catch (error) {
  process.stderr.write(`Error: ${error.message}\n`);
  process.exitCode = 1;
}
