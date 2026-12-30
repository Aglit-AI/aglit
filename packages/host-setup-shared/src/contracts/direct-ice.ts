// A host candidate on an overlay can still ride a third-party relay.
// Exclude known overlay addresses on the default path, including the base
// address of a server-reflexive candidate. Never widen a host's stricter policy.
function overlay(address: string) {
  if (!address) return false;
  if (/^(?:::ffff:)?100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./i.test(address) ||
      /\.ts\.net\.?$/i.test(address)) return true;
  if (!address.includes(':')) return false;
  try {
    const host = new URL('http://[' + address + ']/').hostname;
    return /^\[fd7a:115c:a1e0:|^\[::ffff:64[4-7][0-9a-f]:/i.test(host);
  } catch { return true; }
}

// Apply the same allowlist to initial descriptions and later trickle candidates.
export function directIcePolicy(restrict?: (line: string) => boolean) {
  function allowed(line: string): boolean {
    if (!line) return true; // end-of-candidates
    if (/[\r\n\0]/.test(line)) return false;
    const fields = line.trim().toLowerCase().split(/[ \t]+/);
    if (!restrict && (overlay(fields[4]) || fields.some((field,i) =>
        field === 'raddr' && overlay(fields[i+1])))) return false;
    return /^(?:a=)?candidate:/.test(fields[0]) && fields[2] === 'udp' &&
      fields[6] === 'typ' && ['host', 'srflx', 'prflx'].includes(fields[7]) &&
      (!restrict || restrict(line));
  }
  return {
    applyIceCandidatePolicy: <T extends { candidate?: string }>(candidate: T) =>
      allowed(candidate.candidate ?? '') ? candidate : null,
    applyIceSdpPolicy: (sdp: string) =>
      sdp.replace(/^a=candidate:[^\r\n]*(?:\r?\n|$)/gim, line => allowed(line.trim()) ? line : ''),
  };
}
