#!/usr/bin/env node
'use strict';
// Produce a separate native Dev project. Never rewrite the production project,
// provisioning, profiles, account data or the active phone installation.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const {execFileSync} = require('node:child_process');
const sharp = require('sharp');
const sourceRoot = path.resolve(__dirname, '../../..');
const settings = Object.freeze({name: 'Aglit (Dev)', bundleId: 'ai.aglit.mobile.dev', scheme: 'aglit-ai-dev', version: '1.0.0', build: '4', metroOrigin: 'https://metro.aglit.app', appOrigin: 'https://console.aglit.app'});
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
async function prepare(output) {
  const pipeline = fs.realpathSync(path.join(os.homedir(), '.aglit-ai/pipelines'));
  if (!path.isAbsolute(output) || !path.resolve(output).startsWith(pipeline + path.sep) || fs.existsSync(output)) throw Error('Use a new dedicated output directory under ~/.aglit-ai/pipelines');
  fs.mkdirSync(output, {recursive: true, mode: 0o700});
  if (fs.realpathSync(output) !== output) throw Error('Canonical development output required');
  const generatedRoot = path.join(output, 'source');
  const appRoot = path.join(generatedRoot, 'packages/mobile-app');
  fs.mkdirSync(appRoot, {recursive: true});
  fs.symlinkSync(path.join(sourceRoot, 'node_modules'), path.join(generatedRoot, 'node_modules'), 'dir');
  const packageJson = JSON.parse(fs.readFileSync(path.join(sourceRoot, 'packages/mobile-app/package.json'), 'utf8'));
  packageJson.version = settings.version;
  fs.writeFileSync(path.join(appRoot, 'package.json'), JSON.stringify(packageJson, null, 2) + '\n');
  const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', 'packages/mobile-app/ios'], {cwd: sourceRoot}).toString().split('\0').filter(Boolean);
  if (!files.length || files.length > 2000) throw Error('Bounded native source snapshot required');
  const sources = [];
  for (const file of [...new Set(files)]) {
    const input = path.join(sourceRoot, file);
    if (!fs.existsSync(input)) continue;
    const stat = fs.lstatSync(input);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 20 * 1024 ** 2) throw Error('Native authored files required');
    const bytes = fs.readFileSync(input), relative = file.slice('packages/mobile-app/'.length);
    sources.push({file, sha256: hash(bytes)});
    const destination = path.join(appRoot, relative);
    fs.mkdirSync(path.dirname(destination), {recursive: true});
    const text = /\.(?:swift|m|mm|h|plist|entitlements|pbxproj|xcscheme|xcconfig|json)$/.test(file);
    fs.writeFileSync(destination, text ? bytes.toString().replaceAll('ai.aglit.mobile', settings.bundleId).replaceAll('console.aglit.ai', new URL(settings.appOrigin).hostname).replaceAll('aglit-ai', settings.scheme) : bytes);
  }
  for (const source of sources) if (hash(fs.readFileSync(path.join(sourceRoot, source.file))) !== source.sha256) throw Error('Native source changed while taking snapshot; preserve this attempt and prepare a fresh output');
  // Autolinking resolves the shared installed dependencies to their real paths.
  // Only their location changes; retain every locked version and checksum.
  const lock = path.join(appRoot, 'ios/Podfile.lock');
  const dependencyPath = path.relative(path.dirname(lock), path.join(sourceRoot, 'node_modules'));
  fs.writeFileSync(lock, fs.readFileSync(lock, 'utf8').replaceAll('../../../node_modules/', dependencyPath + '/'));
  const appJson = JSON.parse(fs.readFileSync(path.join(sourceRoot, 'packages/mobile-app/app.json'), 'utf8').replaceAll('ai.aglit.mobile', settings.bundleId).replaceAll('console.aglit.ai', new URL(settings.appOrigin).hostname).replaceAll('aglit-ai', settings.scheme));
  appJson.expo.name = settings.name; appJson.expo.slug = 'aglit-mobile-dev'; appJson.expo.scheme = settings.scheme;
  appJson.expo.ios.bundleIdentifier = settings.bundleId;
  appJson.expo.version = settings.version; appJson.expo.ios.buildNumber = settings.build;
  fs.writeFileSync(path.join(appRoot, 'app.json'), JSON.stringify(appJson, null, 2) + '\n');
  fs.symlinkSync(path.join(sourceRoot, 'packages/mobile-app/node_modules'), path.join(appRoot, 'node_modules'), 'dir');
  const mobileSource = path.join(sourceRoot, 'packages/mobile-app');
  const authored = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', 'packages/mobile-app'], {cwd: sourceRoot}).toString().split('\0').filter(Boolean);
  const liveEntries = new Set(authored.map(file => file.slice('packages/mobile-app/'.length).split('/')[0]));
  for (const name of liveEntries) {
    if (name.startsWith('.') || ['ios', 'android', 'app.json', 'package.json', 'metro.config.js', 'node_modules'].includes(name)) continue;
    const input = path.join(mobileSource, name);
    if (fs.existsSync(input)) fs.symlinkSync(input, path.join(appRoot, name));
  }
  fs.writeFileSync(path.join(appRoot, 'metro.config.js'),
    `const config = require(${JSON.stringify(path.join(mobileSource, 'metro.config.js'))});\nconfig.projectRoot = __dirname;\nconfig.watchFolders = [...new Set([...(config.watchFolders || []), ${JSON.stringify(mobileSource)}])];\nmodule.exports = config;\n`);
  const info = path.join(appRoot, 'ios/AglitAI/Info.plist');
  execFileSync('/usr/libexec/PlistBuddy', ['-c', `Set :CFBundleDisplayName ${settings.name}`, info]);
  for (const filename of [info, path.join(appRoot, 'ios/NotificationService/Info.plist')]) {
    execFileSync('/usr/libexec/PlistBuddy', ['-c', `Set :CFBundleVersion ${settings.build}`, '-c', `Set :CFBundleShortVersionString ${settings.version}`, filename]);
  }
  const sceneAdapter = fs.readFileSync(path.join(__dirname, 'templates/development-scene-lifecycle.swift'), 'utf8');
  const delegateFile = path.join(appRoot, 'ios/AglitAI/AppDelegate.swift');
  const nativeDelegate = fs.readFileSync(delegateFile, 'utf8');
  if (!nativeDelegate.includes('window = UIWindow(frame: UIScreen.main.bounds)') || nativeDelegate.includes('class AglitDevSceneDelegate')) throw Error('Revalidate the Expo SDK 54 scene adapter for the current native startup');
  fs.writeFileSync(delegateFile, nativeDelegate + sceneAdapter);
  require('./patch-development-bundle.cjs').patch(path.join(appRoot, 'ios'));
  execFileSync('python3', ['-c', `import plistlib,sys
p=sys.argv[1]
with open(p,'rb') as f: info=plistlib.load(f)
info['UIApplicationSceneManifest']={'UIApplicationSupportsMultipleScenes':False,'UISceneConfigurations':{'UIWindowSceneSessionRoleApplication':[{'UISceneConfigurationName':'Aglit Development','UISceneClassName':'UIWindowScene','UISceneDelegateClassName':'$(PRODUCT_MODULE_NAME).AglitDevSceneDelegate'}]}}
with open(p,'wb') as f: plistlib.dump(info,f)
`, info]);
  // The Dev app must never claim the production app’s callback schemes.
  execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Delete :CFBundleURLTypes', '-c', 'Add :CFBundleURLTypes array', '-c', 'Add :CFBundleURLTypes:0 dict', '-c', 'Add :CFBundleURLTypes:0:CFBundleURLSchemes array', '-c', `Add :CFBundleURLTypes:0:CFBundleURLSchemes:0 string ${settings.scheme}`, info]);
  for (const entitlement of ['AglitAI.Debug.entitlements', 'AglitAI.entitlements']) {
    const filename = path.join(appRoot, 'ios/AglitAI', entitlement);
    fs.writeFileSync(filename, fs.readFileSync(filename, 'utf8').replace('<string>development</string>', '<string>production</string>'));
  }
  fs.writeFileSync(path.join(appRoot, 'ios/AglitAI/AglitAIDevServer.generated.swift'), `let AglitAIDevServerURLString: String? = "${settings.metroOrigin}"\n`);
  const scheme = path.join(appRoot, 'ios/AglitAI.xcodeproj/xcshareddata/xcschemes/AglitAI.xcscheme');
  fs.writeFileSync(scheme, fs.readFileSync(scheme, 'utf8').replace(/(<ArchiveAction\s+buildConfiguration = ")Release("[\s\S]*?<\/ArchiveAction>)/, '$1Debug$2'));
  const badge = Buffer.from('<svg width="1024" height="1024" xmlns="http://www.w3.org/2000/svg"><rect x="96" y="780" width="832" height="164" rx="50" fill="#111827"/><text x="512" y="900" font-family="Helvetica,Arial,sans-serif" font-weight="bold" font-size="128" text-anchor="middle" fill="white">DEV</text></svg>');
  const icon = await sharp(path.join(sourceRoot, 'packages/mobile-app/assets/icon-ios.png')).resize(1024, 1024).composite([{input: badge}]).removeAlpha().png().toBuffer();
  fs.writeFileSync(path.join(appRoot, 'ios/AglitAI/Images.xcassets/AppIcon.appiconset/App-Icon-1024x1024@1x.png'), icon);
  fs.writeFileSync(path.join(output, 'development-client.json'), JSON.stringify({kind: 'aglit-isolated-ios-development-client-v1', ...settings, sourceRoot, sources, sceneAdapterSha256: hash(sceneAdapter), createdAt: new Date().toISOString()}, null, 2) + '\n', {mode: 0o600});
  const endpoints = {
    ENVIRONMENT: 'development', DOMAIN: 'aglit.app',
    API_BASE_URL: `${settings.appOrigin}/api`,
    CHAT_HOST_URL: settings.appOrigin,
    REMOTE_ACCESS_API_URL: `${settings.appOrigin}/remote-access/api`,
    REMOTE_SURFACE_HOST_URL: settings.appOrigin,
    GOOGLE_OAUTH_REDIRECT_URI: `${settings.appOrigin}/oauth/callback`,
    FACEBOOK_OAUTH_REDIRECT_URI: `${settings.appOrigin}/oauth/callback`,
    APPLE_OAUTH_REDIRECT_URI: `${settings.appOrigin}/oauth/callback`,
    X_OAUTH_REDIRECT_URI: `${settings.appOrigin}/oauth/callback`,
  };
  const metroEnv = Object.entries(endpoints).flatMap(([key, value]) =>
    ['', '_IOS'].map(platform => `EXPO_PUBLIC_${key}${platform}=${value}`));
  fs.writeFileSync(path.join(output, 'metro.env'), [...metroEnv,
    `EXPO_PACKAGER_PROXY_URL=${settings.metroOrigin}`, 'EXPO_NO_DOTENV=1', ''].join('\n'), {mode: 0o600});
  return {output, appRoot, ...settings, sourceFiles: sources.length};
}
module.exports = {prepare, settings};
if (require.main === module) {
  if (process.argv.length !== 3) throw Error('Usage: prepare-development-client.cjs ABSOLUTE_NEW_OUTPUT');
  prepare(path.resolve(process.argv[2])).then(value => console.log(JSON.stringify(value))).catch(error => {console.error(error.message); process.exitCode = 1;});
}
