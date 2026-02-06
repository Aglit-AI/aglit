#!/usr/bin/env node

/**
 * Prepare a fake "new" version for the auto-updater without rebuilding.
 * By default we copy an existing artifact, rewrite latest-mac.yml, and
 * drop everything into release/local/feed for the dev server to host.
 * Pass --build if you truly need to run electron-builder again.
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { validateFeed } = require('./utils/feed-validator');

const args = process.argv.slice(2);

const desktopAppDir = path.resolve(__dirname, '..');
const repoRoot = path.resolve(desktopAppDir, '..', '..');
const releaseRoot = path.join(repoRoot, 'release');
const localRoot = path.join(releaseRoot, 'local');
const artifactsRoot = path.join(localRoot, 'artifacts');
const feedDir = path.join(localRoot, 'feed');

const timestamp = new Date().toISOString().replace(/[-:.TZ]/g, '');
let targetVersion = (process.env.AGLIT_LOCAL_VERSION || '').trim();

const pnpmCmd = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';

const env = {
  ...process.env,
  NODE_ENV: 'production',
  SKIP_CODE_SIGNING: '1',
  APPLE_SKIP_NOTARIZE: '1',
  CSC_IDENTITY_AUTO_DISCOVERY: 'false',
};

const reuseOnly =
  process.env.AGLIT_LOCAL_REUSE_ONLY === '1' || args.includes('--reuse') || args.includes('--fast');

const forceBuild =
  !reuseOnly &&
  (process.env.AGLIT_LOCAL_FORCE_BUILD === '1' ||
    args.includes('--build') ||
    args.includes('--full'));

console.log('\n🧪 Local auto-update deploy\n');

if (forceBuild) {
  console.log('⚠️  Full electron-builder package requested (--build). This will take a while.\n');
  runFullBuildFlow();
} else {
  console.log('⚡ Fast mode: reusing existing release artifacts for update testing.\n');
  reuseExistingArtifacts();
}

function reuseExistingArtifacts() {
  ensureDir(feedDir);

  const customSourceDir = process.env.AGLIT_LOCAL_SOURCE_DIR
    ? path.resolve(process.env.AGLIT_LOCAL_SOURCE_DIR)
    : null;

  const explicitManifestPath = process.env.AGLIT_LOCAL_SOURCE_MANIFEST
    ? path.resolve(process.env.AGLIT_LOCAL_SOURCE_MANIFEST)
    : null;

  const sourceVersionOverride = process.env.AGLIT_LOCAL_SOURCE_VERSION || null;
  const inferredManifestCandidates = [
    explicitManifestPath,
    customSourceDir ? path.join(customSourceDir, 'latest-mac.yml') : null,
    sourceVersionOverride
      ? path.join(artifactsRoot, sourceVersionOverride, 'latest-mac.yml')
      : null,
    path.join(releaseRoot, 'latest-mac.yml'),
  ].filter(Boolean);

  const manifestPath = inferredManifestCandidates.find(candidate => fs.existsSync(candidate));

  if (!manifestPath || !fs.existsSync(manifestPath)) {
    console.error(
      `❌ Cannot find a source manifest (tried: ${inferredManifestCandidates.join(', ')}). Build once with electron-builder to seed release artifacts.`
    );
    process.exit(1);
  }

  const manifestContents = fs.readFileSync(manifestPath, 'utf8');
  const versionMatch = manifestContents.match(/^version:\s*(.+)$/m);
  const sourceVersion =
    process.env.AGLIT_LOCAL_SOURCE_VERSION || (versionMatch ? versionMatch[1].trim() : null);

  if (!sourceVersion) {
    console.error('❌ Unable to infer source version from latest-mac.yml');
    process.exit(1);
  }

  const sourceBase = `Aglit.AI-${sourceVersion}-mac-arm64`;
  const computedTargetVersion = ensureTargetVersionFromSource(sourceVersion);
  const targetBase = `Aglit.AI-${computedTargetVersion}-mac-arm64`;
  const releaseDate = new Date().toISOString();

  fs.rmSync(feedDir, { recursive: true, force: true });
  ensureDir(feedDir);

  const copyPlan = [
    {
      label: 'zip',
      fileName: `${sourceBase}.zip`,
      required: true,
      targetName: `${targetBase}.zip`,
    },
    {
      label: 'zip.blockmap',
      fileName: `${sourceBase}.zip.blockmap`,
      required: true,
      targetName: `${targetBase}.zip.blockmap`,
    },
    {
      label: 'dmg',
      fileName: `${sourceBase}.dmg`,
      required: false,
      targetName: `${targetBase}.dmg`,
    },
    {
      label: 'dmg.blockmap',
      fileName: `${sourceBase}.dmg.blockmap`,
      required: false,
      targetName: `${targetBase}.dmg.blockmap`,
    },
  ];

  const copied = new Set();

  for (const step of copyPlan) {
    const sourcePath = findArtifact(step.fileName, sourceVersion, customSourceDir);
    if (!sourcePath) {
      if (step.required) {
        console.error(`❌ Missing source artifact ${step.fileName}.`);
        console.error(
          '   Run `pnpm run deploy -- --mac` once or point AGLIT_LOCAL_SOURCE_DIR to a release.'
        );
        process.exit(1);
      } else {
        console.log(`⚠️  Skipping ${step.fileName} (not found)`);
        continue;
      }
    }

    const destinationPath = path.join(feedDir, step.targetName);
    fs.copyFileSync(sourcePath, destinationPath);
    copied.add(step.label);
    console.log(`📦 Copied ${step.fileName} → ${step.targetName}`);
  }

  let updatedManifest = manifestContents;
  const versionLine = `version: ${computedTargetVersion}`;
  if (updatedManifest.match(/^version:/m)) {
    updatedManifest = updatedManifest.replace(/^version:\s*(.+)$/m, versionLine);
  } else {
    updatedManifest = `${versionLine}\n${updatedManifest}`;
  }

  updatedManifest = rewriteManifestArtifactNames(updatedManifest, targetBase);

  const releaseDateLine = `releaseDate: '${releaseDate}'`;
  if (updatedManifest.match(/^releaseDate:/m)) {
    updatedManifest = updatedManifest.replace(/^releaseDate:.*$/m, releaseDateLine);
  } else {
    updatedManifest = `${updatedManifest.trimEnd()}\n${releaseDateLine}\n`;
  }

  if (!copied.has('dmg')) {
    updatedManifest = stripManifestEntry(updatedManifest, `${targetBase}.dmg`);
  }

  fs.writeFileSync(path.join(feedDir, 'latest-mac.yml'), updatedManifest, 'utf8');

  const validation = validateFeed(feedDir);
  if (validation.ok) {
    console.log(`\n✅ Local feed spoofed version ${computedTargetVersion} is ready for testing.`);
  } else {
    console.warn('\n⚠️  Local feed validation failed:');
    validation.missing.forEach(item => console.warn(`   • Missing ${item}`));
  }

  console.log('\n🧪 This deploy is for local update testing only.');
  console.log(`   Source version: ${sourceVersion}`);
  console.log(`   Spoofed version: ${computedTargetVersion}`);
  console.log(`   Feed directory: ${feedDir}`);
  console.log('   Serve via `pnpm run dev` (starts the local update server automatically).');
  console.log('   Set AGLIT_DEV_UPDATE_FEED_URL=http://localhost:5500 if you override defaults.\n');
}

function runFullBuildFlow() {
  const buildVersion = ensureTargetVersionForBuild();
  const outputDir = path.join(artifactsRoot, buildVersion);
  ensureDir(outputDir);
  ensureDir(feedDir);

  let skipBuild =
    process.env.AGLIT_LOCAL_SKIP_BUILD !== '0' ||
    args.includes('--skip-build') ||
    args.includes('--fast');

  const distDir = path.join(desktopAppDir, 'dist');
  const distElectronDir = path.join(desktopAppDir, 'dist-electron');

  if (skipBuild) {
    const hasDist = fs.existsSync(distDir) && fs.existsSync(distElectronDir);
    if (hasDist) {
      console.log('⚡ Skipping UI/electron rebuild (using existing dist artifacts).');
      console.log('   Remove dist/ to force a rebuild or run with --build.\n');
    } else {
      console.log('⚠️ dist output missing; running full build before packaging.\n');
      skipBuild = false;
    }
  }

  if (!skipBuild) {
    run(pnpmCmd, ['run', 'build'], { cwd: desktopAppDir, env });
  }

  const spawnHelperPath = path.join(
    desktopAppDir,
    'node_modules',
    'node-pty',
    'build',
    'Release',
    'spawn-helper'
  );

  if (!fs.existsSync(spawnHelperPath)) {
    console.log('🛠️ node-pty spawn helper missing; running pnpm run rebuild...');
    run(pnpmCmd, ['run', 'rebuild'], { cwd: desktopAppDir, env });
  }

  fs.rmSync(outputDir, { recursive: true, force: true });
  ensureDir(outputDir);

  run(
    pnpmCmd,
    [
      'exec',
      'electron-builder',
      '--config',
      'electron-builder.config.cjs',
      '--mac',
      'zip',
      `--config.extraMetadata.version=${buildVersion}`,
      `--config.directories.output=${outputDir}`,
      '--publish',
      'never',
    ],
    { cwd: desktopAppDir, env }
  );

  const zipName = `Aglit.AI-${buildVersion}-mac-arm64.zip`;
  const requiredFiles = [zipName, `${zipName}.blockmap`, 'latest-mac.yml'];

  for (const file of requiredFiles) {
    const filePath = path.join(outputDir, file);
    if (!fs.existsSync(filePath)) {
      console.error(`❌ Missing ${file} in ${outputDir}`);
      process.exit(1);
    }
  }

  for (const file of requiredFiles) {
    const source = path.join(outputDir, file);
    const destination = path.join(feedDir, file);
    fs.copyFileSync(source, destination);
    console.log(`📦 Copied ${file} → ${destination}`);
  }

  console.log('\n✅ Local update artifacts have been rebuilt.');
  console.log(`   Feed directory: ${feedDir}`);
  console.log(`   Version:        ${buildVersion}`);
  console.log(
    '   Serve with:     pnpm run dev (starts the local update feed on http://localhost:5500)\n'
  );
}

function findArtifact(fileName, sourceVersion, customSourceDir) {
  const locations = [
    customSourceDir,
    releaseRoot,
    path.join(artifactsRoot, sourceVersion),
    artifactsRoot,
  ].filter(Boolean);

  for (const location of locations) {
    const candidate = path.join(location, fileName);
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  return null;
}

function stripManifestEntry(manifest, fileName) {
  const pattern = new RegExp(
    `\\n\\s*- url:\\s*${escapeRegExp(fileName)}[\\s\\S]*?(?=\\n\\s*- url:|\\npath:|$)`,
    'm'
  );
  return manifest.replace(pattern, '\n');
}

function rewriteManifestArtifactNames(manifest, targetBase) {
  let next = manifest;
  next = next.replace(
    /^(\s*- url:\s*['"]?)Aglit\.AI-[^'"\s]+-mac-arm64\.zip(['"]?)\s*$/gm,
    `$1${targetBase}.zip$2`
  );
  next = next.replace(
    /^(\s*- url:\s*['"]?)Aglit\.AI-[^'"\s]+-mac-arm64\.dmg(['"]?)\s*$/gm,
    `$1${targetBase}.dmg$2`
  );
  next = next.replace(
    /^(path:\s*['"]?)Aglit\.AI-[^'"\s]+-mac-arm64\.zip(['"]?)\s*$/m,
    `$1${targetBase}.zip$2`
  );
  return next;
}

function ensureTargetVersionFromSource(sourceVersion) {
  if (targetVersion) {
    return targetVersion;
  }
  const bumped = bumpPatchVersion(sourceVersion);
  targetVersion = `${bumped}-local.${timestamp}`;
  return targetVersion;
}

function ensureTargetVersionForBuild() {
  if (targetVersion) {
    return targetVersion;
  }
  targetVersion = `0.0.0-local.${timestamp}`;
  return targetVersion;
}

function bumpPatchVersion(version) {
  const parts = version.split('.');
  if (parts.length >= 3) {
    const [major, minor, patch, ...rest] = parts;
    if (/^\d+$/.test(patch)) {
      const bumpedPatch = Number.parseInt(patch, 10) + 1;
      return `${major}.${minor}.${bumpedPatch}${rest.length ? `.${rest.join('.')}` : ''}`;
    }
  }
  return `${version}.1`;
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function ensureDir(targetPath) {
  fs.mkdirSync(targetPath, { recursive: true });
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    stdio: 'inherit',
    ...options,
  });

  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}
