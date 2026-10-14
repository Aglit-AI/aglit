// Embedded in the native installer/controller at compilation. A downloaded release
// and an HTTP caller cannot replace the key which authorizes executable code.
declare const __AGLIT_RUNTIME_RELEASE_PUBLIC_KEY__: string;
declare const __AGLIT_RUNTIME_RELEASE_FEED_URL__: string;
export const runtimeReleasePublicKey =
  typeof __AGLIT_RUNTIME_RELEASE_PUBLIC_KEY__ === 'string'
    ? __AGLIT_RUNTIME_RELEASE_PUBLIC_KEY__
    : '';
export const runtimeReleaseFeedUrl =
  typeof __AGLIT_RUNTIME_RELEASE_FEED_URL__ === 'string' ? __AGLIT_RUNTIME_RELEASE_FEED_URL__ : '';
