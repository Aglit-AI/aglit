import { CallToolResult } from '@aglit-ai/types';
import * as fs from 'fs';
import * as path from 'path';
import { sanitizeToolResponseForStorage } from '../utils/sanitize-tool-response';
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
  'provider',
  'mode',
  'searchMode',
]);
const FULL_RESPONSE_RETENTION_MAX_FILES = 200;
const FULL_RESPONSE_RETENTION_MAX_BYTES = 50 * 1024 * 1024;
const FULL_RESPONSE_RETENTION_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const FULL_RESPONSE_RETENTION_SWEEP_INTERVAL_MS = 60 * 1000;

export type McpStdioResponseLimitContext = {
  agentId?: string;
  sessionId?: string;
  sessionPath?: string;
  toolId?: string;
  executionId?: string;
  maxToolResponseSize?: number | null;
};

export class McpStdioResponseSizeLimiter {
  private readonly fullResponseSweepByDirectory = new Map<string, number>();

  async apply(
    result: CallToolResult,
    context: McpStdioResponseLimitContext = {}
  ): Promise<CallToolResult> {
    const safeResult = sanitizeToolResponseForStorage(result);
    if (context.maxToolResponseSize === null) {
      return safeResult;
    }

    if (!safeResult.content || !Array.isArray(safeResult.content)) {
      return safeResult;
    }

    const maxSize = context.maxToolResponseSize ?? DEFAULT_MAX_TOOL_RESPONSE_SIZE;
    let totalSize = 0;
    for (const item of safeResult.content) {
      if (item.type === 'text' && typeof item.text === 'string') {
        totalSize += Buffer.byteLength(item.text, 'utf8');
      }
    }

    const serializedSize = this.getSerializedResultSize(safeResult);
    if (totalSize <= maxSize && serializedSize <= maxSize) {
      return safeResult;
    }

    let fullResponsePath: string | null = null;
    const executionId =
      context.executionId ||
      this.getExecutionIdFromMeta(safeResult._meta) ||
      `mcp-stdio-${Date.now()}`;

    if (context.sessionPath) {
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
              agentId: context.agentId,
              toolId: context.toolId,
              result: safeResult,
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
    }
    const hintSuffix =
      hintLines.length > 0
        ? `\n\nUse p1_file action="search_content" on the full response file for keywords, or action="view" with line ranges to inspect a specific section.\n${hintLines.join('\n')}`
        : '';

    const textContent = safeResult.content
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
    const nonTextContent = safeResult.content.filter(item => item.type !== 'text').slice(0, 2);
    const compactMeta = this.buildCompactTruncationMeta(safeResult._meta, {
      totalContentBytes: totalSize,
      totalSerializedBytes: serializedSize,
      maxSize,
      sessionPath: context.sessionPath ?? null,
      fullResponsePath,
    });
    const truncationNotice =
      `[Response truncated: ${serializedSize} bytes serialized (${totalSize} bytes of text content) exceeded ${maxSize} byte limit.]` +
      hintSuffix;

    let textBudget = Math.max(
      TRUNCATED_RESULT_MIN_TEXT_BYTES,
      Math.min(
        maxSize - TRUNCATED_RESULT_RESERVED_META_BYTES,
        TRUNCATED_RESULT_TARGET_BYTES - TRUNCATED_RESULT_RESERVED_META_BYTES
      )
    );
    let previewText = this.truncateToByteLength(textContent, textBudget);
    let compactResult: CallToolResult = {
      content: [
        {
          type: 'text',
          text: `${previewText}\n\n${truncationNotice}`.trim(),
        },
        ...nonTextContent,
      ],
      isError: safeResult.isError,
      _meta: compactMeta,
    };

    while (
      this.getSerializedResultSize(compactResult) > maxSize &&
      textBudget > TRUNCATED_RESULT_MIN_TEXT_BYTES
    ) {
      textBudget = Math.max(TRUNCATED_RESULT_MIN_TEXT_BYTES, Math.floor(textBudget * 0.75));
      previewText = this.truncateToByteLength(textContent, textBudget);
      compactResult = {
        ...compactResult,
        content: [{ type: 'text', text: `${previewText}\n\n${truncationNotice}`.trim() }],
      };
    }

    if (this.getSerializedResultSize(compactResult) > maxSize) {
      const minimalNotice = this.truncateToByteLength(
        truncationNotice,
        Math.max(TRUNCATED_RESULT_MIN_TEXT_BYTES, maxSize - 1024)
      );
      compactResult = {
        content: [{ type: 'text', text: minimalNotice }],
        isError: safeResult.isError,
        _meta: compactMeta,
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
