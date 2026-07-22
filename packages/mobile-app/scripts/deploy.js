#!/usr/bin/env node

/**
 * Mobile deploy orchestrator
 * - macOS default: iOS
 * - Windows/Linux default: Android
 * - Use --ios, --android, or --all to override
 */

const { spawnSync } = require('child_process');
const path = require('path');
const repoRoot = path.resolve(__dirname, '../../..');

function log(message) {
  console.log(`[Mobile Deploy] ${message}`);
}

function error(message) {
  console.error(`[Mobile Deploy] ${message}`);
}

function run(script, args) {
  const result = spawnSync(process.execPath, [script, ...args], {
    stdio: 'inherit',
    cwd: process.cwd(),
    env: process.env,
  });
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}
function runPnpm(args) {
  const result = spawnSync('pnpm', args, {
    stdio: 'inherit',
    cwd: repoRoot,
    env: process.env,
    shell: process.platform === 'win32',
  });
  if (result.error) {
    error(`Failed to start pnpm: ${result.error.message}`);
    process.exit(1);
  }
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

function stripOptionsWithValues(args, optionNames) {
  const result = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--') {
      continue;
    }
    const inlineName = optionNames.find(name => arg.startsWith(`${name}=`));
    if (inlineName) {
      continue;
    }
    if (optionNames.includes(arg)) {
      index += 1;
      continue;
    }
    result.push(arg);
  }
  return result;
}

function argsForIos(args) {
  return stripOptionsWithValues(args, ['--track', '--artifact']).filter(
    arg =>
      ![
        '--android-only',
        '--send-for-review',
        '--sync-google-services',
        '--apk',
        '--eas',
        '--skip-clean',
      ].includes(arg)
  );
}

function argsForAndroid(args) {
  return stripOptionsWithValues(args, ['--testflight-groups'])
    .filter(
      arg =>
        ![
          '--',
          '--submit-for-review',
          '--no-submit-for-review',
          '--agentic-submit',
          '--testflight',
          '--submit-testflight',
          '--no-testflight',
          '--submit-beta-review',
          '--no-submit-beta-review',
        ].includes(arg)
    )
    .concat('--android-only');
}

function showHelp() {
  console.log(`
Mobile Deployment

Usage: pnpm run deploy [version-type] [options]

Target selection (optional):
  --ios       - Deploy iOS
  --skip-public-api - Skip public API / remote-access bundle deploy preflight
  --android   - Deploy Android
  --all       - Deploy iOS then Android (macOS only)

Version Types:
  patch (default) - Increment patch version (0.1.0 -> 0.1.1)
  minor           - Increment minor version (0.1.0 -> 0.2.0)
  major           - Increment major version (0.1.0 -> 1.0.0)

Examples:
  pnpm run deploy                 # macOS->iOS, Windows/Linux->Android
  pnpm run deploy minor -- --ios  # Force iOS deploy
  pnpm run deploy -- --android    # Force Android deploy
  pnpm run deploy -- --all        # iOS then Android (macOS only)
  pnpm run deploy -- --skip-public-api  # Native only, for emergency/manual use
  pnpm run deploy:review          # iOS + Android and send both for review

This command delegates to:
  - scripts/deploy-ios.js
  - scripts/deploy-android.js
`);
}

function main() {
  const args = process.argv.slice(2);

  if (args.includes('--help') || args.includes('-h')) {
    showHelp();
    return;
  }

  const wantsIos = args.includes('--ios');
  const wantsAndroid = args.includes('--android');
  const wantsAll = args.includes('--all');
  const skipPublicApi =
    args.includes('--skip-public-api') || process.env.AGLIT_MOBILE_DEPLOY_SKIP_PUBLIC_API === '1';

  const filteredArgs = args.filter(
    arg =>
      arg !== '--ios' && arg !== '--android' && arg !== '--all' && arg !== '--skip-public-api'
  );

  const isMac = process.platform === 'darwin';
  const isWindows = process.platform === 'win32';

  if (!skipPublicApi) {
    log('Deploying public API and remote-access bundle...');
    runPnpm(['--filter', '@aglit-ai/public-api', 'run', 'deploy:wrangler']);
  } else {
    log('Skipping public API deploy preflight by request.');
  }

  if (wantsAll) {
    if (!isMac) {
      error('--all is only supported on macOS (requires Xcode for iOS builds).');
      process.exit(1);
    }
    log('Deploying iOS...');
    run(path.join(__dirname, 'deploy-ios.js'), argsForIos(filteredArgs));
    log('Deploying Android...');
    run(path.join(__dirname, 'deploy-android.js'), [
      ...argsForAndroid(filteredArgs),
      '--no-version-bump',
    ]);
    return;
  }

  if (wantsIos && !isMac) {
    error('iOS deployment requires macOS with Xcode.');
    process.exit(1);
  }

  if (wantsIos) {
    run(path.join(__dirname, 'deploy-ios.js'), argsForIos(filteredArgs));
    return;
  }

  if (wantsAndroid) {
    run(path.join(__dirname, 'deploy-android.js'), argsForAndroid(filteredArgs));
    return;
  }

  // Default: platform-appropriate deploy
  if (isMac) {
    log('Defaulting to iOS deployment on macOS.');
    run(path.join(__dirname, 'deploy-ios.js'), argsForIos(filteredArgs));
    return;
  }

  if (isWindows) {
    log('Defaulting to Android deployment on Windows.');
    run(path.join(__dirname, 'deploy-android.js'), argsForAndroid(filteredArgs));
    return;
  }

  log('Defaulting to Android deployment on non-macOS.');
  run(path.join(__dirname, 'deploy-android.js'), argsForAndroid(filteredArgs));
}

if (require.main === module) {
  main();
}
