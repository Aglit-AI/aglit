const parseJson = (value: string): unknown => {
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
};

const parseValue = (value: string): unknown => {
  const trimmed = value.trim();
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  if (trimmed === 'null') return null;
  if (trimmed === 'undefined') return undefined;

  // Don't parse hex strings (like Ethereum addresses) as numbers
  // They start with 0x and would be interpreted as hex by Number()
  if (!trimmed.startsWith('0x') && !trimmed.startsWith('0X')) {
    const numeric = Number(trimmed);
    if (!Number.isNaN(numeric) && trimmed !== '') {
      return numeric;
    }
  }

  if (
    (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
    (trimmed.startsWith('[') && trimmed.endsWith(']'))
  ) {
    return parseJson(trimmed);
  }

  return value;
};

export const parseCliArgs = (argv: string[] = process.argv.slice(2)): Record<string, unknown> => {
  const args: Record<string, unknown> = {};

  // Check for positional JSON argument first (first non-flag argument)
  for (const arg of argv) {
    if (arg.startsWith('--')) continue;
    const trimmed = arg.trim();
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed && typeof parsed === 'object') {
          Object.assign(args, parsed);
        }
      } catch {
        // Not valid JSON, ignore
      }
      break;
    }
  }

  // Then parse --key value flags (these override positional JSON)
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;

    const key = token.slice(2);
    const next = argv[i + 1];
    if (!next || next.startsWith('--')) {
      args[key] = true;
      continue;
    }

    args[key] = parseValue(next);
    i += 1;
  }
  return args;
};

export const parseContextEnv = (): Record<string, unknown> => {
  if (!process.env.CONTEXT) return {};
  try {
    const parsed = JSON.parse(process.env.CONTEXT);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
};

const toTrimmedIdentifier = (value: unknown): string | undefined => {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  return undefined;
};

const parseTabId = (value: unknown): number | string | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.trunc(value);
  }
  const text = toTrimmedIdentifier(value);
  if (!text) return undefined;
  return /^\d+$/.test(text) ? Number(text) : text;
};

const normalizeBrowserTargetIdentifiers = (
  input: Record<string, unknown>
): Record<string, unknown> => {
  const normalized = { ...input };
  const windowId =
    typeof normalized.windowId === 'string' ? toTrimmedIdentifier(normalized.windowId) : undefined;
  let tabId = parseTabId(normalized.tabId);

  // Legacy callers sometimes stuffed tab IDs into windowId. For web tools, promote that
  // numeric identifier into tabId and stop overloading window targets.
  if (tabId === undefined && windowId && /^\d+$/.test(windowId)) {
    tabId = Number(windowId);
  }

  if (windowId) {
    normalized.windowId = windowId;
  } else {
    delete normalized.windowId;
  }
  if (tabId !== undefined) {
    normalized.tabId = tabId;
  } else {
    delete normalized.tabId;
  }

  return normalized;
};

type ResolveToolInputOptions = {
  requireAction?: boolean;
};

export const resolveToolInput = (
  options: ResolveToolInputOptions = {}
): Record<string, unknown> => {
  const context = parseContextEnv();
  const cli = parseCliArgs();
  const resolved = normalizeBrowserTargetIdentifiers({ ...context, ...cli });
  const requireAction = options.requireAction ?? true;
  if (requireAction) {
    const action = toTrimmedIdentifier(resolved.action);
    if (!action) {
      throw new Error(
        'Missing required "action" in tool payload. Provide payload.action using one of the action values from the tool schema.'
      );
    }
    resolved.action = action;
  }
  const parentReason = resolved.x_aglit_ai_tool_reason;
  if (typeof parentReason === 'string' && parentReason.trim().length > 0) {
    process.env.AGLIT_PARENT_TOOL_REASON = parentReason.trim();
  }
  return resolved;
};
