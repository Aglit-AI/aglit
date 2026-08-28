import * as os from 'node:os';
import * as path from 'node:path';

import { collectBetterSqlite3ModuleCandidates } from './sqlite-storage-backend';

describe('collectBetterSqlite3ModuleCandidates', () => {
  it('skips packed asar paths and prefers unpacked Electron resources', () => {
    const resourcesPath = path.join(os.tmpdir(), 'Aglit AI.app', 'Contents', 'Resources');
    const runtimeRoot = path.join(os.tmpdir(), 'runtime-root');
    const candidates = collectBetterSqlite3ModuleCandidates({
      resolvedModulePath: path.join(
        resourcesPath,
        'app.asar',
        'node_modules',
        'better-sqlite3',
        'lib',
        'index.js'
      ),
      resourcesPath,
      runtimeRoot,
    });

    expect(candidates).toEqual([
      path.join(
        resourcesPath,
        'app.asar.unpacked',
        'node_modules',
        'better-sqlite3',
        'lib',
        'index.js'
      ),
      path.join(resourcesPath, 'app', 'node_modules', 'better-sqlite3', 'lib', 'index.js'),
      path.join(runtimeRoot, 'node_modules', 'better-sqlite3', 'lib', 'index.js'),
      path.join(
        runtimeRoot,
        'dist-electron',
        'runtime',
        'node_modules',
        'better-sqlite3',
        'lib',
        'index.js'
      ),
    ]);
  });
});
