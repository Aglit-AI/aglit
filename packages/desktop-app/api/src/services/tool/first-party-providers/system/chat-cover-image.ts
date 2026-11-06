import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import sharp from 'sharp';

/** Save a small immutable cover rather than pinning a mutable tool screenshot. */
export const saveChatCoverImage = async (options: {
  sourceImagePath: string;
  employeeId: string;
  sessionId: string;
  sessionPath: string;
}): Promise<string> => {
  const image = await sharp(options.sourceImagePath, { limitInputPixels: 40_000_000 })
    .rotate()
    .resize(384, 384, { fit: 'cover', withoutEnlargement: true })
    .png()
    .toBuffer();
  const fileName = `chat-cover-${createHash('sha256').update(image).digest('hex')}.png`;
  const directory = path.join(options.sessionPath, 'artifacts');
  await fs.mkdir(directory, { recursive: true });
  const sessionRoot = await fs.realpath(options.sessionPath);
  const artifactRoot = await fs.realpath(directory);
  if (!artifactRoot.startsWith(`${sessionRoot}${path.sep}`)) {
    throw new Error('Chat cover storage must remain inside this session.');
  }
  const target = path.join(directory, fileName);
  try {
    await fs.writeFile(target, image, { flag: 'wx' });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    const existing = await fs.lstat(target);
    if (!existing.isFile() || !(await fs.readFile(target)).equals(image)) {
      throw new Error('An existing chat cover does not match its image.');
    }
  }
  return `/session-assets/${encodeURIComponent(options.employeeId)}/${encodeURIComponent(options.sessionId)}/artifacts/${fileName}`;
};
