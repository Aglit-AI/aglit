/**
 * Browser offers for a watch-only peer must contain receive-only media.
 * Keeping SCTP out of the negotiated peer also keeps direct input and native
 * authentication channels unavailable, independent of Console controls.
 */
export function isReceiveOnlyDesktopOffer(sdp: string): boolean {
  const mediaSections = sdp.toLowerCase().split(/(?:^|\r\n|\n|\r)m=/);
  mediaSections.shift();
  if (mediaSections.length === 0) return false;

  return mediaSections.every(section => {
    const [description, ...attributes] = section.split(/\r\n|\n|\r/);
    if (!/^(?:audio|video)[ \t]/.test(description)) return false;
    const directions = attributes.map(line => line.trim()).filter(line =>
      /^a=(?:sendonly|sendrecv|recvonly|inactive)(?:$|[: \t])/.test(line));
    return directions.length === 1 && (directions[0] === 'a=recvonly' || directions[0] === 'a=inactive');
  });
}
