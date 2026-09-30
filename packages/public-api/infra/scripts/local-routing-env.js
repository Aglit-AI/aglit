// Long-lived dev supervisors can retain the obsolete default host after env migration.
// Refresh only known legacy defaults when the selected development file explicitly
// opts into the canonical host. Preserve custom hosts, secrets, ports, and prod config.
const reconcileLegacyLocalRouting = (env, readDevelopmentValue) => {
  const migrations = [
    ['AGLIT_LOCAL_DEV_DOMAIN_ROOT', 'aglit.dev', 'aglit.app'],
    ['AGLIT_LOCAL_APP_HOSTNAME', 'app.aglit.dev', 'console.aglit.app'],
    ['VITE_LOCAL_APP_HOSTNAME', 'app.aglit.dev', 'console.aglit.app'],
    ['AGLIT_LOCAL_APP_PUBLIC_ORIGIN', 'https://app.aglit.dev/', 'https://console.aglit.app/'],
    ['REMOTE_DEMO_DOMAIN_ROOT', 'aglit.dev', 'aglit.app'],
  ];
  let changed = false;
  for (const [key, legacy, canonical] of migrations) {
    const selected = readDevelopmentValue(key);
    const compare = value =>
      key.endsWith('_ORIGIN') && typeof value === 'string' ? value.replace(/\/$/, '') : value;
    if (compare(env[key]) === compare(legacy) && compare(selected) === compare(canonical)) {
      env[key] = selected;
      changed = true;
    }
  }
  // The worker and publisher prefer AGLIT_APP_ORIGIN over the local public
  // origin. An old parent supervisor can therefore undo the migration above.
  const developmentAppOrigin =
    readDevelopmentValue('AGLIT_APP_ORIGIN') ||
    readDevelopmentValue('AGLIT_LOCAL_APP_PUBLIC_ORIGIN');
  if (
    /^https:\/\/app\.aglit\.dev\/?$/.test(env.AGLIT_APP_ORIGIN || '') &&
    /^https:\/\/console\.aglit\.app\/?$/.test(developmentAppOrigin || '')
  ) {
    env.AGLIT_APP_ORIGIN = developmentAppOrigin;
    changed = true;
  }
  return changed;
};
module.exports = { reconcileLegacyLocalRouting };
