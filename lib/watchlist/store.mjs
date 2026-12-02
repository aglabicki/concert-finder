import {randomUUID} from 'node:crypto';
import {readCompleted} from './evidence.mjs';
import {createFiles, hash} from './files.mjs';
import {buildDraft, selectWatchlist} from './model.mjs';

const activePath = ['watchlist', '.active.json'];
const workPath = (id, name) => ['watchlist', 'work', id, name];
const historyPath = (id, name) => ['watchlist', 'history', id, name];
const workingPhases = ['researching', 'awaiting-review'];
const terminalPhases = ['complete', 'empty', 'cancelled'];
const validHash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

function requireState(condition, message) {
  if (!condition) throw new Error(message);
}

function requireId(id) {
  requireState(typeof id === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id), 'Invalid refresh ID');
}

function hasKeys(value, keys) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function isInstant(value) {
  if (typeof value !== 'string') return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString() === value;
}

export function createWatchlistStore(root, {now = () => new Date()} = {}) {
  const files = createFiles(root);

  function optionalJson(...parts) {
    try {
      return files.readJson(...parts);
    } catch (error) {
      if (error.code === 'ENOENT') return undefined;
      throw error;
    }
  }

  function activeId() {
    const active = optionalJson(...activePath);
    if (active === undefined) return null;
    requireState(hasKeys(active, ['id']), 'Invalid watchlist active lock');
    requireId(active.id);
    return active.id;
  }

  function release(id) {
    if (activeId() === id) files.remove(...activePath);
  }

  function saveManifest(manifest) {
    files.atomicJson(workPath(manifest.id, 'manifest.json'), manifest);
  }

  function loadManifest(id) {
    requireId(id);
    const manifest = optionalJson(...workPath(id, 'manifest.json'));
    requireState(manifest !== undefined, `Unknown refresh ID: ${id}`);
    requireState(manifest?.id === id && [...workingPhases, ...terminalPhases].includes(manifest.phase),
      `Invalid manifest for refresh ${id}`);
    const {snapshot, snapshotHash} = manifest;
    requireState(snapshot?.id === id && snapshot.startedAt === manifest.startedAt && hash(snapshot) === snapshotHash,
      `Protected snapshot hash changed for refresh ${id}`);
    return manifest;
  }

  function loadWorkspace({id, snapshotHash}) {
    const workspace = files.readJson(...workPath(id, 'workspace.json'));
    requireState(hasKeys(workspace, ['snapshot', 'observations']) && hash(workspace.snapshot) === snapshotHash,
      `Workspace snapshot changed for refresh ${id}`);
    return workspace;
  }

  function requireWorking(manifest) {
    requireState(workingPhases.includes(manifest.phase), `Refresh ${manifest.id} is ${manifest.phase}`);
    requireState(activeId() === manifest.id, `Refresh ${manifest.id} is not active`);
  }

  function readSaved(id) {
    requireId(id);
    const receipt = optionalJson(...historyPath(id, 'complete.json'));
    if (receipt === undefined) return null;
    requireState(hasKeys(receipt, ['id', 'refreshHash', 'reportHash']) && receipt.id === id &&
      validHash(receipt.refreshHash) && validHash(receipt.reportHash), `Invalid completion receipt for refresh ${id}`);

    const refresh = files.readJson(...historyPath(id, 'refresh.json'));
    const report = files.readText(...historyPath(id, 'report.md'));
    requireState(hasKeys(refresh, ['snapshot', 'observations', 'draft', 'approvedAt', 'completedAt']) &&
      refresh.snapshot?.id === id && Array.isArray(refresh.observations) &&
      isInstant(refresh.approvedAt) && isInstant(refresh.completedAt) && hash(refresh) === receipt.refreshHash,
    `Saved refresh hash or payload changed for ${id}`);
    requireState(refresh.draft?.markdown === report && hash(report) === receipt.reportHash,
      `Saved report hash changed for ${id}`);
    return {refresh, receipt, report};
  }

  function requireSaved(id) {
    const saved = readSaved(id);
    requireState(saved, `No completed history for refresh ${id}`);
    return saved;
  }

  function verifyReferences(snapshot) {
    for (const {original} of snapshot.items) {
      const {inputPath, inputHash, outputPath, outputHash} = original;
      for (const [path, expected] of [[inputPath, inputHash], [outputPath, outputHash]]) {
        requireState(hash(files.readJson(path)) === expected, `Original evidence hash changed: ${path}`);
      }
    }
    for (const reference of snapshot.historyRefs) {
      const {receipt} = requireSaved(reference.id);
      requireState(hash(receipt) === hash(reference), `History receipt changed for ${reference.id}`);
    }
  }

  function summary(manifest) {
    const {
      id, phase, startedAt, finishedAt, reason, snapshot, snapshotHash, draftHash, approvedHash, approvedAt, pending,
    } = manifest;
    return {
      id, phase, startedAt, finishedAt, reason, snapshotHash, draftHash, approvedHash, approvedAt,
      pending: phase === 'awaiting-review' && pending !== null,
      workspacePath: files.path(...workPath(id, 'workspace.json')),
      manifestPath: files.path(...workPath(id, 'manifest.json')),
      selectedCount: snapshot.items.length,
      excludedCount: snapshot.excluded.length,
    };
  }

  function savedResult({refresh, receipt, report}) {
    const {id, refreshHash, reportHash} = receipt;
    return {
      id, phase: 'complete',
      startedAt: refresh.snapshot.startedAt, approvedAt: refresh.approvedAt, finishedAt: refresh.completedAt,
      snapshotHash: hash(refresh.snapshot), draftHash: hash(refresh.draft), refreshHash, reportHash,
      refreshPath: files.path(...historyPath(id, 'refresh.json')),
      reportPath: files.path(...historyPath(id, 'report.md')),
      receiptPath: files.path(...historyPath(id, 'complete.json')),
      report,
    };
  }

  function currentDraft(manifest, workspace, clock) {
    requireState(manifest.phase === 'awaiting-review' && validHash(manifest.draftHash),
      'Review observations to create a draft first');
    verifyReferences(manifest.snapshot);
    const draft = buildDraft(manifest.snapshot, workspace.observations, clock);
    const stored = files.readJson(...workPath(manifest.id, 'draft.json'));
    requireState(hash(draft) === manifest.draftHash && hash(stored) === manifest.draftHash,
      'Research or draft changed since review. Review the current observations again.');
    return draft;
  }

  function completePublished(manifest, saved) {
    const {refreshHash, reportHash} = saved.receipt;
    requireState(manifest.pending && hash(manifest.pending) === hash({...saved.refresh, refreshHash, reportHash}) &&
      manifest.snapshotHash === hash(saved.refresh.snapshot), 'Completed history differs from the saved manifest');
    if (manifest.phase !== 'complete') {
      saveManifest({...manifest, phase: 'complete', finishedAt: saved.refresh.completedAt});
    }
    release(manifest.id);
    return savedResult(saved);
  }

  function finalize(manifest, workspace) {
    const {id} = manifest;
    requireState(validHash(manifest.draftHash) && manifest.approvedHash === manifest.draftHash &&
      isInstant(manifest.approvedAt), 'Explicit approval of the current draft is required');
    const clock = manifest.pending === null ? now() : new Date(manifest.pending.completedAt);
    const draft = currentDraft(manifest, workspace, clock);
    const refresh = {
      snapshot: manifest.snapshot, observations: workspace.observations, draft,
      approvedAt: manifest.approvedAt, completedAt: clock.toISOString(),
    };
    const refreshHash = hash(refresh);
    const reportHash = hash(draft.markdown);
    if (manifest.pending === null) {
      manifest.pending = {...refresh, refreshHash, reportHash};
      saveManifest(manifest);
    } else {
      requireState(hash(manifest.pending) === hash({...refresh, refreshHash, reportHash}),
        'Pending finalization payload changed');
    }

    // The pending manifest protects the exact payload through partial history writes.
    const {refreshHash: frozenRefreshHash, reportHash: frozenReportHash, ...frozen} = manifest.pending;
    files.immutableJson(historyPath(id, 'refresh.json'), frozen);
    files.immutableText(historyPath(id, 'report.md'), frozen.draft.markdown);
    files.immutableJson(historyPath(id, 'complete.json'), {id, refreshHash: frozenRefreshHash, reportHash: frozenReportHash});
    return completePublished(manifest, requireSaved(id));
  }

  return {
    start() {
      return files.locked(() => {
        requireState(activeId() === null, 'A watchlist refresh is already active');
        const clock = now();
        const id = `refresh-${randomUUID()}`;
        const startedAt = clock.toISOString();
        const history = files.list('watchlist', 'history').sort().map(readSaved).filter(Boolean);
        const {items, excluded} = selectWatchlist(readCompleted(root), history.map(({refresh}) => refresh), clock);
        const snapshot = {id, startedAt, items, excluded, historyRefs: history.map(({receipt}) => receipt)};
        const manifest = {
          id, phase: items.length ? 'researching' : 'empty', snapshot, snapshotHash: hash(snapshot),
          draftHash: null, approvedHash: null, approvedAt: null, pending: null,
          startedAt, finishedAt: items.length ? null : startedAt, reason: null,
        };
        saveManifest(manifest);
        files.atomicJson(workPath(id, 'workspace.json'), {snapshot, observations: []});
        if (items.length) files.atomicJson(activePath, {id});
        return summary(manifest);
      });
    },

    status() {
      const id = activeId();
      if (id === null) return {id: null, phase: null};
      const manifest = loadManifest(id);
      loadWorkspace(manifest);
      return summary(manifest);
    },

    review(id) {
      return files.locked(() => {
        const manifest = loadManifest(id);
        requireWorking(manifest);
        requireState(manifest.pending === null, 'Finalization is pending. Retry finish for this refresh.');
        const workspace = loadWorkspace(manifest);
        verifyReferences(manifest.snapshot);
        const draft = buildDraft(manifest.snapshot, workspace.observations, now());
        const parts = workPath(id, 'draft.json');
        files.atomicJson(parts, draft);
        const next = {...manifest, phase: 'awaiting-review', draftHash: hash(draft), approvedHash: null, approvedAt: null};
        saveManifest(next);
        return {...summary(next), draftPath: files.path(...parts), report: draft.markdown};
      });
    },

    approve(id, draftHash) {
      return files.locked(() => {
        const manifest = loadManifest(id);
        requireWorking(manifest);
        requireState(manifest.pending === null, 'Finalization is pending. Retry finish for this refresh.');
        const workspace = loadWorkspace(manifest);
        const clock = now();
        currentDraft(manifest, workspace, clock);
        requireState(draftHash === manifest.draftHash, 'Approval requires the exact current draft hash');
        const approvedAt = manifest.approvedHash === draftHash ? manifest.approvedAt : clock.toISOString();
        const next = {...manifest, approvedHash: draftHash, approvedAt};
        saveManifest(next);
        return summary(next);
      });
    },

    finish(id) {
      return files.locked(() => {
        const manifest = loadManifest(id);
        if (manifest.phase === 'complete') return completePublished(manifest, requireSaved(id));
        requireWorking(manifest);
        // A published receipt commits the payload. Recovery no longer uses mutable work or original evidence.
        const saved = manifest.pending && readSaved(id);
        if (saved) return completePublished(manifest, saved);
        return finalize(manifest, loadWorkspace(manifest));
      });
    },

    show(id) {
      return savedResult(requireSaved(id));
    },

    stop(id, reason) {
      return files.locked(() => {
        const manifest = loadManifest(id);
        requireState(typeof reason === 'string' && reason.trim(), 'A cancellation reason is required');
        if (manifest.phase === 'cancelled' && activeId() === id) {
          loadWorkspace(manifest);
          release(id);
          return summary(manifest);
        }
        requireWorking(manifest);
        requireState(!readSaved(id), 'History receipt already published. Retry finish to complete the refresh.');
        loadWorkspace(manifest);
        const next = {...manifest, phase: 'cancelled', finishedAt: now().toISOString(), reason: reason.trim()};
        saveManifest(next);
        release(id);
        return summary(next);
      });
    },
  };
}
