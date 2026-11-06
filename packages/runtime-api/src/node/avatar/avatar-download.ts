import fs from 'node:fs';
import path from 'node:path';
import https from 'node:https';
import dns from 'node:dns';
import crypto from 'node:crypto';
import { AVATAR_EXTENSIONS, MAX_AVATAR_BYTES, inspectAvatarAsset } from './avatar-asset';

function publicIPv4(address: string): boolean {
  const parts = address.split('.').map(Number);
  if (parts.length !== 4 || parts.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a, b] = parts;
  return a !== 0 && a !== 10 && a !== 127 && a < 224 && !(a === 169 && b === 254) && !(a === 172 && b >= 16 && b <= 31) && !(a === 192 && b === 168) && !(a === 100 && b >= 64 && b <= 127) && !(a === 198 && (b === 18 || b === 19));
}
/** Public asset transport only. Browser-owned cookies and credentials never enter this client. */
export async function downloadPublicAvatar(value: string, folder: string, signal?: AbortSignal) {
  const started = Date.now();
  let url = new URL(value);
  for (let redirect = 0; redirect <= 3; redirect++) {
    if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443') || signal?.aborted) throw Error('Use a public HTTPS asset URL without credentials.');
    const addresses = await dns.promises.lookup(url.hostname, { family: 4, all: true });
    if (!addresses.length || addresses.some(entry => !publicIPv4(entry.address))) throw Error('Download URL must resolve to a public Internet address.');
    const address = addresses[0].address;
    const remaining = 30000 - (Date.now() - started);
    if (remaining <= 0) throw Error('Avatar download timed out.');
    const response = await new Promise<import('node:http').IncomingMessage>((resolve, reject) => {
      const request = https.get(url, { signal, lookup: (_host, options, callback) => dns.lookup(address, options, callback), headers: { Accept: 'image/*,model/gltf-binary,application/octet-stream' } }, resolve);
      request.setTimeout(remaining, () => request.destroy(Error('Avatar download timed out.')));
      request.once('error', reject);
    });
    if ([301,302,303,307,308].includes(response.statusCode ?? 0)) {
      response.destroy();
      if (!response.headers.location || redirect === 3) throw Error('Too many avatar download redirects.');
      url = new URL(response.headers.location, url); continue;
    }
    if (response.statusCode !== 200) { response.destroy(); throw Error(`Avatar download failed (${response.statusCode}).`); }
    if (Number(response.headers['content-length'] ?? 0) > MAX_AVATAR_BYTES) { response.destroy(); throw Error('Avatar assets must be at most 32 MiB.'); }
    const mime = String(response.headers['content-type'] ?? '').split(';')[0].toLowerCase();
    const mimeExtensions: Record<string, string> = { 'image/png': '.png', 'image/gif': '.gif', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'model/vrm': '.vrm', 'model/gltf-binary': '.vrm' };
    const urlExtension = path.extname(url.pathname).toLowerCase();
    const extension = AVATAR_EXTENSIONS.includes(urlExtension) ? urlExtension : mimeExtensions[mime];
    if (!extension) { response.destroy(); throw Error('The URL must return a GIF, PNG, JPEG, WebP, or VRM.'); }
    const filePath = path.join(folder, crypto.randomUUID() + extension);
    let bytes = 0;
    const fd = fs.openSync(filePath, 'wx', 0o600);
    try {
      for await (const chunk of response) {
        const buffer = Buffer.from(chunk); bytes += buffer.length;
        if (bytes > MAX_AVATAR_BYTES || Date.now() - started > 30000) { response.destroy(); throw Error('Avatar download exceeded its size or time limit.'); }
        fs.writeSync(fd, buffer);
      }
      fs.closeSync(fd);
      const format = inspectAvatarAsset(filePath);
      return { filePath, format, byteCount: bytes };
    } catch (error) {
      try { fs.closeSync(fd); } catch {}
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
      throw error;
    }
  }
  throw Error('Avatar download failed.');
}
