'use strict';

// Exports the phone app's JavaScript as an expo-updates (protocol 0) update that
// the website serves under /mobile-updates/<platform>/. The bundle is compiled
// without EXPO_PUBLIC values and reads the installed build's own values
// (config/embeddedPublicEnv.ts), so Staging and Production serve the same bytes.
//
// An update only reaches builds with the same runtime version. native-runtime.json
// records that version and the native fingerprint it was cut from. When native
// code changes, the fingerprint no longer matches and nothing is published (phones
// keep their embedded JavaScript) until a native build ships with a bumped version:
//   node packages/mobile-app/scripts/export-web-update.cjs --bump
// then commit the changed Expo.plist, AndroidManifest.xml and native-runtime.json.

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {execFileSync, spawnSync} = require('node:child_process');

const appRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(appRoot, '../..');
const runtimeFile = path.join(appRoot, 'native-runtime.json');
const plistFile = path.join(appRoot, 'ios/AglitAI/Supporting/Expo.plist');
const manifestFile = path.join(appRoot, 'android/app/src/main/AndroidManifest.xml');
const platforms = ['ios', 'android'];
const maxFileBytes = 24 * 1024 * 1024; // Workers static assets stop at 25 MiB.
const contentTypes = {
  js: 'application/javascript', hbc: 'application/javascript', bundle: 'application/javascript',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  svg: 'image/svg+xml', ttf: 'font/ttf', otf: 'font/otf', woff: 'font/woff', woff2: 'font/woff2',
  json: 'application/json', mp3: 'audio/mpeg', wav: 'audio/wav', mp4: 'video/mp4',
};

const git = (...args) => execFileSync('git', args, {cwd: repoRoot, encoding: 'utf8', maxBuffer: 64 * 1024 ** 2,
  env: {...process.env, GIT_OPTIONAL_LOCKS: '0'}}).trim();

function packageDirectory(name) {
  for (const base of [path.join(appRoot, 'node_modules'), path.join(repoRoot, 'node_modules')]) {
    const directory = path.join(base, ...name.split('/'));
    if (fs.existsSync(path.join(directory, 'package.json'))) return directory;
  }
  return null;
}

// Generated license notices are text the app displays. Regenerating them changes no native
// code the JavaScript calls, so they do not stop a web update (2026-12-20: two such files
// had blocked every phone update since Dec 15).
const displayOnlyNativeFiles = new Set([
  'packages/mobile-app/android/app/src/main/assets/AglitNotices.txt',
  'packages/mobile-app/ios/AglitAI/NativeOpenSourceNotices.txt',
]);

/** Committed native inputs plus the declared versions of dependencies with native code. */
function nativeFingerprint() {
  const hash = crypto.createHash('sha256');
  const files = git('ls-files', '-z', '--', 'packages/mobile-app/ios', 'packages/mobile-app/android',
    'packages/mobile-app/app.json', 'packages/mobile-app/app.config.js').split('\0')
    .filter(file => file && !displayOnlyNativeFiles.has(file)).sort();
  // Working-tree bytes with CRLF folded, so every checkout of one commit agrees.
  for (const file of files)
    hash.update(file + '\0').update(fs.readFileSync(path.join(repoRoot, file)).toString('latin1').replace(/\r\n/g, '\n') + '\0');
  const pkg = JSON.parse(fs.readFileSync(path.join(appRoot, 'package.json'), 'utf8'));
  const native = [];
  for (const name of Object.keys(pkg.dependencies ?? {}).sort()) {
    const directory = packageDirectory(name);
    if (!directory) throw Error(`Dependency ${name} is not installed`);
    const entries = fs.readdirSync(directory);
    if (entries.some(entry => entry === 'ios' || entry === 'android' || entry === 'expo-module.config.json' || entry.endsWith('.podspec')))
      native.push(`${name}@${pkg.dependencies[name]}`); // The committed range, so any checkout agrees.
  }
  return hash.update(native.join('\n')).digest('hex');
}

function nativeRuntimeVersions() {
  const plist = /<key>EXUpdatesRuntimeVersion<\/key>\s*<string>([^<]+)<\/string>/.exec(fs.readFileSync(plistFile, 'utf8'))?.[1];
  const android = /android:name="expo\.modules\.updates\.EXPO_RUNTIME_VERSION" android:value="([^"]+)"/.exec(fs.readFileSync(manifestFile, 'utf8'))?.[1];
  return {plist, android};
}

function bump() {
  const current = JSON.parse(fs.readFileSync(runtimeFile, 'utf8'));
  const match = /^aglit-native-(\d+)$/.exec(current.runtimeVersion);
  if (!match) throw Error('Unexpected runtime version in native-runtime.json');
  const next = `aglit-native-${Number(match[1]) + 1}`;
  const swap = (file, from, to) => {
    const text = fs.readFileSync(file, 'utf8');
    if (text.split(from).length !== 2) throw Error(`Expected one runtime version in ${path.relative(repoRoot, file)}`);
    fs.writeFileSync(file, text.replace(from, to));
  };
  swap(plistFile, `<string>${current.runtimeVersion}</string>`, `<string>${next}</string>`);
  swap(manifestFile, `android:value="${current.runtimeVersion}"`, `android:value="${next}"`);
  fs.writeFileSync(runtimeFile, JSON.stringify({runtimeVersion: next, nativeFingerprint: nativeFingerprint()}, null, 2) + '\n');
  console.log(`[mobile-update] Runtime version is now ${next}. Commit it with the native change and ship a native build.`);
}

