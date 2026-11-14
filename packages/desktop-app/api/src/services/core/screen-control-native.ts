import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';

/** Every macOS capture/input/MCP entrypoint admits the same sealed app identity.
 * An override is a location hint, never permission to run a modified executable. */
export function verifyScreenControlExecutable(candidate: string): string {
  let environment = process.env.AGLIT_DESKTOP_ENVIRONMENT;
  if (environment === undefined && process.versions.electron && !process.defaultApp) {
    const electron = require('electron');
    const metadata = JSON.parse(fs.readFileSync(path.join(electron.app.getAppPath(), 'package.json'), 'utf8'));
    if (electron.app.isPackaged && metadata.name === '@aglit-ai/desktop-app' && !metadata.aglitDesktopEnvironment) {
      // The production bootstrap deliberately has no scoped descriptor. Bind it
      // only after validating the executing production package's native identity.
      const hostBundle = path.resolve(process.execPath, '../../..');
      execFileSync('/usr/bin/codesign', ['--verify', '--strict', '-R',
        '=identifier "ai.aglit.desktop" and anchor apple generic and certificate leaf[subject.OU] = "JXF6MR68Q8"',
        hostBundle], {stdio:'pipe',timeout:15000});
      environment = 'production';
    }
  }
  const identity = require('../../../../shared/screen-control-identity.cjs')
    .descriptor(environment);
  const executable = fs.realpathSync(candidate);
  const bundle = path.resolve(executable, '../../..');
  if (!bundle.endsWith('.app') ||
      path.relative(bundle, executable) !== 'Contents/MacOS/screen-capture-helper') {
    throw Error('Screen Control requires its signed app bundle.');
  }
  execFileSync('/usr/bin/codesign', ['--verify', '--strict', '--all-architectures', '-R',
    '=identifier "' + identity.appId + '" and anchor apple generic and certificate leaf[subject.OU] = "JXF6MR68Q8"',
    bundle], {stdio:'pipe', timeout:15000});
  return executable;
}
