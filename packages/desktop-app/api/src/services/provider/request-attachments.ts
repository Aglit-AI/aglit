import * as fs from 'fs';
import * as path from 'path';
import type { SessionMessageAttachment } from '@aglit-ai/types';

type IncomingRequestAttachment = Partial<SessionMessageAttachment> & {
  base64?: string;
};

type PersistedRequestAttachments = {
  attachments: SessionMessageAttachment[];
  imageAttachment?: { path: string; mimeType: string };
};

export const MAX_REQUEST_ATTACHMENT_BYTES = 10 * 1024 * 1024;
const ATTACHMENT_MIME_TO_EXTENSION: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'application/pdf': 'pdf',
  'application/json': 'json',
  'application/vnd.excalidraw+json': 'excalidraw',
  'text/plain': 'txt',
};

const sanitizeAttachmentFileName = (value: string): string => {
  const fallback = 'attachment';
  const raw = (value || '').trim();
  if (!raw) {
    return fallback;
  }
  const basename = path.basename(raw);
  const sanitized = basename
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/_+/g, '_')
    .trim();
  return sanitized.length > 0 ? sanitized : fallback;
};

const normalizeAttachmentBase64 = (value: string): string => {
  const marker = 'base64,';
  const markerIndex = value.indexOf(marker);
  const sliced = markerIndex >= 0 ? value.slice(markerIndex + marker.length) : value;
  return sliced.replace(/\s+/g, '');
};

const extensionFromMimeType = (mimeType: string | undefined): string | null => {
  if (!mimeType) {
    return null;
  }
  const normalizedMime = mimeType.toLowerCase().trim();
  if (!normalizedMime) {
    return null;
  }
  if (ATTACHMENT_MIME_TO_EXTENSION[normalizedMime]) {
    return ATTACHMENT_MIME_TO_EXTENSION[normalizedMime];
  }
  if (normalizedMime.includes('/')) {
    const suffix = normalizedMime.split('/')[1];
    if (suffix) {
      return suffix.replace(/[^a-z0-9]+/gi, '');
    }
  }
  return null;
};

const buildSessionAssetUri = (employeeId: string, sessionId: string, relativePath: string): string => {
  const encodedEmployeeId = encodeURIComponent(employeeId);
  const encodedSessionId = encodeURIComponent(sessionId);
  const encodedRelativePath = relativePath
    .split(/[\\/]+/)
    .filter(Boolean)
    .map(segment => encodeURIComponent(segment))
    .join('/');
  return `/session-assets/${encodedEmployeeId}/${encodedSessionId}/${encodedRelativePath}`;
};

export const persistRequestAttachments = async (params: {
  attachments: unknown;
  employeeId: string;
  sessionId: string;
  sessionPath: string;
}): Promise<PersistedRequestAttachments> => {
  const { attachments, employeeId, sessionId, sessionPath } = params;
  if (!Array.isArray(attachments) || attachments.length === 0) {
    return { attachments: [] };
  }

  const outputDir = path.join(sessionPath, 'attachments');
  await fs.promises.mkdir(outputDir, { recursive: true });

  const persisted: SessionMessageAttachment[] = [];
  let imageAttachment: { path: string; mimeType: string } | undefined;

  for (let index = 0; index < attachments.length; index += 1) {
    const raw = attachments[index] as IncomingRequestAttachment | null | undefined;
    if (!raw || typeof raw !== 'object') {
      continue;
    }

    const base64 =
      typeof raw.base64 === 'string' && raw.base64.trim().length > 0
        ? normalizeAttachmentBase64(raw.base64)
        : '';
    if (!base64) {
      continue;
    }

    const buffer = Buffer.from(base64, 'base64');
    if (buffer.length === 0) {
      throw new Error(`Attachment ${index + 1} is empty.`);
    }
    if (buffer.length > MAX_REQUEST_ATTACHMENT_BYTES) {
      throw new Error(
        `Attachment ${index + 1} exceeds the ${MAX_REQUEST_ATTACHMENT_BYTES} byte limit.`
      );
    }

    const mimeType =
      typeof raw.mimeType === 'string' && raw.mimeType.trim().length > 0
        ? raw.mimeType.trim()
        : 'application/octet-stream';
    const initialName =
      typeof raw.name === 'string' && raw.name.trim().length > 0
        ? raw.name.trim()
        : `attachment-${index + 1}`;
    const sanitizedName = sanitizeAttachmentFileName(initialName);
    const hasExtension = /\.[a-z0-9]+$/i.test(sanitizedName);
    const extension = extensionFromMimeType(mimeType);
    const fileName =
      `${Date.now()}-${index + 1}-${sanitizedName}` +
      (!hasExtension && extension ? `.${extension}` : '');
    const absolutePath = path.join(outputDir, fileName);

    await fs.promises.writeFile(absolutePath, buffer);

    const relativePath = path.relative(sessionPath, absolutePath).split(path.sep).join('/');
    const sessionAssetUri = buildSessionAssetUri(employeeId, sessionId, relativePath);
    const persistedAttachment: SessionMessageAttachment = {
      name: sanitizedName,
      mimeType,
      size: buffer.length,
      sessionAssetUri,
      relativePath,
      ...(raw.appId ? { appId: raw.appId } : {}),
      ...(raw.appName ? { appName: raw.appName } : {}),
      ...(raw.windowId ? { windowId: raw.windowId } : {}),
      ...(raw.windowName ? { windowName: raw.windowName } : {}),
      ...(raw.appIcon ? { appIcon: raw.appIcon } : {}),
    };
    persisted.push(persistedAttachment);

    if (!imageAttachment && mimeType.toLowerCase().startsWith('image/')) {
      imageAttachment = { path: absolutePath, mimeType };
    }
  }

  return { attachments: persisted, imageAttachment };
};
