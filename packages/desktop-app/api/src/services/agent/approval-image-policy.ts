import fs from 'node:fs';
import path from 'node:path';

export type ApprovalImageRequirement = 'deployment' | 'form_submission';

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

export const resolveSessionScopedApprovalImage = (input: {
  imageAssetUri: unknown;
  agentId: string;
  sessionId?: string | null;
  sessionPath?: string | null;
}): string | null => {
  if (
    typeof input.imageAssetUri !== 'string' ||
    !input.sessionId ||
    !input.sessionPath
  ) {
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
    (scope !== input.agentId && scope !== 'sessions') ||
    sessionId !== input.sessionId ||
    segments.length === 0 ||
    segments.some(segment => !segment || segment === '.' || segment === '..')
  ) {
    return null;
  }
  const sessionRoot = path.resolve(input.sessionPath);
  const candidate = path.resolve(sessionRoot, ...segments);
  if (!candidate.startsWith(`${sessionRoot}${path.sep}`) || !fs.existsSync(candidate)) {
    return null;
  }
  return trimmed;
};

export const approvalImageRequirementMessage = (
  requirement: ApprovalImageRequirement
): string =>
  requirement === 'deployment'
    ? 'Deployment and release approvals require x_aglit_ai_tool_approval_image with an existing session-scoped screenshot showing the app/build or current product state being approved. Capture and inspect that screenshot, then retry the approval-gated action with its /session-assets/... URI.'
    : 'Form submission approvals require x_aglit_ai_tool_approval_image with an existing session-scoped screenshot showing the completed form and values before submission. Capture and inspect that screenshot, then retry the approval-gated action with its /session-assets/... URI.';
