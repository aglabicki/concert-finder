import {createHash, randomUUID} from 'node:crypto';
import {
  closeSync, fstatSync, linkSync, lstatSync, mkdirSync, openSync, readdirSync,
  readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync,
} from 'node:fs';
import {dirname, isAbsolute, join, relative, resolve, sep} from 'node:path';

const utf8 = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});

export function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  }
  return value;
}

const stable = value => JSON.stringify(canonical(value));

export function hash(value) {
  return createHash('sha256').update(stable(value)).digest('hex');
}

function info(target) {
  try {
    return lstatSync(target);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

function requireRoot(root) {
  const stat = info(root);
  if (stat?.isSymbolicLink()) throw new Error(`Refusing symlink: ${root}`);
  if (!stat?.isDirectory()) throw new Error(`Project root must be a directory: ${root}`);
}

function unlinkOwned(target, fd) {
  const current = info(target);
  const opened = fstatSync(fd);
  if (current?.dev === opened.dev && current.ino === opened.ino) unlinkSync(target);
}

export function createFiles(projectRoot, {lockPath = ['watchlist', '.command-lock']} = {}) {
  if (!Array.isArray(lockPath) || !lockPath.length || !Array.from(lockPath).every(
    name => typeof name === 'string' && name.length > 0 && name !== '.' && name !== '..' && !name.includes(sep),
  )) throw new Error('Invalid command lock path');
  const lockParts = [...lockPath];
  const root = resolve(projectRoot);
  requireRoot(root);
  const physicalRoot = realpathSync(root);

  function path(...parts) {
    if (parts.some(part => isAbsolute(part) || part.split(sep).includes('..'))) {
      throw new Error('Path outside project or invalid path segment');
    }
    const target = resolve(root, ...parts);
    const rel = relative(root, target);
    if (rel === '' || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
      throw new Error('Path must name an entry inside the project');
    }

    requireRoot(root);
    if (realpathSync(root) !== physicalRoot) throw new Error(`Project root symlink changed: ${root}`);
    let current = root;
    for (const name of rel.split(sep)) {
      current = join(current, name);
      if (info(current)?.isSymbolicLink()) throw new Error(`Refusing symlink: ${current}`);
    }
    return target;
  }

  function prepare(parts) {
    const target = path(...parts);
    mkdirSync(dirname(target), {recursive: true});
    return path(...parts);
  }

  function readBytes(...parts) {
    const target = path(...parts);
    const stat = info(target);
    if (stat && !stat.isFile()) throw new Error(`Expected a regular file: ${target}`);
    return readFileSync(target);
  }

  function readText(...parts) {
    return utf8.decode(readBytes(...parts));
  }

  function publishFile(parts, contents, publish) {
    const target = prepare(parts);
    const tempParts = relative(root, `${target}.${randomUUID()}.tmp`).split(sep);
    const fd = openSync(path(...tempParts), 'wx');
    try {
      writeFileSync(fd, contents);
      publish(path(...tempParts), path(...parts));
    } finally {
      try {
        unlinkOwned(path(...tempParts), fd);
      } finally {
        closeSync(fd);
      }
    }
  }

  function atomicJson(parts, value) {
    const json = JSON.stringify(value, null, 2);
    if (json === undefined) throw new TypeError('Expected a JSON value');
    publishFile(parts, json + '\n', renameSync);
  }

  function immutable(parts, contents, matches) {
    publishFile(parts, contents, (temp, target) => {
      try {
        linkSync(temp, target);
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        if (!matches(readBytes(...parts))) throw new Error(`Immutable evidence differs: ${target}`);
      }
    });
  }

  // The callback must finish synchronously while the command lock is held.
  function locked(action) {
    const target = prepare(lockParts);
    let fd;
    try {
      fd = openSync(target, 'wx');
    } catch (error) {
      if (error.code === 'EEXIST') {
        const label = lockParts.join('/') === 'watchlist/.command-lock' ? 'Watchlist command lock' : 'Command lock';
        throw new Error(`${label} already exists`, {cause: error});
      }
      throw error;
    }

    try {
      return action();
    } finally {
      try {
        unlinkOwned(path(...lockParts), fd);
      } finally {
        closeSync(fd);
      }
    }
  }

  return {
    path,
    exists: (...parts) => info(path(...parts)) !== null,
    readJson: (...parts) => JSON.parse(readText(...parts)),
    readText,
    list(...parts) {
      const target = path(...parts);
      try {
        return readdirSync(target);
      } catch (error) {
        if (error.code === 'ENOENT') return [];
        throw error;
      }
    },
    atomicJson,
    immutableJson(parts, value) {
      const serialized = stable(value);
      if (serialized === undefined) throw new TypeError('Expected a JSON value');
      immutable(parts, serialized + '\n', current => {
        try {
          return stable(JSON.parse(utf8.decode(current))) === serialized;
        } catch (error) {
          if (error instanceof SyntaxError || error.code === 'ERR_ENCODING_INVALID_ENCODED_DATA') return false;
          throw error;
        }
      });
    },
    immutableText(parts, text) {
      if (typeof text !== 'string') throw new TypeError('Expected text');
      const bytes = Buffer.from(text, 'utf8');
      immutable(parts, bytes, current => current.equals(bytes));
    },
    remove(...parts) {
      unlinkSync(path(...parts));
    },
    locked,
  };
}
