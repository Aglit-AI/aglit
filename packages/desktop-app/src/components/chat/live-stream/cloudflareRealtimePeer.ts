import type { CloudflareRealtimeSessionApi } from './cloudflareRealtimeProtocol';

const ICE_GATHERING_TIMEOUT_MS = 8_000;

export const waitForCloudflareIceGathering = async (peer: RTCPeerConnection): Promise<void> => {
  if (peer.iceGatheringState === 'complete') {
    return;
  }
  await new Promise<void>(resolve => {
    const timeout = window.setTimeout(finish, ICE_GATHERING_TIMEOUT_MS);
    function finish() {
      window.clearTimeout(timeout);
      peer.removeEventListener('icegatheringstatechange', handleChange);
      resolve();
    }
    function handleChange() {
      if (peer.iceGatheringState === 'complete') {
        finish();
      }
    }
    peer.addEventListener('icegatheringstatechange', handleChange);
  });
};

export const establishCloudflareDataChannelTransport = async (
  api: CloudflareRealtimeSessionApi,
  peer: RTCPeerConnection,
  sessionId: string
): Promise<void> => {
  const serverEvents = peer.createDataChannel('server-events');
  serverEvents.addEventListener('message', () => {});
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
  await peer.setRemoteDescription(response.sessionDescription);
  if (response.requiresImmediateRenegotiation) {
    const answer = await peer.createAnswer();
    await peer.setLocalDescription(answer);
    await api.renegotiate({ sessionId, sessionDescription: answer });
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
