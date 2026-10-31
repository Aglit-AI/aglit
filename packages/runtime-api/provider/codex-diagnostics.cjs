"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.extractFinalCodexMessage = exports.createCodexDiagnosticFilter = void 0;
exports.redactCodexDiagnostic = redactCodexDiagnostic;
const policy_rejection_cjs_1 = require("./policy-rejection.cjs");
function redactCodexDiagnostic(value) {
    const policyFailure = (0, policy_rejection_cjs_1.sanitizeProviderPolicyFailure)(value);
    if (policyFailure)
        return JSON.stringify(policyFailure);
    return value
        .replace(/data:([a-z0-9.+-]+\/[a-z0-9.+-]+);base64,([a-z0-9+/_=-]{20,})/gi, (_match, mimeType, encoded) => `data:${mimeType};base64,[REDACTED_${encoded.length}_CHARS]`)
        .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1[REDACTED]')
        .replace(/(AGLIT_PUBLIC_API_ACCESS_TOKEN=)[^\s]+/gi, '$1[REDACTED]')
        .replace(/(OPENAI_API_KEY=)[^\s]+/gi, '$1[REDACTED]')
        .replace(/\b(sk-[A-Za-z0-9_-]{12,})/g, '[REDACTED_OPENAI_KEY]')
        .replace(/(\\"(?:password|token|secret)\\"\s*:\s*\\")[^"\\]*(\\")/gi, '$1[REDACTED]$2')
        .replace(/("password"\s*:\s*")[^"]*(")/gi, '$1[REDACTED]$2')
        .replace(/("token"\s*:\s*")[^"]*(")/gi, '$1[REDACTED]$2')
        .replace(/("secret"\s*:\s*")[^"]*(")/gi, '$1[REDACTED]$2')
        .replace(/(\bpassword\s*[=:]\s*)[^\s,'"}`]+/gi, '$1[REDACTED]')
        .replace(/(\btoken\s*[=:]\s*)[^\s,'"}`]+/gi, '$1[REDACTED]')
        .replace(/(\bsecret\s*[=:]\s*)[^\s,'"}`]+/gi, '$1[REDACTED]');
}
const CODEX_DIAGNOSTIC_LINE_REGEX = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z\s+(?:TRACE|DEBUG|INFO|WARN|ERROR)\s+codex_[a-zA-Z0-9_:]+:/;
const CODEX_DIAGNOSTIC_CONTINUATION_REGEX = /^(?:Caused by:|Stack backtrace:|\d+:|\d+\s+-|\s*at\s+)/i;
const createCodexDiagnosticFilter = (diagnosticLevel = '') => {
    const disableFilter = (diagnosticLevel)
        .toLowerCase()
        .includes('debug');
    let suppressingDiagnostics = false;
    return {
        shouldSkip(line) {
            if (disableFilter) {
                return false;
            }
            const trimmed = line.trim();
            if (trimmed.length === 0) {
                suppressingDiagnostics = false;
                return false;
            }
            if (CODEX_DIAGNOSTIC_LINE_REGEX.test(trimmed)) {
                suppressingDiagnostics = true;
                return true;
            }
            if (!suppressingDiagnostics) {
                return false;
            }
            if (CODEX_DIAGNOSTIC_CONTINUATION_REGEX.test(trimmed) ||
                trimmed.toLowerCase().startsWith('caused by:')) {
                return true;
            }
            suppressingDiagnostics = false;
            return false;
        },
    };
};
exports.createCodexDiagnosticFilter = createCodexDiagnosticFilter;
const extractFinalCodexMessage = (rawOutput) => {
    if (!rawOutput) {
        return '';
    }
    const normalized = rawOutput.replace(/\r/g, '');
    const lines = normalized.split('\n');
    let lastPromptIndex = -1;
    for (let index = 0; index < lines.length; index += 1) {
        const sanitized = stripAnsi(lines[index]).trim();
        if (sanitized.endsWith('codex')) {
            lastPromptIndex = index;
        }
    }
    if (lastPromptIndex === -1) {
        return stripAnsi(normalized).trim();
    }
    const collected = [];
    let collecting = false;
    for (let cursor = lastPromptIndex + 1; cursor < lines.length; cursor += 1) {
        const originalLine = lines[cursor];
        const sanitized = stripAnsi(originalLine);
        const trimmed = sanitized.trim();
        if (!collecting) {
            if (!trimmed) {
                continue;
            }
            if (/^\[/.test(trimmed)) {
                break;
            }
            if (/^-+$/.test(trimmed)) {
                continue;
            }
            collected.push(sanitized.trimEnd());
            collecting = true;
            continue;
        }
        if (/^\[/.test(trimmed)) {
            break;
        }
        collected.push(sanitized.trimEnd());
    }
    if (collected.length === 0) {
        return stripAnsi(normalized).trim();
    }
    const result = collected.join('\n');
    return result.replace(/[\s\u00A0]+$/, '');
};
exports.extractFinalCodexMessage = extractFinalCodexMessage;
