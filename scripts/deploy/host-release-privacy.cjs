'use strict';
// Inspect only bytes selected for distribution. Never read a developer profile,
// registry, environment file or customer data to construct a deny list.
const rules = Object.freeze([
  ['email-address', /[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9](?:[A-Z0-9.-]*[A-Z0-9])?\.[A-Z]{2,63}\b/i],
  ['private-key', /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/],
  ['access-token', /\b(?:gh[pousr]_[A-Za-z0-9]{30,255}|github_pat_[A-Za-z0-9_]{30,255}|sk-(?:proj-|ant-)?[A-Za-z0-9_-]{32,255}|AKIA[A-Z0-9]{16})\b/],
  ['credential-url', /\b(?:https?|ssh):\/\/[^\s/"'<>:@]+:[^\s/"'<>@]+@/i],
  ['private-workspace-resource', /(?:enterprise-workspaces|packages[\\/]pipeline[\\/]workspaces[\\/]enterprise|managed-device-registry\.json|managed-vm-images\.json)/i],
  ['private-network', /\b[a-z0-9.-]+\.tail[0-9a-z]+\.ts\.net\b/i],
  ['developer-profile', /(?:\/Users\/|[A-Z]:\\Users\\)[^\s/\\"'<>]+[\\/]/i],
]);

function assertPublicHostBytes(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 1 || bytes.length > 33554432)
    throw new Error('Bounded host release bytes required');
  const text = bytes.toString('utf8');
  for (const [reason, pattern] of rules) {
    if (pattern.test(text)) {
      // Do not echo the matched value, surrounding text or caller's local path.
      const error = new Error('Host release privacy check rejected: ' + reason);
      error.code = 'AGLIT_HOST_RELEASE_PRIVACY';
      throw error;
    }
  }
}

module.exports = { assertPublicHostBytes };
