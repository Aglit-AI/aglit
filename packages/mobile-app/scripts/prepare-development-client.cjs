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
async function prepareInput(output, options = {}) {
  if (!options || typeof options !== 'object' || Array.isArray(options) ||
      Object.keys(options).some(key => !['build', 'nativeRef', 'domainRoot', 'registration'].includes(key))) throw Error('Closed development preparation options required');
  if (options.build !== undefined && (typeof options.build !== 'string' || !/^[1-9][0-9]{0,8}$/.test(options.build))) throw Error('Explicit positive Dev build required');
  if (options.nativeRef !== undefined && (typeof options.nativeRef !== 'string' || !/^[a-f0-9]{40}$/.test(options.nativeRef))) throw Error('Exact committed native revision required');
  if (options.domainRoot !== undefined && !['aglit.app', 'dev.aglit.ai'].includes(options.domainRoot)) throw Error('Known private Dev domain root required');
  if (options.domainRoot === 'dev.aglit.ai' && !options.registration) throw Error('New Dev origin requires its registered native Google/Firebase configuration');
  const registration = options.registration ? require('./prepare-staging-client.cjs').readRegistration(options.registration, 'ios', settings.bundleId) : null;
  const nativeRef = options.nativeRef === undefined ? null : execFileSync('git', ['rev-parse', '--verify', options.nativeRef + '^{commit}'], {cwd: sourceRoot, encoding: 'utf8'}).trim();
  if (nativeRef !== null && nativeRef !== options.nativeRef) throw Error('Exact native commit required');
  const preparedSettings = {...settings, ...(options.build ? {build: options.build} : {}),
    ...(options.domainRoot === 'dev.aglit.ai' ? {appOrigin:'https://dev.aglit.ai'} : {})};
  const nativeBytes = file => nativeRef ? execFileSync('git', ['show', nativeRef + ':' + file], {cwd: sourceRoot, maxBuffer: 20 * 1024 ** 2}) : fs.readFileSync(path.join(sourceRoot, file));
  for (const file of ['packages/mobile-app/scripts/prepare-development-client.cjs', 'packages/mobile-app/scripts/development-native-compatibility.cjs', 'scripts/mobile/release-native-inputs.py']) {
    if (nativeRef && hash(fs.readFileSync(path.join(sourceRoot, file))) !== hash(nativeBytes(file))) throw Error('Native compatibility preparation must execute its exact committed source');
  }
  const proof = require('./development-native-compatibility.cjs').compatibility(sourceRoot, {sourceRef: nativeRef});
  const nativeCompatibility = {version: proof.version, fingerprint: proof.fingerprint, inputs: proof.inputs};
  const pipeline = fs.realpathSync(path.join(os.homedir(), '.aglit-ai/pipelines'));
  if (!path.isAbsolute(output) || !path.resolve(output).startsWith(pipeline + path.sep) || fs.existsSync(output)) throw Error('Use a new dedicated output directory under ~/.aglit-ai/pipelines');
  fs.mkdirSync(output, {recursive: true, mode: 0o700});
  if (fs.realpathSync(output) !== output) throw Error('Canonical development output required');
  const generatedRoot = path.join(output, 'source');
  const appRoot = path.join(generatedRoot, 'packages/mobile-app');
  fs.mkdirSync(appRoot, {recursive: true});
  fs.symlinkSync(path.join(sourceRoot, 'node_modules'), path.join(generatedRoot, 'node_modules'), 'dir');
  const packageJson = JSON.parse(nativeBytes('packages/mobile-app/package.json').toString());
  packageJson.version = preparedSettings.version;
  fs.writeFileSync(path.join(appRoot, 'package.json'), JSON.stringify(packageJson, null, 2) + '\n');
  const nativeTree = nativeRef ? execFileSync('git', ['ls-tree', '-r', '-z', nativeRef, '--', 'packages/mobile-app/ios'], {cwd: sourceRoot}).toString().split('\0').filter(Boolean) : null;
  if (nativeTree?.some(entry => !/^100(?:644|755) blob [a-f0-9]{40}\tpackages\/mobile-app\/ios\//.test(entry))) throw Error('Committed authored native files required');
  const files = nativeTree ? nativeTree.map(entry => entry.slice(entry.indexOf('\t') + 1)) : execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', 'packages/mobile-app/ios'], {cwd: sourceRoot}).toString().split('\0').filter(Boolean);
  if (!files.length || files.length > 2000) throw Error('Bounded native source snapshot required');
  const sources = [];
  for (const file of [...new Set(files)]) {
    const input = path.join(sourceRoot, file);
    if (!nativeRef && !fs.existsSync(input)) continue;
    if (!nativeRef) {
      const stat = fs.lstatSync(input);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 20 * 1024 ** 2) throw Error('Native authored files required');
    }
    const bytes = nativeBytes(file), relative = file.slice('packages/mobile-app/'.length);
    sources.push({file, sha256: hash(bytes)});
    const destination = path.join(appRoot, relative);
    fs.mkdirSync(path.dirname(destination), {recursive: true});
    const text = /\.(?:swift|m|mm|h|plist|entitlements|pbxproj|xcscheme|xcconfig|json)$/.test(file);
    fs.writeFileSync(destination, text ? bytes.toString().replaceAll('ai.aglit.mobile', preparedSettings.bundleId).replaceAll('console.aglit.ai', new URL(preparedSettings.appOrigin).hostname).replaceAll('aglit-ai', preparedSettings.scheme) : bytes);
  }
  for (const source of sources) if (hash(nativeBytes(source.file)) !== source.sha256) throw Error('Native source changed while taking snapshot; preserve this attempt and prepare a fresh output');
  // Autolinking resolves the shared installed dependencies to their real paths.
  // Only their location changes; retain every locked version and checksum.
  const lock = path.join(appRoot, 'ios/Podfile.lock');
  const dependencyPath = path.relative(path.dirname(lock), path.join(sourceRoot, 'node_modules'));
  fs.writeFileSync(lock, fs.readFileSync(lock, 'utf8').replaceAll('../../../node_modules/', dependencyPath + '/'));
  const appJson = JSON.parse(nativeBytes('packages/mobile-app/app.json').toString().replaceAll('ai.aglit.mobile', preparedSettings.bundleId).replaceAll('console.aglit.ai', new URL(preparedSettings.appOrigin).hostname).replaceAll('aglit-ai', preparedSettings.scheme));
  appJson.expo.name = preparedSettings.name; appJson.expo.slug = 'aglit-mobile-dev'; appJson.expo.scheme = preparedSettings.scheme;
  appJson.expo.ios.bundleIdentifier = preparedSettings.bundleId;
  appJson.expo.version = preparedSettings.version; appJson.expo.ios.buildNumber = preparedSettings.build;
  if (registration) appJson.expo.ios.infoPlist.CFBundleURLTypes = [{CFBundleURLSchemes: [preparedSettings.scheme,
    ...[registration.value.googleLoginIosClientId, registration.value.googleToolsIosClientId]
      .map(client => 'com.googleusercontent.apps.' + client.split('.apps.googleusercontent.com')[0])]}];
  fs.writeFileSync(path.join(appRoot, 'app.json'), JSON.stringify(appJson, null, 2) + '\n');
  if (registration) fs.writeFileSync(path.join(appRoot, 'ios/AglitAI/GoogleService-Info.plist'), registration.firebase);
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
  execFileSync('/usr/libexec/PlistBuddy', ['-c', `Set :CFBundleDisplayName ${preparedSettings.name}`, info]);
  for (const filename of [info, ...['NotificationService', 'VoiceLiveActivity']
    .map(extension => path.join(appRoot, 'ios', extension, 'Info.plist'))]) {
    if (!fs.existsSync(filename)) continue;
    execFileSync('python3', ['-c', `import plistlib,sys
p=sys.argv[1]
with open(p,'rb') as f: values=plistlib.load(f)
values['CFBundleVersion']=sys.argv[2]
values['CFBundleShortVersionString']=sys.argv[3]
with open(p,'wb') as f: plistlib.dump(values,f)
`, filename, preparedSettings.build, preparedSettings.version]);
  }
  // A committed native baseline must also freeze every executable preparation
  // transform. Never mix a historical delegate with live, unreviewed adapters.
  const recipeFiles = ['patch-development-bundle.cjs', 'configure-development-bundle.cjs',
    'templates/development-scene-lifecycle.swift', 'templates/development-bundle-connection.swift'];
  const recipeRoot = nativeRef ? path.join(output, 'native-preparation') : __dirname;
  const preparationSources = [];
  if (nativeRef) {
    for (const relative of recipeFiles) {
      const file = 'packages/mobile-app/scripts/' + relative;
      const bytes = nativeBytes(file), destination = path.join(recipeRoot, relative);
      fs.mkdirSync(path.dirname(destination), {recursive: true});
      fs.writeFileSync(destination, bytes, {flag: 'wx', mode: 0o600});
      preparationSources.push({file, sha256: hash(bytes)});
    }
  }
  const sceneAdapter = fs.readFileSync(path.join(recipeRoot, 'templates/development-scene-lifecycle.swift'), 'utf8');
  const delegateFile = path.join(appRoot, 'ios/AglitAI/AppDelegate.swift');
  const nativeDelegate = fs.readFileSync(delegateFile, 'utf8');
  if (!nativeDelegate.includes('window = UIWindow(frame: UIScreen.main.bounds)') || nativeDelegate.includes('class AglitDevSceneDelegate')) throw Error('Revalidate the Expo SDK 54 scene adapter for the current native startup');
  fs.writeFileSync(delegateFile, nativeDelegate + sceneAdapter);
  require(path.join(recipeRoot, 'patch-development-bundle.cjs')).patch(path.join(appRoot, 'ios'), {nativeFingerprint: nativeCompatibility.fingerprint});
  // Keep the installed Dev transport's fixed legacy Metro host during the
  // additive API/renderer migration; aglit.app retains its existing certificate.
  execFileSync('python3', ['-c', `import plistlib,sys
p=sys.argv[1]
with open(p,'rb') as f: info=plistlib.load(f)
info['UIApplicationSceneManifest']={'UIApplicationSupportsMultipleScenes':False,'UISceneConfigurations':{'UIWindowSceneSessionRoleApplication':[{'UISceneConfigurationName':'Aglit Development','UISceneClassName':'UIWindowScene','UISceneDelegateClassName':'$(PRODUCT_MODULE_NAME).AglitDevSceneDelegate'}]}}
with open(p,'wb') as f: plistlib.dump(info,f)
`, info]);
  execFileSync('python3', ['-c', `import plistlib,sys
p=sys.argv[1]
with open(p,'rb') as f: values=plistlib.load(f)
if sys.argv[2]: values['AglitPrivateDevEnvironmentRegistration']=sys.argv[2]
else: values.pop('AglitPrivateDevEnvironmentRegistration',None)
with open(p,'wb') as f: plistlib.dump(values,f)
`, info, options.domainRoot === 'dev.aglit.ai' && registration ? 'dev.aglit.ai:' + registration.registrationSha256 : '']);
  // Keep Dev app links separate, while retaining the Google SDK callback schemes
  // required by the same admitted native login/tools clients. Removing these makes
  // GoogleSignin reject before it can present the provider authorization page.
  const googleCallbackSchemes = [...new Set((appJson.expo.ios.infoPlist.CFBundleURLTypes || [])
    .flatMap(type => type.CFBundleURLSchemes || [])
    .filter(scheme => /^com\.googleusercontent\.apps\.[a-zA-Z0-9-]+$/.test(scheme)))];
  if (!googleCallbackSchemes.length) throw Error('Native Google callback schemes are required for Dev sign-in');
  execFileSync('python3', ['-c', `import json,plistlib,sys
p=sys.argv[1]
with open(p,'rb') as f: info=plistlib.load(f)
info['CFBundleURLTypes']=[{'CFBundleURLSchemes':json.loads(sys.argv[2])}]
with open(p,'wb') as f: plistlib.dump(info,f)
`, info, JSON.stringify([preparedSettings.scheme, ...googleCallbackSchemes])]);
  for (const entitlement of ['AglitAI.Debug.entitlements', 'AglitAI.entitlements']) {
    const filename = path.join(appRoot, 'ios/AglitAI', entitlement);
    fs.writeFileSync(filename, fs.readFileSync(filename, 'utf8').replace('<string>development</string>', '<string>production</string>'));
  }
  fs.writeFileSync(path.join(appRoot, 'ios/AglitAI/AglitAIDevServer.generated.swift'), `let AglitAIDevServerURLString: String? = "${preparedSettings.metroOrigin}"\n`);
  const scheme = path.join(appRoot, 'ios/AglitAI.xcodeproj/xcshareddata/xcschemes/AglitAI.xcscheme');
  fs.writeFileSync(scheme, fs.readFileSync(scheme, 'utf8').replace(/(<ArchiveAction\s+buildConfiguration = ")Release("[\s\S]*?<\/ArchiveAction>)/, '$1Debug$2'));
  const badge = Buffer.from('<svg width="1024" height="1024" xmlns="http://www.w3.org/2000/svg"><rect x="96" y="780" width="832" height="164" rx="50" fill="#111827"/><text x="512" y="900" font-family="Helvetica,Arial,sans-serif" font-weight="bold" font-size="128" text-anchor="middle" fill="white">DEV</text></svg>');
  const icon = await sharp(nativeBytes('packages/mobile-app/assets/icon-ios.png')).resize(1024, 1024).composite([{input: badge}]).removeAlpha().png().toBuffer();
  fs.writeFileSync(path.join(appRoot, 'ios/AglitAI/Images.xcassets/AppIcon.appiconset/App-Icon-1024x1024@1x.png'), icon);
  fs.writeFileSync(path.join(output, 'development-client.json'), JSON.stringify({kind: 'aglit-isolated-ios-development-client-v1', ...preparedSettings, sourceRoot, nativeRef, nativeCompatibility, ...(registration ? {registrationSha256:registration.registrationSha256, firebaseSha256:hash(registration.firebase)} : {}), javascriptSource: 'live-checkout', javascriptHeadAtPreparation: execFileSync('git', ['rev-parse', 'HEAD'], {cwd: sourceRoot, encoding: 'utf8'}).trim(), metadataSources: ['packages/mobile-app/app.json', 'packages/mobile-app/package.json', 'packages/mobile-app/assets/icon-ios.png'].map(file => ({file, sha256: hash(nativeBytes(file))})), sources, preparationSources, sceneAdapterSha256: hash(sceneAdapter), connectionAdapterSha256: hash(fs.readFileSync(path.join(recipeRoot, 'templates/development-bundle-connection.swift'))), createdAt: new Date().toISOString()}, null, 2) + '\n', {mode: 0o600});
  const endpoints = {
    ENVIRONMENT: 'development', DOMAIN: options.domainRoot || 'aglit.app',
    API_BASE_URL: `${preparedSettings.appOrigin}/api`,
    CHAT_HOST_URL: preparedSettings.appOrigin,
    REMOTE_ACCESS_API_URL: `${preparedSettings.appOrigin}/remote-access/api`,
    REMOTE_SURFACE_HOST_URL: preparedSettings.appOrigin,
    GOOGLE_OAUTH_REDIRECT_URI: `${preparedSettings.appOrigin}/oauth/callback`,
    FACEBOOK_OAUTH_REDIRECT_URI: `${preparedSettings.appOrigin}/oauth/callback`,
    APPLE_OAUTH_REDIRECT_URI: `${preparedSettings.appOrigin}/oauth/callback`,
    X_OAUTH_REDIRECT_URI: `${preparedSettings.appOrigin}/oauth/callback`,
  };
  const metroEnv = Object.entries(endpoints).flatMap(([key, value]) =>
    ['', '_IOS'].map(platform => `EXPO_PUBLIC_${key}${platform}=${value}`));
  if (registration) metroEnv.push(...Object.entries({
    EXPO_PUBLIC_GOOGLE_LOGIN_WEB_CLIENT_ID:registration.value.googleLoginWebClientId,
    EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID:registration.value.googleToolsWebClientId,
    EXPO_PUBLIC_GOOGLE_LOGIN_IOS_CLIENT_ID:registration.value.googleLoginIosClientId,
    EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID:registration.value.googleToolsIosClientId,
  }).map(([key,value])=>`${key}=${value}`));
  fs.writeFileSync(path.join(output, 'metro.env'), [...metroEnv,
    `EXPO_PACKAGER_PROXY_URL=${preparedSettings.metroOrigin}`, 'EXPO_NO_DOTENV=1', ''].join('\n'), {mode: 0o600});
  return {output, appRoot, ...preparedSettings, nativeRef, sourceFiles: sources.length};
}
async function prepare(output, options = {}) {
  return require('./mobile-preparation-lifecycle.cjs').createLifecycle().withPreparation(output, 'development-ios', () => prepareInput(output,options));
}
module.exports = {prepare, settings};
if (require.main === module) {
  const args = process.argv.slice(2), output = args.shift(), options = {};
  if (!output || !path.isAbsolute(output)) throw Error('Usage: prepare-development-client.cjs ABSOLUTE_NEW_OUTPUT [--build NUMBER] [--native-ref COMMIT] [--domain-root aglit.app|dev.aglit.ai] [--registration JSON]');
  while (args.length) {
    const flag = args.shift(), value = args.shift();
    const key = flag === '--build' ? 'build' : flag === '--native-ref' ? 'nativeRef' : flag === '--domain-root' ? 'domainRoot' : flag === '--registration' ? 'registration' : null;
    if (!key || !value || Object.hasOwn(options, key)) throw Error('Closed development preparation arguments required');
    options[key] = value;
  }
  prepare(path.resolve(output), options).then(value => console.log(JSON.stringify(value))).catch(error => {console.error(error.message); process.exitCode = 1;});
}
