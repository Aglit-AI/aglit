'use strict';
const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');

function stageSqliteStorageWorker({ packageDir, outputDirectory, release = false }) {
  const sourceDirectory = path.join(packageDir, 'api/src/services/core');
  fs.mkdirSync(outputDirectory, { recursive: true });
  const modelStore = esbuild.buildSync({
    entryPoints: [path.resolve(packageDir, '../runtime-api/src/node/providers/model-connection-store.ts')],
    bundle: true, platform: 'node', format: 'cjs', target: 'node20',
    minify: release, keepNames: true, sourcemap: false, write: false,
  }).outputFiles[0].contents;
  fs.writeFileSync(path.join(outputDirectory, 'sqlite-model-connection-store.cjs'), modelStore);
  for (const filename of [
    'sqlite-storage-worker.cjs', 'sqlite-storage-request-scope.cjs', 'sqlite-storage-revisions.cjs',
    'sqlite-session-lifecycle.cjs', 'sqlite-chat-stars.cjs', 'sqlite-chat-project-index.cjs',
    'sqlite-verified-chat-input.cjs', 'sqlite-task-admission-fence.cjs',
    'sqlite-pending-requests.cjs',
    'sqlite-task-list-index.cjs',
    'sqlite-task-queue.cjs', 'sqlite-task-discovery-index.cjs', 'sqlite-task-capacity-reader.cjs',
    'sqlite-email-routing-index.cjs', 'sqlite-storage-diagnostics.cjs',
  ]) {
    let code = fs.readFileSync(path.join(sourceDirectory, filename), 'utf8');
    if (filename === 'sqlite-storage-worker.cjs') {
      const dependency = "require('@aglit-ai/runtime-api/node/providers/model-connection-store')";
      if (code.split(dependency).length !== 2) throw Error('SQLite model-store dependency changed');
      code = code.replace(dependency, "require('./sqlite-model-connection-store.cjs')");
    }
    fs.writeFileSync(path.join(outputDirectory, filename), release
      ? esbuild.transformSync(code, { loader: 'js', target: 'node20', minify: true, keepNames: true, sourcemap: false }).code
      : code);
  }
}
module.exports = { stageSqliteStorageWorker };
