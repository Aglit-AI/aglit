import fs from 'node:fs';
import { createRequire } from 'node:module';
import { resolveBuildDistRoot } from './dist-paths.ts';

const require = createRequire(import.meta.url);
const { withWorkspaceDistLock } = require('../../../scripts/build/workspace-dist-lock.cjs');

withWorkspaceDistLock('default-workspace clean-dist', () => {
  fs.rmSync(resolveBuildDistRoot(), {
    recursive: true,
    force: true,
    maxRetries: 8,
    retryDelay: 100,
  });
});
