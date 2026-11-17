/** Platform-neutral timeline identity and newest-first page policy. Platform adapters own admission and storage. */
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.paginatePrimaryTimelineMessages = exports.paginateFromNewest = exports.isTimelinePrimaryCard = exports.isBackgroundChatFailure = exports.isTimelineReasoningMessage = exports.messageIdentityKey = void 0;
const toNonNegativeInt = (value, fallback = 0) => {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
        return fallback;
    }
    const normalized = Math.trunc(value);
    return normalized >= 0 ? normalized : fallback;
};
const messageIdentityKey = (message) => {
    if (typeof message.id === 'string' && message.id.trim().length > 0) {
        return `id:${message.id.trim()}`;
    }
    const timestamp = message.timestamp instanceof Date ? message.timestamp.toISOString() : String(message.timestamp);
    const content = typeof message.content === 'string' ? message.content : JSON.stringify(message.content ?? null);
    const messageType = typeof message.messageType === 'string' ? message.messageType : '';
    const toolUseId = typeof message.toolUseId === 'string' ? message.toolUseId : '';
    const hidden = message.hidden === true ? 'hidden' : 'visible';
    return `${timestamp}::${message.role}::${messageType}::${toolUseId}::${hidden}::${content}`;
};
exports.messageIdentityKey = messageIdentityKey;
const isTimelineReasoningMessage = (message) => {
    const metadata = message.metadata && typeof message.metadata === 'object'
        ? message.metadata
        : {};
    const metadataMessageType = typeof metadata.messageType === 'string' ? metadata.messageType.trim().toLowerCase() : '';
    return (message.role === 'assistant' &&
        (message.messageType === 'thought' ||
            metadataMessageType === 'thought' ||
            metadata.isReasoning === true));
};
exports.isTimelineReasoningMessage = isTimelineReasoningMessage;
const isBackgroundChatFailure = (message) => message.role === 'system' &&
    message.metadata?.source === 'p1_chat' && message.metadata?.error === true;
exports.isBackgroundChatFailure = isBackgroundChatFailure;
const isTimelinePrimaryCard = (message) => {
    if (message.hidden === true) {
        return false;
    }
    if (message.role === 'user') {
        return true;
    }
    const metadata = message.metadata && typeof message.metadata === 'object'
        ? message.metadata
        : {};
    if (message.role === 'system' &&
        (metadata.source === 'task_lifecycle' || metadata.source === 'task_message' || isBackgroundChatFailure(message))) {
        return true;
    }
    if (metadata.fromTodoCompletedTool === true ||
        metadata.source === 'todo_completed' ||
        metadata.fromRespondToUserTool === true ||
        metadata.fromRequestClarificationTool === true ||
        metadata.fromSpeakTool === true ||
        metadata.source === 'respond_to_user' ||
        metadata.source === 'request_clarification' ||
        metadata.source === 'speak') {
        return true;
    }
    if (isTimelineReasoningMessage(message)) {
        return false;
    }
    return message.role === 'assistant' && message.messageType === 'message';
};
exports.isTimelinePrimaryCard = isTimelinePrimaryCard;
const paginateFromNewest = (items, options) => {
    const offset = toNonNegativeInt(options.offset, 0);
    const requestedLimit = options.limit === undefined ? null : Math.max(0, toNonNegativeInt(options.limit, 0));
    const total = items.length;
    const effectiveEnd = Math.max(0, total - offset);
    if (requestedLimit !== null && requestedLimit === 0) {
        return { items: [], hasOlder: effectiveEnd > 0, nextOffset: offset };
    }
    const start = requestedLimit === null
        ? 0
        : Math.max(0, Math.min(effectiveEnd, effectiveEnd - requestedLimit));
    const pagedItems = items.slice(start, effectiveEnd);
    const hasOlder = start > 0;
    return {
        items: pagedItems,
        hasOlder,
        nextOffset: offset + pagedItems.length,
    };
};
exports.paginateFromNewest = paginateFromNewest;
const paginatePrimaryTimelineMessages = (messages, options) => {
    const primaryMessages = messages.filter(isTimelinePrimaryCard);
    return { ...paginateFromNewest(primaryMessages, options), totalPrimary: primaryMessages.length };
};
exports.paginatePrimaryTimelineMessages = paginatePrimaryTimelineMessages;

