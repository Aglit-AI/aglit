import { appendMcpControlMessages } from './mcp-tool-business-output';
import { CallToolResult } from '@aglit-ai/types';
import * as fs from 'fs';
import * as path from 'path';
import sharp from 'sharp';
import { sanitizeToolResponseForStorage } from '@aglit-ai/runtime-api/node/conversations/sanitize-tool-response';
import { DEFAULT_MAX_TOOL_RESPONSE_SIZE } from '../services/tool/tool-response-size';

const TRUNCATED_RESULT_TARGET_BYTES = 20480;
const TRUNCATED_RESULT_MIN_TEXT_BYTES = 1024;
const TRUNCATED_RESULT_RESERVED_META_BYTES = 2048;
const TRUNCATED_META_ALLOWLIST = new Set([
  'executionId',
  'displayName',
  'windowId',
  'sessionId',
  'filePath',
  'action',
  'toolName',
  'toolExecutionId',
  'tabId',
  'targetTabId',
  'streamId',
  'appId',
  'provider',
  'mode',
  'searchMode',
]);
const ROUTING_ID_KEYS = [
  'tabId',
  'targetTabId',
  'windowId',
  'streamId',
  'sessionId',
  'appId',
] as const;
const FULL_RESPONSE_RETENTION_MAX_FILES = 200;
const FULL_RESPONSE_RETENTION_MAX_BYTES = 50 * 1024 * 1024;
// Never duplicate an arbitrarily large tool payload into the session. Large browser DOM and
// terminal captures already have primary artifacts; serializing them again here can briefly double
// heap use and turn one accidental broad query into a multi-hundred-megabyte session/OOM.
const FULL_RESPONSE_SINGLE_FILE_MAX_BYTES = 8 * 1024 * 1024;
const FULL_RESPONSE_RETENTION_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const FULL_RESPONSE_RETENTION_SWEEP_INTERVAL_MS = 60 * 1000;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const jsonEqual = (left: unknown, right: unknown): boolean => {
  try {
    return JSON.stringify(left) === JSON.stringify(right);
  } catch {
    return false;
  }
};

const collectContentText = (result: CallToolResult): string =>
  Array.isArray(result.content)
    ? result.content
        .map(item =>
          item && item.type === 'text' && typeof item.text === 'string' ? item.text : ''
        )
        .join('\n')
    : '';

const asRoutingId = (value: unknown): string | undefined => {
  if (typeof value === 'string' && value.trim()) {
    return value.trim();
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  return undefined;
};

const NESTED_ROUTING_SOURCE_KEYS = ['target', 'result'] as const;

const collectRoutingIdsFromRecord = (
  target: Record<string, string>,
  source: unknown,
  depth = 0
): void => {
  if (!isRecord(source) || depth > 4) {
    return;
  }
  for (const key of ROUTING_ID_KEYS) {
    if (target[key] !== undefined) {
      continue;
    }
    const value = asRoutingId(source[key]);
    if (value) {
      target[key] = value;
    }
  }
  for (const nestedKey of NESTED_ROUTING_SOURCE_KEYS) {
    collectRoutingIdsFromRecord(target, source[nestedKey], depth + 1);
  }
};

const parseJsonRecord = (text: string): Record<string, unknown> | undefined => {
  const trimmed = text.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) {
    return undefined;
  }
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
};

const extractRoutingTarget = (result: CallToolResult): Record<string, string> => {
  const target: Record<string, string> = {};
  const structured = isRecord(result.structuredContent) ? result.structuredContent : {};
  const meta = isRecord(result._meta) ? result._meta : {};
  collectRoutingIdsFromRecord(target, structured);
  collectRoutingIdsFromRecord(target, meta);
  if (Array.isArray(result.content)) {
    for (const item of result.content) {
      if (!item || item.type !== 'text' || typeof item.text !== 'string') {
        continue;
      }
      const parsed = parseJsonRecord(item.text);
      if (parsed) {
        collectRoutingIdsFromRecord(target, parsed);
      }
    }
  }
  return target;
};

const formatRoutingPrefix = (target: Record<string, string>): string => {
  const parts = ROUTING_ID_KEYS.filter(key => target[key]).map(key => `${key}=${target[key]}`);
  return parts.length > 0 ? `${parts.join(' ')}\n` : '';
};

