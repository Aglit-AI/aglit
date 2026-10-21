import {
  createDirectRemoteStreamTransport,
  createAuthenticatedSiteRuntimeFetch,
  mountAppStream,
  type RemoteStreamBinding,
} from '@aglit-ai/sdk/browser';

/** Supply the authenticated backend's exact persisted game chat and live window. */
export async function mountSiteGame(
  container: HTMLElement,
  binding: RemoteStreamBinding
) {
  const response = await fetch('/_sites/context', { credentials: 'same-origin', cache: 'no-store' });
  if (!response.ok) throw new Error('Sign in to this site’s team to play');
  const context = await response.json() as { site?: { deviceId?: string }; user?: { email?: string } };
  if (context.site?.deviceId !== binding.deviceId || !context.user?.email) throw new Error('Game site identity is unavailable');
  const encryptedRuntimeFetch = await createAuthenticatedSiteRuntimeFetch({
    deviceId: context.site.deviceId,
    authenticatedEmail: context.user.email,
    runtimeSessionId: binding.sessionId,
  });
  const surface = mountAppStream(container, {
    title: "slurp's up!",
    interactive: true,
    keyboardMode: 'hold',
    transport: createDirectRemoteStreamTransport(binding, {
      baseUrl: window.location.origin,
      runtimeFetch: encryptedRuntimeFetch,
      captureSpeakerAudio: true,
    }),
  });
  try {
    await surface.connect();
    return surface;
  } catch (error) {
    await surface.destroy();
    throw error;
  }
}
