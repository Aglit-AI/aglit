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
export const resolveToolInput = () => {
    const context = parseContextEnv();
    const cli = parseCliArgs();
    const resolved = { ...context, ...cli };
    const parentReason = resolved.x_aglit_ai_tool_reason;
    if (typeof parentReason === 'string' && parentReason.trim().length > 0) {
        process.env.AGLIT_PARENT_TOOL_REASON = parentReason.trim();
    }
    return resolved;
};
