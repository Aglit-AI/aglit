"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.CodexInvocationRuntime = void 0;
const policy_rejection_cjs_1 = require("./policy-rejection.cjs");
const { projectCodexResponse } = require("./codex-response-stream.cjs");
function readProxyFailure(error) {
    const text = typeof error === 'string' ? error : error?.message;
    let payload = error;
    if (typeof text === 'string') {
        const start = text.indexOf('{');
        const end = text.lastIndexOf('}');
        if (start !== -1 && end > start) {
            try {
                payload = JSON.parse(text.slice(start, end + 1));
            } catch {
                return null;
            }
        }
    }
    const failure = payload?.error ?? payload;
    if (failure?.code !== 'provider_unavailable')
        return null;
    // The worker reports fixed classifications only (never provider text), so they are safe to show.
    const names = value => Array.isArray(value)
        ? value.filter(name => typeof name === 'string' && /^[a-z_]{1,40}$/.test(name)).slice(0, 12)
        : [];
    const kind = typeof failure.type === 'string' && /^[A-Za-z]{1,40}$/.test(failure.type) ? failure.type : null;
    const unsupported = names(failure.unsupported_parameters);
    const constraints = names(failure.request_constraints);
    const reason = [kind,
        unsupported.length ? 'unsupported options: ' + unsupported.join(', ') : null,
        constraints.length ? 'request limits: ' + constraints.join(', ') : null].filter(Boolean).join('; ');
    const because = reason ? ' (' + reason + ')' : '';
    if (failure.type === 'UnsupportedParamsError') {
        return { status: 422, message: 'The provider rejected an option sent with this model request' + because + '. Select another model or have the proxy updated.' };
    }
    if (failure.type === 'AuthenticationError' || failure.type === 'PermissionDeniedError') {
        return { status: 401, message: 'The connected provider account could not sign in' + because + '. Reconnect the account before retrying.' };
    }
    if (failure.type === 'RateLimitError') {
        return { status: 429, message: 'The provider rate limit or quota was reached' + because + '. Wait before retrying or select another model.' };
    }
    if (failure.type === 'NotFoundError') {
        return { status: 422, message: 'The provider does not serve this model for the connected account' + because + '. Select another model.' };
    }
    if (failure.type === 'BadRequestError') {
        return { status: 422, message: 'The provider rejected this model request' + because + '. Select another model or have the proxy updated.' };
    }
    return { status: 503, message: 'The connected provider could not run this request' + because + '. Check the account connection or select another model.' };
}
class CodexInvocationRuntime {
    constructor(context, ports) {
        this.context = context;
        this.ports = ports;
        this.terminalTurnFailure = null;
        this.lastAssistantMessageText = null;
        this.finalAssistantMessageText = null;
        this.invocationStartedAtMs = Date.now();
    }
    handleInvocationStart(payload) {
        const { verboseLog, runtimeState, sessionPath } = this.context;
        delete runtimeState.codexNativeHistory;
        const combinedPrompt = payload.prompt ?? '';
        this.invocationStartedAtMs = Date.now();
        this.terminalTurnFailure = null;
        this.lastAssistantMessageText = null;
        this.finalAssistantMessageText = null;
        verboseLog(`📝 [CodexAdapter] Final prompt (${combinedPrompt.length} chars) prepared for Codex`);

    }
    handleInvocationEvent(event) {
        if ((0, policy_rejection_cjs_1.classifyProviderPolicyRejection)(this.terminalTurnFailure))
            return { handled: true };
        if (!event || typeof event !== 'object') {
            return null;
        }
        if (event.type === 'native.history_binding') {
            this.context.runtimeState.codexNativeHistory = { threadId: event.threadId, rolloutPath: event.rolloutPath, originalCodexHome: event.originalCodexHome };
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
        if (event.type === 'native.response') {
            if (this.terminalTurnFailure) return { handled: true };
            for (const response of projectCodexResponse(event.message)) {
                const timestamp = new Date().toISOString();
                const messageId = `${sessionId}:${this.context.employeeId}:codex:${event.message.params.threadId}:${response.id}`;
                if (response.type === 'text_delta') {
                    safeWrite({ type: 'text_delta', delta: response.delta, id: messageId });
                    continue;
                }
                const reasoning = response.type === 'reasoning';
                const text = reasoning ? response.text : this.ports.replaceGeneratedImageAttachmentLinks(response.text, this.context, this.invocationStartedAtMs);
                if (!reasoning && !text.trim()) {
                    if (response.phase === 'final_answer') this.finalAssistantMessageText = '';
                    continue;
                }
                const metadata = {
                    messageId, providerItemId: response.id,
                    providerThreadId: event.message.params.threadId,
                    providerTurnId: event.message.params.turnId,
                    ...(event.turnModel?.model ? { model: event.turnModel.model } : {}),
                    ...(event.turnModel?.effort ? { reasoningEffort: event.turnModel.effort } : {}),
                    messageType: reasoning ? 'thought' : 'message',
                    ...(response.phase === 'final_answer' ? {
                        fromProviderFinalAnswer: true,
                        evaluationEndsWithQuestion: /[?？]\s*$/u.test(text),
                    } : {}),
                };
                logAssistantMessage(text, { timestamp, metadata });
                safeWrite({ type: 'message_added', message: {
                    role: 'assistant', id: messageId, content: text, timestamp,
                    messageType: metadata.messageType, ...(reasoning ? { isReasoning: true } : {}), metadata,
                } });
                if (!reasoning) {
                    if (response.phase == null) this.lastAssistantMessageText = text;
                    if (response.phase === 'final_answer') {
                        this.finalAssistantMessageText = text;
                        const previous = this.context.runtimeState.nativeFinalCompletionQueue ?? Promise.resolve();
                        this.context.runtimeState.nativeFinalCompletionQueue = previous.then(() =>
                            this.ports.completeNativeFinal?.({ threadId: response.threadId, turnId: response.turnId,
                                itemId: response.id, text })).catch(error => {
                            this.context.runtimeState.nativeFinalCompletionError = error;
                            safeWrite({ type: 'provider_error', provider: 'codex', message: 'Native response delivery could not complete.' });
                        });
                    }
                }
            }
            return { handled: true };
        }
        if (event.type === 'turn.completed' && !this.terminalTurnFailure) {
            // Parking the original thread for Voice does not submit a user turn.
            if (event.voicePreparation === true) return { handled: true };
            const finalize = () => {
                const finalMessage = this.finalAssistantMessageText ?? this.lastAssistantMessageText;
                if (!finalMessage?.trim()) {
                    const message = 'Codex ended the turn without a final response.';
                    this.context.runtimeState.nativeFinalCompletionError = new Error(message);
                    safeWrite({ type: 'provider_error', provider: 'codex', message });
                    return;
                }
                safeWrite({ type: 'session_finalized',
                    finalMessage,
                    finalMessageSource: 'provider_turn_completed', timestamp: new Date().toISOString() });
            };
            if (this.context.runtimeState.nativeFinalCompletionQueue)
                this.context.runtimeState.nativeFinalCompletionQueue = this.context.runtimeState.nativeFinalCompletionQueue.then(finalize);
            else finalize();
            return { handled: true };
        }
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
        // Handle turn.failed - this includes usage limit errors
        if (event.type === 'turn.failed') {
            const policyFailure = (0, policy_rejection_cjs_1.sanitizeProviderPolicyFailure)(event);
            if (policyFailure) {
                this.terminalTurnFailure = policyFailure;
                verboseLog('❌ [Codex] Turn rejected:', policyFailure.details);
                return { handled: true };
            }
            const proxyFailure = readProxyFailure(event.error);
            if (proxyFailure) {
                const quota = proxyFailure.status === 429;
                if (quota)
                    this.ports.recordQuotaFailure();
                this.terminalTurnFailure = {
                    type: quota ? 'provider_quota_exceeded' : 'provider_error',
                    message: proxyFailure.message,
                    details: { status: proxyFailure.status, error: proxyFailure.message },
                };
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
                // Every provider's models run through this harness, so the account is named by the request handler.
                userMessage = `⚠️ **The model account turned the request away (429, rate limit or quota)**\n\n${errorMessage}\n\nWait for the account's limit to reset, or select a model served by another account.`;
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
            this.finalAssistantMessageText = null;
            this.lastAssistantMessageText = null;
        }
        if (event.type === 'item.completed' && event.item) {
            const item = event.item;
            const rawItemType = (typeof item.item_type === 'string' ? item.item_type : undefined) ??
                (typeof item.type === 'string' ? item.type : undefined) ??
                '';
            verboseLog(`🔍 [Codex] item.completed - item_type: ${rawItemType || 'undefined'}, keys: ${Object.keys(item).join(', ')}`);
            // Native tools are recorded by their lifecycle hooks. Response text is
            // projected once from app-server events by the shared stream proxy above.
            return { handled: true };
        }
        return null;
    }
    handleProcessExit() {
        // Exit text cannot establish a completed native turn or manufacture a reply.
        if (this.terminalTurnFailure) return { providerEvent: this.terminalTurnFailure };
    }
}
exports.CodexInvocationRuntime = CodexInvocationRuntime;
