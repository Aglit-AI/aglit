import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import type { FileStorageManager } from '../core/file-storage-manager';
import { resolveSessionPath } from '@aglit-ai/runtime-api/node/conversations/session-path-resolver';

export const MAX_TASK_IMAGE_ATTACHMENTS = 4;
export const MAX_TASK_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_TASK_IMAGE_DATA_URL_LENGTH = Math.ceil((MAX_TASK_IMAGE_BYTES * 4) / 3) + 128;

const SUPPORTED_IMAGE_TYPES = new Map([
  ['image/png', 'png'],
  ['image/jpeg', 'jpg'],
  ['image/webp', 'webp'],
  ['image/gif', 'gif'],
]);

export type TaskImageAttachment = {
  imageAssetUri: string;
  name: string;
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
  sizeBytes: number;
  employeeId: string;
  sessionId: string;
};

type TaskImageInput = {
  imageAssetUri?: unknown;
  dataUrl?: unknown;
  name?: unknown;
  mimeType?: unknown;
};

const readString = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;

const sanitizeName = (value: unknown, extension: string): string => {
  const raw = readString(value) ?? `task-image.${extension}`;
  const base = path
    .basename(raw)
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .slice(0, 120);
  return base || `task-image.${extension}`;
};

const decodeSegment = (value: string): string | null => {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
};

const detectMimeType = (buffer: Buffer): string | null => {
  if (
    buffer.length >= 8 &&
    buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  ) {
    return 'image/png';
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  if (buffer.length >= 6 && /^GIF8[79]a$/.test(buffer.subarray(0, 6).toString('ascii'))) {
    return 'image/gif';
  }
  return null;
};

const validateImageBuffer = (
  buffer: Buffer,
  declaredMimeType?: string
): TaskImageAttachment['mimeType'] => {
  if (buffer.length === 0 || buffer.length > MAX_TASK_IMAGE_BYTES) {
    throw new Error(`Task images must be between 1 byte and ${MAX_TASK_IMAGE_BYTES} bytes.`);
  }
  const detectedMimeType = detectMimeType(buffer);
  if (!detectedMimeType || !SUPPORTED_IMAGE_TYPES.has(detectedMimeType)) {
    throw new Error('Task images must be PNG, JPEG, WebP, or GIF files.');
  }
  if (declaredMimeType && declaredMimeType !== detectedMimeType) {
    throw new Error('Task image MIME type does not match its file content.');
  }
  return detectedMimeType as TaskImageAttachment['mimeType'];
};

const parseScopedAssetUri = (
  value: string
): { scope: string; sessionId: string; segments: string[] } | null => {
  const match = value.match(/^\/session-assets\/([^/]+)\/([^/]+)\/(.+)$/);
  if (!match) return null;
  const scope = decodeSegment(match[1]);
  const sessionId = decodeSegment(match[2]);
  const segments = match[3].split('/').map(decodeSegment);
  if (
    !scope ||
    !sessionId ||
    segments.some(segment => !segment || segment === '.' || segment === '..')
  ) {
    return null;
  }
  return { scope, sessionId, segments: segments as string[] };
};

const resolveExistingImage = (input: {
  storageManager: FileStorageManager;
  image: TaskImageInput;
  contextEmployeeId?: string;
  contextSessionId?: string;
}): TaskImageAttachment => {
  const imageAssetUri = readString(input.image.imageAssetUri);
  const parsed = imageAssetUri ? parseScopedAssetUri(imageAssetUri) : null;
  if (!imageAssetUri || !parsed || !input.contextEmployeeId || !input.contextSessionId) {
    throw new Error('Task imageAssetUri must reference the current authenticated agent session.');
  }
  if (
    (parsed.scope !== input.contextEmployeeId && parsed.scope !== 'sessions') ||
    parsed.sessionId !== input.contextSessionId
  ) {
    throw new Error('Task imageAssetUri is outside the current authenticated agent session.');
  }
  const sessionPath = resolveSessionPath(input.storageManager, {
    employeeId: parsed.scope === 'sessions' ? undefined : parsed.scope,
    sessionId: parsed.sessionId,
  });
  const candidate = path.resolve(sessionPath, ...parsed.segments);
  if (
    !candidate.startsWith(`${path.resolve(sessionPath)}${path.sep}`) ||
    !fs.existsSync(candidate)
  ) {
    throw new Error('Task imageAssetUri does not exist in the current agent session.');
  }
  const buffer = fs.readFileSync(candidate);
  const mimeType = validateImageBuffer(buffer, readString(input.image.mimeType));
  return {
    imageAssetUri,
    name: sanitizeName(
      input.image.name ?? path.basename(candidate),
      SUPPORTED_IMAGE_TYPES.get(mimeType)!
    ),
    mimeType,
    sizeBytes: buffer.length,
    employeeId: parsed.scope === 'sessions' ? input.contextEmployeeId : parsed.scope,
    sessionId: parsed.sessionId,
  };
};

const materializeDataUrlImage = (input: {
  storageManager: FileStorageManager;
  image: TaskImageInput;
  employeeId: string;
  sessionId: string;
}): TaskImageAttachment => {
  const dataUrl = readString(input.image.dataUrl);
  if (dataUrl && dataUrl.length > MAX_TASK_IMAGE_DATA_URL_LENGTH) {
    throw new Error(`Task images must be between 1 byte and ${MAX_TASK_IMAGE_BYTES} bytes.`);
  }
  const match = dataUrl?.match(
    /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=\r\n]+)$/
  );
  if (!match) {
    throw new Error('Task image dataUrl must be a base64 PNG, JPEG, WebP, or GIF.');
  }
  const buffer = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
  const mimeType = validateImageBuffer(buffer, match[1]);
  const extension = SUPPORTED_IMAGE_TYPES.get(mimeType)!;
  const sessionPath = resolveSessionPath(input.storageManager, {
    employeeId: input.employeeId,
    sessionId: input.sessionId,
    ensureDirectory: true,
  });
  const relativePath = path.join('task-images', `${randomUUID()}.${extension}`);
  const filePath = path.resolve(sessionPath, relativePath);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, buffer, { flag: 'wx' });
  return {
    imageAssetUri: `/session-assets/${encodeURIComponent(input.employeeId)}/${encodeURIComponent(
      input.sessionId
    )}/${relativePath.split(path.sep).map(encodeURIComponent).join('/')}`,
    name: sanitizeName(input.image.name, extension),
    mimeType,
    sizeBytes: buffer.length,
    employeeId: input.employeeId,
    sessionId: input.sessionId,
  };
};

