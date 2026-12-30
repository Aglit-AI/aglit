// Apply the same allowlist to initial descriptions and later trickle candidates.
export function directIcePolicy(restrict?: (line: string) => boolean) {
  function allowed(line: string): boolean {
    if (!line) return true; // end-of-candidates
    if (/[\r\n\0]/.test(line)) return false;
    const fields = line.trim().toLowerCase().split(/[ \t]+/);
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
