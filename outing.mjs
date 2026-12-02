#!/usr/bin/env node
import {fileURLToPath} from 'node:url';
import {createOutingStore} from './lib/outing/store.mjs';

const usage = `Usage: node outing.mjs inspect WATCH_KEY
       node outing.mjs init WATCH_KEY
       node outing.mjs preview REQUEST_ID
       node outing.mjs export REQUEST_ID APPROVED_HASH
       node outing.mjs show PLAN_HASH`;
const arity = new Map([['inspect', 1], ['init', 1], ['preview', 1], ['export', 2], ['show', 1]]);

try {
  const [verb, ...args] = process.argv.slice(2);
  if (arity.get(verb) !== args.length) throw new Error(usage);
  const store = createOutingStore(fileURLToPath(new URL('.', import.meta.url)));
  const result = verb === 'export' ? store.exportPlan(...args) : store[verb](...args);
  if (verb === 'preview') {
    process.stdout.write(`${result.report}\n**Preview hash** \`${result.previewHash}\`\n`);
  } else if (verb === 'show') {
    process.stdout.write(result.report);
  } else {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  }
} catch (error) {
  process.stderr.write(`Error: ${error.message}\n`);
  process.exitCode = 1;
}