const RESULT_KEYS_ALREADY_ON_META = new Set([
  'windowId',
  'sessionId',
  'processStatus',
  'isProcessRunning',
  'outputTruncatedForChat',
  'originalOutputLength',
  'success',
  'operation',
  'count',
]);

// Presentation, audit, and card payloads stay on the persisted executeTool record.
// The MCP return is model-facing and should not replay those blobs into Codex context.
const UI_ONLY_META_KEYS = [
  'assetEvent',
  'assetEvents',
  'displayName',
  'actionLabel',
  'toolReason',
  'reason',
  'terminal',
  'terminalSessionId',
  'terminalEmployeeId',
  'data',
  'commandForExecution',
  'rawWorkingDirectory',
  'appIcon',
  'proof',
  'finalMessage',
  'followUpSuggestions',
  'x_aglit_ai_autopilot',
  'thumbnailPath',
  'sessionRelativeScreenshotPath',
  'latestFrameHostPath',
  'sessionAssetUri',
  'imageAssetUri',
  'capture',
] as const;

export const compactToolResultForModel = (
  result: CallToolResult,
  _context: McpStdioResponseLimitContext = {}
): CallToolResult => {
  // BrowserProvider shapes completed actions. This boundary also receives pending
  // transport envelopes: reshaping them would erase the execution/poll handle and
  // invent a successful browser action before it has actually finished.
  const contentText = collectContentText(result);
  const meta = isRecord(result._meta) ? { ...result._meta } : undefined;
  const next: CallToolResult & { metadata?: unknown } = { ...result };
  delete next.metadata;
  // The execution layer may annotate a handled tool failure instead of retaining
  // its MCP error bit. Preserve that explicit outcome without interpreting prose.
  if (meta?.agentToolError === true) {
    next.isError = true;
  }
  if (!meta) {
    return next;
  }

  for (const key of UI_ONLY_META_KEYS) {
    delete meta[key];
  }

  // The assignment card keeps its full audit receipt in persisted/UI metadata.
  // The model already has the employee identity, run, and outcome in structured content.
  if (isRecord(next.structuredContent) && isRecord(next.structuredContent.employeeTask)) {
    delete meta.employeeTask;
    if (jsonEqual(meta.task, next.structuredContent.managerTask)) delete meta.task;
  }

  if (isRecord(meta.result)) {
    // Keep the business payload readable by both text-only and structured MCP clients,
    // but do not send a third identical copy in hidden metadata.
    const business = meta.result;
    const prettyText = `Tool execution successful:\n\n${JSON.stringify(business, null, 2)}`;
    if (Array.isArray(result.content)) {
      next.content = result.content.map(item =>
        item?.type === 'text' && typeof item.text === 'string' && item.text.startsWith(prettyText)
          ? { ...item, text: JSON.stringify(business) + item.text.slice(prettyText.length) }
          : item
      );
    }
    if (jsonEqual(next.structuredContent, business)) delete meta.result;
  }

  if (isRecord(meta.result)) {
    const typedResult = { ...meta.result };
    if (
      typeof typedResult.output === 'string' &&
      typedResult.output.length > 0 &&
      contentText.includes(typedResult.output.slice(0, Math.min(80, typedResult.output.length)))
    ) {
      delete typedResult.output;
    }
    if (meta.apps != null && jsonEqual(typedResult.apps, meta.apps)) {
      delete typedResult.apps;
    }
    const leftoverKeys = Object.keys(typedResult).filter(
      key => !RESULT_KEYS_ALREADY_ON_META.has(key)
    );
    if (leftoverKeys.length === 0) {
      delete meta.result;
    } else {
      meta.result = typedResult;
    }
  }

  if (
    meta.afterFrame != null &&
    meta.latestFrame != null &&
    jsonEqual(meta.afterFrame, meta.latestFrame)
  ) {
    delete meta.afterFrame;
  }

  next._meta = meta;
  return next;
};

export type McpStdioResponseLimitContext = {
  employeeId?: string;
  sessionId?: string;
  sessionPath?: string;
  toolId?: string;
  action?: string;
  executionId?: string;
  maxToolResponseSize?: number | null;
};

