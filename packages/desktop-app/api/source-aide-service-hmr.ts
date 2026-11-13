import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createServiceMethodBoundary } from './hmr-service-methods';
import { beginHotModuleReplacement } from './hmr-module-graph';

const ownerKey = Symbol.for('aglit.source-aide-service-hmr.v1');

/** Register one already-loaded service; never construct a second DI instance. */
export function registerServiceHmr(filename: string, exported: string): void {
  if (process.env.NODE_ENV !== 'development' ||
      !require('../shared/computer-use-development.cjs').readComputerUseDevelopment()) return;
  const owner = (process as any)[ownerKey];
  if (!owner?.register) throw Error('Install source service HMR before registering a service');
  owner.register(filename, exported);
}

/** Explicit source-only boundaries for the chat controller. No service is
 * constructed, disposed, restarted or granted a new native owner by this hook. */
export function installAideServiceHmr(): void {
  if (process.env.NODE_ENV !== 'development' ||
      !require('../shared/computer-use-development.cjs').readComputerUseDevelopment()) return;
  const key = ownerKey;
  const previous = (process as any)[key];
  if (previous?.version === 7) return;
  const statusKey = Symbol.for('aglit.native-source-router-handoff.v1');
  const native = (process as any)[statusKey];
  if (native?.version !== 1 || !Object.isFrozen(native)) return;
  const specifications = [
    ['./src/services/task/aide-controller-service', 'AideControllerService'],
    ['./src/services/task/chat-aide-admission-service', 'ChatAideAdmissionService'],
    ['./src/services/task/task-scheduler-service', 'TaskSchedulerService'],
    ['./src/services/tool/first-party-providers/system/tools/chat-tool', 'ChatTool'],
    ['./src/services/tool/first-party-providers/system/tools/task-tool', 'TaskTool'],
    ['./src/services/tool/first-party-providers/system/tools/employee-tool', 'EmployeeTool'],
    ['./src/services/tool/first-party-providers/system/tools/pipeline-tool', 'PipelineTool'],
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
  const errors = new Map<string, string>();
  const fingerprint = (file: string) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  const refresh = () => {
    // Each explicit file is an independent publication boundary. A broken edit
    // must not prevent a different service from accepting its own correction.
    for (const file of files) {
      try {
        const hash = fingerprint(file);
        if (applied.get(file) === hash) { errors.delete(file); continue; }
        const item = boundaries.find(boundary => boundary.file === file);
        const transaction = beginHotModuleReplacement([file]);
        try {
          const candidate = require(file);
          const publish = item?.boundary.prepare(candidate[item.exported]);
          if (fingerprint(file) !== hash) throw Error('Source changed during method preparation');
          if (item) {
            // Retain original DI tokens, collaborator imports and service state.
            // Candidate methods keep their evaluated closure after cache rollback.
            transaction.rollback();
            publish!();
          } else transaction.commit();
        } catch (error) { transaction.rollback(); throw error; }
        applied.set(file, hash);
        errors.delete(file);
        console.info('[source-api] Activated service boundary; original instances retained: ' + file);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        errors.set(file, message);
        console.warn('[source-api] Service candidate rejected; prior methods retained: ' + file + ': ' + message);
      }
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
  const owner = Object.freeze({ version: 7, refresh,
    register(filename: string, exported: string) {
      const file = require.resolve(filename);
      const existing = boundaries.find(item => item.file === file);
      if (existing) {
        if (existing.exported !== exported) throw Error('Service module already has a different HMR export');
        return;
      }
      const loaded = require.cache[file];
      if (!loaded || typeof loaded.exports[exported] !== 'function')
        throw Error('Original service module is not loaded: ' + exported);
      const boundary = createServiceMethodBoundary(loaded.exports[exported]);
      const directory = path.dirname(file);
      if (!files.some(watched => path.dirname(watched) === directory)) {
        const watched = fs.watch(directory, (_event, name) => {
          if (!name || !files.includes(path.join(directory, String(name)))) return;
          clearTimeout(timer); timer = setTimeout(refresh, 150);
        });
        watched.on('error', error => console.warn('[source-api] Service watcher error: ' + error.message));
        watchers.push(watched);
      }
      boundaries.push({ file, exported, boundary });
      files.push(file);
      refresh();
    },
    close() { clearTimeout(timer); for (const watcher of watchers) watcher.close(); } });
  previous?.close();
  (process as any)[key] = owner;
  // Extend the existing native source receipt; the outer watcher still checks
  // exact serving PID and hashes through its authenticated native control.
  (process as any)[statusKey] = Object.freeze({ version: 1, read() {
    const state = native.read();
    return { ...state, applied: { ...state.applied, ...Object.fromEntries(applied) },
      aideServices: { watching: true, lastError: [...errors.values()].join('; ') || undefined,
        errors: Object.fromEntries(errors), files: [...applied.keys()] } };
  } });
  registerServiceHmr(require.resolve('./src/services/tool/first-party-providers/system/tools/todo-tool'), 'TodoTool');
  refresh();
}
