"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.CodexInvocationRuntime = void 0;
const policy_rejection_cjs_1 = require("./policy-rejection.cjs");
const codex_diagnostics_cjs_1 = require("./codex-diagnostics.cjs");
const codex_reply_cjs_1 = require("./codex-reply.cjs");
const ANSI_REGEX = /[\u001B\u009B][[\]()#;?]*(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-ORZcf-nqry=><]/g;
const stripAnsi = (value) => value.replace(ANSI_REGEX, '');
class CodexInvocationRuntime {
    constructor(context, ports) {
        this.context = context;
        this.ports = ports;
        this.codexLineBuffer = '';
        this.codexStderrLineBuffer = '';
        this.codexStderrLineOmitted = false;
        this.hasEmittedAssistantMessage = false;
        this.terminalTurnFailure = null;
        this.terminalResponseDelivered = false;
        this.auditedReplyRevision = 0;
        this.lastAssistantMessageText = null;
        this.finalAssistantMessageText = null;
        this.lastCodexThoughtText = null;
        this.appendedOutputLength = 0;
        this.reasoningSegments = [];
        this.invocationStartedAtMs = Date.now();
        this.messageIdentityScope = ports.randomUUID();
        this.diagnosticFilter = (0, codex_diagnostics_cjs_1.createCodexDiagnosticFilter)(ports.diagnosticLevel);
    }
    hasDeliveredTerminalResponse() {
        return this.terminalResponseDelivered ||
            (this.context.getAuditedReplyRevision?.() ?? 0) > this.auditedReplyRevision;
    }
    handleInvocationStart(payload) {
        const { verboseLog, runtimeState, sessionPath } = this.context;
        delete runtimeState.codexNativeHistory;
        const combinedPrompt = payload.prompt ?? '';
        this.invocationStartedAtMs = Date.now();
        this.auditedReplyRevision = this.context.getAuditedReplyRevision?.() ?? 0;
        this.messageIdentityScope = this.ports.randomUUID();
        this.hasEmittedAssistantMessage = false;
        this.terminalTurnFailure = null;
        this.lastAssistantMessageText = null;
        this.finalAssistantMessageText = null;
        this.lastCodexThoughtText = null;
        this.appendedOutputLength = 0;
        this.reasoningSegments = [];
        verboseLog(`📝 [CodexAdapter] Final prompt (${combinedPrompt.length} chars) prepared for Codex`);
        this.closeProviderLogStream();
        try {
            runtimeState.providerLogStream = this.ports.openProviderLog(combinedPrompt);
        }
        catch (error) {
            console.warn('⚠️ [CodexAdapter] Failed to open Codex log file:', error);
            runtimeState.providerLogStream = null;
        }
    }
    shouldFilterPlainTextLine(line) {
        return this.diagnosticFilter.shouldSkip(line);
    }
    handleStdoutChunk(payload) {
        const chunk = payload.stripped;
        if (!chunk) {
            return;
        }
        this.codexLineBuffer += chunk;
        let newlineIndex = this.codexLineBuffer.indexOf('\n');
        while (newlineIndex !== -1) {
            const line = this.codexLineBuffer.slice(0, newlineIndex);
            this.codexLineBuffer = this.codexLineBuffer.slice(newlineIndex + 1);
            // Log complete provider events rather than arbitrary stdout chunks. Tool results can contain
            // data-URL images that span many process chunks; redacting each chunk independently leaks the
            // middle of the payload and turns resumable session logs into multi-megabyte image stores.
            // Parsing still receives the original line, while the diagnostic log keeps only metadata and
            // the session-scoped proof paths returned alongside the image.
            this.writeProviderLog('[STDOUT]', line);
            newlineIndex = this.codexLineBuffer.indexOf('\n');
        }
    }
    handleStderrChunk(payload) {
        const chunk = payload.stripped || payload.raw;
        if (!chunk)
            return;
        const parts = chunk.split('\n');
        for (let index = 0; index < parts.length; index += 1) {
            const part = parts[index];
            if (!this.codexStderrLineOmitted) {
                if (this.codexStderrLineBuffer.length + part.length > 64 * 1024) {
                    // Never persist prefixes/tails of an oversized error: they can contain
                    // prompt text before the policy marker or tokens after it.
                    this.codexStderrLineBuffer = '';
                    this.codexStderrLineOmitted = true;
                }
                else {
                    this.codexStderrLineBuffer += part;
                }
            }
            if (index < parts.length - 1) {
                this.writeProviderLog('[STDERR]', this.codexStderrLineOmitted
                    ? '[omitted oversized Codex stderr line]'
                    : this.codexStderrLineBuffer);
                this.codexStderrLineBuffer = '';
                this.codexStderrLineOmitted = false;
            }
        }
    }
    writeProviderLog(prefix, value) {
        const stream = this.context.runtimeState.providerLogStream;
        if (!stream || typeof stream.write !== 'function') {
            return;
        }
        try {
            const redacted = (0, policy_rejection_cjs_1.classifyProviderPolicyRejection)(this.terminalTurnFailure)
                ? JSON.stringify(this.terminalTurnFailure)
                : (0, codex_diagnostics_cjs_1.redactCodexDiagnostic)(value);
            stream.write(`${prefix} ${redacted.endsWith('\n') ? redacted : `${redacted}\n`}`);
        }
        catch (error) {
            console.warn('⚠️ [CodexAdapter] Failed to write provider diagnostic log:', error);
        }
    }
    closeProviderLogStream() {
        const stream = this.context.runtimeState.providerLogStream;
        this.context.runtimeState.providerLogStream = null;
        if (!stream) {
            return;
        }
        try {
            if (typeof stream.end === 'function') {
                stream.end();
            }
            else if (typeof stream.destroy === 'function') {
                stream.destroy();
            }
        }
        catch (error) {
            console.warn('⚠️ [CodexAdapter] Failed to close provider diagnostic log:', error);
        }
    }
    handleInvocationEvent(event) {
        if ((0, policy_rejection_cjs_1.classifyProviderPolicyRejection)(this.terminalTurnFailure))
            return { handled: true };
        if (!event || typeof event !== 'object') {
            return null;
        }
        if (event.type === 'native.history_binding') {
            this.context.runtimeState.codexNativeHistory = { threadId: event.threadId, rolloutPath: event.rolloutPath };
            return { handled: true };
        }
        if (event.type === 'native.tool_hook') {
            const queue = this.context.runtimeState.nativeHookProjectionQueue ?? Promise.resolve();
            this.context.runtimeState.nativeHookProjectionQueue = queue.then(() => this.ports.observeLifecycleHook(event.hook)).catch((error) => {
                this.context.runtimeState.nativeHookProjectionError = error;
                this.context.safeWrite({ type: 'provider_error', provider: 'codex', message: 'Native tool evidence could not be published.' });
            });
            return { handled: true };
        }
        const { verboseLog, logAssistantMessage, safeWrite, sessionId } = this.context;
        const usageWarning = this.ports.recordProviderEvent(event);
        if (usageWarning) {
            safeWrite({
                type: 'provider_usage_warning',
                provider: 'codex',
                message: usageWarning.message,
                details: {
                    severity: usageWarning.severity,
                    fingerprint: usageWarning.fingerprint,
                },
                sessionId,
            });
        }
        // Failed invocations cannot finalize the chat through a late final-answer event.
        if (this.terminalTurnFailure &&
            (event.type === 'response_item' ||
                (event.type === 'event_msg' && event.payload?.type === 'task_complete'))) {
            return { handled: true };
        }
        if (event.type === 'response_item' && event.payload && typeof event.payload === 'object') {
            const payload = event.payload;
            const phase = typeof payload.phase === 'string' ? payload.phase.trim().toLowerCase() : '';
            const role = typeof payload.role === 'string' ? payload.role.trim().toLowerCase() : '';
            if (payload.type === 'message' && role === 'assistant' && phase === 'final_answer') {
                if (this.hasDeliveredTerminalResponse())
                    return { handled: true };
                const content = Array.isArray(payload.content) ? payload.content : [];
                const text = content
                    .map(item => item &&
                    typeof item === 'object' &&
                    item.type === 'output_text'
                    ? item.text
                    : '')
                    .filter((value) => typeof value === 'string' && value.trim().length > 0)
                    .join('\n')
                    .trim();
                if (text) {
                    safeWrite({
                        type: 'session_finalized',
                        finalMessage: text,
                        finalMessageSource: 'provider_final_answer',
                        timestamp: new Date().toISOString(),
                    });
                }
                return { handled: true };
            }
        }
        if (event.type === 'event_msg' && event.payload && typeof event.payload === 'object') {
            const payload = event.payload;
            if (payload.type === 'task_complete') {
                if (this.hasDeliveredTerminalResponse())
                    return { handled: true };
                const lastAgentMessage = typeof payload.last_agent_message === 'string' ? payload.last_agent_message.trim() : '';
                if (lastAgentMessage) {
                    safeWrite({
                        type: 'session_finalized',
                        finalMessage: lastAgentMessage,
                        finalMessageSource: 'provider_final_answer',
                        timestamp: new Date().toISOString(),
                    });
                    return { handled: true };
                }
            }
        }
        if (event.type === 'session.created') {
            verboseLog('✅ [Codex] Session created:', event.session_id);
            return { handled: true };
        }
        // Handle turn.failed - this includes usage limit errors
        if (event.type === 'turn.failed') {
            const policyFailure = (0, policy_rejection_cjs_1.sanitizeProviderPolicyFailure)(event);
            if (policyFailure) {
                this.terminalTurnFailure = policyFailure;
                verboseLog('❌ [Codex] Turn rejected:', policyFailure.details);
                return { handled: true };
            }
            const errorMessage = typeof event.error === 'string'
                ? event.error
                : typeof event.error?.message === 'string'
                    ? event.error.message
                    : JSON.stringify(event.error) || 'Codex turn failed without error details.';
            verboseLog('❌ [Codex] Turn failed:', errorMessage);
            const errorRecord = event.error && typeof event.error === 'object'
                ? event.error
                : null;
            const statusFromEvent = typeof errorRecord?.status === 'number'
                ? errorRecord.status
                : typeof errorRecord?.statusCode === 'number'
                    ? errorRecord.statusCode
                    : null;
            const statusFromMessage = (() => {
                const match = errorMessage.match(/\b(?:status|http|code)\s*[:=]?\s*(401|403|422|429|502|503|504)\b/i);
                return match ? Number.parseInt(match[1], 10) : null;
            })();
            const status = statusFromEvent ?? statusFromMessage;
            const isUsageLimitError = status === 429;
            let userMessage;
            if (isUsageLimitError) {
                userMessage = `⚠️ **Codex Usage Limit Reached**\n\n${errorMessage}\n\nYou can purchase more credits or wait until your limit resets to continue using Codex.`;
            }
            else {
                userMessage = `⚠️ **Codex Error**\n\n${errorMessage}`;
            }
            const quotaMetadata = isUsageLimitError
                ? { providerEventType: 'provider_quota_exceeded', provider: 'codex' }
                : { providerEventType: 'provider_error', provider: 'codex' };
            if (isUsageLimitError) {
                this.ports.recordQuotaFailure();
            }
            // The request handler owns bounded retries and final error delivery.
            this.terminalTurnFailure = {
                type: isUsageLimitError ? 'provider_quota_exceeded' : 'provider_error',
                message: userMessage,
                details: {
                    error: errorMessage,
                    ...(status != null ? { status } : {}),
                    metadata: quotaMetadata,
                },
            };
            return { handled: true };
        }
        // Handle error events (these may come before turn.failed for transient errors like reconnecting)
        if (event.type === 'error') {
            const policyFailure = (0, policy_rejection_cjs_1.sanitizeProviderPolicyFailure)(event);
            if (policyFailure) {
                this.terminalTurnFailure = policyFailure;
                verboseLog('❌ [Codex] Turn rejected:', policyFailure.details);
                return { handled: true };
            }
            if (!event.message)
                return { handled: true };
            const errorMessage = typeof event.message === 'string' ? event.message : JSON.stringify(event.message);
            // Skip "Reconnecting..." messages as they're transient
            if (errorMessage.includes('Reconnecting...')) {
                verboseLog('🔄 [Codex] Reconnecting:', errorMessage);
                return { handled: true };
            }
            verboseLog('⚠️ [Codex] Error event:', errorMessage);
            // Don't emit error events as messages - they'll be followed by turn.failed
            // which we handle above with a proper user message
            return { handled: true };
        }
        if (event.type === 'turn.started') {
            this.auditedReplyRevision = this.context.getAuditedReplyRevision?.() ?? 0;
            this.messageIdentityScope = this.ports.randomUUID();
            this.terminalResponseDelivered = false;
        }
        if (event.type === 'item.completed' && event.item) {
            const item = event.item;
            const rawItemType = (typeof item.item_type === 'string' ? item.item_type : undefined) ??
                (typeof item.type === 'string' ? item.type : undefined) ??
                '';
            const normalizedItemType = rawItemType.toLowerCase();
            if (normalizedItemType === 'mcp_tool_call' &&
                (0, codex_reply_cjs_1.isSuccessfulCodexReplyToolCall)(item, this.context.agentId)) {
                this.terminalResponseDelivered = true;
                return { handled: true };
            }
            verboseLog(`🔍 [Codex] item.completed - item_type: ${rawItemType || 'undefined'}, keys: ${Object.keys(item).join(', ')}`);
            const isReasoning = normalizedItemType === 'reasoning' ||
                (typeof item.is_thinking === 'boolean' && item.is_thinking === true);
            const isCommandExecution = normalizedItemType === 'command_execution' ||
                normalizedItemType === 'command_result' ||
                normalizedItemType === 'command' ||
                typeof item.command === 'string';
            const isMcpToolExecution = normalizedItemType === 'mcp_tool_execution' ||
                normalizedItemType === 'mcp_tool' ||
                typeof item.tool_name === 'string';
            const isAssistantMessage = normalizedItemType === 'agent_message' ||
                normalizedItemType === 'assistant_message' ||
                normalizedItemType === 'message' ||
                (!isReasoning &&
                    !isCommandExecution &&
                    !isMcpToolExecution &&
                    typeof item.text === 'string');
            const isFileChange = normalizedItemType === 'file_change' ||
                (Array.isArray(item.changes) && item.changes.length > 0);
            if (isCommandExecution)
                return { handled: true }; // Recorded once by PostToolUse.
            if (isReasoning && typeof item.text === 'string') {
                this.lastCodexThoughtText = item.text.trim() || this.lastCodexThoughtText;
                verboseLog('💭 [Codex] Reasoning:', item.text);
                // Emit reasoning for thought bubble display in avatar mode (not spoken, not in chat history)
                safeWrite({
                    type: 'message_added',
                    message: {
                        role: 'assistant',
                        content: item.text,
                        isReasoning: true,
                        timestamp: new Date(),
                    },
                });
                return { handled: true };
            }
            if (isMcpToolExecution) {
                return { handled: true };
            }
            // Tool/file-change events are emitted by agent-management-service, not adapters.
            if (isFileChange)
                return { handled: true }; // Recorded once by PostToolUse.
            if (isAssistantMessage && typeof item.text === 'string') {
                if (!item.text.trim())
                    return { handled: true };
                if (this.hasDeliveredTerminalResponse()) {
                    // The tool already persisted and streamed the authoritative final answer.
                    // Codex may emit a paraphrase without a phase before exiting; it is not a thought.
                    return { handled: true };
                }
                const itemPhase = typeof item.phase === 'string' ? item.phase.trim().toLowerCase() : '';
                const isFinalAnswer = itemPhase === 'final_answer';
                if (this.terminalTurnFailure) {
                    return { handled: true };
                }
                // Persist and publish one identity. Separate clock reads and an ID-less live
                // event make history hydration look like a second assistant message.
                const timestamp = new Date().toISOString();
                const messageId = `${this.context.sessionId}:${this.context.agentId}:codex:${this.messageIdentityScope}:${typeof item.id === 'string' && item.id.trim() ? item.id.trim() : this.ports.randomUUID()}`;
                if (!isFinalAnswer) {
                    if (itemPhase.length === 0) {
                        this.lastCodexThoughtText = item.text.trim() || this.lastCodexThoughtText;
                        this.hasEmittedAssistantMessage = true;
                        this.lastAssistantMessageText = item.text;
                        logAssistantMessage(item.text, {
                            timestamp,
                            metadata: {
                                messageId,
                                providerItemId: item.id,
                                providerThreadId: item.thread_id,
                                providerTurnId: item.turn_id,
                                messageType: 'message',
                                providerItemType: normalizedItemType || rawItemType || 'agent_message',
                            },
                        });
                        safeWrite({
                            type: 'message_added',
                            message: {
                                role: 'assistant',
                                id: messageId,
                                content: item.text,
                                timestamp,
                                messageType: 'message',
                                metadata: {
                                    providerItemType: normalizedItemType || rawItemType || 'agent_message',
                                },
                            },
                        });
                        this.context.verboseLog('ℹ️ [CodexAdapter] Streamed public assistant text without final phase; completion still requires its normal gates.', {
                            preview: item.text.slice(0, 160),
                        });
                        return { handled: true };
                    }
                    this.context.verboseLog('ℹ️ [CodexAdapter] Suppressed non-final assistant text item.', {
                        phase: itemPhase || 'unknown',
                        preview: item.text.slice(0, 160),
                    });
                    return { handled: true };
                }
                this.hasEmittedAssistantMessage = true;
                const finalText = this.ports.replaceGeneratedImageAttachmentLinks(item.text, this.context, this.invocationStartedAtMs);
                this.lastAssistantMessageText = finalText;
                this.finalAssistantMessageText = finalText;
                // agent_message also carries public commentary. Only the provider's
                // explicit final_answer phase establishes this final-reply provenance.
                const finalMetadata = {
                    messageId,
                    providerItemId: item.id,
                    providerThreadId: item.thread_id,
                    providerTurnId: item.turn_id,
                    messageType: 'message',
                    providerItemType: normalizedItemType || rawItemType || 'agent_message',
                    fromProviderFinalAnswer: true,
                };
                logAssistantMessage(finalText, {
                    timestamp,
                    metadata: finalMetadata,
                });
                safeWrite({
                    type: 'session_finalized',
                    finalMessage: finalText,
                    finalMessageId: messageId,
                    finalMessageSource: 'provider_final_answer',
                    timestamp: new Date().toISOString(),
                });
                this.appendStreamingOutput(finalText + '\n');
                safeWrite({
                    type: 'message_added',
                    message: {
                        role: 'assistant',
                        id: messageId,
                        content: finalText,
                        timestamp,
                        messageType: 'message',
                        metadata: finalMetadata,
                    },
                });
                return { handled: true };
            }
            return { handled: true };
        }
        return null;
    }
    handleProcessExit() {
        if (this.codexLineBuffer.trim()) {
            this.writeProviderLog('[STDOUT]', this.codexLineBuffer);
            this.codexLineBuffer = '';
        }
        if (this.codexStderrLineBuffer || this.codexStderrLineOmitted) {
            this.writeProviderLog('[STDERR]', this.codexStderrLineOmitted
                ? '[omitted oversized Codex stderr line]'
                : this.codexStderrLineBuffer);
            this.codexStderrLineBuffer = '';
            this.codexStderrLineOmitted = false;
        }
        this.writeProviderLog('[EXIT]', `Codex process exited ${new Date().toISOString()}`);
        this.closeProviderLogStream();
        if (this.terminalTurnFailure) {
            return { providerEvent: this.terminalTurnFailure };
        }
        if (this.hasDeliveredTerminalResponse()) {
            return undefined;
        }
        const finalAssistantMessage = this.finalAssistantMessageText?.trim();
        if (finalAssistantMessage) {
            return {
                assistantResponse: this.ports.replaceGeneratedImageAttachmentLinks(finalAssistantMessage, this.context, this.invocationStartedAtMs),
            };
        }
        const lastAssistantMessage = this.lastAssistantMessageText?.trim();
        if (lastAssistantMessage) {
            this.context.verboseLog('ℹ️ [CodexAdapter] Using latest unphased assistant message as clean-exit fallback.', { preview: lastAssistantMessage.slice(0, 160) });
            return {
                assistantResponse: this.ports.replaceGeneratedImageAttachmentLinks(lastAssistantMessage, this.context, this.invocationStartedAtMs),
            };
        }
        const assistantOutput = this.context.getAssistantOutput();
        if (!assistantOutput || !assistantOutput.trim()) {
            const generatedImageResponse = this.ports.buildGeneratedImageAssistantResponse(this.context, this.invocationStartedAtMs);
            if (generatedImageResponse) {
                return { assistantResponse: generatedImageResponse };
            }
            return undefined;
        }
        const adjustedOutput = this.stripReasoningFromOutput(assistantOutput);
        if (!adjustedOutput.trim()) {
            const generatedImageResponse = this.ports.buildGeneratedImageAssistantResponse(this.context, this.invocationStartedAtMs);
            if (generatedImageResponse) {
                return { assistantResponse: generatedImageResponse };
            }
            this.context.verboseLog('ℹ️ [CodexAdapter] Skipping fallback assistant response because only reasoning text was emitted.');
            return undefined;
        }
        const finalMessage = (0, codex_diagnostics_cjs_1.extractFinalCodexMessage)(adjustedOutput);
        if (finalMessage) {
            const preparedFinalMessage = this.ports.replaceGeneratedImageAttachmentLinks(finalMessage, this.context, this.invocationStartedAtMs);
            const finalForEvent = stripAnsi(finalMessage).replace(/[\s\u00A0]+$/, '');
            if (finalForEvent.trim()) {
                this.context.safeWrite({ type: 'output', data: `${finalForEvent}\n` });
            }
            return { assistantResponse: preparedFinalMessage };
        }
        return undefined;
    }
    appendStreamingOutput(chunk, options) {
        if (!chunk) {
            return;
        }
        this.context.appendAssistantOutput(chunk);
        const start = this.appendedOutputLength;
        this.appendedOutputLength += chunk.length;
        if (options?.reasoning && chunk.length > 0) {
            this.reasoningSegments.push({ start, end: this.appendedOutputLength });
        }
    }
    stripReasoningFromOutput(output) {
        if (this.reasoningSegments.length === 0 ||
            this.appendedOutputLength === 0 ||
            output.length < this.appendedOutputLength) {
            return output;
        }
        let cursor = 0;
        let result = '';
        for (const segment of this.reasoningSegments) {
            const start = Math.max(0, Math.min(segment.start, output.length));
            const end = Math.max(start, Math.min(segment.end, output.length));
            if (start > cursor) {
                result += output.slice(cursor, start);
            }
            cursor = Math.max(cursor, end);
        }
        if (cursor < output.length) {
            result += output.slice(cursor);
        }
        return result;
    }
}
exports.CodexInvocationRuntime = CodexInvocationRuntime;
