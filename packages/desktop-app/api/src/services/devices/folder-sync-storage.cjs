'use strict';
const path = require('node:path');
const os = require('node:os');

function driveEnvironment(env = process.env) {
  if (env.AGLIT_DESKTOP_ENVIRONMENT && env.AGLIT_CLI_ENVIRONMENT &&
      env.AGLIT_DESKTOP_ENVIRONMENT !== env.AGLIT_CLI_ENVIRONMENT)
    throw Error('Conflicting Aglit Drive environments');
  const explicit = env.AGLIT_DESKTOP_ENVIRONMENT || env.AGLIT_CLI_ENVIRONMENT;
  if (explicit && !['dev', 'staging', 'production'].includes(explicit))
    throw Error('Unknown Aglit Drive environment');
  const host = env.AGLIT_REMOTE_APP_HOST;
  const hosted = host === 'staging.aglit.ai' ? 'staging' : host === 'dev.aglit.ai' ? 'dev' : undefined;
  if (explicit && hosted && explicit !== hosted) throw Error('Conflicting Aglit Drive environments');
  return explicit || hosted || (env.NODE_ENV === 'development' ? 'dev' : 'production');
}

function drivePaths(home = os.homedir(), environment = driveEnvironment()) {
  const suffix = environment === 'production' ? '' : '-' + environment;
  return {
    // One Explorer namespace, with separate allow-listed views. Never expose
    // the backing roots wholesale (older ones contain Provider Accounts).
    explorerRoot: path.join(home, '.aglit-ai', 'windows-drive'),
    environmentFolder: {production:'Production', staging:'Staging', dev:'Dev'}[environment],
    root: path.join(home, 'aglit-ai' + suffix),
    privateRoot: path.join(home, '.aglit-ai', 'drive' + suffix),
    label: { production: 'Aglit Drive', dev: 'Aglit Drive (Dev)', staging: 'Aglit Drive (Staging)' }[environment],
  };
}
const folderSyncRoot = (home = os.homedir()) => path.join(drivePaths(home).root, 'folder-sync');
module.exports = { folderSyncRoot, drivePaths };
