'use strict';
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
function patch(ios) {
  ios = fs.realpathSync(ios);
  if (!ios.startsWith(fs.realpathSync(path.join(os.homedir(), '.aglit-ai/pipelines')) + path.sep)) throw Error('Generated Pipeline project required');
  const projectPath = path.join(ios, 'AglitAI.xcodeproj/project.pbxproj');
  let project = fs.readFileSync(projectPath, 'utf8');
  if (!project.includes('PRODUCT_BUNDLE_IDENTIFIER = ai.aglit.mobile.dev;')) throw Error('Dev project required');
  const file = path.join(ios, 'AglitAI/AppDelegate.swift');
  let source = fs.readFileSync(file, 'utf8');
  const start = source.indexOf('  override func bundleURL() -> URL? {');
  const end = source.indexOf('\n}\n', start);
  if (start < 0 || end < 0 || source.includes('class AglitDevConnection')) throw Error('Expected unmodified SDK54 delegate');
  source = source.slice(0,start) + `  override func bundleURL() -> URL? {
    return AglitDevConnection.shared.liveBundleURL ?? Bundle.main.url(forResource: "main", withExtension: "jsbundle")
  }` + source.slice(end);
  source = source.replace(/  override func sourceURL\(for bridge: RCTBridge\) -> URL\? \{[\s\S]*?\n  \}/, '  override func sourceURL(for bridge: RCTBridge) -> URL? { return bundleURL() }');
  source = source.replace(/private func AglitAIMetroBundleURL\(from serverURL: URL\) -> URL\? \{[\s\S]*?\n\}\n/, '');
  source = source.replace('Expo dev client is handling the initial URL:', 'Private development server configured:');
  const startup = '    let delegate = ReactNativeDelegate()';
  if (source.split(startup).length !== 2) throw Error('Expected one React factory startup');
  source = source.replace(startup, '    RCTBundleURLProvider.sharedSettings().jsLocation = "metro.aglit.app:443"\n    RCTBundleURLProvider.sharedSettings().packagerScheme = "https"\n' + startup);
  source += fs.readFileSync(path.join(__dirname, 'templates/development-bundle-connection.swift'), 'utf8');
  fs.writeFileSync(file, source);
  fs.appendFileSync(path.join(ios, 'AglitAI/AglitAI-Bridging-Header.h'), '\n#import <React/RCTReloadCommand.h>\n');
  fs.writeFileSync(path.join(ios, 'AglitAI/AglitAIDevLauncherBridge.m'), '#import <Foundation/Foundation.h>\nBOOL AglitAIHandleDevLauncherDeepLink(NSURL *url, NSDictionary *options) { return NO; }\nvoid AglitAILoadDevLauncherURL(NSURL *url) {}\n');
  // Expo regenerates this provider on every build. Filter only the launcher hooks
  // in the generated Dev project, retaining the regular React factory and DevMenu.
  const configure = path.join(__dirname, 'configure-development-bundle.cjs');
  project = project.replace('export SKIP_BUNDLING=1', 'unset SKIP_BUNDLING');
  const marker = 'expo-configure-project.sh\\\"\\n';
  if (project.split(marker).length !== 2) throw Error('Expected one Expo configure phase');
  const command = `\"${process.execPath}\" \"${configure}\" \"$SRCROOT\"\n`;
  project = project.replace(marker, marker + JSON.stringify(command).slice(1,-1));
  fs.writeFileSync(projectPath, patchEmbeddedFallback(project));
}
// Expo's devtools socket rejects file bundles. Embed production JavaScript in
// the Debug native shell; the private Metro source still serves development JS.
function patchEmbeddedFallback(project) {
  const start = project.indexOf('name = "Bundle React Native code and images";');
  if (start < 0) throw Error('Expected React Native bundle phase');
  const tail = project.slice(start);
  const match = /shellScript = ("(?:\\.|[^"\\])*")/.exec(tail);
  if (!match) throw Error('Expected quoted React Native bundle script');
  let script = JSON.parse(match[1]);
  const invoke = '`"$NODE_BINARY" --print';
  if (script.includes('CONFIGURATION=Release ' + invoke)) return project;
  if (script.split(invoke).length !== 2) throw Error('Expected one React Native script invocation');
  script = script.replace(invoke, 'CONFIGURATION=Release ' + invoke);
  const offset = start + match.index + 'shellScript = '.length;
  return project.slice(0, offset) + JSON.stringify(script) + project.slice(offset + match[1].length);
}
module.exports = {patch, patchEmbeddedFallback};
if (require.main === module) patch(process.argv[2]);
