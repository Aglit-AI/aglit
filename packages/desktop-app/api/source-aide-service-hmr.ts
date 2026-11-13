import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createServiceMethodBoundary } from './hmr-service-methods';
import { beginHotModuleReplacement } from './hmr-module-graph';

/** Explicit source-only boundaries for the chat controller. No service is
 * constructed, disposed, restarted or granted a new native owner by this hook. */
export function installAideServiceHmr(): void {
  if (process.env.NODE_ENV !== 'development' ||
      !require('../shared/computer-use-development.cjs').readComputerUseDevelopment()) return;
  const key = Symbol.for('aglit.source-aide-service-hmr.v1');
  const previous = (process as any)[key];
  if (previous?.version === 3) return;
  previous?.close();
  const statusKey = Symbol.for('aglit.native-source-router-handoff.v1');
  const native = (process as any)[statusKey];
  if (native?.version !== 1 || !Object.isFrozen(native)) return;
  const specifications = [
    ['./src/services/task/aide-controller-service', 'AideControllerService'],
    ['./src/services/task/chat-aide-admission-service', 'ChatAideAdmissionService'],
    ['./src/services/task/task-scheduler-service', 'TaskSchedulerService'],
    ['./src/services/tool/first-party-providers/system/tools/chat-tool', 'ChatTool'],
  ];
  const boundaries = specifications.map(([name, exported]) => {
    const file = require.resolve(name), loaded = require.cache[file];
    if (!loaded || typeof loaded.exports[exported] !== 'function')
      throw Error('Original AIDE service module is not loaded: ' + exported);
    return { file, exported, boundary: createServiceMethodBoundary(loaded.exports[exported]) };
  });
  // This factory is imported dynamically at dispatch. It owns no durable state,
  // timer or native process; existing invocations keep their original closure.
  const followUpFile = require.resolve('./src/services/chat/follow-up-dispatch-runtime');
  const files = [...boundaries.map(item => item.file), followUpFile];
  const applied = new Map<string, string>();
  let lastError: string | undefined;
  const fingerprint = (file: string) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  const refresh = () => {
    const hashes = new Map(files.map(file => [file, fingerprint(file)]));
    if (files.every(file => applied.get(file) === hashes.get(file))) return;
    try {
      const publications: Array<() => void> = [];
      for (const item of boundaries) {
        // Evaluate separately so candidate methods retain the original DI tokens
        // of their collaborators, rather than registering duplicate services.
        const transaction = beginHotModuleReplacement([item.file]);
        try { publications.push(item.boundary.prepare(require(item.file)[item.exported])); }
        finally { transaction.rollback(); }
      }
      const followUpTransaction = beginHotModuleReplacement([followUpFile]);
      try {
        require(followUpFile);
        if (files.some(file => hashes.get(file) !== fingerprint(file)))
          throw Error('AIDE source changed during method preparation');
        for (const publish of publications) publish();
        followUpTransaction.commit();
      } catch (error) { followUpTransaction.rollback(); throw error; }
      for (const [file, hash] of hashes) applied.set(file, hash);
      lastError = undefined;
      console.info('[source-api] Activated AIDE service methods; original scheduler, stores, chats and approvals retained');
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
      console.warn('[source-api] AIDE method candidate rejected; original services retained: ' + lastError);
    }
  };
  const watchers: fs.FSWatcher[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  for (const directory of new Set(files.map(file => path.dirname(file)))) {
    const watched = fs.watch(directory, (_event, name) => {
      if (!name || !files.includes(path.join(directory, String(name)))) return;
      clearTimeout(timer); timer = setTimeout(refresh, 150);
    });
    watched.on('error', error => console.warn('[source-api] AIDE method watcher error: ' + error.message));
    watchers.push(watched);
  }
  const owner = Object.freeze({ version: 3, refresh, close() { clearTimeout(timer); for (const watcher of watchers) watcher.close(); } });
  (process as any)[key] = owner;
  // Extend the existing native source receipt; the outer watcher still checks
  // exact serving PID and hashes through its authenticated native control.
  (process as any)[statusKey] = Object.freeze({ version: 1, read() {
    const state = native.read();
    return { ...state, applied: { ...state.applied, ...Object.fromEntries(applied) },
      aideServices: { watching: true, lastError, files: [...applied.keys()] } };
  } });
  refresh();
}
