"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.CodexInvocationRuntime = void 0;
const policy_rejection_cjs_1 = require("./policy-rejection.cjs");
const { projectCodexResponse } = require("./codex-response-stream.cjs");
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
                const messageId = `${sessionId}:${this.context.agentId}:codex:${event.message.params.threadId}:${response.id}`;
                if (response.type === 'text_delta') {
                    safeWrite({ type: 'text_delta', delta: response.delta, id: messageId });
                    continue;
                }
                const reasoning = response.type === 'reasoning';
                const text = reasoning ? response.text : this.ports.replaceGeneratedImageAttachmentLinks(response.text, this.context, this.invocationStartedAtMs);
                const speech = response.phase === 'final_answer' && Array.isArray(event.speechReceipts)
                    ? event.speechReceipts.filter(receipt => receipt.threadId === response.threadId && receipt.turnId === response.turnId) : [];
                const lastSpeech = speech.at(-1);
                const metadata = {
                    messageId, providerItemId: response.id,
                    ...(speech.length ? { speechToolExecutionIds: speech.map(receipt => receipt.executionId) } : {}),
                    ...(lastSpeech?.executionId ? { toolExecutionId: lastSpeech.executionId } : {}),
                    ...(lastSpeech?.audioPath ? { audioPath: lastSpeech.audioPath } : {}),
                    ...(lastSpeech?.proof ? { proof: lastSpeech.proof,
                        proofImageUrl: lastSpeech.proof.thumbnailAssetUri ?? lastSpeech.proof.assetUri,
                        attachments: [{ name: lastSpeech.proof.caption || 'Proof', mimeType: lastSpeech.proof.mimeType,
                            renderAs: 'image', sessionAssetUri: lastSpeech.proof.assetUri,
                            previewSessionAssetUri: lastSpeech.proof.thumbnailAssetUri ?? lastSpeech.proof.assetUri }],
                    } : {}),
                    providerThreadId: event.message.params.threadId,
                    providerTurnId: event.message.params.turnId,
                    messageType: reasoning ? 'thought' : 'message',
                    ...(response.phase === 'final_answer' ? { fromProviderFinalAnswer: true } : {}),
                };
                logAssistantMessage(text, { timestamp, metadata });
                safeWrite({ type: 'message_added', message: {
                    role: 'assistant', id: messageId, content: text, timestamp,
                    messageType: metadata.messageType, ...(reasoning ? { isReasoning: true } : {}), metadata,
                } });
                if (!reasoning) {
                    this.lastAssistantMessageText = text;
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
            const finalize = () => safeWrite({ type: 'session_finalized',
                finalMessage: this.finalAssistantMessageText ?? this.lastAssistantMessageText ?? undefined,
                finalMessageSource: 'provider_turn_completed', timestamp: new Date().toISOString() });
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
