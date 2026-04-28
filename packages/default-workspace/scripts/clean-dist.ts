import fs from 'node:fs';
import { resolveBuildDistRoot } from './dist-paths.ts';

fs.rmSync(resolveBuildDistRoot(), {
  recursive: true,
  force: true,
  maxRetries: 8,
  retryDelay: 100,
});
