import type {
  LiveStream,
  SessionMessageAttachment,
  SessionTodoItem,
  ToolExecutionRecord,
} from '@aglit-ai/types';

import { normalizeToolIdentifier } from '../toolIdentifiers';
import { extractTypedOutput } from '../tools/shared';
import { resolveToolPreviewFrame, resolveToolPreviewMetadata } from '../utils/toolPreview';

export type CompletedTodoProofItem = {
  id: string;
  content: string;
  kind?: 'todo' | 'task';
  completionSummary?: string;
  proofLabel?: string;
  proofExecutionId?: string;
  /** Original playable/downloadable proof asset. */
  proofAssetPath?: string;
  proofMimeType?: string;
  /** Original scoped proof asset reference. Do not rewrite it while storing message metadata. */
  proofImagePath?: string;
};

const readTrimmedString = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;

const IMAGE_PROOF_EXTENSION_PATTERN =
  /\.(?:avif|bmp|gif|heic|heif|jpe?g|png|svg|tiff?|webp)(?:[?#]|$)/i;

const isImageProofAsset = (assetUri: string | undefined, mimeType: string | undefined): boolean =>
  mimeType?.toLowerCase().startsWith('image/') === true ||
  (typeof assetUri === 'string' && IMAGE_PROOF_EXTENSION_PATTERN.test(assetUri));

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const resolveProofFields = (
  proof: Record<string, unknown> | null
): Pick<
  CompletedTodoProofItem,
  'proofLabel' | 'proofAssetPath' | 'proofMimeType' | 'proofImagePath' | 'proofExecutionId'
> => {
  if (!proof) return {};
  const proofLabel =
    readTrimmedString(proof.displayName) ??
    readTrimmedString(proof.caption);
  const proofAssetUri =
    readTrimmedString(proof.assetUri) ??
    readTrimmedString(proof.sourceImageAssetUri) ??
    readTrimmedString(proof.sourceFramePath);
  const proofMimeType = readTrimmedString(proof.mimeType);
  const proofImagePath =
    (isImageProofAsset(proofAssetUri, proofMimeType) ? proofAssetUri : undefined) ??
    readTrimmedString(proof.imageAssetUri) ??
    readTrimmedString(proof.thumbnailAssetUri) ??
    readTrimmedString(proof.framePath) ??
    readTrimmedString(proof.sourceFramePath) ??
    readTrimmedString(proof.sessionAssetUri) ??
    readTrimmedString(proof.screenshotPath);
  const proofAssetPath = proofAssetUri ?? proofImagePath;
  const proofExecutionId = readTrimmedString(proof.toolExecutionId) ?? readTrimmedString(proof.id);
  return {
    ...(proofExecutionId ? { proofExecutionId } : {}),
    ...(proofLabel ? { proofLabel } : {}),
    ...(proofAssetPath ? { proofAssetPath } : {}),
    ...(proofMimeType ? { proofMimeType } : {}),
    ...(proofImagePath ? { proofImagePath } : {}),
  };
};

/** Use the same persisted screenshot selection as the source tool card on every client. */
export const resolveTodoProofImagePath = (
  execution: ToolExecutionRecord | null | undefined,
  streams: LiveStream[] = []
): string | undefined => execution ? resolveToolPreviewFrame({
  normalizedToolId: normalizeToolIdentifier(execution.toolId || execution.toolName || ''),
  args: (execution.arguments ?? {}) as Record<string, unknown>,
  metadata: resolveToolPreviewMetadata(execution),
  executionId: execution.id,
  streams,
}).frame?.path : undefined;

const resolveToolAction = (tool: ToolExecutionRecord): string => {
  const rawArgs =
    tool.arguments && typeof tool.arguments === 'object'
      ? (tool.arguments as Record<string, unknown>)
      : null;
  const argsAction = typeof rawArgs?.action === 'string' ? rawArgs.action : '';
  const metaAction =
    typeof (tool.metadata as Record<string, unknown> | undefined)?.action === 'string'
      ? ((tool.metadata as Record<string, unknown>)?.action as string)
      : '';
  return argsAction || metaAction || '';
};

const isTodoMarkDoneTool = (tool: ToolExecutionRecord): boolean => {
  const normalizedToolId = normalizeToolIdentifier(tool.toolId || tool.toolName || '');
  if (normalizedToolId !== 'p1_todo') {
    return false;
  }
  return resolveToolAction(tool).toLowerCase() === 'mark_done';
};

export const resolveCompletedTodoProofItem = (
  tool: ToolExecutionRecord
): CompletedTodoProofItem | null => {
  if (tool.isError || !isTodoMarkDoneTool(tool)) {
    return null;
  }
  const rawResult = extractTypedOutput<Record<string, unknown>>(tool.result, tool.metadata);
  const rawArgs =
    tool.arguments && typeof tool.arguments === 'object'
      ? (tool.arguments as Record<string, unknown>)
      : null;
  const status = typeof rawResult?.status === 'string' ? rawResult.status : '';
  const cancelledType =
    typeof rawResult?.cancelledType === 'string'
      ? rawResult.cancelledType
      : typeof rawArgs?.cancelledType === 'string'
        ? rawArgs.cancelledType
        : '';
  if (status === 'cancelled' || cancelledType) {
    return null;
  }
  const id =
    typeof rawResult?.todoId === 'string'
      ? rawResult.todoId
      : typeof rawArgs?.todoId === 'string'
        ? rawArgs.todoId
        : '';
  const content = typeof rawResult?.content === 'string' ? rawResult.content.trim() : '';
  if (!id || !content) {
    return null;
  }
  const proof =
    rawResult?.proof && typeof rawResult.proof === 'object'
      ? (rawResult.proof as Record<string, unknown>)
      : null;
  const completionSummary =
    readTrimmedString(rawResult?.completionSummary) ??
    readTrimmedString(rawArgs?.completionSummary);
  return {
    id,
    content,
    ...(completionSummary ? { completionSummary } : {}),
    ...resolveProofFields(proof),
  };
};

export const resolveCompletedTodoProofItemFromTodo = (
  todo: SessionTodoItem
): CompletedTodoProofItem | null => {
  if (todo.type === 'message' || todo.status !== 'completed' || !todo.id || !todo.content.trim()) {
    return null;
  }
  return {
    id: todo.id,
    content: todo.content.trim(),
    kind: 'todo',
    ...(todo.completionSummary?.trim() ? { completionSummary: todo.completionSummary.trim() } : {}),
    ...resolveProofFields(asRecord(todo.proof)),
  };
};

const resolveProofRenderAs = (
  mimeType: string | undefined,
  assetUri: string | undefined
): NonNullable<SessionMessageAttachment['renderAs']> => {
  const mime = mimeType?.toLowerCase() ?? '';
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/')) return 'audio';
  if (mime.startsWith('image/') || isImageProofAsset(assetUri, mimeType)) return 'image';
  return 'file';
};

const isTodoOrSpeakMetadata = (metadata: Record<string, unknown> | undefined): boolean => {
  const source = readTrimmedString(metadata?.source)?.toLowerCase();
  return (
    source === 'todo_completed' ||
    source === 'speak' ||
    metadata?.fromTodoCompletedTool === true ||
    metadata?.fromSpeakTool === true
  );
};

const isAttachmentRecord = (value: unknown): value is SessionMessageAttachment => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    typeof record.name === 'string' ||
    typeof record.url === 'string' ||
    typeof record.sessionAssetUri === 'string' ||
    typeof record.relativePath === 'string'
  );
};