const MAX_MCP_INLINE_IMAGE_BYTES = 256 * 1024;
const MAX_MCP_INLINE_IMAGE_DIMENSION = 1280;
const MCP_INLINE_IMAGE_QUALITY_STEPS = [76, 64, 52, 40] as const;

const imageMimeTypeFromPath = (filePath: string): string => {
  switch (path.extname(filePath).toLowerCase()) {
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.webp':
      return 'image/webp';
    case '.gif':
      return 'image/gif';
    default:
      return 'image/png';
  }
};

const isRemoteResourceUri = (value: string): boolean => /^https?:\/\//i.test(value.trim());

type ModelVisibleImage = {
  data: string;
  mimeType: string;
  byteLength: number;
  sourceByteLength: number;
  width?: number;
  height?: number;
};

const fitImageForModelContext = async (
  filePath: string,
  liveSource?: Buffer
): Promise<ModelVisibleImage | null> => {
  const source = liveSource ?? (await fs.promises.readFile(filePath));
  const sourceByteLength = source.byteLength;

  try {
    const metadata = await sharp(source, { failOn: 'none' }).metadata();
    const sourceWidth = metadata.width;
    const sourceHeight = metadata.height;
    const exceedsDimensions =
      (sourceWidth ?? 0) > MAX_MCP_INLINE_IMAGE_DIMENSION ||
      (sourceHeight ?? 0) > MAX_MCP_INLINE_IMAGE_DIMENSION;

    if (sourceByteLength <= MAX_MCP_INLINE_IMAGE_BYTES && !exceedsDimensions) {
      return {
        data: source.toString('base64'),
        mimeType: imageMimeTypeFromPath(filePath),
        byteLength: sourceByteLength,
        sourceByteLength,
        width: sourceWidth,
        height: sourceHeight,
      };
    }

    const dimensions = [MAX_MCP_INLINE_IMAGE_DIMENSION, 1024, 896, 768, 640] as const;
    for (const dimension of dimensions) {
      for (const quality of MCP_INLINE_IMAGE_QUALITY_STEPS) {
        const candidate = await sharp(source, { failOn: 'none' })
          .rotate()
          .resize({
            width: dimension,
            height: dimension,
            fit: 'inside',
            withoutEnlargement: true,
          })
          .webp({ quality, effort: 4 })
          .toBuffer({ resolveWithObject: true });
        if (candidate.data.byteLength <= MAX_MCP_INLINE_IMAGE_BYTES) {
          return {
            data: candidate.data.toString('base64'),
            mimeType: 'image/webp',
            byteLength: candidate.data.byteLength,
            sourceByteLength,
            width: candidate.info.width,
            height: candidate.info.height,
          };
        }
      }
    }
  } catch {
    // Some tool tests and third-party integrations provide opaque image bytes.
    // Preserve only already-small payloads; never allow an unparseable large
    // blob to bypass the model-context image limit.
  }

  if (sourceByteLength <= MAX_MCP_INLINE_IMAGE_BYTES) {
    return {
      data: source.toString('base64'),
      mimeType: imageMimeTypeFromPath(filePath),
      byteLength: sourceByteLength,
      sourceByteLength,
    };
  }
  return null;
};

/**
 * Codex converts image-flavoured MCP resource links into Responses API
 * `input_image.image_url` items. A local filesystem path or a relative
 * `/session-assets/...` URI is not a valid model-facing URL and poisons every
 * later resume of the transcript. Materialize at most the newest locally
 * available proof image as bounded MCP image content after textual response
 * sanitization. The original artifact remains at its durable path for UI and
 * audit use, while older images do not accumulate in model context.
 */
