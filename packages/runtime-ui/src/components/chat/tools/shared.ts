/**
 * Shared utilities for tool preview components.
 */

/** Common props for tool request previews */
export interface ToolRequestProps {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  args: Record<string, any>;
  result?: unknown;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  _meta?: Record<string, any>;
  employeeId?: string | null;
  sessionId?: string | null;
}

/** Common props for tool response previews */
export interface ToolResponseProps {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  args: Record<string, any>;
  result?: unknown;
  isError?: boolean;
  preferImageOnly?: boolean;
  /** Typed metadata from execution._meta - contains structured output from tool execution */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  _meta?: Record<string, any>;
  sessionId?: string | null;
}

const FRAME_RECORD_KEYS = ['afterFrame', 'latestFrame', 'frame', 'visualFrame'] as const;
const FRAME_PATH_KEYS = [
  'latestFramePath',
  'framePath',
  'previewImageUrl',
  'screenshotPath',
  'sessionAssetUri',
  'latestFrameSessionAssetUri',
  'imageAssetUri',
  'screenshotUri',
] as const;

/** Resolve the authoritative frame path emitted by first-party tool metadata. */
export function extractToolFramePath(metadata?: Record<string, unknown>): string | undefined {
  if (!metadata) return undefined;

  for (const key of FRAME_RECORD_KEYS) {
    const frame = metadata[key];
    if (!frame || typeof frame !== 'object' || Array.isArray(frame)) continue;
    const path = (frame as Record<string, unknown>).path;
    if (typeof path === 'string' && path.trim()) return path.trim();
  }

  for (const key of FRAME_PATH_KEYS) {
    const path = metadata[key];
    if (typeof path === 'string' && path.trim()) return path.trim();
  }

  const nestedResult =
    metadata.result && typeof metadata.result === 'object' && !Array.isArray(metadata.result)
      ? (metadata.result as Record<string, unknown>)
      : null;
  if (nestedResult) {
    for (const key of FRAME_RECORD_KEYS) {
      const frame = nestedResult[key];
      if (!frame || typeof frame !== 'object' || Array.isArray(frame)) continue;
      const path = (frame as Record<string, unknown>).path;
      if (typeof path === 'string' && path.trim()) return path.trim();
    }
    for (const key of FRAME_PATH_KEYS) {
      const path = nestedResult[key];
      if (typeof path === 'string' && path.trim()) return path.trim();
    }
  }

  return undefined;
}

/**
 * Extract typed output from execution metadata or MCP result format.
 * The tool data can be in several places depending on how it was captured:
 * 1. execution._meta.result (first-party tools use createSuccessResult)
 * 2. execution._meta directly (if result was spread)
 * 3. result._meta.result
 * 4. result._meta
 * 5. result itself
 */
