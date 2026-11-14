'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const {providerSettings, bindProviderSecrets} = require('./provider-settings.cjs');
const configuration = () => ({builtinAuth: {email: {fromEmail: 'sender@example.com', delegatedUserEmail: 'mailbox@example.com', serviceAccountEnv: 'AUTH_EMAIL_ACCOUNT', signingKeyEnv: 'AUTH_EMAIL_SIGNING'}}});
const pem = crypto.generateKeyPairSync('rsa', {modulusLength: 2048}).privateKey.export({format: 'pem', type: 'pkcs8'}).toString();
const account = () => ({type: 'service_account', client_email: 'allen@aglit.ai', private_key: pem, token_uri: 'https://oauth2.googleapis.com/token'});
const secrets = () => ({AUTH_EMAIL_ACCOUNT: JSON.stringify(account()), AUTH_EMAIL_SIGNING: 'isolated-staging-signing-key-at-least-32-bytes'});

test('email is enabled only by explicit validated configuration and private references', () => {
  const settings = providerSettings(configuration());
  assert.equal(settings.vars.AGLIT_AUTH_BUILTIN_PROVIDERS, 'email');
  assert.equal(settings.vars.GOOGLE_GMAIL_SEND_FROM_EMAIL, 'sender@example.com');
  assert.equal(settings.vars.GOOGLE_GMAIL_SEND_DELEGATED_USER_EMAIL, 'mailbox@example.com');
  assert.deepEqual(settings.secretNames, ['AUTH_EMAIL_ACCOUNT', 'AUTH_EMAIL_SIGNING']);
  const values = secrets(), bindings = bindProviderSecrets(settings, values);
  assert.equal(bindings.GOOGLE_GMAIL_SEND_SERVICE_ACCOUNT_JSON, values.AUTH_EMAIL_ACCOUNT);
  assert.equal(bindings.AGLIT_EMAIL_LOGIN_SIGNING_KEY, values.AUTH_EMAIL_SIGNING);
  assert.ok(!JSON.stringify(settings).includes(pem));
  assert.deepEqual(bindProviderSecrets(providerSettings({}), values), {});
});

test('email preserves existing Apple provider configuration', () => {
  const source = configuration();
  source.builtinAuth.apple = {clientId: 'ai.example.web', bundleId: 'ai.example.mobile', teamId: '0123456789'};
  const settings = providerSettings(source);
  assert.deepEqual(settings.vars.AGLIT_AUTH_BUILTIN_PROVIDERS.split(',').sort(), ['apple', 'email']);
  assert.equal(settings.vars.APPLE_CLIENT_ID, 'ai.example.web');
});

test('email rejects malformed addresses, unknown fields, raw secrets, and ambiguous references', () => {
  for (const change of [s => {s.fromEmail = 'sender@example.com\r\nBcc: other@example.com';}, s => {s.delegatedUserEmail = 'bad';}, s => {s.serviceAccountEnv = 'GOOGLE_GMAIL_SEND_SERVICE_ACCOUNT_JSON';}, s => {s.signingKeyEnv = s.serviceAccountEnv;}, s => {s.privateKey = pem;}, s => {delete s.signingKeyEnv;}]) {
    const source = configuration(); change(source.builtinAuth.email);
    assert.throws(() => providerSettings(source), /^Error: invalid_server_config$/);
  }
  for (const value of [null, false, []]) assert.throws(() => providerSettings({builtinAuth: {email: value}}), /^Error: invalid_server_config$/);
});

test('email fails closed for missing secrets without revealing values', () => {
  assert.throws(() => bindProviderSecrets(providerSettings(configuration()), {}), /^Error: provider_secret_required$/);
});

test('email rejects malformed credentials, short signing keys, weak keys, and foreign token endpoints', () => {
  const settings = providerSettings(configuration());
  const cases = [s => {s.AUTH_EMAIL_ACCOUNT = 'withheld-invalid-json';}, s => {s.AUTH_EMAIL_SIGNING = 'short';}, s => {s.AUTH_EMAIL_ACCOUNT = JSON.stringify({...account(), token_uri: 'https://other.example/token'});}, s => {s.AUTH_EMAIL_ACCOUNT = JSON.stringify({...account(), private_key: 'withheld-invalid-key'});}, s => {s.AUTH_EMAIL_ACCOUNT = JSON.stringify({...account(), type: 'authorized_user'});}, s => {s.AUTH_EMAIL_ACCOUNT = JSON.stringify({...account(), private_key: crypto.generateKeyPairSync('rsa', {modulusLength: 1024}).privateKey.export({format: 'pem', type: 'pkcs8'}).toString()});}];
  for (const change of cases) {const values = secrets(); change(values); assert.throws(() => bindProviderSecrets(settings, values), /^Error: invalid_server_config$/);}
});
