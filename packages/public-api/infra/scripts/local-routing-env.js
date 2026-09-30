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
    if (env[key] === legacy && readDevelopmentValue(key) === canonical) {
      env[key] = canonical;
      changed = true;
    }
  }
  return changed;
};
module.exports = { reconcileLegacyLocalRouting };
