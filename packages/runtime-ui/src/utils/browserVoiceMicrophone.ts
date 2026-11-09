export type VoiceMicrophoneFailure = 'insecure-context' | 'unsupported-browser' | 'page-policy' | 'access-denied' | 'no-device' | 'device-unavailable' | 'access-pending';

export class VoiceMicrophoneError extends Error {
  constructor(readonly code: VoiceMicrophoneFailure, message: string, readonly cause?: unknown) {
    super(message);
    this.name = 'VoiceMicrophoneError';
  }
}

export type VoiceMicrophoneEnvironment = {
  secureContext: boolean;
  captureTimeoutMs?: number;
  microphoneAllowed?: () => boolean;
  capture?: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
};

function browserEnvironment(): VoiceMicrophoneEnvironment {
  const policy = (document as Document & {
    permissionsPolicy?: { allowsFeature(name: string): boolean };
    featurePolicy?: { allowsFeature(name: string): boolean };
  }).permissionsPolicy ?? (document as Document & {
    featurePolicy?: { allowsFeature(name: string): boolean };
  }).featurePolicy;
  return {
    secureContext: window.isSecureContext,
    microphoneAllowed: policy ? () => policy.allowsFeature('microphone') : undefined,
    capture: navigator.mediaDevices?.getUserMedia
      ? constraints => navigator.mediaDevices.getUserMedia(constraints)
      : undefined,
  };
}

/** Called only from the existing voice start flow. Never retries a permission denial. */
export async function captureVoiceMicrophone(
  constraints: MediaStreamConstraints,
  environment: VoiceMicrophoneEnvironment = browserEnvironment()
): Promise<MediaStream> {
  if (!environment.secureContext) throw new VoiceMicrophoneError('insecure-context',
    'Voice requires a secure connection. Open Aglit over HTTPS and try again.');
  if (environment.microphoneAllowed?.() === false) throw new VoiceMicrophoneError('page-policy',
    'This page or its containing app blocks microphone access. Open Aglit directly in a microphone-capable browser or use the Aglit desktop/mobile app.');
  if (!environment.capture) throw new VoiceMicrophoneError('unsupported-browser',
    'This browser cannot capture microphone audio. Use a microphone-capable browser or the Aglit desktop/mobile app.');
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  try {
    // Keep the capture invocation synchronous with this call; no permission
    // queries, network requests, or silent device substitutions before it.
    const pending = environment.capture(constraints);
    void pending.then(stream => {
      if (timedOut) stream.getTracks().forEach(track => track.stop());
    }).catch(() => {});
    return await Promise.race([pending,new Promise<never>((_resolve,reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        reject(new VoiceMicrophoneError('access-pending',
          'The browser has not finished opening the microphone. Check its microphone permission and device, then start Voice again.'));
      },environment.captureTimeoutMs ?? 20000);
    })]);
  } catch (cause) {
    const name = cause && typeof cause === 'object' && 'name' in cause ? cause.name : '';
    if (name === 'NotAllowedError' || name === 'PermissionDeniedError') throw new VoiceMicrophoneError('access-denied',
      'The browser or operating system denied microphone access. Allow the microphone for console.aglit.app, then start Voice again. If this is an embedded browser, open Aglit directly in a browser with microphone support.', cause);
    if (name === 'NotFoundError' || name === 'DevicesNotFoundError') throw new VoiceMicrophoneError('no-device',
      'No microphone was found. Connect a microphone, then start Voice again.', cause);
    if (name === 'NotReadableError' || name === 'TrackStartError') throw new VoiceMicrophoneError('device-unavailable',
      'The microphone could not be opened. Check that it is enabled and available to this browser, then start Voice again.', cause);
    throw cause;
  } finally { if (timer !== undefined) clearTimeout(timer); }
}
