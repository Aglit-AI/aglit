import { employeeStoragePath } from '../identity/installed-employee-identity';
import * as fs from 'fs';
import * as path from 'path';
import { createSessionLifecycleService as createLifecycle } from '../../../provider/session-lifecycle.cjs';
import { patchSessionConfigFile, writeSessionConfigFile } from './session-config-utils';
export type { SessionTerminalReason, SessionStopAuditRecord } from '../../../provider/session-lifecycle.cjs';

/** Node storage adapter; terminal-state and lease invalidation policy is shared. */
export function createSessionLifecycleService(runtimePaths: { getUserDataPath(): string }) {
  return createLifecycle({
    configPaths(sessionId, employeeId, explicitSessionPath) {
      const paths = new Set<string>();
      if (explicitSessionPath) paths.add(path.join(explicitSessionPath, 'session-config.json'));
      if (employeeId) paths.add(employeeStoragePath(runtimePaths.getUserDataPath(), employeeId, 'sessions', sessionId, 'session-config.json'));
      paths.add(path.join(runtimePaths.getUserDataPath(), 'sessions', sessionId, 'session-config.json'));
      return [...paths];
    },
    read: file => JSON.parse(fs.readFileSync(file, 'utf8')),
    readAsync: async file => JSON.parse(await fs.promises.readFile(file, 'utf8')),
    write: writeSessionConfigFile,
    patch: patchSessionConfigFile,
  });
}
