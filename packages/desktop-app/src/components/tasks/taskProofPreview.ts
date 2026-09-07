import type { ToolExecutionRecord } from '@aglit-ai/types';

const TOOL_EXECUTION_PREVIEW_SCAN_LIMIT = 30;
const IMAGE_EXTENSION_REGEX = /\.(?:png|jpe?g|webp|gif|avif|bmp)$/i;
const SESSION_ASSET_IMAGE_REGEX =
  /\/session-assets\/[A-Za-z0-9._~%/-]+?\.(?:png|jpe?g|webp|gif|avif|bmp)(?:\?[^\s)\]}>"']*)?/gi;

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const pickString = (...values: unknown[]): string | undefined => {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) {
      return value.trim();
    }
  }
  return undefined;
};

const isRenderableImagePath = (value?: string): value is string => {
  if (!value) return false;
  if (/^data:image\//i.test(value)) return true;
  const normalized = value.split('#')[0]?.split('?')[0]?.toLowerCase() ?? value.toLowerCase();
  if (IMAGE_EXTENSION_REGEX.test(normalized)) return true;
  if (normalized.includes('/session-assets/') && normalized.includes('/host-file')) {
    const match = value.match(/[?&]path=([^&]+)/i);
    const hostPath = match?.[1] ? decodeURIComponent(match[1]).toLowerCase() : '';
    return IMAGE_EXTENSION_REGEX.test(hostPath);
  }
  return (
    normalized.includes('/session-assets/') &&
    ['/frame', '/frames/', '/latest', '/image', '/screenshot'].some(hint =>
      normalized.includes(hint)
    )
  );
};

const readLastExplicitImageFromText = (value: unknown): string | undefined => {
  if (typeof value !== 'string' || !value.trim()) return undefined;
  const matches = value.match(SESSION_ASSET_IMAGE_REGEX);
  return matches?.at(-1)?.trim();
};

const readTaskRecordProofPath = (
  record: Record<string, unknown> | null | undefined
): string | undefined => {
  if (!record) return undefined;
  const proof = asRecord(record.proof);
  return pickString(
    proof?.thumbnailAssetUri,
    proof?.imageAssetUri,
    proof?.framePath,
    isRenderableImagePath(pickString(proof?.assetUri)) ? proof?.assetUri : undefined,
    record.proofThumbnailPath,
    record.proofFramePath,
    readLastExplicitImageFromText(record.resolutionNote),
    record.status === 'completed' || record.status === 'succeeded'
      ? readLastExplicitImageFromText(record.description)
      : undefined
  );
};

export const resolveTaskRecordProofPath = (
  record: Record<string, unknown> | null | undefined
): string | undefined => {
  if (!record) return undefined;
  return (
    readTaskRecordProofPath(record) ??
    [record.latestRun, record.lastRun, record.run]
      .map(value => readTaskRecordProofPath(asRecord(value)))
      .find(Boolean)
  );
};

const extractFramePath = (record: Record<string, unknown> | null): string | undefined => {
  if (!record) return undefined;
  const afterFrame = asRecord(record.afterFrame);
  const latestFrame = asRecord(record.latestFrame);
  const frame = asRecord(record.frame);
  const visualFrame = asRecord(record.visualFrame);
  const screenshot = asRecord(record.screenshot);
  const screenshotMetadata = asRecord(screenshot?.metadata);
  return pickString(
    record.proofThumbnailPath,
    record.proofFramePath,
    afterFrame?.path,
    afterFrame?.sessionAssetUri,
    latestFrame?.path,
    latestFrame?.sessionAssetUri,
    frame?.path,
    frame?.sessionAssetUri,
    visualFrame?.path,
    visualFrame?.sessionAssetUri,
    screenshot?.screenshotPath,
    screenshot?.sessionAssetUri,
    screenshotMetadata?.screenshotPath,
    screenshotMetadata?.sessionAssetUri,
    record.latestFramePath,
    record.framePath,
    record.screenshotPath,
    record.capturePath,
    record.thumbnailPath,
    record.screenshotSessionAssetUri,
    record.sessionAssetUri
  );
};

const readExecution = (execution: ToolExecutionRecord) => {
  const executionRecord = execution as ToolExecutionRecord & {
    fullToolData?: Record<string, unknown>;
  };
  const result = asRecord(execution.result);
  const fullResponse = asRecord(asRecord(executionRecord.fullToolData)?.response);
  const rawFramePath =
    extractFramePath(asRecord(result?._meta)) ??
    extractFramePath(asRecord(fullResponse?._meta)) ??
    extractFramePath(asRecord(result?.metadata)) ??
    extractFramePath(asRecord(fullResponse?.metadata)) ??
    extractFramePath(asRecord(execution.metadata)) ??
    extractFramePath(asRecord(result?.result)) ??
    extractFramePath(asRecord(result?.data)) ??
    extractFramePath(result) ??
    extractFramePath(fullResponse);
  const args = asRecord(execution.arguments);
  const argsProof = asRecord(args?.proof);
  const request = asRecord(asRecord(executionRecord.fullToolData)?.request);
  const requestArgs = asRecord(request?.arguments);
  const requestProof = asRecord(requestArgs?.proof);
  const resultMeta = asRecord(result?._meta);
  const responseMeta = asRecord(fullResponse?._meta);
  const resultProof = asRecord(asRecord(resultMeta?.result)?.proof) ?? asRecord(resultMeta?.proof);
  const responseProof =
    asRecord(asRecord(responseMeta?.result)?.proof) ?? asRecord(responseMeta?.proof);
  const toolName = pickString(execution.toolName, request?.toolName);
  const action = pickString(args?.action, requestArgs?.action);
  const explicitProofPath = [responseProof, resultProof, argsProof, requestProof]
    .flatMap(proof => [
      proof?.thumbnailAssetUri,
      proof?.imageAssetUri,
      proof?.framePath,
      proof?.assetUri,
    ])
    .map(value => pickString(value))
    .find(isRenderableImagePath);

  const isCompletion =
    (toolName === 'p1_todo' && action === 'mark_done') ||
    (toolName === 'p1_system' &&
      (action === 'respond_to_user' ||
        typeof args?.finalMessage === 'string' ||
        typeof requestArgs?.finalMessage === 'string')) ||
    (toolName === 'p1_task' &&
      (action === 'record_run' ||
        args?.status === 'completed' ||
        asRecord(resultMeta?.result)?.status === 'completed'));
  return {
    isCompletion,
    framePath: isRenderableImagePath(rawFramePath) ? rawFramePath : undefined,
    explicitProofPath: isRenderableImagePath(explicitProofPath) ? explicitProofPath : undefined,
    isRespondToUser:
      toolName === 'p1_system' &&
      (action === 'respond_to_user' ||
        typeof args?.finalMessage === 'string' ||
        typeof requestArgs?.finalMessage === 'string'),
    proofExecutionId: pickString(
      args?.toolExecutionId,
      args?.tool_execution_id,
      requestArgs?.toolExecutionId,
      requestArgs?.tool_execution_id,
      argsProof?.toolExecutionId,
      argsProof?.tool_execution_id,
      requestProof?.toolExecutionId,
      requestProof?.tool_execution_id
    ),
  };
};

export const resolvePreviewFramePathFromToolExecutions = (
  executions?: ToolExecutionRecord[]
): string | undefined => {
  if (!executions?.length) return undefined;

  let explicitProofPath: string | undefined;
  let proofExecutionId: string | undefined;
  const frameByExecutionId = new Map<string, string>();

  for (
    let index = executions.length - 1, scanned = 0;
    index >= 0 && scanned < TOOL_EXECUTION_PREVIEW_SCAN_LIMIT;
    index -= 1, scanned += 1
  ) {
    const execution = executions[index];
    const metadata = asRecord(execution.metadata);
    const parsed = readExecution(execution);
    if (parsed.isCompletion && parsed.explicitProofPath) {
      explicitProofPath ??= parsed.explicitProofPath;
      if (parsed.isRespondToUser) {
        proofExecutionId ??= parsed.proofExecutionId;
      }
    }
    if (
      execution.hiddenFromConversation === true ||
      metadata?.hiddenFromConversation === true ||
      metadata?.hidden_from_conversation === true
    ) {
      continue;
    }
    if (parsed.framePath) {
      frameByExecutionId.set(execution.id, parsed.framePath);
    }
    if (parsed.isCompletion) {
      proofExecutionId ??= parsed.proofExecutionId;
    }
  }

  return (
    explicitProofPath ?? (proofExecutionId ? frameByExecutionId.get(proofExecutionId) : undefined)
  );
};
