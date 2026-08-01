import fs from 'node:fs';
import path from 'node:path';

import sharp from 'sharp';

import { isEffectivelyBlankProofImage } from '../tool/proof-image-quality';

export type ApprovalImageRequirement = 'deployment' | 'form_submission';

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

const DEPLOYMENT_APPROVAL_PATTERN =
  /\b(deploy|roll[ -]?out|release|publish|submit(?:ting)? (?:the )?(?:app|build|release)|ship(?:ping)? (?:the )?(?:app|build|release)|push(?:ing)? (?:the )?(?:app|build|release) to)\b/i;

const FORM_APPROVAL_PATTERN =
  /(?:\b(?:submit|send|complete|finalize)(?:ting)?\b[\s\S]{0,80}\b(?:form|application|survey|questionnaire|checkout)\b)|(?:\b(?:form|application|survey|questionnaire|checkout)\b[\s\S]{0,80}\b(?:submit|send|complete|finalize)(?:ting)?\b)/i;

export const classifyApprovalImageRequirement = (input: {
  toolName?: string | null;
  resolvedToolId?: string | null;
  action?: unknown;
  toolReason?: string | null;
  approvalRequest?: string | null;
  actionLabel?: string | null;
}): ApprovalImageRequirement | null => {
  const combined = [
    input.toolName,
    input.resolvedToolId,
    typeof input.action === 'string' ? input.action : null,
    input.toolReason,
    input.approvalRequest,
    input.actionLabel,
  ]
    .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
    .join('\n');

  if (FORM_APPROVAL_PATTERN.test(combined)) {
    return 'form_submission';
  }
  if (DEPLOYMENT_APPROVAL_PATTERN.test(combined)) {
    return 'deployment';
  }
  return null;
};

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
  if (toolId === 'p1_browser') {
    return typeof input.tabId === 'string' && input.tabId.trim().length > 0;
  }
  if (toolId === 'p1_desktop') {
    return typeof input.windowId === 'string' && input.windowId.trim().length > 0;
  }
  return false;
};

export const hasRequiredApprovalVisualContext = (input: {
  requirement: ApprovalImageRequirement | null;
  hasCanonicalPreview: boolean;
  approvalImage: string | null;
}): boolean =>
  Boolean(input.approvalImage) || (input.requirement === null && input.hasCanonicalPreview);

export const resolveSessionScopedApprovalImage = async (input: {
  imageAssetUri: unknown;
  agentId: string;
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
    scope !== input.agentId ||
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
    const metadata = await sharp(candidate).metadata();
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

export const approvalImageRequirementMessage = (
  requirement: ApprovalImageRequirement | null
): string =>
  requirement === 'deployment'
    ? 'Deployment and release approvals require x_aglit_ai_tool_approval_image with an existing session-scoped screenshot showing the app/build or current product state being approved. Capture and inspect that screenshot, then retry the approval-gated action with its /session-assets/... URI.'
    : requirement === 'form_submission'
      ? 'Form submission approvals require x_aglit_ai_tool_approval_image with an existing session-scoped screenshot showing the completed form and values before submission. Capture and inspect that screenshot, then retry the approval-gated action with its /session-assets/... URI.'
      : 'This approval requires clear visual context. Use the canonical browser or desktop pre-action preview for the exact target, or attach x_aglit_ai_tool_approval_image with a recent, nonblank screenshot from this exact agent/session scope.';
