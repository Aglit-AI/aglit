import {
  createDirectRemoteStreamTransport,
  mountAppStream,
  type FetchLike,
  type RemoteStreamBinding,
} from '@aglit-ai/sdk/browser';

/** Supply the authenticated backend's exact game window and existing encrypted runtime transport. */
export async function mountSiteGame(
  container: HTMLElement,
  binding: RemoteStreamBinding,
  encryptedRuntimeFetch: FetchLike
) {
  const surface = mountAppStream(container, {
    title: "slurp's up!",
    interactive: true,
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
