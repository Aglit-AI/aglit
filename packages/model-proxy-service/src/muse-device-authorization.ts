/** Transient browser verification details from the pinned native Meta helper.
 * The helper retains the device token and polling/credential custody. */
export type MuseDeviceAuthorization = Readonly<{
  url: string;
  userCode: string;
  state: string;
  expiresIn: number;
}>;

export function parseMuseDeviceAuthorization(input: unknown): MuseDeviceAuthorization {
  const value = input as Record<string, unknown>;
  if (!value || typeof value !== 'object' || Array.isArray(value) || value.status !== 'ok' || value.flow !== 'device' ||
      typeof value.state !== 'string' || !/^meta-[0-9]{1,24}$/.test(value.state) ||
      typeof value.user_code !== 'string' || !/^[A-Za-z0-9-]{4,64}$/.test(value.user_code) ||
      typeof value.url !== 'string' || value.url.length > 8192 ||
      !Number.isInteger(value.expires_in) || (value.expires_in as number) < 1 || (value.expires_in as number) > 900)
    throw Error('Invalid Muse device authorization');
  const url = new URL(value.url);
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash ||
      !['auth.meta.com', 'www.meta.com', 'meta.com'].includes(url.hostname))
    throw Error('Invalid Muse verification destination');
  return Object.freeze({ url: url.href, userCode: value.user_code, state: value.state, expiresIn: value.expires_in as number });
}

/** Project only the minted inference key. A device-client token is not an API
 * credential. Native callers must authorize custody before and after reading. */
export function projectMuseSdkCredential(bytes: Buffer): Readonly<{ apiKey: string; baseUrl: string }> {
  if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > 1048576) throw Error('Muse inference credential unavailable');
  const value = JSON.parse(bytes.toString('utf8'));
  if (!value || Object.keys(value).sort().join(',') !== 'auth,kind,provider' ||
      value.kind !== 'aglit-oauth-library-credential-v1' || value.provider !== 'muse' ||
      !value.auth || typeof value.auth !== 'object' || Array.isArray(value.auth) || value.auth.type !== 'meta' ||
      value.auth.auth_kind !== 'oauth') throw Error('Muse inference credential unavailable');
  const key = value.auth.api_key;
  if (typeof key !== 'string' || !key || key.length > 65536 || /[\x00-\x20\x7f]/.test(key) || key.startsWith('dca:') ||
      value.auth.access_token !== key || value.auth.base_url && value.auth.base_url !== 'https://api.meta.ai/v1')
    throw Error('Muse minted inference key required');
  return Object.freeze({ apiKey: key, baseUrl: 'https://api.meta.ai/v1' });
}