export function extractTypedOutput<T>(
  result: unknown,
  executionMeta?: Record<string, unknown>
): T | null {
  // Persisted tool timelines may store the canonical structured result as JSON
  // text. Decode it before considering presentation metadata as business output.
  let parsedStructuredResult = false;
  if (typeof result === 'string') {
    try {
      const parsed = JSON.parse(result);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        result = parsed;
        parsedStructuredResult = true;
      }
    } catch {
      /* Plain tool text is not typed output. */
    }
  }
  let metadataOutput: Record<string, unknown> | null = null;
  const unwrapRecord = (value: unknown): Record<string, unknown> | null =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;

  // MCP's structuredContent is the canonical business result. Transport or
  // presentation metadata must not hide it in completed tool previews.
  const envelope = unwrapRecord(result);
  const structuredContent = unwrapRecord(envelope?.structuredContent);
  const structuredDataKeys = structuredContent
    ? Object.keys(structuredContent).filter(
        key => !['target', 'sessionResourceUri', 'sessionResourceMarkdown'].includes(key)
      )
    : [];
  if (structuredContent && structuredDataKeys.length > 0) {
    return structuredContent as T;
  }

  // A native first-party envelope owns its business output. Invocation and
  // presentation metadata may contain unrelated keys such as mode or file paths.
  const nativeMeta = unwrapRecord(envelope?._meta);
  const nativeOutput = unwrapRecord(nativeMeta?.result) ?? unwrapRecord(nativeMeta?.data);
  if (nativeOutput) return nativeOutput as T;

  // Native and MCP transports can persist structured business output as text.
  const textCandidates = [envelope?.text, ...(Array.isArray(envelope?.content)
    ? envelope.content.map((item: unknown) => unwrapRecord(item)?.text) : [])];
  for (const text of textCandidates) {
    if (typeof text !== 'string') continue;
    try {
      const decoded = unwrapRecord(JSON.parse(text));
      if (decoded) return decoded as T;
    } catch { /* Human-readable tool text is handled by its specialized preview. */ }
  }

  // Direct business results are as authoritative as their persisted JSON form.
  // Presentation metadata (previewKind, reason, status) must not hide file text
  // or other structured output that is already present in the response.
  if (envelope && !nativeMeta && Object.keys(envelope).some(key =>
    !['content', 'isError', 'metadata', 'structuredContent'].includes(key)
  )) {
    return envelope as T;
  }

  // Priority 1: Check execution metadata. First-party, MCP, and persisted
  // executions respectively store business output under `result`, `data`, or
  // directly on `_meta`.
  if (executionMeta && typeof executionMeta === 'object') {
    const nestedResult = unwrapRecord(executionMeta.result);
    if (nestedResult) {
      return nestedResult as T;
    }
    const nestedData = unwrapRecord(executionMeta.data);
    if (nestedData) {
      return nestedData as T;
    }
    if (Object.keys(executionMeta).length > 0) {
      // Do not mistake transport/presentation metadata for business output.
      const dataKeys = Object.keys(executionMeta).filter(
        key =>
          ![
            'windowId',
            'toolName',
            'streamId',
            'executionId',
            'displayName',
            'resolvedToolId',
            'actionLabel',
            'appIcon',
            'appId',
            'toolReason',
            'provider',
            'riskScore',
            'employeeId',
            'sessionId',
            'x_aglit_ai_hint',
            'x_aglit_ai_warning',
            'x_aglit_ai_warnings',
          ].includes(key)
      );
      if (dataKeys.length > 0) {
        if (!parsedStructuredResult) return executionMeta as T;
        metadataOutput = executionMeta;
      }
    }
  }

  if (!result || typeof result !== 'object') {
    return metadataOutput as T | null;
  }
  const r = result as Record<string, unknown>;

  // Older native results place business fields directly on _meta.
  if (nativeMeta) return nativeMeta as T;

  const nestedData = unwrapRecord(r.data);
  if (nestedData) {
    return nestedData as T;
  }

  const nestedResult = unwrapRecord(r.result);
  if (nestedResult) {
    return nestedResult as T;
  }

  // Priority 3: Fallback to result itself
  return result as T;
}

/**
 * Normalize terminal output by converting carriage returns to newlines.
 */
export function normalizeTerminalOutput(output: string): string {
  let normalized = output;

  // First handle escaped sequences (literal strings like "\r" and "\n")
  normalized = normalized.replace(/\\r\\n/g, '\n');
  normalized = normalized.replace(/\\n/g, '\n');
  normalized = normalized.replace(/\\r/g, '\n');
  normalized = normalized.replace(/\\t/g, '\t');

  // Then handle actual control characters
  normalized = normalized.replace(/\r\n/g, '\n');
  normalized = normalized.replace(/\r/g, '\n');

  // Terminal tool responses append history/debug helper text for auditability.
  // Keep that out of the compact chat preview so users see the actual command output.
  normalized = normalized.replace(/\n?\*\*Explore Terminal History\*\*[\s\S]*$/iu, '');

  return normalized.trimEnd();
}
