#!/usr/bin/env node
'use strict';
// Freeze a committed master candidate into a generated build input. The shared
// checkout, Dev shell, production project and installed apps remain untouched.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const {execFileSync, spawn} = require('node:child_process');
const sourceRoot = path.resolve(__dirname, '../../..');
const settings = Object.freeze({name: 'Aglit (Staging)', bundleId: 'ai.aglit.mobile.staging',
  scheme: 'aglit-ai-staging', appOrigin: 'https://staging.aglit.ai'});
const androidDevelopmentSettings = Object.freeze({name: 'Aglit (Dev)', bundleId: 'ai.aglit.mobile.dev', scheme: 'aglit-ai-dev', appOrigin: 'https://dev.aglit.ai'});
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const runGit = (args, offline = false) => execFileSync('git', args, {cwd: sourceRoot, encoding: 'utf8',
  env: {...process.env, GIT_OPTIONAL_LOCKS: '0', ...(offline ? {GIT_NO_LAZY_FETCH: '1'} : {})}, timeout: 60000, maxBuffer: 8 * 1024 ** 2});
const git = (...args) => runGit(args).trim();
function readRegistration(file, platform, bundleId = settings.bundleId) {
  if (!path.isAbsolute(file)) throw Error('Absolute staging registration JSON required');
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 65536) throw Error('Bounded staging registration file required');
  const value = JSON.parse(fs.readFileSync(file, 'utf8'));
  const common = ['version', 'googleLoginWebClientId', 'googleToolsWebClientId'];
  const fields = platform === 'ios' ? ['googleLoginIosClientId', 'googleToolsIosClientId', 'googleServicesIosFile'] :
    ['googleAndroidNativeClientId', 'googleLoginAndroidServerClientId', 'googleToolsAndroidServerClientId', 'googleServicesAndroidFile'];
  if (Object.keys(value).sort().join(',') !== [...common, ...fields].sort().join(',') || value.version !== 1)
    throw Error('Closed platform-specific staging registration required');
  for (const key of [...common, ...fields].filter(key => key.endsWith('ClientId'))) {
    if (typeof value[key] !== 'string' || !/^[0-9]+-[a-zA-Z0-9-]+\.apps\.googleusercontent\.com$/.test(value[key]))
      throw Error(`Registered staging ${key} required`);
  }
  const tools = [value.googleToolsWebClientId, value.googleToolsIosClientId, value.googleToolsAndroidServerClientId].filter(Boolean);
  if ([value.googleLoginWebClientId, value.googleLoginIosClientId, value.googleLoginAndroidServerClientId].filter(Boolean).some(client => tools.includes(client)))
    throw Error('Staging Google login clients must be distinct from tools clients');
  const fileKey = platform === 'ios' ? 'googleServicesIosFile' : 'googleServicesAndroidFile';
  if (typeof value[fileKey] !== 'string' || !path.isAbsolute(value[fileKey])) throw Error('Absolute platform Firebase configuration required');
  const configStat = fs.lstatSync(value[fileKey]);
  if (!configStat.isFile() || configStat.isSymbolicLink() || configStat.size > 1024 ** 2)
    throw Error('Bounded platform Firebase configuration required');
  const bytes = fs.readFileSync(value[fileKey]);
  if (platform === 'ios') {
    const result = execFileSync('/usr/bin/plutil', ['-extract', 'BUNDLE_ID', 'raw', '-o', '-', value[fileKey]], {encoding:'utf8'}).trim();
    const client = execFileSync('/usr/bin/plutil', ['-extract', 'CLIENT_ID', 'raw', '-o', '-', value[fileKey]], {encoding:'utf8'}).trim();
    if (result !== bundleId || ![value.googleLoginIosClientId, value.googleToolsIosClientId].includes(client)) throw Error('Firebase iOS bundle/client must match an explicitly registered native role');
  } else {
    const clients = JSON.parse(bytes).client;
    const staging = clients?.filter(client => client.client_info?.android_client_info?.package_name === bundleId);
    if (staging?.length !== 1 || !staging[0].oauth_client?.some(client => client.client_type === 1 && client.client_id === value.googleAndroidNativeClientId))
      throw Error('Firebase Android package/client must match staging registrations');
  }
  const identity = Object.fromEntries(Object.entries(value).filter(([key]) => !key.endsWith('File')).sort(([left],[right])=>left.localeCompare(right)));
  return {value, firebase: bytes, registrationSha256: hash(Buffer.from(JSON.stringify(identity)))};
}
function pipelineFiles(commit) {
  if (process.env.AGLIT_PIPELINE_SOURCE_COMMIT !== commit || git('rev-parse', 'HEAD') !== commit ||
      git('status', '--porcelain', '--untracked-files=no')) throw Error('Exact admitted mobile source required');
  const paths = runGit(['ls-files', '-t', '-z'], true).split('\0').filter(row => row.startsWith('H '))
    .map(row => row.slice(2));
  if (!paths.includes('packages/mobile-app/app.json') || !paths.includes('pnpm-lock.yaml'))
    throw Error('Admitted mobile source inputs missing');
  return paths;
}
async function archive(commit, destination) {
  // Stream the frozen tree; never link staging JavaScript to the live checkout.
  await new Promise((resolve, reject) => {
    const producer = spawn('git', ['archive', '--format=tar', commit], {cwd: sourceRoot, stdio:['ignore','pipe','pipe']});
    const consumer = spawn('/usr/bin/tar', ['-xf', '-', '-C', destination], {stdio:['pipe','ignore','pipe']});
    producer.stdout.pipe(consumer.stdin);
    producer.stderr.resume(); consumer.stderr.resume();
    let producerCode, consumerCode, failed = false;
    const fail = () => {if (failed) return; failed = true; producer.kill('SIGTERM'); consumer.kill('SIGTERM'); reject(Error('Frozen staging source extraction failed; preserve this attempt'));};
    const finish = () => {if (producerCode === undefined || consumerCode === undefined) return;
      if (producerCode !== 0 || consumerCode !== 0) fail(); else if (!failed) resolve();};
    producer.once('error', fail); consumer.once('error', fail); consumer.stdin.once('error', fail);
    producer.once('close', code => {producerCode = code; finish();});
    consumer.once('close', code => {consumerCode = code; finish();});
  });
}
function assertSourceOnBranch(commit, branch) {
  if (!/^[a-f0-9]{40}$/.test(commit)) throw Error('Exact staging source commit required');
  const head = git('rev-parse', 'HEAD');
  // Reusable Pipeline checkouts fetch the selected commit without necessarily
  // updating remote-tracking branches. Refresh the real branch before admission.
  // Force the tracking ref like git's default refspec: a rewritten or reset remote
  // branch is not a fast-forward, and the ancestry check below still admits only
  // commits on the branch as it is now.
  const ref = 'refs/heads/' + branch;
  const trackingRef = 'refs/remotes/origin/' + branch;
  git('fetch', '--no-tags', '--no-auto-maintenance', 'origin', '+' + ref + ':' + trackingRef);
  if (git('rev-parse', 'HEAD') !== head) throw Error('Staging source HEAD changed during branch refresh');
  git('merge-base', '--is-ancestor', commit, trackingRef);
  if (git('rev-parse', 'HEAD') !== head) throw Error('Staging source HEAD changed during branch admission');
}
async function prepareInput(output, options, channelSettings = settings, pipelineSource = false) {
  const selectedSettings = channelSettings;
  if (selectedSettings !== settings && selectedSettings !== androidDevelopmentSettings) throw Error('Closed native channel configuration required');
  const channel = selectedSettings === settings ? 'staging' : 'development';
  if (channel === 'development' && options?.platform !== 'android') throw Error('Use the existing iOS development preparer');
  if (process.platform !== 'darwin') throw Error('Use the existing macOS native preparation runner');
  if (!options || Object.keys(options).sort().join(',') !== 'build,platform,registration,sourceRef' ||
      !['ios', 'android'].includes(options.platform) || !/^[1-9][0-9]{0,8}$/.test(options.build) ||
      !/^[a-f0-9]{40}$/.test(options.sourceRef)) throw Error('Exact committed source, platform, positive build and registration required');
  const commit = git('rev-parse', '--verify', options.sourceRef + '^{commit}');
  if (commit !== options.sourceRef) throw Error('Exact staging source commit required');
  assertSourceOnBranch(commit, channel === 'staging' ? 'master' : 'dev-swarm');
  const {value: registration, firebase, registrationSha256} = readRegistration(options.registration, options.platform, selectedSettings.bundleId);
  const pipeline = fs.realpathSync(path.join(os.homedir(), '.aglit-ai/pipelines'));
  if (!path.isAbsolute(output) || path.resolve(output) !== output || !output.startsWith(pipeline + path.sep) || fs.existsSync(output))
    throw Error('New task-owned staging output under ~/.aglit-ai/pipelines required');
  // The controller already hydrated the frozen workspace dependency closure.
  const selected = pipelineSource ? pipelineFiles(commit) : null;
  const groups = selected ? [] : [[]];
  // Bounded argument vectors preserve literal path names and avoid platform argv limits.
  for (let start = 0; selected && start < selected.length; start += 256)
    groups.push(selected.slice(start, start + 256).map(name => ':(literal)' + name));
  let total = 0;
  for (const paths of groups) {
    const tree = runGit(['ls-tree', '-rlz', commit, '--', ...paths], pipelineSource);
    for (const row of tree.split('\0')) {
      const size = /^[0-7]{6} blob [a-f0-9]{40}\s+(\d+)\t/.exec(row);
      if (size) total += Number(size[1]);
    }
  }
  const parent = path.dirname(output);
  if (fs.realpathSync(parent) !== parent) throw Error('Existing canonical Pipeline parent required');
  const space = fs.statfsSync(parent);
  if (Number(space.bavail) * Number(space.bsize) < total + 2 * 1024 ** 3) throw Error('Staging source snapshot needs disk headroom before preparation');
  fs.mkdirSync(output, {mode: 0o700});
  const generatedRoot = path.join(output, 'source'); fs.mkdirSync(generatedRoot);
  if (selected) {
    execFileSync('git', ['-c', 'core.autocrlf=false', '-c', 'core.eol=lf', 'checkout-index', '-z', '--stdin', '--prefix=' + generatedRoot + path.sep], {
      cwd: sourceRoot, input: selected.join('\0') + '\0', env: {...process.env, GIT_OPTIONAL_LOCKS:'0', GIT_NO_LAZY_FETCH:'1'}, timeout: 60000});
    if (git('rev-parse', 'HEAD') !== commit || git('status', '--porcelain', '--untracked-files=no'))
      throw Error('Admitted mobile source changed during snapshot');
  } else {
    await archive(commit, generatedRoot);
  }
  const appRoot = path.join(generatedRoot, 'packages/mobile-app');
  if (!fs.existsSync(path.join(appRoot, 'config/mobileAppIdentity.ts')))
    throw Error('Staging source must include native app identity callback routing');
  const replaceNative = directory => {
    for (const entry of fs.readdirSync(directory, {withFileTypes:true})) {
      const file = path.join(directory, entry.name);
      if (entry.isDirectory()) replaceNative(file);
      else if (entry.isFile() && /\.(?:swift|m|mm|h|plist|entitlements|pbxproj|xcscheme|xcconfig|json)$/.test(file)) {
        const text = fs.readFileSync(file, 'utf8');
        fs.writeFileSync(file, text.replaceAll('ai.aglit.mobile', selectedSettings.bundleId)
          .replaceAll('console.aglit.ai', new URL(selectedSettings.appOrigin).hostname).replaceAll('aglit-ai', selectedSettings.scheme));
      }
    }
  };
  if (options.platform === 'ios') {
    replaceNative(path.join(appRoot, 'ios'));
    // Only the Staging signing lane provisions the dynamic notification extension.
    const projectFile = path.join(appRoot, 'ios/AglitAI.xcodeproj/project.pbxproj');
    let project = fs.readFileSync(projectFile, 'utf8');
    for (const [marker, entry] of [
      ['NOTIF001000000000000002 /* NotificationService.appex in Embed Foundation Extensions */,',
        'AB670C000000000000000003 /* NotificationContent.appex in Embed Foundation Extensions */,'],
      ['NOTIF008000000000000001 /* PBXTargetDependency */,',
        'AB670C00000000000000000C /* PBXTargetDependency */,'],
    ]) {
      if (project.split(marker).length !== 2 || project.includes(entry)) throw Error('Unexpected iOS extension embedding configuration');
      project = project.replace(marker, marker + '\n\t\t\t\t' + entry);
    }
    fs.writeFileSync(projectFile, project);
    const plist = path.join(appRoot, 'ios/AglitAI/Info.plist');
    const callbacks = [registration.googleLoginIosClientId, registration.googleToolsIosClientId]
      .map(client => 'com.googleusercontent.apps.' + client.split('.apps.googleusercontent.com')[0]);
    execFileSync('python3', ['-c', `import plistlib,sys,json
p=sys.argv[1]
with open(p,'rb') as f: info=plistlib.load(f)
info['CFBundleDisplayName']=sys.argv[2]
info['CFBundleVersion']=sys.argv[3]
info['CFBundleURLTypes']=[{'CFBundleURLSchemes':[sys.argv[4]]+json.loads(sys.argv[5])}]
with open(p,'wb') as f: plistlib.dump(info,f)
`, plist, selectedSettings.name, options.build, selectedSettings.scheme, JSON.stringify(callbacks)]);
    fs.writeFileSync(path.join(appRoot, 'ios/AglitAI/AglitAIDevServer.generated.swift'), 'let AglitAIDevServerURLString: String? = nil\n');
    fs.writeFileSync(path.join(appRoot, 'ios/AglitAI/GoogleService-Info.plist'), firebase);
    execFileSync('python3', ['-c', `import plistlib,sys
p=sys.argv[1]
with open(p,'rb') as f: info=plistlib.load(f)
info['WKAppBoundDomains']=[sys.argv[2],'accounts.google.com','remotedesktop.google.com']
with open(p,'wb') as f: plistlib.dump(info,f)
`, plist, new URL(selectedSettings.appOrigin).hostname]);
    for (const extension of ['NotificationService', 'NotificationContent', 'VoiceLiveActivity']) {
      const info = path.join(appRoot, 'ios', extension, 'Info.plist');
      if (fs.existsSync(info)) execFileSync('python3', ['-c', `import plistlib,sys
p=sys.argv[1]
with open(p,'rb') as f: info=plistlib.load(f)
info['CFBundleVersion']=sys.argv[2]
info['CFBundleShortVersionString']=sys.argv[3]
with open(p,'wb') as f: plistlib.dump(info,f)
`, info, options.build, JSON.parse(fs.readFileSync(path.join(appRoot, 'app.json'), 'utf8')).expo.version]);
    }
    const scheme = path.join(appRoot, 'ios/AglitAI.xcodeproj/xcshareddata/xcschemes/AglitAI.xcscheme');
    if (!/<ArchiveAction\s+buildConfiguration = "Release"/.test(fs.readFileSync(scheme, 'utf8')))
      throw Error('Staging archives must use Release, with embedded JavaScript and no Metro');
  } else {
    const gradle = path.join(appRoot, 'android/app/build.gradle');
    const original = fs.readFileSync(gradle, 'utf8');
    if (original.split("applicationId 'ai.aglit.mobile'").length !== 2) throw Error('Expected one native Android application ID');
    let generated = original.replace("applicationId 'ai.aglit.mobile'", `applicationId '${selectedSettings.bundleId}'`);
    if (channel === 'development') {
      const suffix = "if (computerEnabled) applicationIdSuffix '.linuxdev'";
      if (generated.split(suffix).length !== 2 || generated.split('react {').length !== 2)
        throw Error('Original Android development variant boundaries required');
      // Keep the registered .dev package and DEBUG=true Metro/HMR host; also bundle assets.
      generated = generated.replace(suffix, '').replace('react {', 'react {\n    debuggableVariants = []');
    }
    fs.writeFileSync(gradle, generated);
    const manifest = path.join(appRoot, 'android/app/src/main/AndroidManifest.xml');
    fs.writeFileSync(manifest, fs.readFileSync(manifest, 'utf8').replaceAll('console.aglit.ai', new URL(selectedSettings.appOrigin).hostname).replaceAll('android:scheme="aglit-ai"', `android:scheme="${selectedSettings.scheme}"`));
    const strings = path.join(appRoot, 'android/app/src/main/res/values/strings.xml');
    fs.writeFileSync(strings, fs.readFileSync(strings, 'utf8').replace('<string name="app_name">Aglit</string>', `<string name="app_name">${selectedSettings.name}</string>`));
    fs.writeFileSync(path.join(appRoot, 'android/app/google-services.json'), firebase);
  }
  const app = JSON.parse(fs.readFileSync(path.join(appRoot, 'app.json'), 'utf8'));
  app.expo.name = selectedSettings.name; app.expo.slug = channel === 'staging' ? 'aglit-mobile-staging' : 'aglit-mobile-dev'; app.expo.scheme = selectedSettings.scheme;
  app.expo.ios.bundleIdentifier = selectedSettings.bundleId; app.expo.ios.buildNumber = options.build;
  app.expo.android.package = selectedSettings.bundleId; app.expo.android.versionCode = Number(options.build);
  if (options.platform === 'android') {
    const gradle=path.join(appRoot,'android/app/build.gradle');
    const gradleSource=fs.readFileSync(gradle,'utf8');
    const authoredCode=/findProperty\('ANDROID_VERSION_CODE'\)\s*\?:\s*'\d+'/g;
    if((gradleSource.match(authoredCode)||[]).length!==1) throw new Error('One authored Android version-code default required');
    fs.writeFileSync(gradle,gradleSource.replace(authoredCode,`findProperty('ANDROID_VERSION_CODE') ?: '${options.build}'`));
    const properties=path.join(appRoot,'android/gradle.properties');
    const current=fs.readFileSync(properties,'utf8').split('\n').filter(line=>!/^ANDROID_VERSION_(CODE|NAME)=/.test(line));
    fs.writeFileSync(properties,current.join('\n') + `\nANDROID_VERSION_CODE=${options.build}\nANDROID_VERSION_NAME=${app.expo.version}\n`);
  }
  app.expo.extra = {...app.expo.extra}; delete app.expo.extra.eas;
  const rewrite = value => typeof value === 'string' ? value.replaceAll('ai.aglit.mobile', selectedSettings.bundleId)
    .replaceAll('console.aglit.ai', new URL(selectedSettings.appOrigin).hostname).replaceAll('aglit-ai://', selectedSettings.scheme + '://') :
    Array.isArray(value) ? value.map(rewrite) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key,item])=>[key,rewrite(item)])) : value;
  app.expo.ios.infoPlist = rewrite(app.expo.ios.infoPlist);
  app.expo.ios.entitlements = rewrite(app.expo.ios.entitlements);
  app.expo.android.intentFilters = rewrite(app.expo.android.intentFilters);
  app.expo.ios.infoPlist.WKAppBoundDomains = [new URL(selectedSettings.appOrigin).hostname, 'accounts.google.com', 'remotedesktop.google.com'];
  app.expo.ios.infoPlist.CFBundleURLTypes = [{CFBundleURLSchemes: [selectedSettings.scheme,
    ...(options.platform === 'ios' ? [registration.googleLoginIosClientId, registration.googleToolsIosClientId].map(client=>'com.googleusercontent.apps.' + client.split('.apps.googleusercontent.com')[0]) : [])]}];
  fs.writeFileSync(path.join(appRoot, 'app.json'), JSON.stringify(app, null, 2) + '\n');
  // Frozen JS callbacks must target this separately installed app, never Prod.
  // mobileAppIdentity selects callbacks from the actual staging bundle ID.
  const endpoints = {ENVIRONMENT:channel, DOMAIN:new URL(selectedSettings.appOrigin).hostname, API_BASE_URL:selectedSettings.appOrigin + '/api',
    REMOTE_ACCESS_API_URL:selectedSettings.appOrigin + '/remote-access/api', REMOTE_SURFACE_HOST_URL:selectedSettings.appOrigin,
    GOOGLE_OAUTH_REDIRECT_URI:selectedSettings.appOrigin + '/oauth/callback', FACEBOOK_OAUTH_REDIRECT_URI:selectedSettings.appOrigin + '/oauth/callback',
    APPLE_OAUTH_REDIRECT_URI:selectedSettings.appOrigin + '/auth/apple/callback', X_OAUTH_REDIRECT_URI:selectedSettings.scheme + '://oauth/x/callback'};
  const environment = {NODE_ENV:'production', EXPO_NO_DOTENV:'1', AGLIT_DEV_AUTO_CONNECT_METRO:'0', APPLE_BUNDLE_ID:selectedSettings.bundleId,
    EXPO_PUBLIC_NATIVE_RUNTIME_UI_URL:selectedSettings.appOrigin, EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID:registration.googleToolsWebClientId,
    EXPO_PUBLIC_GOOGLE_LOGIN_WEB_CLIENT_ID:registration.googleLoginWebClientId,
    ...(options.platform === 'ios' ? {EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID:registration.googleToolsIosClientId, EXPO_PUBLIC_GOOGLE_LOGIN_IOS_CLIENT_ID:registration.googleLoginIosClientId} :
      {EXPO_PUBLIC_GOOGLE_ANDROID_NATIVE_CLIENT_ID:registration.googleAndroidNativeClientId, EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID:registration.googleToolsAndroidServerClientId,
       EXPO_PUBLIC_GOOGLE_LOGIN_ANDROID_CLIENT_ID:registration.googleLoginAndroidServerClientId})};
  for (const [key,value] of Object.entries(endpoints)) for (const suffix of ['', '_IOS', '_ANDROID']) environment[`EXPO_PUBLIC_${key}${suffix}`] = value;
  fs.writeFileSync(path.join(output, channel + '.env'), Object.entries(environment).map(([key,value])=>key + '=' + JSON.stringify(value)).join('\n') + '\n', {mode:0o600});
  const icon = path.join(appRoot, 'assets/icon-ios.png');
  const sharp = require('sharp');
  const { environmentAppIcon, adaptiveLauncherIcon } = require(path.join(appRoot, 'scripts/environment-app-icon.cjs'));
  const iconEnvironment = channel === 'development' ? 'dev' : 'staging';
  const brandedIcon = await environmentAppIcon(sharp, icon, iconEnvironment);
  const opaqueIcon = await sharp(brandedIcon).removeAlpha().png().toBuffer();
  fs.writeFileSync(icon, opaqueIcon);
  if (options.platform === 'ios') {
    fs.writeFileSync(path.join(appRoot, 'ios/AglitAI/Images.xcassets/AppIcon.appiconset/App-Icon-1024x1024@1x.png'), opaqueIcon);
  } else {
    const roundedIconPath = path.join(appRoot, 'assets/icon.png');
    const roundedIcon = await environmentAppIcon(sharp, roundedIconPath, iconEnvironment);
    fs.writeFileSync(roundedIconPath, roundedIcon);
    await adaptiveLauncherIcon(sharp, opaqueIcon, 1024).png()
      .toFile(path.join(appRoot, 'assets/adaptive-icon.png'));
    const resources = path.join(appRoot, 'android/app/src/main/res');
    for (const directory of fs.readdirSync(resources).filter(name => name.startsWith('mipmap-'))) {
      const launcher = path.join(resources, directory, 'ic_launcher.webp');
      const foreground = path.join(resources, directory, 'ic_launcher_foreground.webp');
      if (fs.existsSync(launcher)) {
        const { width } = await sharp(launcher).metadata();
        fs.writeFileSync(launcher, await sharp(roundedIcon).resize(width).webp({ lossless: true }).toBuffer());
      }
      if (fs.existsSync(foreground)) {
        const { width } = await sharp(foreground).metadata();
        fs.writeFileSync(foreground, await adaptiveLauncherIcon(sharp, opaqueIcon, width).webp({ lossless: true }).toBuffer());
      }
    }
  }
  const receipt = {kind:channel === 'staging' ? 'aglit-isolated-staging-client-v1' : 'aglit-isolated-android-development-client-v1', ...selectedSettings, platform:options.platform, build:options.build,
    sourceCommit:commit, javascriptSource:'frozen-commit', releaseConfiguration:channel === 'development' ? 'Debug' : 'Release', metroOrigin:null,
    preparationScriptSha256:hash(fs.readFileSync(__filename)),
    ...(options.platform === 'android' ? {androidNativeRecipeSha256:hash(fs.readFileSync(path.join(output,'source/scripts/mobile/android_native_cache.py'))),nativeBuildJobs:1} : {}),
    registrationSha256, firebaseSha256:hash(firebase), createdAt:new Date().toISOString()};
  fs.writeFileSync(path.join(output,channel + '-client.json'), JSON.stringify(receipt,null,2)+'\n',{mode:0o600});
  return {output,appRoot,...receipt};
}
async function prepare(output, options, {pipelineSource = false, consume} = {}) {
  const lifecycle = require('./mobile-preparation-lifecycle.cjs').createLifecycle();
  // Seal the frozen source before native consumers can be interrupted. Keeping
  // the preparation open across a build loses its recovery snapshot on SIGTERM.
  const prepared = await lifecycle.withPreparation(output, 'staging-'+options.platform,
    () => prepareInput(output, options, settings, pipelineSource));
  if (consume) {
    await consume();
    lifecycle.complete(output);
  }
  return prepared;
}
async function prepareAndroidDevelopment(output, options) {
  if (options?.platform !== 'android') throw Error('Explicit Android development platform required');
  return require('./mobile-preparation-lifecycle.cjs').createLifecycle().withPreparation(output, 'development-android', () => prepareInput(output, options, androidDevelopmentSettings));
}
module.exports = {prepare, prepareAndroidDevelopment, settings, readRegistration};
if (require.main === module) {
  const args=process.argv.slice(2), output=args.shift(), options={};
  while(args.length){const flag=args.shift(),value=args.shift(),key={'--build':'build','--source-ref':'sourceRef','--registration':'registration','--platform':'platform'}[flag];
    if(!key||!value||Object.hasOwn(options,key))throw Error('Usage: prepare-staging-client.cjs NEW_OUTPUT --source-ref COMMIT --build NUMBER --platform ios|android --registration JSON');options[key]=value;}
  prepare(output,options).then(value=>console.log(JSON.stringify(value))).catch(error=>{console.error(error.message);process.exitCode=1;});
}
