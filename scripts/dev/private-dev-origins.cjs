'use strict';
// Dev has one account origin. Never fall back to the retired .app endpoint.
function privateDevOrigins(env = process.env) {
  const domainRoot = env.AGLIT_PRIVATE_DEV_DOMAIN_ROOT || 'dev.aglit.ai';
  if (domainRoot !== 'dev.aglit.ai') throw Error('Dev requires dev.aglit.ai; the .app endpoint is retired');
  const appHost = domainRoot;
  return {domainRoot, appHost, appOrigin: `https://${appHost}`, metroHost: 'metro.dev.aglit.ai',
    webHost: 'dev.aglit.ai',
    allowedOrigins: ['https://dev.aglit.ai', 'https://metro.dev.aglit.ai']};
}
function privateDevHealthHeaders(appHost) {
  if (appHost !== 'dev.aglit.ai') throw Error('Dev health requires dev.aglit.ai');
  return {Host: appHost, 'X-Forwarded-Host': appHost};
}
module.exports = {privateDevOrigins, privateDevHealthHeaders};
