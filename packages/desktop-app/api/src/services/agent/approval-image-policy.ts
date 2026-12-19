import fs from 'node:fs';
import path from 'node:path';

import sharp from 'sharp';

import { isEffectivelyBlankProofImage } from '../tool/proof-image-quality';

const MAX_APPROVAL_IMAGE_AGE_MS = 30 * 60 * 1000;
const MIN_APPROVAL_IMAGE_DIMENSION = 32;

const CANONICAL_VISUAL_ACTIONS = new Set([
  'click',
  'double_click',
  'input',
  'key',
  'press',
  'scroll',
  'select',
  'tap',
  'type',
]);

export const hasCanonicalApprovalPreview = (input: {
  resolvedToolId?: string | null;
  action?: unknown;
  streamId?: string | null;
  windowId?: string | null;
  tabId?: string | null;
}): boolean => {
  const toolId = input.resolvedToolId?.trim().toLowerCase();
  const action = typeof input.action === 'string' ? input.action.trim().toLowerCase() : '';
  const hasStream = typeof input.streamId === 'string' && input.streamId.trim().length > 0;
  if (!hasStream || !CANONICAL_VISUAL_ACTIONS.has(action)) {
    return false;
  }
  if (toolId === 'p1_browser' || toolId === 'p1_browser_use') {
    return typeof input.tabId === 'string' && input.tabId.trim().length > 0;
  }
  if (toolId === 'p1_desktop' || toolId === 'p1_computer_use') {
    return typeof input.windowId === 'string' && input.windowId.trim().length > 0;
  }
  return false;
};

export const resolveSessionScopedApprovalImage = async (input: {
  imageAssetUri: unknown;
  employeeId: string;
  sessionId?: string | null;
  sessionPath?: string | null;
  now?: number;
}): Promise<string | null> => {
  if (typeof input.imageAssetUri !== 'string' || !input.sessionId || !input.sessionPath) {
    return null;
  }
  const trimmed = input.imageAssetUri.trim();
  const match = trimmed.match(/^\/session-assets\/([^/]+)\/([^/]+)\/(.+)$/);
  if (!match) {
    return null;
  }
  const [, rawScope, rawSessionId, rawRest] = match;
  let scope: string;
  let sessionId: string;
  let segments: string[];
  try {
    scope = decodeURIComponent(rawScope);
    sessionId = decodeURIComponent(rawSessionId);
    segments = rawRest.split('/').map(segment => decodeURIComponent(segment));
  } catch {
    return null;
  }
  if (
    scope !== input.employeeId ||
    sessionId !== input.sessionId ||
    segments.length === 0 ||
    segments.some(segment => !segment || segment === '.' || segment === '..')
  ) {
    return null;
  }
  const sessionRoot = path.resolve(input.sessionPath);
  const candidate = path.resolve(sessionRoot, ...segments);
  if (!candidate.startsWith(`${sessionRoot}${path.sep}`)) {
    return null;
  }
  try {
    const stats = await fs.promises.stat(candidate);
    const now = input.now ?? Date.now();
    if (
      !stats.isFile() ||
      stats.size === 0 ||
      now - stats.mtimeMs > MAX_APPROVAL_IMAGE_AGE_MS ||
      stats.mtimeMs > now + 60_000
    ) {
      return null;
    }
    const metadata = await sharp(path.toNamespacedPath(candidate)).metadata();
    if (
      !metadata.width ||
      !metadata.height ||
      metadata.width < MIN_APPROVAL_IMAGE_DIMENSION ||
      metadata.height < MIN_APPROVAL_IMAGE_DIMENSION ||
      (await isEffectivelyBlankProofImage(candidate))
    ) {
      return null;
    }
  } catch {
    return null;
  }
  return trimmed;
};
