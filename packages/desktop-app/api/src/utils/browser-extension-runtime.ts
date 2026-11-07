import fs from 'node:fs';
import path from 'node:path';
import type * as sourceHost from '../../../../chrome-extension/browser-host.cjs';
import type { prepare as sourcePrepare } from '../../../../chrome-extension/managed-unpacked.cjs';
import { PathManager } from './path-manager';

/** Inspect the same helper the package installs; scoped apps cannot fall back to production. */
export function browserExtensionRuntime() {
  const environment = process.env.AGLIT_DESKTOP_ENVIRONMENT;
  if (environment && !['dev', 'staging'].includes(environment))
    throw new Error('Explicit Dev or Staging browser environment required.');
  const scoped = Boolean(environment);
  const resources = path.join(PathManager.getAppInstallationPath(), 'chrome-extension');
  if (fs.existsSync(path.join(resources, 'browser-host.cjs'))) {
    const manifest = JSON.parse(fs.readFileSync(path.join(resources, 'manifest.json'), 'utf8'));
    const host = require(path.join(resources, 'browser-host.cjs')) as typeof sourceHost & { nativeHost: string };
    const nativeHost = 'ai.aglit.browser_use' + (scoped ? '.' + environment : '');
    const expectedName = scoped ? 'Aglit Browser Use (' + (environment === 'dev' ? 'Dev' : 'Staging') + ')' : null;
    if (host.nativeHost !== nativeHost || expectedName && manifest.name !== expectedName)
      throw new Error('Packaged browser extension environment mismatch.');
    const { prepare } = require(path.join(resources, 'managed-unpacked.cjs')) as { prepare: typeof sourcePrepare };
    return { host, prepare, resources, scoped: scoped, nativeHost };
  }
  if (scoped) throw new Error('Scoped Desktop browser setup requires its built environment package.');
  const workspace = process.env.AGLIT_DEV_SOURCE_ROOT || PathManager.findWorkspaceRoot();
  if (!workspace) throw new Error('Original browser extension source is unavailable.');
  const source = path.join(workspace, 'packages/chrome-extension');
  return { host: require(path.join(source, 'browser-host.cjs')) as typeof sourceHost,
    prepare: require(path.join(source, 'managed-unpacked.cjs')).prepare as typeof sourcePrepare,
    resources: source, scoped: false, nativeHost: 'ai.aglit.browser_use' };
}
