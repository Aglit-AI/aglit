/** Browser-only entrypoint. This module never reads local SDK credentials. */
export { createDesktopClient, type DesktopClient } from './desktop-client';
export type { FetchLike } from './http';
export { createDirectRemoteStreamTransport, type DirectRemoteStreamOptions } from './direct-remote-stream';
export { createAuthenticatedSiteRuntimeFetch, type SiteRuntimeFetchOptions } from './site-runtime-fetch';
export { mountEncryptedSite, type EncryptedSiteOptions, type EncryptedSiteSurface } from './encrypted-site';
export {
  mountRemoteStream,
  mountAppStream,
  mountDesktopStream,
  type RemoteStreamOptions,
  type RemoteStreamSurface,
  type RemoteStreamTarget,
  type RemoteStreamBinding,
  type RemoteStreamTransport,
  type RemoteStreamConnection,
  type RemoteStreamHandlers,
  type RemoteStreamInput,
  type RemoteStreamState,
} from './remote-stream';
