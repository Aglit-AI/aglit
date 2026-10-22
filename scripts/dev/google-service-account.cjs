'use strict';
const path = require('node:path');
const keychain = require('./deployer-secrets.cjs');

// Callers supply their existing trusted operator-file reader and root.
function resolveGoogleServiceAccount({env = process.env, root, readFile, preset = 'production', purpose = 'google-play'}) {
  if (!['google-play', 'firebase'].includes(purpose) || !['development', 'production'].includes(preset)) throw Error('Invalid Google credential scope');
  const prefix = purpose === 'google-play' ? 'GOOGLE_PLAY' : 'FIREBASE';
  let raw;
  if (env[prefix + '_SERVICE_ACCOUNT_KEY_PATH']) {
    const configured = env[prefix + '_SERVICE_ACCOUNT_KEY_PATH'];
    raw = readFile(path.isAbsolute(configured) ? configured : path.resolve(root, configured));
  } else if (env[prefix + '_SERVICE_ACCOUNT_KEY_JSON']) {
    raw = env[prefix + '_SERVICE_ACCOUNT_KEY_JSON'];
  } else {
    const name = env[prefix + '_KEY_SECRET_NAME'] || `aglit-${purpose}-service-account-key-${preset}`;
    raw = keychain.readSecret(name, {project: env.GCP_PROJECT_ID || keychain.DEFAULT_PROJECT});
  }
  try {
    if (Buffer.byteLength(raw) > 1048576) throw Error('oversize');
    const account = JSON.parse(String(raw));
    if (account.type !== 'service_account' || typeof account.client_email !== 'string' || !account.client_email || typeof account.private_key !== 'string' || !account.private_key) throw Error('invalid');
    return account;
  } catch {
    throw Error('Google service account is invalid; credential contents withheld.');
  }
}
const resolveGooglePlayAccount = options => resolveGoogleServiceAccount({...options, purpose: 'google-play'});
module.exports = {resolveGooglePlayAccount, resolveGoogleServiceAccount};
