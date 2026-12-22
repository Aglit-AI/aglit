'use strict';
// Second half of build:compile:raw.
// With ee/packages/team-api present this is Aglit's hosted build: type-check the
// team entry, then build every Worker (wrangler.toml starts from the ee/ entry).
// Without it, build the AGPL core Worker from src/worker/public-api-worker.ts.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const packageRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(packageRoot, '../..');
const hasTeamApi = fs.existsSync(path.join(repoRoot, 'ee/packages/team-api'));

function run(command, args) {
  const result = spawnSync(command, args, {
    cwd: packageRoot,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  if (result.error) {
    console.error(`[build-edition-workers] Failed to start ${command}: ${result.error.message}`);
    process.exit(1);
  }
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

if (hasTeamApi) {
  run('tsc', ['-p', '../../ee/packages/team-api/tsconfig.json']);
  run('pnpm', ['run', 'build:workers']);
} else {
  // Aglit's own Pipeline and release builds always include ee/. Never fall back there.
  const releaseKeys = [
    'AGLIT_PACKAGE_CD_SOURCE_COMMIT',
    'AGLIT_PIPELINE_RELEASE_AUTHORIZATION',
    'AGLIT_DEPLOY_SOURCE_REVISION',
  ].filter(key => process.env[key] !== undefined);
  if (releaseKeys.length > 0) {
    console.error(
      `[build-edition-workers] ee/packages/team-api is missing, but this is an Aglit release build (${releaseKeys.join(', ')}). Refusing to build the core Worker in its place.`
    );
    process.exit(1);
  }
  console.log(
    '[build-edition-workers] ee/packages/team-api is absent: building the AGPL core Worker into dist/core/public-api.'
  );
  // The Staging build receipt (scripts/staging/record-build.cjs) belongs to Aglit's hosted build only.
  for (const script of [
    'build:worker-public-api:core',
    'build:worker-subdomain',
    'build:worker-third-party-api',
    'build:worker-notification',
  ]) {
    run('pnpm', ['run', script]);
  }
}