export const materializeLocalImageResourceLinks = async (
  result: CallToolResult
): Promise<CallToolResult> => {
  if (!Array.isArray(result.content)) return result;

  const topLevelLocalPath =
    typeof result._meta?.localScreenshotPath === 'string'
      ? result._meta.localScreenshotPath
      : undefined;
  const nextContent: any[] = [];
  const hasLiveImage = result.content.some(item => item.type === 'image' && typeof item.data === 'string');
  const newestLocalImageIndex = result.content.reduce<number>((latest, item, index) => {
    if (item.type !== 'resource_link') return latest;
    const meta = (item as { _meta?: Record<string, unknown> })._meta;
    const uri = typeof item.uri === 'string' ? item.uri.trim() : '';
    return meta?.['x-type-subtype'] === 'image' && !isRemoteResourceUri(uri) ? index : latest;
  }, -1);

  for (const [index, item] of result.content.entries()) {
    if (item.type !== 'resource_link') {
      nextContent.push(item);
      continue;
    }

    const meta = (item as { _meta?: Record<string, unknown> })._meta;
    const isImage = meta?.['x-type-subtype'] === 'image';
    const uri = typeof item.uri === 'string' ? item.uri.trim() : '';
    if (!isImage || isRemoteResourceUri(uri)) {
      nextContent.push(item);
      continue;
    }

    if (hasLiveImage || index !== newestLocalImageIndex) continue;

    const metaPath = typeof meta?.screenshotPath === 'string' ? meta.screenshotPath : undefined;
    const uriPath = path.isAbsolute(uri) ? uri : undefined;
    const localPath = [metaPath, topLevelLocalPath, uriPath].find(
      candidate => typeof candidate === 'string' && path.isAbsolute(candidate)
    );

    if (!localPath) continue;

    try {
      const stat = await fs.promises.stat(localPath);
      if (!stat.isFile()) continue;
      const image = await fitImageForModelContext(localPath);
      if (!image) continue;
      nextContent.push({
        type: 'image',
        data: image.data,
        mimeType: image.mimeType,
        _meta: {
          ...meta,
          sourceResourceUri: uri,
          localPath,
          sourceByteLength: image.sourceByteLength,
          inlineByteLength: image.byteLength,
          ...(image.width ? { width: image.width } : {}),
          ...(image.height ? { height: image.height } : {}),
        },
      });
    } catch {
      // The text result already includes the proof path. Do not forward an
      // invalid image URL merely because the local asset is unavailable.
    }
  }

  return { ...result, content: nextContent };
};

// Storage redaction deliberately removes image.data. Live MCP image blocks must
// be rebuilt from the actual response, never from that redacted storage shape.
const restoreLiveImages = async (
  stored: CallToolResult,
  live: CallToolResult
): Promise<CallToolResult> => {
  const content: CallToolResult['content'] = (stored.content ?? []).filter(item => item.type !== 'image');
  const images = (live.content ?? []).filter(item => item.type === 'image');
  const item = images.at(-1);
  if (!item) return { ...stored, content };
  const mimeExtensions: Record<string, string> = {
    'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif',
  };
  try {
    const extension = mimeExtensions[item.mimeType];
    if (!extension || typeof item.data !== 'string' || !item.data.length ||
        item.data.length > Math.ceil(10 * 1024 * 1024 / 3) * 4 ||
        item.data.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(item.data)) {
      throw new Error('Invalid native image payload');
    }
    const bytes = Buffer.from(item.data, 'base64');
    if (bytes.toString('base64') !== item.data) throw new Error('Noncanonical image encoding');
    const metadata = await sharp(bytes, { failOn: 'error' }).metadata();
    if (metadata.format !== extension.replace('jpg', 'jpeg') || !metadata.width || !metadata.height) {
      throw new Error('Image MIME or dimensions mismatch');
    }
    const fitted = await fitImageForModelContext(`native.${extension}`, bytes);
    if (!fitted) throw new Error('Image exceeds bounded model payload');
    content.push({ type: 'image', data: fitted.data, mimeType: fitted.mimeType });
  } catch {
    content.push({ type: 'text', text: 'Native image could not be delivered as valid bounded MCP image content. Inspect the original execution proof asset; this response does not establish visual verification.' });
  }
  return { ...stored, content };
};

export class McpStdioResponseSizeLimiter {
  private readonly fullResponseSweepByDirectory = new Map<string, number>();

