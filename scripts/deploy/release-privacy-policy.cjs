'use strict';
// Private identity literals belong in the existing OS credential store, never
// in source, published receipts, command arguments or scanner diagnostics.
let policy;
function readPolicy() {
  if (policy) return policy;
  const value = require('../dev/deployer-secrets.cjs').readSecretJson('release-privacy-policy');
  if (!value || Object.keys(value).sort().join(',') !== 'privateLiterals,version' || value.version !== 1 ||
      !Array.isArray(value.privateLiterals) || value.privateLiterals.length < 1 || value.privateLiterals.length > 128 ||
      value.privateLiterals.some(text => typeof text !== 'string' || text.length < 4 || text.length > 256 || /[\x00-\x1f]/.test(text)) ||
      new Set(value.privateLiterals.map(text => text.toLowerCase())).size !== value.privateLiterals.length) {
    throw Error('Release privacy policy is unavailable or invalid');
  }
  policy = Object.freeze({version: 1, privateLiterals: Object.freeze([...value.privateLiterals])});
  return policy;
}
function assertPrivateIdentityAbsent(value) {
  const text = (Buffer.isBuffer(value) ? value.toString('utf8') : String(value)).toLowerCase();
  if (readPolicy().privateLiterals.some(literal => text.includes(literal.toLowerCase()))) {
    throw Object.assign(Error('Release metadata contains a private identity'), {code: 'RELEASE_PRIVATE_IDENTITY'});
  }
}
module.exports = {readPolicy, assertPrivateIdentityAbsent};
