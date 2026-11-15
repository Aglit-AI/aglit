'use strict';
// Device-only Dev builds may reuse these public image/launch resources. This
// admission is pinned to the verified Dev4 IPA, never to mutable build products.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const PRODUCER_IPA = 'c8f406ff742ed114cc6315c3078eeb432537098ed2c38a587d4d7a8729386108';
// These six hashes were read from the SHA-pinned, signed Dev4 IPA above.
// Keep outputs bound to that producer; a manifest cannot relabel arbitrary bytes.
const producerFiles = Object.freeze({
 'SplashScreen.storyboardc/EXPO-VIEWCONTROLLER-1-view-EXPO-ContainerView.nib': '8ee62ea5268a5fcfd74754ecda8e165a5de0a4e04f819e31119c9c9cff35259c',
 'SplashScreen.storyboardc/SplashScreenViewController.nib': '9c1a34c121d22479408cf0eaacb3491548ced16655799bae3b5f7f2380314ba8',
 'SplashScreen.storyboardc/Info.plist': '74dbceed6cf0a5e5c69834793328c9783ecab1de482d4954e257ca2132b743af',
 'AppIcon60x60@2x.png': '18da78a7cb2866fd6f289c4598261c35c5adf0936aba280f900d54fbc30dce89',
 'Assets.car': 'bda6151d33215520b82dd47c5a571634124db2fcacdd4a2e8819d248fb396f3a',
 'AppIcon76x76@2x~ipad.png': '5d60f653ddf6358b7c9c05c0b9ef97f42186854a69a463ec1af62ebb49b53efc',
});
const producerIconsSha256 = '443b9618b3804170aa5f06e6c370aa2da244fa6f5dbef0aeaa2395f9e187c939';
const inputs = Object.freeze({
 'Images.xcassets/AppIcon.appiconset/App-Icon-1024x1024@1x.png': '5937832c31cedae3faebc892417973cdf3afa04928edd6e3740f76e39f10bfaa',
 'Images.xcassets/AppIcon.appiconset/Contents.json': '4100413dfb07091d4a40a9bf5775a295d2521939292cc9c9806e2d2016d92899',
 'Images.xcassets/Contents.json': '940968520a462215ccf98317a12e4c3b90875bf9c51a5f473a8ffb97e8cd1464',
 'Images.xcassets/SplashScreenBackground.colorset/Contents.json': '449f18e4ca187b3221cf054fbe3ee80a931b8a4d29b832287bf9d60973883c67',
 'SplashScreen.storyboard': 'd625cbb6766705fff5140ec0816c9758b68db38137d122e58c84e1a7a4c99766',
});
function regular(file) {
 if (!path.isAbsolute(file) || fs.realpathSync(file) !== file) throw Error('Original absolute Dev resource file required');
 const stat = fs.lstatSync(file);
 if (!stat.isFile() || stat.uid !== process.getuid() || stat.nlink !== 1) throw Error('Original owned Dev resource file required');
 return fs.readFileSync(file);
}
function producerResources(archive) {
 if (hash(regular(archive)) !== PRODUCER_IPA) throw Error('Verified Dev4 resource producer changed');
 const script = `import hashlib,json,plistlib,sys,zipfile
with zipfile.ZipFile(sys.argv[1]) as z:
 base='Payload/AglitAI.app/'
 names=[n for n in z.namelist() if n.startswith(base) and (n[len(base):] in ['Assets.car','AppIcon60x60@2x.png','AppIcon76x76@2x~ipad.png'] or n[len(base):].startswith('SplashScreen.storyboardc/')) and not n.endswith('/')]
 if len(names)!=len(set(names)): raise ValueError('Duplicate producer resource')
 info=plistlib.loads(z.read(base+'Info.plist'))
 if info.get('CFBundleIdentifier')!='ai.aglit.mobile.dev' or str(info.get('CFBundleVersion'))!='4': raise ValueError('Unexpected Dev resource producer')
 print(json.dumps({'files':{n[len(base):]:hashlib.sha256(z.read(n)).hexdigest() for n in names},'icons':{k:info[k] for k in ['CFBundleIcons','CFBundleIcons~ipad']}}))`;
 return JSON.parse(execFileSync('python3', ['-c', script, archive], { encoding: 'utf8', timeout: 30000, maxBuffer: 1024 * 1024 }));
}
function readDevelopmentCompiledResources(sourceRoot, nativeRef, developmentRoot, manifest) {
 if (!/^[a-f0-9]{40}$/.test(nativeRef) || !path.isAbsolute(sourceRoot) || fs.realpathSync(sourceRoot) !== sourceRoot ||
     !path.isAbsolute(developmentRoot) || fs.realpathSync(developmentRoot) !== developmentRoot) throw Error('Original frozen Dev source required');
 const bytes = regular(manifest), cache = JSON.parse(bytes);
 if (cache.version !== 1 || cache.kind !== 'aglit-ios-development-compiled-resources-v1' || cache.archiveSha256 !== PRODUCER_IPA ||
     cache.nativeRef !== nativeRef || cache.preparerSha256 !== hash(regular(path.join(sourceRoot, 'packages/mobile-app/scripts/prepare-development-client.cjs')))) throw Error('Dev resource recipe changed');
 const preparationFile = path.join(developmentRoot, 'development-client.json');
 const preparationBytes = regular(preparationFile), preparation = JSON.parse(preparationBytes);
 if (preparation.kind !== 'aglit-isolated-ios-development-client-v1' || preparation.nativeRef !== nativeRef ||
     preparation.sourceRoot !== sourceRoot || preparation.bundleId !== 'ai.aglit.mobile.dev') throw Error('Generated Dev source binding changed');
 const recipes = ['patch-development-bundle.cjs', 'configure-development-bundle.cjs', 'templates/development-scene-lifecycle.swift', 'templates/development-bundle-connection.swift'];
 if (fs.existsSync(path.join(sourceRoot, 'packages/mobile-app/scripts/environment-app-icon.cjs'))) recipes.push('environment-app-icon.cjs');
 if (!Array.isArray(preparation.preparationSources) || preparation.preparationSources.length !== recipes.length) throw Error('Frozen Dev preparation recipe required');
 for (const relative of recipes) {
  const file = 'packages/mobile-app/scripts/' + relative;
  const entry = preparation.preparationSources.find(value => value.file === file);
  if (!entry || hash(regular(path.join(sourceRoot, file))) !== entry.sha256 ||
      hash(regular(path.join(developmentRoot, 'native-preparation', relative))) !== entry.sha256) throw Error('Frozen Dev preparation changed: ' + relative);
 }
 const generatedRoot = path.join(developmentRoot, 'source');
 const base = 'packages/mobile-app/ios/AglitAI/';
 const actual = [];
 function visit(relative) {
  const file = path.join(generatedRoot, base, relative), stat = fs.lstatSync(file);
  if (stat.isDirectory() && !stat.isSymbolicLink()) for (const name of fs.readdirSync(file).sort()) visit(relative + '/' + name);
  else { regular(file); actual.push(relative); }
 }
 visit('Images.xcassets'); actual.push('SplashScreen.storyboard');
 if (JSON.stringify(actual.sort()) !== JSON.stringify(Object.keys(inputs).sort())) throw Error('Generated Dev resource closure changed');
 for (const [relative, digest] of Object.entries(inputs)) {
  const file = base + relative, authored = preparation.sources?.find(value => value.file === file);
  if (!authored || hash(regular(path.join(sourceRoot, file))) !== authored.sha256 ||
      hash(regular(path.join(generatedRoot, file))) !== digest) throw Error('Generated Dev resource input changed: ' + relative);
 }
 const icon = preparation.metadataSources?.find(value => value.file === 'packages/mobile-app/assets/icon-ios.png');
 if (!icon || hash(regular(path.join(sourceRoot, icon.file))) !== icon.sha256) throw Error('Dev icon source changed');
 const producer = { files: producerFiles };
 if (hash(JSON.stringify(cache.icons)) !== producerIconsSha256) throw Error('Dev producer icon metadata changed');
 if (JSON.stringify(Object.keys(cache.files).sort()) !== JSON.stringify(Object.keys(producer.files).sort())) throw Error('Dev compiled resource closure changed');
 for (const [name, digest] of Object.entries(producer.files)) {
  if (!['Assets.car', 'AppIcon60x60@2x.png', 'AppIcon76x76@2x~ipad.png'].includes(name) && !/^SplashScreen\.storyboardc\/[-\w.]+$/.test(name)) throw Error('Unexpected Dev compiled resource');
  if (cache.files[name] !== digest || hash(regular(path.join(path.dirname(manifest), name))) !== digest) throw Error('Dev compiled resource differs from producer');
 }
 if (!['Assets.car', 'AppIcon60x60@2x.png', 'AppIcon76x76@2x~ipad.png'].every(name => producer.files[name]) ||
     !Object.keys(producer.files).some(name => name.startsWith('SplashScreen.storyboardc/')) ||
     hash(JSON.stringify(cache.icons)) !== producerIconsSha256) throw Error('Dev compiled resource metadata changed');
 return { kind: cache.kind, manifest, manifestSha256: hash(bytes), sourceRoot, nativeRef, developmentRoot,
  generatedRoot, preparationSha256: hash(preparationBytes), archiveSha256: PRODUCER_IPA };
}
module.exports = { readDevelopmentCompiledResources, producerResources };
