'use strict';
const crypto = require('node:crypto');
const email = value => typeof value === 'string' && /^[^\s@<>,;:"\\\r\n]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,63}$/.test(value);
const secret = value => typeof value === 'string' && /^AUTH_[A-Z][A-Z0-9_]*$/.test(value);

function emailSettings(source) {
  if (!source || typeof source !== 'object' || Array.isArray(source) ||
      Object.keys(source).sort().join(',') !== 'delegatedUserEmail,fromEmail,serviceAccountEnv,signingKeyEnv' ||
      !email(source.fromEmail) || !email(source.delegatedUserEmail) ||
      !secret(source.serviceAccountEnv) || !secret(source.signingKeyEnv) ||
      source.serviceAccountEnv === source.signingKeyEnv) throw Error('invalid_server_config');
  return {
    vars: {GOOGLE_GMAIL_SEND_FROM_EMAIL: source.fromEmail, GOOGLE_GMAIL_SEND_DELEGATED_USER_EMAIL: source.delegatedUserEmail},
    aliases: {GOOGLE_GMAIL_SEND_SERVICE_ACCOUNT_JSON: source.serviceAccountEnv, AGLIT_EMAIL_LOGIN_SIGNING_KEY: source.signingKeyEnv},
  };
}

function validateEmailSecrets(bindings) {
  if (bindings.GOOGLE_GMAIL_SEND_SERVICE_ACCOUNT_JSON === undefined) return;
  try {
    const account = JSON.parse(bindings.GOOGLE_GMAIL_SEND_SERVICE_ACCOUNT_JSON);
    if (!account || account.type !== 'service_account' || !email(account.client_email) ||
        typeof account.private_key !== 'string' ||
        account.token_uri !== undefined && account.token_uri !== 'https://oauth2.googleapis.com/token' ||
        typeof bindings.AGLIT_EMAIL_LOGIN_SIGNING_KEY !== 'string' || bindings.AGLIT_EMAIL_LOGIN_SIGNING_KEY.trim().length < 32) throw Error();
    const key = crypto.createPrivateKey(account.private_key);
    if (key.asymmetricKeyType !== 'rsa' || key.asymmetricKeyDetails.modulusLength < 2048) throw Error();
  } catch { throw Error('invalid_server_config'); }
}

module.exports = {emailSettings, validateEmailSecrets};
