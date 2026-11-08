import fs from 'node:fs';
import path from 'node:path';
import { activeFolderSyncTransfers, pauseFolderSyncForUpdate } from '../api/src/services/devices/folder-sync-service';

// Electron's require.main can name its internal `electron` bootstrap. Resolve
// the entry from the loaded CommonJS ancestry instead of a mutable selector.
function loadedSourceEntry(): string | undefined {
  const seen = new Set<NodeModule>();
  for (let current: NodeModule | null | undefined = module; current && !seen.has(current); current = current.parent) {
    seen.add(current);
    if (path.basename(current.filename) === 'main.js' && path.basename(path.dirname(current.filename)) === 'electron') {
      try { return fs.realpathSync(current.filename); } catch { return undefined; }
    }
  }
  return undefined;
}

// Invoked only through the authenticated native control dispatcher. Keep the
// updater's continuity receipt bound to this exact executable and occurrence.
export function createComputerUseUpdateControl(deps: {
  root: string;
  profile: string;
  installation: Record<string, unknown>;
  pid: number;
  status: () => Promise<Record<string, unknown>>;
  drain: () => Promise<{ activeProviderInvocations: number; activeWebRtcSessions: number }>;
  prepareIdle?: () => Promise<void>;
  quit: () => void;
}) {
  let accepted: Record<string, unknown> | null = null;
  const readiness = async () => {
    const drain = await deps.drain();
    const syncing = process.env.NODE_ENV === 'development' && Boolean(deps.installation.sourceRoot)
      ? activeFolderSyncTransfers(deps.profile) : 0;
    const busy = syncing > 0 || !Number.isSafeInteger(drain.activeProviderInvocations) || drain.activeProviderInvocations < 0 ||
      drain.activeProviderInvocations > 0;
    // Viewers reconnect after an update; only executing work retains the runtime.
    const source = (process as any)[Symbol.for('aglit.native-source-router-handoff.v1')];
    return { supported: true, busy, pid: deps.pid, activeProviderInvocations: drain.activeProviderInvocations, activeFolderSyncTransfers: syncing,
      ...(process.env.NODE_ENV === 'development' && source?.version === 1 && Object.isFrozen(source)
        ? { sourceApi: source.read() } : {}),
      // Report the loaded entry, not source-app/package.json: preparation can
      // select a newer candidate while this occurrence is still executing work.
      ...(process.env.NODE_ENV === 'development' && deps.installation.sourceRoot
        ? { sourceEntry: loadedSourceEntry() } : {}),
    };
  };
  return async (action: string) => {
    if (action === 'update-status') return readiness();
    if (action === 'update-prepare') {
      // Retire only already-idle admitted owners through their normal lifecycle.
      // Status remains read-only; active work and pending approvals retain the runtime.
      await deps.prepareIdle?.();
      let ready = await readiness();
      if (ready.activeProviderInvocations === 0 && process.env.NODE_ENV === 'development' && deps.installation.sourceRoot) {
        pauseFolderSyncForUpdate(deps.profile);
        ready = await readiness();
      }
      if (ready.busy) return { ...ready, quitting: false };
      // Recheck after the native socket has delivered its acknowledgement.
      // Work that arrived meanwhile retains the runtime and its recovery record.
      setTimeout(() => { void readiness().then(value => { if (!value.busy) deps.quit(); }).catch(() => {}); }, 500);
      return { ...ready, quitting: true };
    }
    if (action !== 'update-accept') throw Error('Unsupported updater command');
    const current = await deps.status();
    const file = path.join(deps.root, 'update-activation.json');
    const stat = accepted ? null : fs.lstatSync(file);
    if (stat && (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 65536 ||
      (process.platform !== 'win32' && (stat.uid !== process.getuid?.() || stat.mode & 0o077))))
      throw Error('Private update activation receipt required');
    const hold = accepted || JSON.parse(fs.readFileSync(file, 'utf8'));
    if (hold.kind !== 'aglit-computer-use-update-activation-v1' || hold.root !== deps.root || hold.profile !== deps.profile ||
      ['executable', 'sha256', 'sourceCommit', 'version'].some(key => hold[key] !== deps.installation[key]) ||
      current.running !== true || current.pid !== deps.pid || current.version !== hold.version ||
      ['deviceId', 'email', 'enabled', 'provider'].some(key => current[key] !== hold[key]))
      throw Error('Updated runtime continuity differs');
    // This native occurrence acknowledges restored account/device state. The CLI
    // retains its transaction until this acknowledgement reaches it.
    if (!accepted) fs.unlinkSync(file);
    accepted = hold;
    return { accepted: true, pid: deps.pid, version: current.version };
  };
}
