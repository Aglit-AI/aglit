#!/usr/bin/env node
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const repo = path.resolve(import.meta.dirname, '../..');
const require = createRequire(import.meta.url);
const output = process.argv[2];
const dist = process.env.AGLIT_DESKTOP_DIST_DIR;
if (!output || !path.isAbsolute(output))
  throw new Error('Pass an absolute task-owned evidence directory');
if (fs.existsSync(output) && fs.readdirSync(output).length > 0)
  throw new Error(
    'Evidence directory must be empty; preserve prior runs and pass a fresh directory'
  );
if (!dist || !fs.existsSync(path.join(dist, 'preview-capture.html')))
  throw new Error('Set AGLIT_DESKTOP_DIST_DIR to a built production preview entry');
fs.mkdirSync(output, { recursive: true });
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const hashFile = file => ({
  path: file,
  sha256: digest(fs.readFileSync(file)),
  bytes: fs.statSync(file).size,
});
const walk = root =>
  fs
    .readdirSync(root, { withFileTypes: true })
    .flatMap(entry => {
      const file = path.join(root, entry.name);
      return entry.isDirectory() ? walk(file) : entry.isFile() ? [file] : [];
    })
    .sort();
const testFile =
  'packages/desktop-app/api/src/services/remote/useful-todo-delivery.benchmark.test.ts';
const sourceFiles = [
  testFile,
  'scripts/test/run-useful-todo-benchmark.mjs',
  'scripts/test/build-useful-todo-preview.mjs',
  'packages/desktop-app/api/src/services/remote/push-notification-service.ts',
  'packages/desktop-app/api/src/services/remote/chat-attention-events.ts',
  'packages/desktop-app/api/src/services/chat/participant-viewed-updates.ts',
  'packages/desktop-app/api/src/services/chat/session-todo-service.ts',
  'packages/desktop-app/api/src/services/tool/first-party-providers/system/tools/todo-tool.ts',
  'packages/desktop-app/api/src/services/tool/proof-media-service.ts',
  'packages/desktop-app/api/src/services/agent/approval-notification-preview.tsx',
  'packages/desktop-app/src/preview-capture.tsx',
  'packages/desktop-app/src/components/chat/FormattedToolRequestAndResponse.tsx',
  'packages/desktop-app/src/components/chat/tool-previews/terminal-action-preview.tsx',
  'packages/public-api/src/worker/push-notification-management-worker.ts',
];
const sources = sourceFiles.map(file => ({ ...hashFile(path.join(repo, file)), path: file }));
const build = walk(dist).map(file => ({ ...hashFile(file), path: path.relative(dist, file) }));
const generatedInputs = ['packages/types/src/generated', 'packages/desktop-app/src/generated']
  .flatMap(dir => walk(path.join(repo, dir)))
  .map(file => ({ ...hashFile(file), path: path.relative(repo, file) }));
const runtimePackages = ['types', 'public-api-client', 'crypto']
  .flatMap(name => walk(path.join(repo, 'packages', name, 'dist')))
  .map(file => ({ ...hashFile(file), path: path.relative(repo, file) }));
const version = name => require(`${name}/package.json`).version;
const startedAt = new Date().toISOString();
const result = spawnSync(
  process.execPath,
  [
    path.join(repo, 'scripts/test/run-focused-jest.mjs'),
    testFile,
    '--runInBand',
    '--json',
    `--outputFile=${path.join(output, 'jest-result.json')}`,
  ],
  {
    cwd: repo,
    env: { ...process.env, AGLIT_USEFUL_TODO_PROOF_DIR: output },
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
  }
);
fs.writeFileSync(path.join(output, 'run.log'), (result.stdout || '') + (result.stderr || ''));
const scored = fs.existsSync(path.join(output, 'jest-result.json'))
  ? JSON.parse(fs.readFileSync(path.join(output, 'jest-result.json')))
  : null;
const manifest = {
  schemaVersion: 1,
  startedAt,
  finishedAt: new Date().toISOString(),
  gitBase: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim(),
  sourceTreeSha256: digest(JSON.stringify(sources)),
  sources,
  fixtureSourceSha256: sources[0].sha256,
  modelPrompt: {
    sha256: null,
    exercised: false,
    reason:
      'Deterministic producer/render/relay benchmark; no model prompt or provider was invoked.',
  },
  previewBuildSha256: digest(JSON.stringify(build)),
  build,
  generatedInputsSha256: digest(JSON.stringify(generatedInputs)),
  generatedInputs,
  runtimePackagesSha256: digest(JSON.stringify(runtimePackages)),
  runtimePackages,
  toolchain: {
    node: process.version,
    playwright: version('playwright'),
    jest: version('jest'),
    typescript: version('typescript'),
    vite: version('vite'),
  },
  score: {
    passed: scored?.numPassedTests ?? 0,
    failed: scored?.numFailedTests ?? 0,
    total: scored?.numTotalTests ?? 0,
    exitCode: result.status,
  },
  artifacts: walk(output)
    .filter(file => /\.(?:png|webm|json|log)$/.test(file) && !file.endsWith('manifest.json'))
    .map(file => ({ ...hashFile(file), path: path.relative(output, file) })),
  gaps: [
    'Fixtures choose notification methods; model judgment of useful human-needed work versus routine status was not measured.',
    'Synthetic authenticated identity and recipient resolver injected; production account authentication and media access control not exercised.',
    'WebPush transport captured in memory; no real APNs/FCM, native decryption, OS banner, phone display or email delivery.',
    'Session event fanout and timeline persistence captured at existing seams; production UI subscription/replay not exercised.',
    'Completion validates missing/audited evidence and persisted state; no semantic proof-review or production task success claim.',
    'Execution-history provenance injected; the proof image is a real browser screenshot of synthetic renderer input, not an actual terminal-tool run.',
  ],
};
fs.writeFileSync(path.join(output, 'manifest.json'), JSON.stringify(manifest, null, 2));
console.log(
  JSON.stringify(
    {
      score: manifest.score,
      previewBuildSha256: manifest.previewBuildSha256,
      fixtureSourceSha256: manifest.fixtureSourceSha256,
      manifest: path.join(output, 'manifest.json'),
    },
    null,
    2
  )
);
process.exitCode = result.status ?? 1;
