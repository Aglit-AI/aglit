const parseJson = (value) => {
    try {
        return JSON.parse(value);
    }
    catch {
        return value;
    }
};
const parseValue = (value) => {
    const trimmed = value.trim();
    if (trimmed === 'true')
        return true;
    if (trimmed === 'false')
        return false;
    if (trimmed === 'null')
        return null;
    if (trimmed === 'undefined')
        return undefined;
    // Don't parse hex strings (like Ethereum addresses) as numbers
    // They start with 0x and would be interpreted as hex by Number()
    if (!trimmed.startsWith('0x') && !trimmed.startsWith('0X')) {
        const numeric = Number(trimmed);
        if (!Number.isNaN(numeric) && trimmed !== '') {
            return numeric;
        }
    }
    if ((trimmed.startsWith('{') && trimmed.endsWith('}')) ||
        (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
        return parseJson(trimmed);
    }
    return value;
};
export const parseCliArgs = (argv = process.argv.slice(2)) => {
    const args = {};
    // Check for positional JSON argument first (first non-flag argument)
    for (const arg of argv) {
        if (arg.startsWith('--'))
            continue;
        const trimmed = arg.trim();
        if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
            try {
                const parsed = JSON.parse(trimmed);
                if (parsed && typeof parsed === 'object') {
                    Object.assign(args, parsed);
                }
            }
            catch {
                // Not valid JSON, ignore
            }
            break;
        }
    }
    // Then parse --key value flags (these override positional JSON)
    for (let i = 0; i < argv.length; i += 1) {
        const token = argv[i];
        if (!token.startsWith('--'))
            continue;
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
export const parseContextEnv = () => {
    if (!process.env.CONTEXT)
        return {};
    try {
        const parsed = JSON.parse(process.env.CONTEXT);
        return parsed && typeof parsed === 'object' ? parsed : {};
    }
    catch {
        return {};
    }
};
const toTrimmedIdentifier = (value) => {
    if (typeof value === 'string') {
        const trimmed = value.trim();
        return trimmed.length > 0 ? trimmed : undefined;
    }
    return undefined;
};
const parseTabId = (value) => {
    if (typeof value === 'number' && Number.isFinite(value)) {
        return Math.trunc(value);
    }
    const text = toTrimmedIdentifier(value);
    if (!text)
        return undefined;
    return /^\d+$/.test(text) ? Number(text) : text;
};
const normalizeBrowserTargetIdentifiers = (input) => {
    const normalized = { ...input };
    const windowId = typeof normalized.windowId === 'string' ? toTrimmedIdentifier(normalized.windowId) : undefined;
    const tabId = parseTabId(normalized.tabId);
    if (windowId) {
        normalized.windowId = windowId;
    }
    else {
        delete normalized.windowId;
    }
    if (tabId !== undefined) {
        normalized.tabId = tabId;
    }
    else {
        delete normalized.tabId;
    }
    return normalized;
};
export const resolveToolInput = (options = {}) => {
    const context = normalizeBrowserTargetIdentifiers(parseContextEnv());
    const cli = normalizeBrowserTargetIdentifiers(parseCliArgs());
    const resolved = { ...context, ...cli };
    const requireAction = options.requireAction ?? true;
    if (requireAction) {
        const action = toTrimmedIdentifier(resolved.action);
        if (!action) {
            throw new Error('Missing required "action" in tool payload. Provide payload.action using one of the action values from the tool schema.');
        }
        resolved.action = action;
    }
    const parentReason = resolved.x_aglit_ai_tool_reason;
    if (typeof parentReason === 'string' && parentReason.trim().length > 0) {
        process.env.AGLIT_PARENT_TOOL_REASON = parentReason.trim();
    }
    return resolved;
};
