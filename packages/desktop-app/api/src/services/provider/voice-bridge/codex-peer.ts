/**
 * Codex posts a WebRTC offer and keeps the audio on that peer.
 * xAI and Gemini speak PCM on one socket, so the broker would have to answer the offer here.
 * No WebRTC stack is installed. Do not synthesize an SDP answer: the client would connect to nothing.
 */
export class VoicePeerUnavailable extends Error {
  readonly code = 'VOICE_PEER_UNAVAILABLE';
  constructor() {
    super('No WebRTC peer is installed, so the broker cannot answer a Codex audio offer for a translated voice provider.');
    this.name = 'VoicePeerUnavailable';
  }
}

export function answerCodexOffer(sdp: string): never {
  if (typeof sdp !== 'string') throw new Error('Invalid native call');
  throw new VoicePeerUnavailable();
}
