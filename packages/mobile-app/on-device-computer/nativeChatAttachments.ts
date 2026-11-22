import * as Crypto from 'expo-crypto';
import * as FileSystem from 'expo-file-system/legacy';
import type { SessionMessageAttachment } from '@aglit-ai/types';
import { parseSessionAssetReference } from '../../types/src/session-asset-reference';

const byteLimit = 1024 * 1024;
const imageTypes = {
  'image/png': { extension: 'png', prefix: 'iVBORw0KGgo' },
  'image/jpeg': { extension: 'jpg', prefix: '/9j/' },
} as const;
const ownedFile = /^[a-f0-9]{64}\.(png|jpg)$/;
const ownedSession = /^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$/;

export function createNativeChatAttachments(root: string) {
  const directory = (sessionId: string) => {
    if (!ownedSession.test(sessionId)) throw new Error('Invalid attachment chat');
    return `${root}chat-attachments/${sessionId}/`;
  };

  return {
    async save(sessionId: string, employeeId: string, deviceId: string, input: unknown[], assertCurrent: () => void): Promise<SessionMessageAttachment[]> {
      if (input.length > 4) throw new Error('Attach up to four PNG or JPEG images on this phone computer.');
      let total = 0;
      const images = input.map(value => {
        if (!value || typeof value !== 'object') throw new Error('Invalid image attachment');
        const { mimeType, name, size, base64 } = value as Record<string, unknown>;
        const format = mimeType === 'image/png' || mimeType === 'image/jpeg' ? imageTypes[mimeType] : undefined;
        if (!format) throw new Error('This phone computer supports PNG and JPEG attachments.');
        if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 1 || (total += size) > byteLimit)
          throw new Error('Image attachments must total 1 MB or less on this phone computer.');
        if (typeof name !== 'string' || !name.trim() || name.length > 255 || /[\x00-\x1f\x7f]/.test(name) ||
            typeof base64 !== 'string' || base64.length !== 4 * Math.ceil(size / 3) || !base64.startsWith(format.prefix) ||
            !/^[A-Za-z0-9+/]+={0,2}$/.test(base64) || base64.length / 4 * 3 - (base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0) !== size)
          throw new Error('Invalid image attachment');
        return { name, mimeType: mimeType as keyof typeof imageTypes, size, base64, format };
      });
      const folder = directory(sessionId);
      assertCurrent();
      await FileSystem.makeDirectoryAsync(folder, { intermediates: true });
      const attachments: SessionMessageAttachment[] = [];
      for (const image of images) {
        const digest = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, image.base64);
        const filename = `${digest}.${image.format.extension}`;
        const path = folder + filename;
        assertCurrent();
        const existing = await FileSystem.getInfoAsync(path);
        if (!existing.exists) {
          const temporary = `${path}.${Crypto.randomUUID()}.tmp`;
          try {
            await FileSystem.writeAsStringAsync(temporary, image.base64, { encoding: FileSystem.EncodingType.Base64 });
            assertCurrent();
            await FileSystem.moveAsync({ from: temporary, to: path }).catch(async error => {
              if (!(await FileSystem.getInfoAsync(path)).exists) throw error;
            });
          } finally { await FileSystem.deleteAsync(temporary, { idempotent: true }).catch(() => {}); }
        }
        assertCurrent();
        const reference = `/session-assets/sessions/${sessionId}/chat-attachments/${filename}?employeeId=${encodeURIComponent(employeeId)}&deviceId=${encodeURIComponent(deviceId)}`;
        attachments.push({ name: image.name, mimeType: image.mimeType, size: image.size, renderAs: 'image', sessionAssetUri: reference });
      }
      return attachments;
    },

    async read(sessionId: string, reference: string) {
      const asset = parseSessionAssetReference(reference);
      const [folder, filename] = asset.assetPath;
      if (asset.sessionId !== sessionId || asset.assetPath.length !== 2 || folder !== 'chat-attachments' || !ownedFile.test(filename))
        throw new Error('Invalid chat attachment reference');
      const path = directory(sessionId) + filename;
      const info = await FileSystem.getInfoAsync(path);
      if (!info.exists || info.isDirectory || info.size < 1 || info.size > byteLimit) throw new Error('Chat attachment unavailable');
      const bodyBase64 = await FileSystem.readAsStringAsync(path, { encoding: FileSystem.EncodingType.Base64 });
      return { bodyBase64, mimeType: filename.endsWith('.png') ? 'image/png' : 'image/jpeg' };
    },
  };
}