const attachmentIdentityKeys = (attachment: SessionMessageAttachment): string[] =>
  [attachment.sessionAssetUri, attachment.url, attachment.relativePath]
    .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
    .map(value => value.trim());

export const resolveRespondToUserProofAttachmentFromMetadata = (
  metadata: Record<string, unknown> | undefined
): SessionMessageAttachment | null => {
  if (isTodoOrSpeakMetadata(metadata)) {
    return null;
  }
  const proofFields = resolveProofFields(asRecord(metadata?.proof));
  if (!proofFields.proofAssetPath) {
    return null;
  }
  const assetUri = proofFields.proofAssetPath;
  const previewUri = proofFields.proofImagePath;
  const sessionScoped = assetUri.startsWith('/session-assets/');
  const previewSessionScoped = previewUri?.startsWith('/session-assets/') === true;
  return {
    name: proofFields.proofLabel ?? 'Proof',
    mimeType: proofFields.proofMimeType,
    renderAs: resolveProofRenderAs(proofFields.proofMimeType, assetUri),
    url: assetUri,
    ...(sessionScoped ? { sessionAssetUri: assetUri } : {}),
    ...(previewUri ? { previewUrl: previewUri } : {}),
    ...(previewSessionScoped ? { previewSessionAssetUri: previewUri } : {}),
  };
};