"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.projectToolExecutionsForChat = exports.resolveAuditedToolPreviewResult = void 0;
exports.providerMessageType = providerMessageType;
/** Older Codex adapters mislabeled public agent messages as reasoning. Restore
 * their visibility without promoting reasoning or declaring task completion. */
function providerMessageType(role, metadata) {
    const type = metadata?.messageType;
    if (role === 'assistant' &&
        type === 'thought' &&
        metadata?.provider === 'codex' &&
        metadata.isReasoning !== true &&
        metadata.providerItemType === 'agent_message') {
        return 'message';
    }
    return type;
}
const MAX_PROJECTION_DEPTH = 6;
const MAX_PROJECTION_OBJECT_KEYS = 40;
const MAX_PROJECTION_ARRAY_ITEMS = 24;
const MAX_PROJECTION_STRING_LENGTH = 8_000;
const asRecord = (value) => value && typeof value === 'object' && !Array.isArray(value)
    ? value
    : null;
const hasAuditedBody = (value) => {
    if (typeof value === 'string')
        return value.trim().length > 0;
    if (Array.isArray(value))
        return value.some(hasAuditedBody);
    const record = asRecord(value);
    return Boolean(record &&
        Object.entries(record).some(([key, entry]) => !['success', 'action', 'isError', 'toolReason', '_meta'].includes(key) &&
            hasAuditedBody(entry)));
};
const resolveAuditedToolPreviewResult = (execution) => {
    const fullData = asRecord(execution.fullToolData);
    const response = asRecord(fullData?.response);
    const candidates = [execution.result, asRecord(response?._meta)?.result];
    return candidates.find(hasAuditedBody);
};
exports.resolveAuditedToolPreviewResult = resolveAuditedToolPreviewResult;
const projectValue = (value, state, depth = 0) => {
    if (typeof value === 'string') {
        if (value.length <= MAX_PROJECTION_STRING_LENGTH) {
            return value;
        }
        state.truncated = true;
        return value.slice(0, MAX_PROJECTION_STRING_LENGTH);
    }
    if (value === null || typeof value !== 'object') {
        return value;
    }
    if (depth >= MAX_PROJECTION_DEPTH) {
        state.truncated = true;
        return null;
    }
    if (Array.isArray(value)) {
        if (value.length > MAX_PROJECTION_ARRAY_ITEMS) {
            state.truncated = true;
        }
        return value
            .slice(0, MAX_PROJECTION_ARRAY_ITEMS)
            .map(item => projectValue(item, state, depth + 1));
    }
    const entries = Object.entries(value);
    if (entries.length > MAX_PROJECTION_OBJECT_KEYS) {
        state.truncated = true;
    }
    return Object.fromEntries(entries
        .slice(0, MAX_PROJECTION_OBJECT_KEYS)
        .map(([key, entry]) => [key, projectValue(entry, state, depth + 1)]));
};
const projectToolExecutionsForChat = (executions, includeFullToolData) => {
    if (includeFullToolData) {
        return executions;
    }
    return executions.map(execution => {
        const { fullToolData: _fullToolData, ...summary } = execution;
        const state = { truncated: false };
        const argumentsProjection = projectValue(summary.arguments, state);
        const resultProjection = projectValue(summary.result, state);
        const metadataProjection = projectValue(summary.metadata, state);
        return {
            ...summary,
            arguments: argumentsProjection,
            result: resultProjection,
            metadata: {
                ...(metadataProjection && typeof metadataProjection === 'object'
                    ? metadataProjection
                    : {}),
                ...(state.truncated ? { projectionTruncated: true } : {}),
            },
        };
    });
};
exports.projectToolExecutionsForChat = projectToolExecutionsForChat;

"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.PASTE_TAG_END = exports.PASTE_TAG_START = void 0;
exports.stripPastedTags = stripPastedTags;
/**
 * Tags used to wrap pasted content in the chat input for pill rendering
 */
const PASTE_TAG_START = '<x_aglit_ai_pasted>';
exports.PASTE_TAG_START = PASTE_TAG_START;
const PASTE_TAG_END = '</x_aglit_ai_pasted>';
exports.PASTE_TAG_END = PASTE_TAG_END;
/**
 * Strips <x_aglit_ai_pasted> tags from text, leaving just the content.
 * These tags are used by the frontend to render pasted content as pills.
 */
function stripPastedTags(text) {
    if (!text)
        return text;
    return text
        .replace(new RegExp(PASTE_TAG_START, 'g'), '')
        .replace(new RegExp(PASTE_TAG_END, 'g'), '');
}
