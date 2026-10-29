'use strict';
// Inspect only bytes selected for distribution. Never read a developer profile,
// registry, environment file or customer data to construct a deny list.
const rules = Object.freeze([
  ['email-address', /[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9](?:[A-Z0-9.-]*[A-Z0-9])?\.[A-Z]{2,63}\b/i],
  ['private-key', /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/],
  // Stateless GitHub tokens include an App ID, underscores and JWT separators.
  ['access-token', /\b(?:gh[pousr]_[A-Za-z0-9._-]{30,8192}|github_pat_[A-Za-z0-9_]{30,255}|sk-(?:proj-|ant-)?[A-Za-z0-9_-]{32,255}|(?:AKIA|ASIA)[A-Z0-9]{16}|npm_[A-Za-z0-9_]{30,255}|glpat-[A-Za-z0-9_-]{20,255}|AIza[A-Za-z0-9_-]{30,100}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\b/],
  ['credential-url', /\b(?:https?|ssh):\/\/[^\s/"'<>:@]+:[^\s/"'<>@]+@/i],
  ['private-workspace-resource', /(?:enterprise-workspaces|packages[\\/]pipeline[\\/]workspaces[\\/]enterprise|managed-device-registry\.json|managed-vm-images\.json)/i],
  ['private-network', /\b[a-z0-9.-]+\.tail[0-9a-z]+\.ts\.net\b/i],
  ['developer-profile', /(?:\/Users\/|\/home\/|[A-Z]:\\Users\\)[^\s/\\"'<>]+[\\/]/i],
]);

function hasPrivateEmail(text, pattern) {
  const localCharacter = /[A-Z0-9.!#$%&'*+\/=?^_`{|}~-]/i;
  const domainCharacter = /[A-Z0-9.-]/i;
  const candidatePattern = new RegExp('^(?:' + pattern.source + ')', 'i');
  // The admitted Desktop inventory names this public first-party density asset.
  // Allow only its exact path, never a general filename or @2x.png exception.
  const publicTrayResource = 'resources/assets/icons/aglit-trayTemplate@2x.png';
  // Starting at literal @ signs avoids repeatedly backtracking through long
  // embedded image data which contains no address at all.
  for (let at = text.indexOf('@'); at !== -1; at = text.indexOf('@', at + 1)) {
    let start = at, end = at + 1;
    while (start > 0 && localCharacter.test(text[start - 1])) start--;
    while (end < text.length && domainCharacter.test(text[end])) end++;
    const match = candidatePattern.exec(text.slice(start, end + 1));
    if (!match) continue;
    const email = match[0], matchedEnd = start + email.length;
    const complete = text[start - 1] !== '@' && (matchedEnd === text.length || /[\s"'<>()[\]{},;:!?]/.test(text[matchedEnd]));
    if (!complete || email.toLowerCase() !== 'support@aglit.ai' && email !== publicTrayResource) return true;
  }
  return false;
}

function assertPublicHostBytes(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 1 || bytes.length > 33554432)
    throw new Error('Bounded host release bytes required');
  const decode = text => text.replace(/\\(?:u00|x)([a-f0-9]{2})/gi, (_, value) => String.fromCharCode(parseInt(value, 16))).replace(/\\\\/g, '\\');
  const views = [bytes.toString('utf8')];
  if (bytes.includes(0)) for (const offset of [0, 1]) {
    const units = Buffer.from(bytes.subarray(offset, offset + Math.floor((bytes.length - offset) / 2) * 2));
    views.push(units.toString('utf16le')); units.swap16(); views.push(units.toString('utf16le'));
  }
  for (const text of views.flatMap(text => [text, decode(text)])) for (const [reason, pattern] of rules) {
    // Match the entire published support contact or exact public resource path;
    // other contacts and lookalikes stay private.
    if (reason === 'email-address' ? hasPrivateEmail(text, pattern) : pattern.test(text)) {
      // Do not echo the matched value, surrounding text or caller's local path.
      const error = new Error('Host release privacy check rejected: ' + reason);
      error.code = 'AGLIT_HOST_RELEASE_PRIVACY';
      throw error;
    }
  }
}

module.exports = { assertPublicHostBytes };
