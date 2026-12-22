let loaded = false;

/**
 * Load the commercial team edition once, when the API starts. This is the one
 * place in the desktop app that names `ee/`, and it is optional: a checkout or
 * build without that folder runs the complete single-person product. Everything
 * else reads `desktopTeamExtension()`, so small worker bundles stay small.
 */
export function loadTeamEdition(): void {
  if (loaded) return;
  try {
    require('../../../../../ee/packages/team-desktop/src/register');
    console.info('[edition] Team edition loaded.');
  } catch (error) {
    const failure = error as NodeJS.ErrnoException;
    if (failure?.code !== 'MODULE_NOT_FOUND' || !/team-desktop[\\/]src[\\/]register/.test(failure.message.split('\n')[0])) throw error;
    console.info('[edition] Core build: team features are not included.');
  }
  loaded = true;
}
