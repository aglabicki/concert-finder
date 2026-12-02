// Child process used to interrupt a particular history write in a synthetic project.
import fs from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {dirname, join} from 'node:path';
import {createWatchlistStore} from '../lib/watchlist/store.mjs';

const [root, id, writeNumber, clock] = process.argv.slice(2);
const historyDir = join(root, 'watchlist', 'history', id);
const open = fs.openSync;
let historyWrites = 0;
fs.openSync = (path, flags, ...args) => {
  const fd = open(path, flags, ...args);
  if (flags !== 'wx' || dirname(path) !== historyDir) return fd;
  historyWrites++;
  if (historyWrites === Number(writeNumber)) {
    // Terminate mid-write, bypassing the application's catch and finally blocks.
    fs.writeSync(fd, 'x');
    process.exit(86);
  }
  return fd;
};
syncBuiltinESMExports();
createWatchlistStore(root, {now: () => new Date(clock)}).finish(id);
