'use strict';
// Current Dev launches use the live Dev origin; retained legacy sessions may
// explicitly select aglit.app without changing their enrollment or credentials.
function privateDevOrigins(env = process.env) {
  const domainRoot = env.AGLIT_PRIVATE_DEV_DOMAIN_ROOT || 'dev.aglit.ai';
  if (!['aglit.app', 'dev.aglit.ai'].includes(domainRoot)) throw Error('Known private development domain required');
  const appHost = domainRoot === 'aglit.app' ? 'console.aglit.app' : domainRoot;
  return {domainRoot, appHost, appOrigin: `https://${appHost}`, metroHost: 'metro.aglit.app',
    webHost: 'aglit.app',
    allowedOrigins: ['https://aglit.app', 'https://console.aglit.app', 'https://metro.aglit.app',
      'https://dev.aglit.ai']};
}
function privateDevHealthHeaders(appHost, hasAliasAccount) {
  // The alias is fail-closed until its own account is registered. Check the
  // existing Console origin in that case, as the private TLS gateway does.
  const host = appHost === 'dev.aglit.ai' && !hasAliasAccount ? 'console.aglit.app' : appHost;
  return {Host: host, 'X-Forwarded-Host': host};
}
module.exports = {privateDevOrigins, privateDevHealthHeaders};
