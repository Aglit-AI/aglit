import type { CloudflareRealtimeSessionApi } from './cloudflareRealtimeProtocol';

export const CLOUDFLARE_ICE_GATHERING_TIMEOUT_MS = 800;
export const CLOUDFLARE_ICE_FIRST_CANDIDATE_GRACE_MS = 150;

export const waitForCloudflareIceGathering = async (peer: RTCPeerConnection): Promise<void> => {
  if (peer.iceGatheringState === 'complete') {
    return;
  }
  await new Promise<void>(resolve => {
    let settled = false;
    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    let graceId: ReturnType<typeof setTimeout> | null = null;

    const finish = () => {
      if (settled) {
        return;
      }
      settled = true;
      peer.removeEventListener('icegatheringstatechange', handleGatheringState);
      peer.removeEventListener('icecandidate', handleIceCandidate);
      if (timeoutId != null) {
        globalThis.clearTimeout(timeoutId);
      }
      if (graceId != null) {
        globalThis.clearTimeout(graceId);
      }
      resolve();
    };

    const handleGatheringState = () => {
      if (peer.iceGatheringState === 'complete') {
        finish();
      }
    };

    const handleIceCandidate = (event: Event) => {
      const candidate = (event as RTCPeerConnectionIceEvent).candidate;
      if (!candidate) {
        finish();
        return;
      }
      if (graceId == null) {
        graceId = globalThis.setTimeout(finish, CLOUDFLARE_ICE_FIRST_CANDIDATE_GRACE_MS);
      }
    };

    peer.addEventListener('icegatheringstatechange', handleGatheringState);
    peer.addEventListener('icecandidate', handleIceCandidate);
    timeoutId = globalThis.setTimeout(finish, CLOUDFLARE_ICE_GATHERING_TIMEOUT_MS);
  });
};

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
    await waitForCloudflareIceGathering(peer);
    await api.renegotiate({
      sessionId,
      sessionDescription: peer.localDescription ?? answer,
    });
    return { ...response, bootstrapChannel };
  }
  const offer = await peer.createOffer();
  await peer.setLocalDescription(offer);
  await waitForCloudflareIceGathering(peer);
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
  await waitForCloudflareIceGathering(peer);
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
  await waitForCloudflareIceGathering(peer);
  const response = await api.renegotiate({
    sessionId,
    sessionDescription: peer.localDescription ?? offer,
  });
  if (response?.sessionDescription) {
    await peer.setRemoteDescription(response.sessionDescription);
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
