import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = path.resolve(packageRoot, '../..');
const jestConfig = 'packages/desktop-app/api/jest.integration.config.js';

const suites = [
  {
    name: 'task runtime and review isolation',
    args: [
      'exec',
      'jest',
      '--config',
      jestConfig,
      '--runInBand',
      '--runTestsByPath',
      'packages/desktop-app/api/src/services/task/durable-task-runtime-store.integration.test.ts',
      'packages/desktop-app/api/src/services/tool/first-party-providers/system/tools/workspace-task-quality-review.real-process.integration.test.ts',
    ],
  },
  {
    name: 'bounded timeline reads',
    args: [
      'exec',
      'jest',
      '--config',
      jestConfig,
      '--runInBand',
      '--runTestsByPath',
      'packages/desktop-app/api/src/services/tool/first-party-providers/system/tools/chat-tool.test.ts',
      '--testNamePattern=does not reread unchanged timeline chunks',
    ],
  },
  {
    name: 'WebRTC input routing and isolation',
    args: [
      'exec',
      'jest',
      '--config',
      jestConfig,
      '--runInBand',
      '--runTestsByPath',
      'packages/desktop-app/api/src/routers/remote-desktop-webrtc-input-target.test.ts',
      'packages/desktop-app/api/src/services/core/desktop/remote-desktop-webrtc-input-isolation.test.ts',
      'packages/desktop-app/api/src/services/core/desktop/remote-desktop-webrtc-input-dispatch.test.ts',
    ],
  },
];

const startedAt = Date.now();
for (const suite of suites) {
  const suiteStartedAt = Date.now();
  console.log(`\n[local-reliability] ${suite.name}`);
  const result = spawnSync(process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm', suite.args, {
    cwd: repoRoot,
    env: { ...process.env },
    stdio: 'inherit',
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    console.error(`[local-reliability] failed: ${suite.name}`);
    process.exit(result.status ?? 1);
  }
  console.log(`[local-reliability] passed in ${Date.now() - suiteStartedAt}ms`);
}

console.log(`\n[local-reliability] all suites passed in ${Date.now() - startedAt}ms`);
