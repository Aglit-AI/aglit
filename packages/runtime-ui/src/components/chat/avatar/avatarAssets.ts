import { getAssetPath } from '../../../utils/assets';
import { resolveSessionAssetSrc, fetchArrayBufferWithSignedHeaders } from '../../shared/SecureMedia';
const bundledLucasGif = new URL('../../../assets/avatars/lucas-transparent-idle-v2.gif', import.meta.url).href;
const bundledFemaleLucasGif = new URL('../../../assets/avatars/lucas-female-idle-v1.gif', import.meta.url).href;
const bundledFemaleLucas = new URL('../../../assets/avatars/lucas-female-v1.png', import.meta.url).href;
const bundledOfficeBackground = new URL('../../../assets/avatars/lucas-office-blue-v2.png', import.meta.url).href;

const bundledExpressions: Record<string, string> = {
  '/models/lucas-female-idle-v5.gif': new URL('../../../assets/avatars/lucas-female-idle-v5.gif', import.meta.url).href,
  '/models/lucas-female-looking-v5.gif': new URL('../../../assets/avatars/lucas-female-looking-v5.gif', import.meta.url).href,
  '/models/lucas-female-listening-v5.gif': new URL('../../../assets/avatars/lucas-female-listening-v5.gif', import.meta.url).href,
  '/models/lucas-female-thinking-v5.gif': new URL('../../../assets/avatars/lucas-female-thinking-v5.gif', import.meta.url).href,
  '/models/lucas-female-happy-v5.gif': new URL('../../../assets/avatars/lucas-female-happy-v5.gif', import.meta.url).href,
  '/models/lucas-female-frowning-v5.gif': new URL('../../../assets/avatars/lucas-female-frowning-v5.gif', import.meta.url).href,
  '/models/lucas-female-surprised-v5.gif': new URL('../../../assets/avatars/lucas-female-surprised-v5.gif', import.meta.url).href,
  '/models/lucas-male-idle-v5.gif': new URL('../../../assets/avatars/lucas-male-idle-v5.gif', import.meta.url).href,
  '/models/lucas-male-looking-v5.gif': new URL('../../../assets/avatars/lucas-male-looking-v5.gif', import.meta.url).href,
  '/models/lucas-male-listening-v5.gif': new URL('../../../assets/avatars/lucas-male-listening-v5.gif', import.meta.url).href,
  '/models/lucas-male-thinking-v5.gif': new URL('../../../assets/avatars/lucas-male-thinking-v5.gif', import.meta.url).href,
  '/models/lucas-male-happy-v5.gif': new URL('../../../assets/avatars/lucas-male-happy-v5.gif', import.meta.url).href,
  '/models/lucas-male-frowning-v5.gif': new URL('../../../assets/avatars/lucas-male-frowning-v5.gif', import.meta.url).href,
  '/models/lucas-male-surprised-v5.gif': new URL('../../../assets/avatars/lucas-male-surprised-v5.gif', import.meta.url).href,
  '/models/lucas-male-idle-v3.gif': new URL('../../../assets/avatars/lucas-male-idle-v3.gif', import.meta.url).href,
  '/models/lucas-male-looking-v3.gif': new URL('../../../assets/avatars/lucas-male-looking-v3.gif', import.meta.url).href,
  '/models/lucas-male-listening-v3.gif': new URL('../../../assets/avatars/lucas-male-listening-v3.gif', import.meta.url).href,
  '/models/lucas-male-thinking-v3.gif': new URL('../../../assets/avatars/lucas-male-thinking-v3.gif', import.meta.url).href,
  '/models/lucas-male-happy-v3.gif': new URL('../../../assets/avatars/lucas-male-happy-v3.gif', import.meta.url).href,
  '/models/lucas-male-frowning-v3.gif': new URL('../../../assets/avatars/lucas-male-frowning-v3.gif', import.meta.url).href,
  '/models/lucas-male-surprised-v3.gif': new URL('../../../assets/avatars/lucas-male-surprised-v3.gif', import.meta.url).href,
  '/models/lucas-female-idle-v3.gif': new URL('../../../assets/avatars/lucas-female-idle-v3.gif', import.meta.url).href,
  '/models/lucas-female-looking-v3.gif': new URL('../../../assets/avatars/lucas-female-looking-v3.gif', import.meta.url).href,
  '/models/lucas-female-listening-v3.gif': new URL('../../../assets/avatars/lucas-female-listening-v3.gif', import.meta.url).href,
  '/models/lucas-female-thinking-v3.gif': new URL('../../../assets/avatars/lucas-female-thinking-v3.gif', import.meta.url).href,
  '/models/lucas-female-happy-v3.gif': new URL('../../../assets/avatars/lucas-female-happy-v3.gif', import.meta.url).href,
  '/models/lucas-female-frowning-v3.gif': new URL('../../../assets/avatars/lucas-female-frowning-v3.gif', import.meta.url).href,
  '/models/lucas-female-surprised-v3.gif': new URL('../../../assets/avatars/lucas-female-surprised-v3.gif', import.meta.url).href,
};

export function avatarAssetSource(url: string): string {
  if (url === '/models/lucas-office-monitor-landscape-v3.png') return new URL('../../../assets/avatars/lucas-office-monitor-landscape-v3.png', import.meta.url).href;
  if (url === '/models/lucas-office-monitor-portrait-v3.png') return new URL('../../../assets/avatars/lucas-office-monitor-portrait-v3.png', import.meta.url).href;
  if (bundledExpressions[url]) return bundledExpressions[url];
  // The shared UI bundles its default character on web, Desktop, Host and mobile.
  if (url === '/models/lucas-transparent-idle-v2.gif') return bundledLucasGif;
  if (url === '/models/lucas-female-idle-v1.gif') return bundledFemaleLucasGif;
  if (url === '/models/lucas-female-v1.png') return bundledFemaleLucas;
  if (url === '/models/lucas-office-v1.png' || url === '/models/lucas-office-blue-v2.png') return bundledOfficeBackground;
  if (url.startsWith('/models/')) {
    const resolved = getAssetPath(url);
    if (typeof location !== 'undefined' && /^https?:$/.test(location.protocol) && !resolved.includes('/remote-access/')) return new URL(url, location.origin).href;
    return resolved;
  }
  return resolveSessionAssetSrc([url]) ?? url;
}
export async function downloadAvatarAsset(url: string, name: string): Promise<void> {
  const bytes = await fetchArrayBufferWithSignedHeaders(avatarAssetSource(url));
  const blob = new Blob([bytes]);
  const localUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = localUrl;
  const extension = url.split(/[?#]/)[0].match(/\.(gif|png|jpe?g|webp|vrm)$/i)?.[0] ?? '.bin';
  link.download = (name.replace(/[^a-z0-9_-]/gi, '-').slice(0, 80) || 'avatar') + extension;
  document.body.appendChild(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(localUrl), 1000);
}
