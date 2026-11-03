'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
function readProject(ios) {
  ios = fs.realpathSync(ios);
  if (!ios.startsWith(fs.realpathSync(path.join(os.homedir(), '.aglit-ai/pipelines')) + path.sep)) throw Error('Generated Pipeline iOS project required');
  const info = require('node:child_process').execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleIdentifier', path.join(ios, 'AglitAI/Info.plist')], {encoding:'utf8'}).trim();
  // Generated Info can retain the build setting placeholder; admit exact project ID as well.
  const project = fs.readFileSync(path.join(ios, 'AglitAI.xcodeproj/project.pbxproj'), 'utf8');
  if (info !== 'ai.aglit.mobile.dev' && !(info === '$(PRODUCT_BUNDLE_IDENTIFIER)' && project.includes('PRODUCT_BUNDLE_IDENTIFIER = ai.aglit.mobile.dev;'))) throw Error('Dev bundle identity required');
  const phases = [...project.matchAll(/shellScript = ("(?:\\.|[^"\\])*")/g)]
    .map(match => JSON.parse(match[1]))
    .filter(script => script.includes('expo-configure-project.sh'));
  if (phases.length !== 1 || !phases[0].includes('configure-development-bundle.cjs')) {
    throw Error('Dev provider filter missing after Expo generation; reintegrate the generated Dev Podfile');
  }
  return ios;
}
function validate(ios) {
  ios = readProject(ios);
  const source = fs.readFileSync(path.join(ios, 'Pods/Target Support Files/Pods-AglitAI/ExpoModulesProvider.swift'), 'utf8');
  if (source.includes('ExpoDevLauncherAppDelegateSubscriber') || source.includes('ExpoDevLauncherReactDelegateHandler')) {
    throw Error('Dev launcher hooks remain in the generated Expo provider');
  }
  if (!source.includes('ExpoDevMenuReactDelegateHandler.self')) throw Error('Expected SDK54 DevMenu handler');
}
function configure(ios) {
  ios = readProject(ios);
  const file = path.join(ios, 'Pods/Target Support Files/Pods-AglitAI/ExpoModulesProvider.swift');
  const source = fs.readFileSync(file, 'utf8');
  const result = source.split('\n').filter(line => !line.includes('ExpoDevLauncherAppDelegateSubscriber') && !line.includes('ExpoDevLauncherReactDelegateHandler')).join('\n');
  if (!result.includes('ExpoDevMenuReactDelegateHandler.self')) throw Error('Expected SDK54 DevMenu handler');
  if (source !== result) fs.writeFileSync(file, result);
  validate(ios);
}
module.exports = {configure, validate};
if (require.main === module) {
  if (process.argv.length === 4 && process.argv[2] === '--validate') validate(process.argv[3]);
  else if (process.argv.length === 3) configure(process.argv[2]);
  else throw Error('Expected generated iOS path or --validate path');
}
