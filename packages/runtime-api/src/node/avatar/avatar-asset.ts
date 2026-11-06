import fs from 'node:fs';
import path from 'node:path';
import type { AvatarFormat } from '@aglit-ai/types';
export const MAX_AVATAR_BYTES = 32 * 1024 * 1024;
export const AVATAR_EXTENSIONS = ['.gif', '.png', '.jpg', '.jpeg', '.webp', '.vrm'];
export function inspectAvatarAsset(filePath: string): AvatarFormat {
  const stat = fs.lstatSync(filePath), ext = path.extname(filePath).toLowerCase();
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_AVATAR_BYTES || !AVATAR_EXTENSIONS.includes(ext)) throw Error('Use a regular GIF, PNG, JPEG, WebP, or VRM file up to 32 MiB.');
  const header = Buffer.alloc(16), fd = fs.openSync(filePath, 'r');
  try { fs.readSync(fd, header, 0, header.length, 0); } finally { fs.closeSync(fd); }
  const valid = ext === '.png' ? header.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))
    : ext === '.gif' ? /^GIF8[79]a$/.test(header.subarray(0, 6).toString('ascii'))
    : ext === '.webp' ? header.subarray(0, 4).toString() === 'RIFF' && header.subarray(8, 12).toString() === 'WEBP'
    : ext === '.vrm' ? header.subarray(0, 4).toString() === 'glTF'
    : header[0] === 255 && header[1] === 216 && header[2] === 255;
  if (!valid) throw Error('The file contents do not match the selected avatar format.');
  return ext === '.vrm' ? 'vrm' : ext === '.gif' ? 'gif' : 'image';
}
