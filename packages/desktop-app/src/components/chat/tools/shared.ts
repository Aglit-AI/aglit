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
  agentId?: string | null;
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
  // Priority 1: Check execution._meta.result (first-party tools nest data here)
  if (executionMeta && typeof executionMeta === 'object') {
    if (executionMeta.result && typeof executionMeta.result === 'object') {
      return executionMeta.result as T;
    }
    // Maybe data is directly on _meta (not nested in result)
    if (Object.keys(executionMeta).length > 0) {
      // Skip if it only has windowId/toolName but no actual data
      const dataKeys = Object.keys(executionMeta).filter(
        k => !['windowId', 'toolName', 'streamId'].includes(k)
      );
      if (dataKeys.length > 0) {
        return executionMeta as T;
      }
    }
  }

  if (!result || typeof result !== 'object') {
    return null;
  }
  const r = result as Record<string, unknown>;

  // Priority 2: Check result._meta.result
  if (r._meta && typeof r._meta === 'object') {
    const meta = r._meta as Record<string, unknown>;
    if (meta.result && typeof meta.result === 'object') {
      return meta.result as T;
    }
    return meta as T;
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