export const resolveTaskImageAttachments = (input: {
  images: unknown;
  storageManager: FileStorageManager;
  contextEmployeeId?: string;
  contextSessionId?: string;
}): TaskImageAttachment[] => {
  if (input.images === undefined) return [];
  if (!Array.isArray(input.images) || input.images.length > MAX_TASK_IMAGE_ATTACHMENTS) {
    throw new Error(`images must contain at most ${MAX_TASK_IMAGE_ATTACHMENTS} task images.`);
  }
  if (input.images.length === 0) return [];
  const generatedEmployeeId = input.contextEmployeeId?.trim();
  if (!generatedEmployeeId || generatedEmployeeId === 'root-agent')
    throw new Error('Task images require the current authenticated employee.');
  const generatedSessionId = input.contextSessionId?.trim() || `task-media-${randomUUID()}`;
  return input.images.map(value => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error('Each task image must be an object.');
    }
    const image = value as TaskImageInput;
    const hasAssetUri = Boolean(readString(image.imageAssetUri));
    const hasDataUrl = Boolean(readString(image.dataUrl));
    if (hasAssetUri === hasDataUrl) {
      throw new Error('Each task image must provide exactly one of imageAssetUri or dataUrl.');
    }
    return hasAssetUri
      ? resolveExistingImage({
          storageManager: input.storageManager,
          image,
          contextEmployeeId: input.contextEmployeeId,
          contextSessionId: input.contextSessionId,
        })
      : materializeDataUrlImage({
          storageManager: input.storageManager,
          image,
          employeeId: generatedEmployeeId,
          sessionId: generatedSessionId,
        });
  });
};
