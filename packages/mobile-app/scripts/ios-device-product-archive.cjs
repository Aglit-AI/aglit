'use strict';
const fs = require('node:fs'), path = require('node:path');
const { execFileSync } = require('node:child_process');

// Only freshly built products from the caller's locked native compiler lane.
function assembleDeviceProductArchive(products, archive, version, build) {
  const app = path.join(products, 'AglitAI.app');
  const info = JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', path.join(app, 'Info.plist')], { encoding: 'utf8' }));
  if (info.CFBundleIdentifier !== 'ai.aglit.mobile' || info.CFBundleShortVersionString !== version || String(info.CFBundleVersion) !== String(build) || typeof info.CFBundleExecutable !== 'string' || path.basename(info.CFBundleExecutable) !== info.CFBundleExecutable) {
    throw Error('Fresh device product metadata differs from selected mobile release');
  }
  const platform = execFileSync('xcrun', ['vtool', '-show-build', path.join(app, info.CFBundleExecutable)], { encoding: 'utf8' });
  if (!/platform\s+IOS\s/.test(platform) || /IOSSIMULATOR/.test(platform)) throw Error('An iOS device executable is required');
  fs.mkdirSync(archive, { mode: 0o700 });
  const applications = path.join(archive, 'Products/Applications');
  fs.mkdirSync(applications, { recursive: true, mode: 0o700 });
  fs.cpSync(app, path.join(applications, 'AglitAI.app'), { recursive: true, dereference: false, errorOnExist: true, force: false });
  const symbols = path.join(archive, 'dSYMs');
  fs.mkdirSync(symbols, { mode: 0o700 });
  for (const name of fs.readdirSync(products).filter(name => name.endsWith('.dSYM'))) {
    fs.cpSync(path.join(products, name), path.join(symbols, name), { recursive: true, dereference: false, errorOnExist: true, force: false });
  }
  execFileSync('python3', ['-c', "import plistlib,sys,datetime; plistlib.dump({'ArchiveVersion':2,'CreationDate':datetime.datetime.now(datetime.timezone.utc).replace(tzinfo=None),'Name':'AglitAI','SchemeName':'AglitAI','ApplicationProperties':{'ApplicationPath':'Applications/AglitAI.app','Architectures':['arm64'],'CFBundleIdentifier':'ai.aglit.mobile','CFBundleShortVersionString':sys.argv[2],'CFBundleVersion':sys.argv[3]}},open(sys.argv[1],'wb'))", path.join(archive, 'Info.plist'), version, String(build)], { stdio: 'inherit' });
  return archive;
}
module.exports = { assembleDeviceProductArchive };
