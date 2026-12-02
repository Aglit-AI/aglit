import * as path from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';
import type { SearchDatabase as DatabaseType } from './conversation-search-bindings';
import { ConversationSearchIndex } from './conversation-search-index';

if (!parentPort) throw new Error('Conversation search must run in a worker thread');
const Database = require(workerData.betterSqlitePath);
const index = new ConversationSearchIndex(
  {
    userDataPath: workerData.userDataPath,
    getFullFilePath: segments => path.join(workerData.userDataPath, ...segments),
  },
  databasePath =>
    new Database(databasePath, {
      timeout: 5000,
      ...(workerData.betterSqliteNativePath
        ? { nativeBinding: workerData.betterSqliteNativePath }
        : {}),
    }) as DatabaseType
);

// Explicit method dispatch keeps the worker protocol bounded to the existing search contract.
parentPort.on('message', async ({ id, method, args }) => {
  try {
    let result: unknown;
    switch (method) {
      case 'search':
        result = await index.search(args[0], args[1], args[2]);
        break;
      case 'indexSessionPaths':
        result = await index.indexSessionPaths(args[0]);
        break;
      case 'indexAllConversations':
        result = await index.indexAllConversations();
        break;
      case 'removeSession':
        result = await index.removeSession(args[0]);
        break;
      case 'clearIndex':
        result = await index.clearIndex();
        break;
      case 'getStats':
        result = index.getStats();
        break;
      default:
        throw new Error(`Unknown conversation search operation: ${method}`);
    }
    parentPort!.postMessage({ id, result });
  } catch (error) {
    parentPort!.postMessage({ id, error: error instanceof Error ? error.message : String(error) });
  }
});