function sha256url(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function exportPlatform(platform, workDirectory, outputDirectory, runtimeVersion, createdAt) {
  const exported = path.join(workDirectory, platform);
  const environment = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('EXPO_PUBLIC_')));
  Object.assign(environment, {EXPO_NO_DOTENV: '1', NODE_ENV: 'production', CI: '1', EXPO_NO_TELEMETRY: '1'});
  const cli = require.resolve('expo/bin/cli', {paths: [appRoot]});
  // The Metro cache key includes the (empty) public environment, so reuse is safe.
  const child = spawnSync(process.execPath, [cli, 'export', '--platform', platform, '--output-dir', exported],
    {cwd: appRoot, env: environment, stdio: 'inherit', timeout: 20 * 60 * 1000});
  if (child.status !== 0) throw Error(`expo export failed for ${platform}`);
  const metadata = JSON.parse(fs.readFileSync(path.join(exported, 'metadata.json'), 'utf8')).fileMetadata?.[platform];
  if (!metadata?.bundle) throw Error(`expo export wrote no ${platform} bundle`);

  const target = path.join(outputDirectory, platform);
  fs.mkdirSync(path.join(target, 'files'), {recursive: true});
  const publish = (relative, extension) => {
    const bytes = fs.readFileSync(path.join(exported, relative));
    if (bytes.length > maxFileBytes) throw Error(`${relative} is larger than the website can serve`);
    const key = crypto.createHash('md5').update(bytes).digest('hex');
    const fileExtension = '.' + extension;
    fs.writeFileSync(path.join(target, 'files', key + fileExtension), bytes);
    return {hash: sha256url(bytes), key, contentType: contentTypes[extension] ?? 'application/octet-stream',
      fileExtension, url: `/mobile-updates/${platform}/files/${key}${fileExtension}`};
  };
  const launchAsset = publish(metadata.bundle, 'bundle');
  const assets = (metadata.assets ?? []).map(asset => publish(asset.path, asset.ext));
  const identity = crypto.createHash('sha256').update(JSON.stringify([runtimeVersion, launchAsset.hash, assets.map(asset => asset.hash)])).digest('hex');
  const id = `${identity.slice(0, 8)}-${identity.slice(8, 12)}-4${identity.slice(13, 16)}-a${identity.slice(17, 20)}-${identity.slice(20, 32)}`;
  // URLs are origin-relative: each website answers with its own origin (Staging or Production).
  fs.writeFileSync(path.join(target, 'manifest.json'), JSON.stringify(
    {id, createdAt, runtimeVersion, launchAsset, assets, metadata: {}, extra: {}}) + '\n');
  console.log(`[mobile-update] ${platform} update ${id} (${runtimeVersion}, ${assets.length} assets)`);
}

function main(argv) {
  if (argv.includes('--bump')) return bump();
  const runtime = JSON.parse(fs.readFileSync(runtimeFile, 'utf8'));
  if (argv.includes('--check')) {
    const fingerprint = nativeFingerprint();
    console.log(JSON.stringify({...runtime, currentFingerprint: fingerprint, matches: fingerprint === runtime.nativeFingerprint, ...nativeRuntimeVersions()}));
    return;
  }
  const outIndex = argv.indexOf('--out');
  // --website writes into the Console build the Public API pipeline deploys to Staging and Production.
  const outputDirectory = argv.includes('--website')
    ? path.join(repoRoot, 'packages/public-api', process.env.AGLIT_REMOTE_ACCESS_DIST_DIR?.trim() || 'remote-access-dist', 'mobile-updates')
    : outIndex >= 0 && argv[outIndex + 1] ? path.resolve(argv[outIndex + 1]) : null;
  if (!outputDirectory) throw Error('Usage: export-web-update.cjs --website | --out <dir> | --check | --bump');
  if (argv.includes('--website') && !fs.existsSync(path.dirname(outputDirectory))) throw Error('Build the Console first');
  fs.rmSync(outputDirectory, {recursive: true, force: true});

  const versions = nativeRuntimeVersions();
  if (versions.plist !== runtime.runtimeVersion || versions.android !== runtime.runtimeVersion)
    throw Error('Expo.plist, AndroidManifest.xml and native-runtime.json name different runtime versions');
  const fingerprint = nativeFingerprint();
  if (fingerprint !== runtime.nativeFingerprint) {
    console.warn(`[mobile-update] Native phone code changed since ${runtime.runtimeVersion}; not publishing a web update. ` +
      'Run `node packages/mobile-app/scripts/export-web-update.cjs --bump`, commit, and ship a native build.');
    return;
  }
  const createdAt = new Date(git('log', '-1', '--format=%cI', 'HEAD')).toISOString();
  const workDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-mobile-update-'));
  try {
    // The bundle embeds the phone's local UI documents, generated from this commit.
    const assets = spawnSync(process.execPath, [path.join(repoRoot, 'scripts/mobile/build-local-ui-assets.cjs')],
      {cwd: appRoot, stdio: 'inherit', timeout: 5 * 60 * 1000});
    if (assets.status !== 0) throw Error('Phone local UI assets failed to build');
    for (const platform of platforms) exportPlatform(platform, workDirectory, outputDirectory, runtime.runtimeVersion, createdAt);
  } catch (error) {
    // A failed phone export must not block the website: phones keep their current JavaScript.
    fs.rmSync(outputDirectory, {recursive: true, force: true});
    console.warn('[mobile-update] Web update export failed; not publishing:', error.message);
  } finally {
    fs.rmSync(workDirectory, {recursive: true, force: true});
  }
}

try { main(process.argv.slice(2)); }
catch (error) {
  console.error('[mobile-update]', error.message);
  // Never block a website deploy: phones keep the JavaScript they have.
  if (!process.argv.includes('--website')) process.exitCode = 1;
}
