/** ZIP downloads use the configured public API audience, never the package's host as trust. */
export const MAX_WORKSPACE_ZIP_BYTES = 128 * 1024 * 1024;
const ZIP_DOWNLOAD_TIMEOUT_MS = 15_000;
const MAX_REDIRECTS = 5;

function parseDownloadUrl(value: string): URL {
  const url = new URL(value);
  if (url.username || url.password || !['https:', 'http:'].includes(url.protocol)) {
    throw new Error('Workspace ZIP source must be an HTTP(S) URL without embedded credentials.');
  }
  url.hash = '';
  return url;
}

function isApiAudience(url: URL, api: URL): boolean {
  const prefix = api.pathname.replace(/\/+$/, '') || '/api';
  return (
    url.origin === api.origin && (url.pathname === prefix || url.pathname.startsWith(`${prefix}/`))
  );
}

function assertSecureTransport(url: URL, api: URL): void {
  const localApi =
    isApiAudience(url, api) && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !localApi) {
    throw new Error('Workspace ZIP downloads require HTTPS (except a configured loopback API).');
  }
}

export async function downloadWorkspaceZip(options: {
  sourceUrl: string;
  /** Code-owned public API configuration; never derived from package metadata. */
  publicApiBaseUrl: string;
  accessToken?: string | null;
}): Promise<{ buffer: Buffer; contentType: string }> {
  const api = parseDownloadUrl(options.publicApiBaseUrl);
  let url = parseDownloadUrl(options.sourceUrl);
  // An external URL cannot redirect into an authenticated request. Once a chain
  // leaves the API audience, it cannot regain credentials on a later redirect.
  let mayAuthenticate = isApiAudience(url, api);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ZIP_DOWNLOAD_TIMEOUT_MS);
  timer.unref?.();
  try {
    for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
      assertSecureTransport(url, api);
      const headers = new Headers({
        Accept: 'application/zip, application/octet-stream',
      });
      if (mayAuthenticate && options.accessToken) {
        headers.set('Authorization', `Bearer ${options.accessToken}`);
      }
      const response = await fetch(url, {
        method: 'GET',
        headers,
        redirect: 'manual',
        signal: controller.signal,
      });
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        await response.body?.cancel();
        const location = response.headers.get('location');
        if (!location || redirects === MAX_REDIRECTS) {
          throw new Error('Workspace ZIP download has an invalid or excessive redirect chain.');
        }
        url = parseDownloadUrl(new URL(location, url).href);
        mayAuthenticate = mayAuthenticate && isApiAudience(url, api);
        continue;
      }
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error(`Workspace ZIP download failed (HTTP ${response.status}).`);
      }
      const declaredSize = Number(response.headers.get('content-length'));
      if (declaredSize > MAX_WORKSPACE_ZIP_BYTES) {
        await response.body?.cancel();
        throw new Error('Workspace ZIP download exceeds the 128 MiB limit.');
      }
      if (!response.body) throw new Error('Workspace ZIP download returned an empty body.');
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      try {
        for (;;) {
          const chunk = await reader.read();
          if (chunk.done) break;
          size += chunk.value.byteLength;
          if (size > MAX_WORKSPACE_ZIP_BYTES) {
            await reader.cancel();
            throw new Error('Workspace ZIP download exceeds the 128 MiB limit.');
          }
          chunks.push(chunk.value);
        }
      } finally {
        reader.releaseLock();
      }
      if (!size) throw new Error('Workspace ZIP download returned an empty body.');
      return {
        buffer: Buffer.concat(chunks, size),
        contentType: response.headers.get('content-type') || 'application/zip',
      };
    }
    throw new Error('Workspace ZIP download exceeded the redirect limit.');
  } catch (error) {
    if (controller.signal.aborted) throw new Error('Workspace ZIP download timed out.');
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
