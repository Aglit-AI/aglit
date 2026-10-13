/** Media and control use endpoint-to-endpoint DTLS through direct ICE/TURN peers. */
export const DIRECT_WEBRTC_REQUIRED =
  'Direct WebRTC with an authenticated encrypted runtime session is required.';

// Provider-terminated SFU/WHIP/WHEP exposes media and data channels to the provider.
// This is a security invariant, never an environment or remote configuration switch.
export const isProviderMediaFanoutEnabled = (): boolean => false;
export const requireProviderMediaFanout = (): void => {
  if (!isProviderMediaFanoutEnabled()) throw new Error(DIRECT_WEBRTC_REQUIRED);
};
export const requireDirectWebRtcMedia = (target: {
  fanout?: unknown;
  fanoutOnly?: unknown;
}): void => {
  if (target.fanout != null || target.fanoutOnly === true) throw new Error(DIRECT_WEBRTC_REQUIRED);
};
