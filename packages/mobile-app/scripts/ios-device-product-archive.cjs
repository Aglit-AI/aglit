'use strict';
const fs = require('node:fs'), path = require('node:path');
const { execFileSync } = require('node:child_process');

function cloneDeviceProduct(source, destination) {
  const helper = path.resolve(__dirname, '../../../scripts/deploy/clone-controller-app.py');
  // Resolve existing parents, retaining the exact new basename and refusing an
  // existing destination. Native FORCE never falls back to private data copies.
  const output = path.join(fs.realpathSync(path.dirname(destination)), path.basename(destination));
  const result = JSON.parse(execFileSync('python3', [helper, '--ios-device-product', fs.realpathSync(source), output], {
    encoding: 'utf8', timeout: 150000, maxBuffer: 16384, stdio: ['ignore', 'pipe', 'pipe'],
  }));
  if (result.version !== 1 || result.method !== 'native-copyfile-clone-force' || !fs.lstatSync(output).isDirectory()) {
    throw Error('Native iOS product cloning unavailable; original products and partial archive preserved');
  }
  console.log(JSON.stringify({ kind: 'ios-device-product-native-clone-v1', product: path.basename(destination), method: result.method, files: result.files, logicalBytes: result.logicalBytes }));
}

// Only freshly built products from the caller's locked native compiler lane.
function assembleDeviceProductArchive(products, archive, version, build) {
  const app = path.join(products, 'AglitAI.app');
  const info = JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', path.join(app, 'Info.plist')], { encoding: 'utf8' }));
  if (info.CFBundleIdentifier !== 'ai.aglit.mobile' || info.CFBundleShortVersionString !== version || String(info.CFBundleVersion) !== String(build) || typeof info.CFBundleExecutable !== 'string' || path.basename(info.CFBundleExecutable) !== info.CFBundleExecutable) {
    throw Error('Fresh device product metadata differs from selected mobile release');
  }
  const platform = execFileSync('xcrun', ['vtool', '-show-build', path.join(app, info.CFBundleExecutable)], { encoding: 'utf8' });
  if (!/platform\s+IOS\s/.test(platform) || /IOSSIMULATOR/.test(platform)) throw Error('An iOS device executable is required');
  require('../../../scripts/mobile/ios-scene-lifecycle.cjs').validateArchive({ appPath: app, expectedBundleId: 'ai.aglit.mobile', expectedVersion: version, expectedBuild: String(build), kind: 'production' });
  fs.mkdirSync(archive, { mode: 0o700 });
  const applications = path.join(archive, 'Products/Applications');
  fs.mkdirSync(applications, { recursive: true, mode: 0o700 });
  cloneDeviceProduct(app, path.join(applications, 'AglitAI.app'));
  const symbols = path.join(archive, 'dSYMs');
  fs.mkdirSync(symbols, { mode: 0o700 });
  for (const name of fs.readdirSync(products).filter(name => name.endsWith('.dSYM'))) {
    cloneDeviceProduct(path.join(products, name), path.join(symbols, name));
  }
  execFileSync('python3', ['-c', "import plistlib,sys,datetime; plistlib.dump({'ArchiveVersion':2,'CreationDate':datetime.datetime.now(datetime.timezone.utc).replace(tzinfo=None),'Name':'AglitAI','SchemeName':'AglitAI','ApplicationProperties':{'ApplicationPath':'Applications/AglitAI.app','Architectures':['arm64'],'CFBundleIdentifier':'ai.aglit.mobile','CFBundleShortVersionString':sys.argv[2],'CFBundleVersion':sys.argv[3]}},open(sys.argv[1],'wb'))", path.join(archive, 'Info.plist'), version, String(build)], { stdio: 'inherit' });
  return archive;
}
module.exports = { assembleDeviceProductArchive };
