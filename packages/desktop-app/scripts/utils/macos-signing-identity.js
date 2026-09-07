const { execFileSync } = require('child_process');

// Use the configured certificate, or the sole local Developer ID certificate.
// Ambiguous keychains require CSC_NAME; never choose an arbitrary identity.
function resolveLocalMacSigningIdentity() {
  let identity = (process.env.CSC_NAME || '').trim();
  if (process.platform !== 'darwin' || process.env.SKIP_CODE_SIGNING === '1' || identity === '-') {
    return null;
  }
  if (!identity) {
    try {
      const output = execFileSync('security', ['find-identity', '-v', '-p', 'codesigning'], {
        encoding: 'utf8',
      });
      const identities = [
        ...new Set(
          [...output.matchAll(/"(Developer ID Application: [^"]+)"/g)].map(match => match[1])
        ),
      ];
      if (identities.length === 1) identity = identities[0];
    } catch {
      return null;
    }
  }
  if (!identity) return null;
  return identity.startsWith('Developer ID Application:')
    ? identity
    : `Developer ID Application: ${identity}`;
}

module.exports = { resolveLocalMacSigningIdentity };
