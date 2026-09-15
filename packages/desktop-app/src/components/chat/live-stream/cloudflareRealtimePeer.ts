import type { CloudflareRealtimeSessionApi } from './cloudflareRealtimeProtocol';

// Cloudflare is the public ICE-lite peer. Exchange SDP immediately, as in its
// official SFU examples; the browser gathers candidates and performs connectivity
// checks concurrently. Waiting for every interface/STUN timeout delays both peers.
export const establishCloudflareDataChannelTransport = async (
  api: CloudflareRealtimeSessionApi,
  peer: RTCPeerConnection,
  sessionId: string,
  options: {
    createBootstrapChannel?: boolean;
    bootstrapChannelName?: string;
    providerOffer?: boolean;
  } = {}
): Promise<
  Awaited<ReturnType<CloudflareRealtimeSessionApi['establishDataChannelTransport']>> & {
    bootstrapChannel?: RTCDataChannel;
  }
> => {
  // Start with a browser-authored offer so WebKit and Cloudflare agree on the
  // DTLS role and SCTP stream-id parity before negotiated application channels
  // are added. Creating only a server-authored offer can make Safari reject the
  // later negotiated channel locally while the API still returns a valid id.
  const bootstrapChannel =
    options.createBootstrapChannel !== false
      ? peer.createDataChannel(options.bootstrapChannelName ?? 'server-events')
      : undefined;
  if (options.providerOffer) {
    const response = await api.establishDataChannelTransport({ sessionId });
    if (!response.sessionDescription || response.sessionDescription.type !== 'offer') {
      throw new Error('Cloudflare Realtime did not offer a data transport');
    }
    await peer.setRemoteDescription(response.sessionDescription);
    const answer = await peer.createAnswer();
    await peer.setLocalDescription(answer);
    await api.renegotiate({
      sessionId,
      sessionDescription: peer.localDescription ?? answer,
    });
    return { ...response, bootstrapChannel };
  }
  const offer = await peer.createOffer();
  await peer.setLocalDescription(offer);
  const response = await api.establishDataChannelTransport({
    sessionId,
    sessionDescription: peer.localDescription ?? offer,
  });
  if (!response.sessionDescription) {
    throw new Error('Cloudflare Realtime did not return a data transport description');
  }
  if (!response.requiresImmediateRenegotiation || response.sessionDescription.type === 'answer') {
    await peer.setRemoteDescription(response.sessionDescription);
    return { ...response, bootstrapChannel };
  }
  await peer.setRemoteDescription(response.sessionDescription);
  const answer = await peer.createAnswer();
  await peer.setLocalDescription(answer);
  await api.renegotiate({
    sessionId,
    sessionDescription: peer.localDescription ?? answer,
  });
  return { ...response, bootstrapChannel };
};

export const renegotiateCloudflareDataChannelTransport = async (
  api: CloudflareRealtimeSessionApi,
  peer: RTCPeerConnection,
  sessionId: string
): Promise<void> => {
  const offer = await peer.createOffer();
  await peer.setLocalDescription(offer);
  const response = await api.renegotiate({
    sessionId,
    sessionDescription: peer.localDescription ?? offer,
  });
  if (response?.sessionDescription) {
    await peer.setRemoteDescription(response.sessionDescription);
  } else if (peer.signalingState === 'have-local-offer') {
    // Negotiated channels do not change SDP. The Worker acknowledges the SFU's
    // empty-renegotiation response without an answer; abandon that local offer
    // so the established media/SCTP transport remains in a stable state.
    await peer.setLocalDescription({ type: 'rollback' });
  }
};

export const applyCloudflareRemoteOffer = async (
  api: CloudflareRealtimeSessionApi,
  peer: RTCPeerConnection,
  sessionId: string,
  response: {
    sessionDescription?: RTCSessionDescriptionInit;
    requiresImmediateRenegotiation: boolean;
  }
): Promise<void> => {
  if (!response.sessionDescription) {
    throw new Error('Cloudflare Realtime did not return a session description');
  }
  await peer.setRemoteDescription(response.sessionDescription);
  if (response.requiresImmediateRenegotiation) {
    const answer = await peer.createAnswer();
    await peer.setLocalDescription(answer);
    await api.renegotiate({ sessionId, sessionDescription: answer });
  }
};
