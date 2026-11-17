import * as fs from 'node:fs';
import * as path from 'node:path';
import { container, inject, singleton } from 'tsyringe';
import { ConversationSearchService as RuntimeSearchService } from '@aglit-ai/runtime-api/node/conversations/conversation-search-service';
import { resolveSessionPath } from '@aglit-ai/runtime-api/node/conversations/session-path-resolver';
import { readSessionConfig } from '@aglit-ai/runtime-api/node/conversations/chat-history-service';
import { isReassignedSourceChat } from '../devices/task-reassignment-state';
import { FileStorageManager } from '../core/file-storage-manager';
import { resolveBetterSqlitePath, resolveBetterSqliteNativePath } from '../core/sqlite-storage-backend';
export type { SearchResult } from '@aglit-ai/runtime-api/node/conversations/conversation-search-service';

const resolveSearchWorkerPath = (): string => {
  const workerName = 'conversation-search-worker.js';
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  const developmentDist = process.env.NODE_ENV !== 'production' && process.env.AGLIT_ELECTRON_DIST_DIR?.trim();
  const candidates = [
    ...(developmentDist && path.isAbsolute(developmentDist)
      ? [path.join(developmentDist, 'desktop-app', 'electron', workerName)]
      : []),
    path.join(__dirname, workerName),
    path.resolve(__dirname, '../../../../dist-electron/desktop-app/electron', workerName),
    path.resolve(__dirname, '..', 'api', 'src', 'services', 'chat', workerName),
    ...(resourcesPath
      ? ['app.asar.unpacked', 'app'].flatMap(root => [
          path.join(resourcesPath, root, 'dist-electron', 'desktop-app', 'electron', workerName),
          path.join(
            resourcesPath,
            root,
            'dist-electron',
            'desktop-app',
            'api',
            'src',
            'services',
            'chat',
            workerName
          ),
        ])
      : []),
  ];
  const resolved = candidates.find(candidate => fs.existsSync(candidate));
  if (!resolved) throw new Error('Conversation search worker is missing from the runtime build');
  return resolved;
};

/** Native packaging/profile composition; runtime-api owns search/index/worker behavior. */
@singleton()
export class ConversationSearchService extends RuntimeSearchService {
  constructor(@inject('StorageManager') storage: FileStorageManager) {
    super(storage.userDataPath, {
      resolveWorkerPath: resolveSearchWorkerPath,
      resolveSqlite: () => {
        const modulePath = resolveBetterSqlitePath();
        return { modulePath, nativePath: resolveBetterSqliteNativePath(modulePath) };
      },
      getAgent: employeeId => container.resolve<{ getAgent(id: string, options: { skipProviderHydration: boolean }): Promise<{ name: string } | null> }>('EmployeeManagementService').getAgent(employeeId, { skipProviderHydration: true }),
      isChatDiscoverable: (sessionId, employeeId) => {
        const config = readSessionConfig(resolveSessionPath(storage, { sessionId, employeeId }));
        if (!config || config.employeeId !== employeeId ||
            typeof config.taskId !== 'string' || typeof config.deviceId !== 'string') return true;
        const sourceId = config.nativeHistorySourceSessionId;
        return !isReassignedSourceChat(storage.userDataPath, config.taskId, {
          sessionId: typeof sourceId === 'string' ? sourceId : sessionId,
          employeeId,
          deviceId: config.deviceId,
        });
      },
      nativeSearch: async (employeeId, query, limit) => {
        const { listNativeEmployeeConversations } = await import('../provider/codex-session-history');
        return (await listNativeEmployeeConversations(storage, employeeId, { limit, offset: 0, searchTerm: query })).conversations;
      },
    });
  }
}
