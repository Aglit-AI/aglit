import { net, type WebContents } from 'electron';
import { CUSTOMER_HOST_CONSOLE_ORIGIN } from '../../host-setup-shared/src/contracts/customer-host-console';
import type { admitCustomerWindowsOriginalSourceLease } from './customer-windows-original-source-lease';

type Lease = Awaited<ReturnType<typeof admitCustomerWindowsOriginalSourceLease>>;
export type CustomerWindowsSourceSnapshot = Readonly<{
  sourceSha256: string;
  files: readonly Readonly<{ path: string; bytes: number; sha256: string }>[];
}>;
/** Supplied only by the native source producer after its process, source closure
 * and loopback listener are admitted. A URL or source hash alone is no grant. */
export type CustomerWindowsOwnedSourceRenderer = Readonly<{
  origin: string;
  /** Fixed native producer checks the same live lease before/after each capture. */
  assertCurrent(): Promise<CustomerWindowsSourceSnapshot>;
  snapshotAfterResponse(): Promise<CustomerWindowsSourceSnapshot>;
}>;

/** The original Store window retains its SDK and sender origin. This serves only
 * source documents/assets; it neither starts an API nor changes guest custody. */
export async function mountCustomerWindowsOriginalSourceRenderer(deps: {
  contents: WebContents;
  lease: Lease;
  source: CustomerWindowsOwnedSourceRenderer;
  restore(): Promise<void>;
}) {
  const source = deps.source, contents = deps.contents, session = contents.session;
  const origin = new URL(source.origin);
  if (origin.origin !== source.origin || origin.protocol !== 'http:' || origin.hostname !== '127.0.0.1' ||
      !/^\d{4,5}$/.test(origin.port) || Number(origin.port) < 1025 || Number(origin.port) > 65535 ||
      origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash)
    throw Error('Admitted loopback source renderer required');
  let closed = false, mounted = false;
  let closing: Promise<void> | undefined;
  let unsubscribe: (() => void) | undefined;
  const live = async (afterResponse = false) => {
    try {
      if (closed || contents.isDestroyed()) throw Error('Original source renderer closed');
      // This fixed native producer validates live custody before observing any
      // source bytes. Revalidate here after its capture and closed-shape checks.
      const snapshot = await (afterResponse ? source.snapshotAfterResponse() : source.assertCurrent());
      if (!snapshot || Object.keys(snapshot).sort().join(',') !== 'files,sourceSha256' || !/^[a-f0-9]{64}$/.test(snapshot.sourceSha256) ||
          !Array.isArray(snapshot.files) || snapshot.files.length < 1 || snapshot.files.length > 5000)
        throw Error('Admitted source snapshot required');
      let previous = '', total = 0;
      for (const row of snapshot.files) {
        if (!row || Object.keys(row).sort().join(',') !== 'bytes,path,sha256' || typeof row.path !== 'string' ||
            row.path.length > 512 || !/^[A-Za-z0-9_@+./-]+$/.test(row.path) || row.path <= previous ||
            row.path.split('/').some((part: string) => !part || part === '.' || part === '..') ||
            !Number.isSafeInteger(row.bytes) || row.bytes < 0 || row.bytes > 16 * 1024 ** 2 ||
            (total += row.bytes) > 128 * 1024 ** 2 || !/^[a-f0-9]{64}$/.test(row.sha256))
          throw Error('Closed source file snapshot required');
        previous = row.path;
      }
      await deps.lease.assertLive();
      if (closed || contents.isDestroyed()) throw Error('Original source renderer closed');
      return snapshot;
    } catch (error) { deps.lease.close(); throw error; }
  };
  const staticPrefixes = ['/@vite/', '/@fs/', '/@id/', '/src/', '/shared/', '/api/src/',
    '/node_modules/', '/.cache/', '/content/', '/assets/', '/images/', '/icons/', '/fonts/', '/locales/'];
  const close = (): Promise<void> => {
    if (closing) return closing;
    closed = true;
    closing = Promise.resolve().then(async () => {
      unsubscribe?.(); unsubscribe = undefined;
      if (mounted) { mounted = false; await session.protocol.unhandle('https'); }
      // Loading the ordinary document also closes the source HMR socket. The
      // lifecycle owner decides the destination; no source-selected navigation.
      if (!contents.isDestroyed()) await deps.restore();
    });
    return closing;
  };
  await live();
  try {
    await session.protocol.handle('https', async request => {
      const url = new URL(request.url);
      if (url.origin !== CUSTOMER_HOST_CONSOLE_ORIGIN)
        return net.fetch(request, { bypassCustomProtocolHandlers: true });
      if (!['GET', 'HEAD'].includes(request.method)) return new Response(null, { status: 403 });
      try {
        // A source edit may precede this request while an older capture is pending.
        // Start the pre-fetch epoch after this boundary, just like post-fetch.
        const snapshot = await live(true), document = request.headers.get('accept')?.includes('text/html');
        if (url.pathname === '/assets/read' || !document && !staticPrefixes.some(prefix => url.pathname.startsWith(prefix)) &&
            !['/@react-refresh', '/favicon.ico', '/favicon.png', '/logo-icon.png'].includes(url.pathname))
          return new Response(null, { status: 403 });
        const route = document ? '/index.html' + url.search : url.pathname + url.search;
        const response = await net.fetch(new URL(route, source.origin).href, { method: request.method,
          headers: { accept: request.headers.get('accept') ?? '*/*' }, credentials: 'omit',
          referrerPolicy: 'no-referrer', redirect: 'manual' });
        if (!response.ok || !response.body && request.method !== 'HEAD') return new Response(null, { status: 502 });
        const chunks: Uint8Array[] = []; let size = 0;
        if (response.body) for await (const chunk of response.body) {
          size += chunk.length;
          if (size > (document ? 1048576 : 64 * 1024 ** 2)) throw Error('Bounded source response required');
          chunks.push(chunk);
        }
        const bytes = Buffer.concat(chunks);
        const after = await live(true), currentFiles = new Map(after.files.map(row => [row.path, row]));
        // A cold Vite transform discovers more modules. New graph nodes are
        // allowed only while every previously observed file remains identical.
        // An edit, removal or replacement still rejects the fetched response.
        if (snapshot.files.some(row => {
          const current = currentFiles.get(row.path);
          return !current || current.bytes !== row.bytes || current.sha256 !== row.sha256;
        })) return new Response(null, { status: 503 });
        if (document && request.method !== 'HEAD' && !bytes.toString('utf8').includes('/src/main.tsx'))
          throw Error('Original source renderer document required');
        return new Response(request.method === 'HEAD' ? null : bytes, { status: 200, headers: {
          'content-type': response.headers.get('content-type') ?? 'application/octet-stream',
          'cache-control': 'no-store', 'x-aglit-source-sha256': after.sourceSha256,
        } });
      } catch { return new Response(null, { status: 503 }); }
    });
    mounted = true;
    unsubscribe = deps.lease.onRevoked(() => { void close().catch(() => undefined); });
    await live();
    return Object.freeze({
      // The controller must compose this with its existing before-request
      // handler. Vite's client uses this exact loopback HMR path; SDK routes and
      // credentials continue through the ordinary native bridge.
      async authorizeHmrRequest(target: URL): Promise<boolean> {
        if (target.protocol !== 'ws:' || target.hostname !== '127.0.0.1' || target.port !== origin.port ||
            target.pathname !== '/__vite_hmr_desktop' || target.username || target.password || target.hash) return false;
        try {
          await live();
          const document = new URL(contents.mainFrame.url);
          return document.origin === CUSTOMER_HOST_CONSOLE_ORIGIN && !document.username && !document.password;
        } catch { return false; }
      },
      assertLive: async () => (await live()).sourceSha256,
      close,
    });
  } catch (error) { await close(); throw error; }
}