export const collectAssistantMessageAttachments = (
  messageAttachments: unknown,
  metadata: Record<string, unknown> | undefined
): SessionMessageAttachment[] => {
  const merged: SessionMessageAttachment[] = [];
  const seen = new Set<string>();
  const push = (candidate: SessionMessageAttachment | null | undefined) => {
    if (!candidate) {
      return;
    }
    const keys = attachmentIdentityKeys(candidate);
    if (keys.length > 0 && keys.some(key => seen.has(key))) {
      return;
    }
    keys.forEach(key => seen.add(key));
    merged.push(candidate);
  };
  const fromMessage = Array.isArray(messageAttachments) ? messageAttachments : [];
  fromMessage.forEach(item => {
    if (isAttachmentRecord(item)) {
      push(item);
    }
  });
  const fromMetadata = Array.isArray(metadata?.attachments) ? metadata.attachments : [];
  fromMetadata.forEach(item => {
    if (isAttachmentRecord(item)) {
      push(item);
    }
  });
  if (!isTodoOrSpeakMetadata(metadata)) {
    push(resolveRespondToUserProofAttachmentFromMetadata(metadata));
  }
  return merged;
};

export const collectCompletedTodoProofItems = (
  tools: ToolExecutionRecord[],
  resolveTimestamp: (tool: ToolExecutionRecord) => number,
  startMs: number,
  endMs: number
): CompletedTodoProofItem[] => {
  const seen = new Set<string>();
  return tools
    .filter(tool => {
      const timestamp = resolveTimestamp(tool);
      return timestamp >= startMs && timestamp <= endMs;
    })
    .map(resolveCompletedTodoProofItem)
    .filter((item): item is CompletedTodoProofItem => item !== null)
    .filter(item => {
      if (seen.has(item.id)) {
        return false;
      }
      seen.add(item.id);
      return true;
    });
};

export const resolveCompletedTodoProofItemsFromMetadata = (
  metadata: Record<string, unknown> | undefined
): CompletedTodoProofItem[] => {
  const rawItems = metadata?.completedTodoProofItems;
  if (!Array.isArray(rawItems)) {
    return [];
  }
  const seen = new Set<string>();
  return rawItems
    .map(item => {
      if (!item || typeof item !== 'object') {
        return null;
      }
      const record = item as Record<string, unknown>;
      const id = typeof record.id === 'string' ? record.id.trim() : '';
      const content = typeof record.content === 'string' ? record.content.trim() : '';
      const proofLabel =
        typeof record.proofLabel === 'string' && record.proofLabel.trim().length > 0
          ? record.proofLabel.trim()
          : undefined;
      if (record.kind === 'task' || id === 'task-complete') {
        return null;
      }
      const kind = record.kind === 'todo' ? 'todo' : undefined;
      const completionSummary = readTrimmedString(record.completionSummary);
      const proofExecutionId = readTrimmedString(record.proofExecutionId);
      const storedProofImagePath = readTrimmedString(record.proofImagePath);
      const storedProofAssetPath = readTrimmedString(record.proofAssetPath);
      const proofMimeType = readTrimmedString(record.proofMimeType);
      const proofImagePath =
        storedProofImagePath ??
        (isImageProofAsset(storedProofAssetPath, proofMimeType) ? storedProofAssetPath : undefined);
      const proofAssetPath = storedProofAssetPath ?? proofImagePath;
      if (!id || !content) {
        return null;
      }
      return {
        id,
        content,
        ...(kind ? { kind } : {}),
        ...(completionSummary ? { completionSummary } : {}),
        ...(proofExecutionId ? { proofExecutionId } : {}),
        ...(proofLabel ? { proofLabel } : {}),
        ...(proofAssetPath ? { proofAssetPath } : {}),
        ...(proofMimeType ? { proofMimeType } : {}),
        ...(proofImagePath ? { proofImagePath } : {}),
      };
    })
    .filter((item): item is CompletedTodoProofItem => item !== null)
    .filter(item => {
      if (seen.has(item.id)) {
        return false;
      }
      seen.add(item.id);
      return true;
    });
};
