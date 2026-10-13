import { createHash, createHmac } from 'node:crypto';

export type MusicAssetEnv = {
  MUSIC_ASSET_STORE_ORIGIN?: string;
  MUSIC_ASSET_STORE_SECRET?: string;
};

/** Transport only: owner/lease checks remain in MusicJobState before this call. */
export async function musicDeviceAsset(
  env: MusicAssetEnv,
  method: 'GET' | 'PUT' | 'DELETE',
  owner: string,
  asset: string,
  bytes?: Uint8Array
): Promise<Response> {
  if (!env.MUSIC_ASSET_STORE_ORIGIN || !env.MUSIC_ASSET_STORE_SECRET || env.MUSIC_ASSET_STORE_SECRET.length < 32) {
    throw new Error('Music device asset storage is not configured');
  }
  const origin = new URL(env.MUSIC_ASSET_STORE_ORIGIN);
  if (origin.protocol !== 'https:' || origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash) {
    throw new Error('Music device asset storage requires a fixed HTTPS origin');
  }
  if (!/^[a-f0-9]{64}$/.test(owner) || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(asset)) throw new Error('Invalid music asset scope');
  const path = `/assets/${owner}/${asset}`;
  const timestamp = String(Math.floor(Date.now() / 1000));
  const nonce = crypto.randomUUID();
  const digest = createHash('sha256').update(bytes ?? new Uint8Array()).digest('hex');
  const signature = createHmac('sha256', env.MUSIC_ASSET_STORE_SECRET)
    .update([method, path, timestamp, nonce, digest].join('\n')).digest('hex');
  const response = await fetch(new URL(path, origin), {
    method,
    headers: { 'Content-Type': 'application/octet-stream', 'Accept-Encoding': 'gzip', 'X-Music-Time': timestamp,
      'X-Music-Nonce': nonce, 'X-Music-Body-SHA256': digest, 'X-Music-Signature': signature },
    ...(bytes ? { body: new Uint8Array(bytes).buffer } : {}),
    // Workers supports manual/follow only. Never forward signed credentials
    // to a redirect target or accept a redirect as a successful asset write.
    redirect: 'manual',
    signal: AbortSignal.timeout(45_000),
  });
  if (response.status >= 300 && response.status < 400) {
    throw new Error('Music device asset storage redirected unexpectedly');
  }
  return response;
}
