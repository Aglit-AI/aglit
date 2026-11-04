const nonNegative = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;

const energy = (row: Record<string, unknown>) => ({
  audioLevel: typeof row.audioLevel === 'number' && row.audioLevel <= 1
    ? nonNegative(row.audioLevel) : undefined,
  totalAudioEnergy: nonNegative(row.totalAudioEnergy),
  totalSamplesDuration: nonNegative(row.totalSamplesDuration),
});

/** Existing peer stats only: no capture, device labels, track IDs or audio samples.
 * Compare energy/duration deltas between samples to distinguish silence from
 * decoded audio. Packet growth alone does not establish an audible signal.
 */
export const collectWebRtcAudioQualityStats = (peer: RTCPeerConnection, stats: RTCStatsReport) => {
  if (peer.connectionState === 'closed') return { inbound: [], outbound: [] };
  const receivers = peer.getReceivers().map(receiver => receiver.track)
    .filter(track => track?.kind === 'audio' && track.readyState === 'live');
  const senders = peer.getSenders().map(sender => sender.track)
    .filter((track): track is MediaStreamTrack => track?.kind === 'audio' && track.readyState === 'live');
  const inbound: Record<string, unknown>[] = [];
  const outbound: Record<string, unknown>[] = [];
  stats.forEach(report => {
    const row = report as unknown as Record<string, unknown>;
    if (row.kind !== 'audio' && row.mediaType !== 'audio') return;
    if (row.type === 'inbound-rtp' && inbound.length < 4) {
      const track = receivers.find(track => track.id === row.trackIdentifier);
      if (!track) return;
      inbound.push({
        trackOrdinal: receivers.indexOf(track),
        trackEnabled: track.enabled, trackMuted: track.muted,
        ...energy(row),
        totalSamplesReceived: nonNegative(row.totalSamplesReceived),
        concealedSamples: nonNegative(row.concealedSamples),
        silentConcealedSamples: nonNegative(row.silentConcealedSamples),
        packetsReceived: nonNegative(row.packetsReceived),
        bytesReceived: nonNegative(row.bytesReceived),
      });
    } else if (row.type === 'outbound-rtp' && outbound.length < 4) {
      const source = typeof row.mediaSourceId === 'string'
        ? stats.get(row.mediaSourceId) as Record<string, unknown> | undefined : undefined;
      if (!source || source.type !== 'media-source' || source.kind !== 'audio') return;
      const track = senders.find(track => track.id === source.trackIdentifier);
      if (!track) return;
      outbound.push({
        trackOrdinal: senders.indexOf(track),
        trackEnabled: track.enabled, trackMuted: track.muted,
        ...energy(source),
        packetsSent: nonNegative(row.packetsSent),
        bytesSent: nonNegative(row.bytesSent),
      });
    }
  });
  return { inbound, outbound };
};
