'use strict';
// Activation is explicit so installing source does not move existing Dev sessions.
function privateDevOrigins(env = process.env) {
  const domainRoot = env.AGLIT_PRIVATE_DEV_DOMAIN_ROOT || 'aglit.app';
  if (!['aglit.app', 'dev.aglit.ai'].includes(domainRoot)) throw Error('Known private development domain required');
  const appHost = domainRoot === 'aglit.app' ? 'console.aglit.app' : domainRoot;
  return {domainRoot, appHost, appOrigin: `https://${appHost}`, metroHost: 'metro.aglit.app',
    webHost: 'aglit.app',
    allowedOrigins: ['https://aglit.app', 'https://console.aglit.app', 'https://metro.aglit.app',
      'https://dev.aglit.ai']};
}
module.exports = {privateDevOrigins};
