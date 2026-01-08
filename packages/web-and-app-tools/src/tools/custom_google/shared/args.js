"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.resolveToolInput = exports.parseContextEnv = exports.parseCliArgs = void 0;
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
    const numeric = Number(trimmed);
    if (!Number.isNaN(numeric) && trimmed !== '') {
        return numeric;
    }
    if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
        return parseJson(trimmed);
    }
    return value;
};
const parseCliArgs = (argv = process.argv.slice(2)) => {
    const args = {};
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
exports.parseCliArgs = parseCliArgs;
const parseContextEnv = () => {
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
exports.parseContextEnv = parseContextEnv;
const resolveToolInput = () => {
    const context = (0, exports.parseContextEnv)();
    const cli = (0, exports.parseCliArgs)();
    return { ...context, ...cli };
};
exports.resolveToolInput = resolveToolInput;
