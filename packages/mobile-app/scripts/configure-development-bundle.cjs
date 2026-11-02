'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
function configure(ios) {
  ios = fs.realpathSync(ios);
  if (!ios.startsWith(fs.realpathSync(path.join(os.homedir(), '.aglit-ai/pipelines')) + path.sep)) throw Error('Generated Pipeline iOS project required');
  const info = require('node:child_process').execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleIdentifier', path.join(ios, 'AglitAI/Info.plist')], {encoding:'utf8'}).trim();
  // Generated Info can retain the build setting placeholder; admit exact project ID as well.
  const project = fs.readFileSync(path.join(ios, 'AglitAI.xcodeproj/project.pbxproj'), 'utf8');
  if (info !== 'ai.aglit.mobile.dev' && !(info === '$(PRODUCT_BUNDLE_IDENTIFIER)' && project.includes('PRODUCT_BUNDLE_IDENTIFIER = ai.aglit.mobile.dev;'))) throw Error('Dev bundle identity required');
  const file = path.join(ios, 'Pods/Target Support Files/Pods-AglitAI/ExpoModulesProvider.swift');
  const source = fs.readFileSync(file, 'utf8');
  const result = source.split('\n').filter(line => !line.includes('ExpoDevLauncherAppDelegateSubscriber.self') && !line.includes('handler: ExpoDevLauncherReactDelegateHandler.self')).join('\n');
  if (!result.includes('ExpoDevMenuReactDelegateHandler.self')) throw Error('Expected SDK54 DevMenu handler');
  if (source !== result) fs.writeFileSync(file, result);
}
module.exports = {configure};
if (require.main === module) configure(process.argv[2]);
