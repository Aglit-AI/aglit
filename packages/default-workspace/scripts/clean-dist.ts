import fs from 'node:fs';
import { resolveBuildDistRoot } from './dist-paths.ts';

fs.rmSync(resolveBuildDistRoot(), { recursive: true, force: true });