  async apply(
    result: CallToolResult,
    context: McpStdioResponseLimitContext = {}
  ): Promise<CallToolResult> {
    // Image bytes have their own validated 256KiB/1280px bound. Applying the
    // text/metadata serialized limit to them would silently discard usable proof.
    const images = await restoreLiveImages({ content: [] }, result);
    const textResult = { ...result, content: result.content?.filter(item => item.type !== 'image') };
    const limited = await this.applyBusinessResult(textResult, context);
    // Business previews may be truncated; queued user messages and runtime guidance
    // must reach the model intact even when the preview consumes the byte budget.
    const sanitized = sanitizeToolResponseForStorage(result);
    const withMessages = appendMcpControlMessages(limited, sanitized._meta);
    return { ...withMessages, content: [...(withMessages.content ?? []), ...(images.content ?? [])] };
  }

  private async applyBusinessResult(
    result: CallToolResult,
    context: McpStdioResponseLimitContext
  ): Promise<CallToolResult> {
    const storedResult = sanitizeToolResponseForStorage(result);
    const liveCredentialResult =
      context.toolId === 'p1_passwords' &&
      result.isError !== true &&
      result._meta?.agentToolError !== true &&
      result._meta?.sensitive === true &&
      isRecord(result._meta?.result) &&
      result._meta.result.success === true;
    // Storage and UI keep redacted credential fields. For the authorized live
    // model return, expose the usable value only in text; a redacted structured
    // copy would contradict it and cause the agent to abandon the login.
    const modelInput = liveCredentialResult
      ? { ...storedResult, content: result.content, structuredContent: undefined }
      : storedResult;
    const modelResult = compactToolResultForModel(modelInput, context);
    if (context.maxToolResponseSize === null) {
      return modelResult;
    }

    if (!modelResult.content || !Array.isArray(modelResult.content)) {
      return modelResult;
    }

    const maxSize = context.maxToolResponseSize ?? DEFAULT_MAX_TOOL_RESPONSE_SIZE;
    let totalSize = 0;
    for (const item of modelResult.content) {
      if (item.type === 'text' && typeof item.text === 'string') {
        totalSize += Buffer.byteLength(item.text, 'utf8');
      }
    }

    const serializedSize = this.getSerializedResultSize(modelResult);
    if (totalSize <= maxSize && serializedSize <= maxSize) {
      return modelResult;
    }

    let fullResponsePath: string | null = null;
    const sourceExecutionId =
      context.executionId ||
      this.getExecutionIdFromMeta(storedResult._meta) ||
      this.getExecutionIdFromMeta(modelResult._meta);
    const executionId = sourceExecutionId || `mcp-stdio-${Date.now()}`;

    const storedSerializedSize = this.getSerializedResultSize(storedResult);
    if (context.sessionPath && storedSerializedSize <= FULL_RESPONSE_SINGLE_FILE_MAX_BYTES) {
      try {
        const fullResponseDir = path.join(context.sessionPath, 'tool-use', 'full-response');
        const fileName = `${this.sanitizeFileToken(executionId)}.full-response.json`;
        fullResponsePath = path.join(fullResponseDir, fileName);
        await fs.promises.mkdir(path.dirname(fullResponsePath), { recursive: true });
        await fs.promises.writeFile(
          fullResponsePath,
          JSON.stringify(
            {
              storedAt: new Date().toISOString(),
              executionId,
              sessionId: context.sessionId,
              employeeId: context.employeeId,
              toolId: context.toolId,
              result: storedResult,
            },
            null,
            2
          ),
          'utf-8'
        );
        this.maybePruneFullResponseArtifacts(fullResponseDir);
      } catch (error) {
        console.warn('[McpStdioResponseSizeLimiter] Failed to persist full tool response:', error);
        fullResponsePath = null;
      }
    }

    const hintLines: string[] = [];
    if (context.sessionPath) {
      hintLines.push(
        `Full tool response available under: ${path.join(context.sessionPath, 'tool-use')}`
      );
    }
    if (fullResponsePath) {
      hintLines.push(`Full response file: ${fullResponsePath}`);
    } else if (storedSerializedSize > FULL_RESPONSE_SINGLE_FILE_MAX_BYTES) {
      hintLines.push(
        `Full response copy omitted because it exceeded the ${FULL_RESPONSE_SINGLE_FILE_MAX_BYTES} byte per-file retention limit; inspect the primary artifact paths in the preview instead.`
      );
    }
    const hintSuffix =
      hintLines.length > 0
        ? `\n\nUse p1_file action="search_content" on the full response file for keywords, or action="view" with line ranges to inspect a specific section.\n${hintLines.join('\n')}`
        : '';

    const textContent = modelResult.content
      .filter(
        (
          item
        ): item is {
          type: 'text';
          text: string;
        } => item.type === 'text' && typeof (item as { text?: unknown }).text === 'string'
      )
      .map(item => item.text)
      .join('\n\n');
    const nonTextContent = modelResult.content.filter(item => item.type !== 'text').slice(0, 2);
    const compactMeta = this.buildCompactTruncationMeta(modelResult._meta, {
      totalContentBytes: totalSize,
      totalSerializedBytes: serializedSize,
      maxSize,
      sessionPath: context.sessionPath ?? null,
      fullResponsePath,
    });
    const truncationNotice =
      (sourceExecutionId ? `[Tool Execution ID: ${sourceExecutionId}]\n\n` : '') +
      `[Response truncated: ${serializedSize} bytes serialized (${totalSize} bytes of text content) exceeded ${maxSize} byte limit.]` +
      hintSuffix;

    let textBudget = Math.max(
      TRUNCATED_RESULT_MIN_TEXT_BYTES,
      Math.min(
        maxSize - TRUNCATED_RESULT_RESERVED_META_BYTES,
        TRUNCATED_RESULT_TARGET_BYTES - TRUNCATED_RESULT_RESERVED_META_BYTES
      )
    );
    const routingTarget = extractRoutingTarget(modelResult);
    const routingPrefix = formatRoutingPrefix(routingTarget);
    const compactStructuredContent =
      Object.keys(routingTarget).length > 0 ? { target: routingTarget } : undefined;
    for (const [key, value] of Object.entries(routingTarget)) {
      if (compactMeta[key] === undefined) {
        compactMeta[key] = value;
      }
    }
    const withRoutingPrefix = (body: string): string => {
      if (!routingPrefix) {
        return body;
      }
      const missing = ROUTING_ID_KEYS.filter(
        key => routingTarget[key] && !body.includes(routingTarget[key])
      );
      if (missing.length === 0) {
        return body;
      }
      return `${routingPrefix}${body}`;
    };
    let previewText = this.truncateToByteLength(textContent, textBudget);
    let compactResult: CallToolResult = {
      content: [
        {
          type: 'text',
          text: withRoutingPrefix(`${previewText}\n\n${truncationNotice}`.trim()),
        },
        ...nonTextContent,
      ],
      isError: modelResult.isError,
      _meta: compactMeta,
      ...(compactStructuredContent ? { structuredContent: compactStructuredContent } : {}),
    };

    while (
      this.getSerializedResultSize(compactResult) > maxSize &&
      textBudget > TRUNCATED_RESULT_MIN_TEXT_BYTES
    ) {
      textBudget = Math.max(TRUNCATED_RESULT_MIN_TEXT_BYTES, Math.floor(textBudget * 0.75));
      previewText = this.truncateToByteLength(textContent, textBudget);
      compactResult = {
        ...compactResult,
        content: [
          {
            type: 'text',
            text: withRoutingPrefix(`${previewText}\n\n${truncationNotice}`.trim()),
          },
        ],
      };
    }

    if (this.getSerializedResultSize(compactResult) > maxSize) {
      const minimalNotice = this.truncateToByteLength(
        truncationNotice,
        Math.max(TRUNCATED_RESULT_MIN_TEXT_BYTES, maxSize - 1024)
      );
      compactResult = {
        content: [{ type: 'text', text: withRoutingPrefix(minimalNotice).trim() }],
        isError: modelResult.isError,
        _meta: compactMeta,
        ...(compactStructuredContent ? { structuredContent: compactStructuredContent } : {}),
      };
    }

    return compactResult;
  }

  private getExecutionIdFromMeta(meta: unknown): string | undefined {
    if (!meta || typeof meta !== 'object') {
      return undefined;
    }
    const executionId = (meta as Record<string, unknown>).executionId;
    return typeof executionId === 'string' && executionId.trim().length > 0
      ? executionId.trim()
      : undefined;
  }

  private sanitizeFileToken(value: string): string {
    return value.replace(/[^a-zA-Z0-9._-]+/g, '_');
  }

  private maybePruneFullResponseArtifacts(fullResponseDir: string): void {
    const now = Date.now();
    const lastSweep = this.fullResponseSweepByDirectory.get(fullResponseDir) ?? 0;
    if (now - lastSweep < FULL_RESPONSE_RETENTION_SWEEP_INTERVAL_MS) {
      return;
    }
    this.fullResponseSweepByDirectory.set(fullResponseDir, now);
    void this.pruneFullResponseArtifacts(fullResponseDir);
  }

  private async pruneFullResponseArtifacts(fullResponseDir: string): Promise<void> {
    try {
      const entries = await fs.promises.readdir(fullResponseDir, { withFileTypes: true });
      const now = Date.now();
      const candidates: Array<{ filePath: string; mtimeMs: number; size: number }> = [];

      for (const entry of entries) {
        if (!entry.isFile()) {
          continue;
        }
        const filePath = path.join(fullResponseDir, entry.name);
        try {
          const stats = await fs.promises.stat(filePath);
          if (now - stats.mtimeMs > FULL_RESPONSE_RETENTION_MAX_AGE_MS) {
            await fs.promises.unlink(filePath);
            continue;
          }
          candidates.push({ filePath, mtimeMs: stats.mtimeMs, size: stats.size });
        } catch {
          // Ignore races with concurrent writers/cleanup.
        }
      }

      let totalBytes = candidates.reduce((sum, item) => sum + item.size, 0);
      candidates.sort((a, b) => a.mtimeMs - b.mtimeMs);

      while (
        candidates.length > FULL_RESPONSE_RETENTION_MAX_FILES ||
        totalBytes > FULL_RESPONSE_RETENTION_MAX_BYTES
      ) {
        const oldest = candidates.shift();
        if (!oldest) {
          break;
        }
        try {
          await fs.promises.unlink(oldest.filePath);
          totalBytes -= oldest.size;
        } catch {
          // Ignore races with concurrent writers/cleanup.
        }
      }
    } catch (error: any) {
      if (error?.code !== 'ENOENT') {
        console.warn(
          `[McpStdioResponseSizeLimiter] Failed to prune full response artifacts in ${fullResponseDir}:`,
          error
        );
      }
    }
  }

  private buildCompactTruncationMeta(
    originalMeta: unknown,
    params: {
      totalContentBytes: number;
      totalSerializedBytes: number;
      maxSize: number;
      sessionPath: string | null;
      fullResponsePath: string | null;
    }
  ): Record<string, unknown> {
    const compactMeta: Record<string, unknown> = {};
    if (originalMeta && typeof originalMeta === 'object') {
      for (const [key, value] of Object.entries(originalMeta as Record<string, unknown>)) {
        if (!TRUNCATED_META_ALLOWLIST.has(key)) {
          continue;
        }
        if (
          typeof value === 'string' ||
          typeof value === 'number' ||
          typeof value === 'boolean' ||
          value === null
        ) {
          compactMeta[key] = value;
        }
      }
    }

    compactMeta.x_aglit_ai_tool_response_truncated = true;
    compactMeta.x_aglit_ai_original_size = params.totalContentBytes;
    compactMeta.x_aglit_ai_original_serialized_size = params.totalSerializedBytes;
    compactMeta.x_aglit_ai_truncated_to = params.maxSize;
    if (params.sessionPath) {
      compactMeta.x_aglit_ai_tool_response_session_path = params.sessionPath;
    }
    if (params.fullResponsePath) {
      compactMeta.x_aglit_ai_tool_response_full_path = params.fullResponsePath;
    }
    return compactMeta;
  }

  private getSerializedResultSize(result: CallToolResult): number {
    try {
      return Buffer.byteLength(JSON.stringify(result), 'utf8');
    } catch {
      return Number.POSITIVE_INFINITY;
    }
  }

  private truncateToByteLength(str: string, maxBytes: number): string {
    const buf = Buffer.from(str, 'utf8');
    if (buf.length <= maxBytes) {
      return str;
    }

    let low = 0;
    let high = str.length;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (Buffer.byteLength(str.slice(0, mid), 'utf8') <= maxBytes) {
        low = mid;
      } else {
        high = mid - 1;
      }
    }

    return str.slice(0, low);
  }
}
