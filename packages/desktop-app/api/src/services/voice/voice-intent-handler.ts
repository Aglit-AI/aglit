/**
 * Unified Voice Intent Handler
 *
 * Consolidates voice intent classification into a single handler that can:
 * - Approve/reject pending tool executions
 * - Stop/cancel the current session
 * - Fall through for normal messages
 *
 * NOTE: Creating new sessions is handled by the root agent, not here.
 * This handler only applies to the CURRENT session.
 *
 * Uses keyword matching first (fast path), then LLM classification for complex intents.
 */

import type { AgentConfig, CallToolResult } from '@aglit-ai/types';
import type { AgentManagementService } from '../agent/agent-management-service';
import type { PausedToolService, PendingApprovalEntry } from '../agent/paused-tool-service';
import type { ToolsProviderService } from '../tool/tools-provider-service';
import { ApprovalsTool } from '../tool/first-party-providers/system/tools/approvals-tool';

const INTENT_CLASSIFIER_AGENT_PREFIX = 'voice-intent-classifier';
const INTENT_CLASSIFIER_TTL_MS = 30_000; // 30 seconds TTL
const INTENT_CLASSIFICATION_TIMEOUT_MS = 6_000; // Keep classification snappy to avoid long stalls

/**
 * Known Whisper hallucination patterns that should be ignored without LLM classification.
 * These patterns occur when Whisper receives silence/noise and generates phantom text.
 */
const WHISPER_HALLUCINATION_PATTERNS = [
  // Common English hallucinations on silence
  /^thanks?\s*(for\s*)?(watching|listening|viewing)/i,
  /^(please\s+)?(subscribe|like|comment)/i,
  /^see\s+you\s+(in\s+the\s+)?next\s+(one|video|episode)/i,
  /^(bye|goodbye)\.?$/i,
  /^\[.*\]$/i, // Bracketed text like [Music], [Applause]
  /^♪.*♪$/i, // Music notes
  // Repeating patterns (same phrase 3+ times)
  /(.{5,})\1{2,}/i,
  // Japanese/Chinese repetitive patterns (common Whisper artifacts)
  /([\u3040-\u309F\u30A0-\u30FF\u4E00-\u9FFF]{3,})\1{2,}/,
  // Very short fragments that are likely noise
  /^(um|uh|ah|oh|hmm|mm)\.?$/i,
  // "Thank you" variants
  /^thank\s+you\.?$/i,
];

/**
 * Check if transcription is a known Whisper hallucination
 */
function isWhisperHallucination(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length < 2) return true;

  return WHISPER_HALLUCINATION_PATTERNS.some(pattern => pattern.test(trimmed));
}

/**
 * Possible voice intents
 */
export type VoiceIntent =
  | 'approve' // Approve pending tool
  | 'reject' // Reject pending tool
  | 'approve_all' // Approve all pending tools
  | 'stop' // Stop current session/task
  | 'clarify' // Ask the user to clarify an approval intent
  | 'ignore' // Noise/gibberish to discard (TTS echo, background noise, filler words)
  | 'message'; // Real user speech (triggers barge-in if TTS is playing)

/**
 * Result of voice intent classification
 */
export interface VoiceIntentResult {
  /** The classified intent */
  intent: VoiceIntent;
  /** Confidence level */
  confidence: 'high' | 'medium' | 'low';
  /** Whether the intent was handled (action taken) */
  handled: boolean;
  /** For reject: the reason extracted from speech */
  reason?: string;
  /** Optional follow-up message to forward to the agent after an approval decision */
  followupMessage?: string;
  /** Whether a wake word was detected in the approval utterance */
  wakeWordDetected?: boolean;
  /** The transcription without the wake word */
  strippedTranscription?: string;
  /** Human-readable response to speak back */
  spokenResponse?: string;
  /** Detailed result data */
  result?: any;
  /** Error if classification/handling failed */
  error?: string;
  /** Original transcription */
  transcription: string;
}

/**
 * Unified Voice Intent Handler
 */
export class VoiceIntentHandler {
  private approvalsTool: ApprovalsTool;
  private wakeWordCache = new Map<string, { words: string[]; updatedAt: number }>();
  private static readonly WAKE_WORD_CACHE_TTL_MS = 5 * 60 * 1000;

  constructor(
    private agentManagementService: AgentManagementService,
    private toolApprovalService: PausedToolService,
    private toolsProviderService: ToolsProviderService
  ) {
    this.approvalsTool = new ApprovalsTool(agentManagementService, toolApprovalService);
  }

  /**
   * Check if there are pending approvals for the session
   */
  hasPendingApprovals(sessionId: string): boolean {
    return this.toolApprovalService.listPendingApprovalsForSession(sessionId).length > 0;
  }

  /**
   * Get pending approvals for a session
   */
  getPendingApprovals(sessionId: string): PendingApprovalEntry[] {
    return this.toolApprovalService.listPendingApprovalsForSession(sessionId);
  }

  /**
   * Classify and optionally handle a voice transcription.
   * Uses LLM to classify the intent.
   *
   * @param transcription - The transcribed voice input
   * @param chatSessionId - The chat session ID
   * @param agentId - The agent ID
   * @param options - Additional options
   * @returns Classification result with optional handling
   */
  async classifyIntent(
    transcription: string,
    chatSessionId: string,
    agentId: string,
    options: {
      /** Whether to actually execute the action (vs just classify) */
      execute?: boolean;
      /** Whether this transcription came from an interrupt */
      fromInterrupt?: boolean;
      /** Voice session ID for context */
      voiceSessionId?: string;
      /** Whether TTS is currently playing (helps distinguish echo vs real speech) */
      isTTSPlaying?: boolean;
    } = {}
  ): Promise<VoiceIntentResult> {
    const { execute = true, fromInterrupt = false, voiceSessionId, isTTSPlaying = false } = options;

    // Fast path: Check for known Whisper hallucinations before calling LLM
    if (isWhisperHallucination(transcription)) {
      console.log(
        `🎤 [VoiceIntentHandler] Detected Whisper hallucination, ignoring: "${transcription.substring(0, 50)}..."`
      );
      return {
        intent: 'ignore',
        confidence: 'high',
        handled: true,
        transcription,
        spokenResponse: undefined,
        wakeWordDetected: true,
        strippedTranscription: transcription,
      };
    }

    // Fast path: simple keyword approvals to avoid LLM latency/flakiness
    const hasPending = this.hasPendingApprovals(chatSessionId);
    const pendingCount = hasPending ? this.getPendingApprovals(chatSessionId).length : 0;
    const { wakeWords, hasWakeWordPrefix, strippedText } = hasPending
      ? await this.resolveWakeWordContext(agentId, transcription)
      : {
          wakeWords: [] as string[],
          hasWakeWordPrefix: true,
          strippedText: transcription,
        };
    const wakeWordDetected = wakeWords.length === 0 || hasWakeWordPrefix;
    const lower = strippedText.trim().toLowerCase();
    // Match "approve all" variants including common STT errors:
    // - "approved all" (past tense)
    // - "approve ball" (STT mishearing "all")
    // - "a prove all", "prove all" (STT mishearing "approve")
    // - "approve them all", "approve it all"
    // - "approve all of them/it" (extra filler words)
    const normalized = lower.replace(/[^a-z0-9\s]/g, ' ');
    const tokens = normalized.split(/\s+/).filter(Boolean);
    const approveTokens = new Set(['approve', 'approved', 'approval', 'prove']);
    const allTokens = new Set(['all', 'everything', 'ball']);
    const approveIndex = tokens.findIndex(token => approveTokens.has(token));
    const allIndex = tokens.findIndex(token => allTokens.has(token));
    const isApproveAllTokens =
      approveIndex !== -1 && allIndex !== -1 && Math.abs(allIndex - approveIndex) <= 3;
    const isApproveAllExplicit =
      isApproveAllTokens ||
      /\bapprove(?:d)?\s+(all|everything)\b/.test(lower) ||
      /\bapprove(?:d)?\s+(them|it)\s+all\b/.test(lower) ||
      /\bapprove(?:d)?\s+all\s+of\s+(them|it)\b/.test(lower);
    const isApproveAllFuzzy =
      pendingCount > 1 &&
      (/\bfor approval\b/.test(lower) ||
        /\bapproval all\b/.test(lower) ||
        /\ball approvals\b/.test(lower) ||
        /\bapprove the rest\b/.test(lower) ||
        /\bapprove the remainder\b/.test(lower));
    const isApproveAll =
      isApproveAllExplicit ||
      isApproveAllFuzzy ||
      /\b(approv(e|ed?)\b.{0,20}?(all|everything|ball)|approv(e|ed?) (them|it|em) all|approv(e|ed?) all( of (them|it))?|yes to all|do (it|them) all|go ahead with (all|everything)|prove (all|everything)|approve (everything|all of them|all of it|them all|it all))\b/.test(
        lower
      );
    const isApprove =
      !isApproveAll &&
      (/\b(approved?|approval|yes|yeah|yep|sure|do it|go ahead|ok(ay)?|proceed)\b/.test(lower) ||
        // Common STT errors: "prove", "the prove", "a prove"
        /\b(a?h?,? ?proved?|the prove|a prove)\b/.test(lower));
    const isReject = /\b(no|nah|nope|stop|cancel|reject|don['']t do (it|that)|avoid)\b/.test(lower);

    // Debug logging for approval intent classification
    console.log(`🎯 [VoiceIntent] Classification debug:`, {
      original: transcription.slice(0, 60),
      stripped: strippedText.slice(0, 60),
      lower: lower.slice(0, 60),
      hasPending,
      hasWakeWordPrefix,
      isApproveAll,
      isApprove,
      isReject,
    });

    if (isApproveAll || isApprove || isReject) {
      if (hasPending && wakeWords.length > 0 && !hasWakeWordPrefix) {
        return {
          intent: 'clarify',
          confidence: 'low',
          handled: true,
          transcription,
          spokenResponse: this.getSpokenResponse('clarify'),
          wakeWordDetected,
          strippedTranscription: strippedText,
        };
      }
      const intent: VoiceIntent = isApproveAll ? 'approve_all' : isApprove ? 'approve' : 'reject';
      // Extract a brief reason for reject if present
      let reason: string | undefined;
      let followupMessage: string | undefined;
      if (intent === 'reject') {
        const extracted = this.extractRejectionDetails(strippedText);
        if (extracted) {
          reason = extracted;
          followupMessage = extracted;
        } else {
          const becauseMatch = lower.match(/\b(because|since|as|cause)\s+(.+)/);
          reason = becauseMatch ? becauseMatch[2].trim() : undefined;
          followupMessage = reason;
        }
      }

      const result: VoiceIntentResult = {
        intent,
        confidence: 'high',
        handled: false, // will be set by executeIntent
        transcription,
        reason,
        followupMessage,
        wakeWordDetected,
        strippedTranscription: strippedText,
      };

      if (!hasPending) {
        if (intent === 'approve_all' && execute) {
          return this.executeIntent(result, chatSessionId, agentId);
        }
        return {
          intent: 'message',
          confidence: 'high',
          handled: false,
          transcription,
          wakeWordDetected,
          strippedTranscription: strippedText,
        };
      }

      if (execute) {
        return this.executeIntent(result, chatSessionId, agentId);
      }
      return result;
    }

    if (hasPending && this.shouldClarifyApprovalIntent(strippedText)) {
      return {
        intent: 'clarify',
        confidence: 'low',
        handled: true,
        transcription,
        spokenResponse: this.getSpokenResponse('clarify'),
        wakeWordDetected,
        strippedTranscription: strippedText,
      };
    }

    // Use LLM to classify intent with timeout
    return this.classifyWithLLM(transcription, chatSessionId, agentId, {
      hasPendingApprovals: hasPending,
      fromInterrupt,
      voiceSessionId,
      execute,
      isTTSPlaying,
      wakeWords,
      hasWakeWordPrefix,
    });
  }

  /**
   * Execute the classified intent
   */
  private async executeIntent(
    result: VoiceIntentResult,
    chatSessionId: string,
    agentId: string
  ): Promise<VoiceIntentResult> {
    try {
      switch (result.intent) {
        case 'approve':
        case 'reject':
        case 'approve_all':
          return this.executeApprovalAction(result, chatSessionId, agentId);

        case 'stop':
          // Stop is handled by the caller (voice-websocket-service)
          // Just mark as handled to prevent sending as normal message
          return {
            ...result,
            handled: true,
            spokenResponse: 'Stopping.',
          };

        case 'clarify':
          return {
            ...result,
            handled: true,
            spokenResponse: result.spokenResponse || this.getSpokenResponse('clarify'),
          };

        default:
          return result;
      }
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : String(error);
      console.error(`❌ [VoiceIntentHandler] Error executing intent:`, error);
      return {
        ...result,
        handled: false,
        error: errorMsg,
      };
    }
  }

  /**
   * Execute approval actions directly
   */
  private async executeApprovalAction(
    result: VoiceIntentResult,
    chatSessionId: string,
    agentId: string
  ): Promise<VoiceIntentResult> {
    const action = result.intent as 'approve' | 'reject' | 'approve_all';

    // Build input based on action type (discriminated union requires specific typing)
    type ApprovalsInput =
      | { action: 'approve'; sessionId?: string; reason?: string }
      | { action: 'reject'; sessionId?: string; reason: string }
      | { action: 'approve_all'; sessionId?: string; reason?: string };

    let input: ApprovalsInput;
    if (action === 'reject') {
      input = {
        action: 'reject',
        sessionId: chatSessionId,
        reason: result.reason ?? 'Rejected by voice',
      };
    } else if (action === 'approve_all') {
      input = { action: 'approve_all', sessionId: chatSessionId, reason: result.reason };
    } else {
      input = { action: 'approve', sessionId: chatSessionId, reason: result.reason };
    }

    const toolResult = await this.approvalsTool.execute(input, {
      id: `voice-intent:${chatSessionId}`,
      agentId,
      sessionId: chatSessionId,
    });

    const success = !toolResult.isError;
    const content = toolResult.content as Array<{ type: string; text?: string }> | undefined;
    const responseText = content?.[0]?.type === 'text' ? (content[0].text ?? '') : '';

    return {
      ...result,
      // Mark as handled even on errors so the client gets the response and can clear prompts
      handled: true,
      result: toolResult,
      spokenResponse: success
        ? this.getApprovalSpokenResponse(action, responseText)
        : responseText || `Failed to ${action}.`,
    };
  }

  private getApprovalSpokenResponse(action: string, _responseText: string): string {
    const responseText = _responseText?.trim();
    const condensedResponse = responseText ? responseText.replace(/\s+/g, ' ').trim() : '';
    const actionPrefix =
      action === 'approve' || action === 'approve_all'
        ? '${action:head_nod_yes}'
        : action === 'reject'
          ? '${action:shake_head_no}'
          : '';
    const withPrefix = (message: string) => (actionPrefix ? `${actionPrefix} ${message}` : message);
    const allowToolResponse =
      condensedResponse.length > 0 &&
      condensedResponse.length <= 120 &&
      action !== 'approve' &&
      action !== 'approve_all';
    if (allowToolResponse) {
      return withPrefix(condensedResponse);
    }

    switch (action) {
      case 'approve':
        return withPrefix(
          this.pickRandom([
            "Thanks for approving. I'll continue.",
            "Got it, approved. I'll keep going.",
            'Approved. Thanks. Continuing now.',
            "All set. I'll proceed.",
            'Thanks, approved. Carrying on.',
            'All right, approved. Continuing.',
            "Approved on my end. I'll proceed.",
            'Great, approved. Moving ahead.',
          ])
        );
      case 'reject':
        return withPrefix(
          this.pickRandom([
            "Got it. I won't do that.",
            "Understood. I'll skip that.",
            "Okay, I'll hold off on that.",
            "No problem. I won't proceed with that tool.",
            'Thanks. I will not run that.',
            'Understood. I will stop that.',
            'Okay, I will not do that.',
            "Got it. I'll leave that as is.",
          ])
        );
      case 'approve_all':
        return withPrefix(
          this.pickRandom([
            "Approved all. I'll auto-approve the rest this session.",
            'All approved. Autopilot is on for this session.',
            "Approved everything. I'll keep going without asking again this session.",
            "Approved all pending tools. I'll auto-approve the remainder this session.",
            'Approved all. I will auto-approve the rest in this session.',
            'All approved. I will not ask again this session.',
            'Approved everything. Auto-approvals are on for this session.',
            "Approved all. I'll keep going without more approvals this session.",
          ])
        );
      default:
        return withPrefix('Done.');
    }
  }

  /**
   * Use LLM for complex intent classification with timeout
   */
  private async classifyWithLLM(
    transcription: string,
    chatSessionId: string,
    agentId: string,
    options: {
      hasPendingApprovals: boolean;
      fromInterrupt: boolean;
      voiceSessionId?: string;
      execute: boolean;
      isTTSPlaying?: boolean;
      wakeWords?: string[];
      hasWakeWordPrefix?: boolean;
    }
  ): Promise<VoiceIntentResult> {
    const { hasPendingApprovals, fromInterrupt, execute, isTTSPlaying = false } = options;
    const wakeWordDetected =
      (options.wakeWords?.length ?? 0) === 0 ? true : options.hasWakeWordPrefix === true;

    console.log(
      `🎤 [VoiceIntentHandler] LLM classification for: "${transcription.substring(0, 50)}..." (TTS playing: ${isTTSPlaying})`
    );

    // Wrap the classification in a timeout
    const timeoutPromise = new Promise<VoiceIntentResult>((_, reject) => {
      setTimeout(() => {
        reject(
          new Error(`Intent classification timed out after ${INTENT_CLASSIFICATION_TIMEOUT_MS}ms`)
        );
      }, INTENT_CLASSIFICATION_TIMEOUT_MS);
    });

    try {
      const result = await Promise.race([
        this.classifyWithLLMInternal(transcription, chatSessionId, agentId, options),
        timeoutPromise,
      ]);
      const resultWithWake = {
        ...result,
        wakeWordDetected,
        strippedTranscription: transcription,
      };

      // If LLM returns a non-approval intent while approvals are pending, try a lightweight fallback
      if (
        execute &&
        hasPendingApprovals &&
        !resultWithWake.handled &&
        (resultWithWake.intent === 'message' || resultWithWake.intent === 'ignore')
      ) {
        const fallback = await this.fallbackApprovalIntent(
          transcription,
          chatSessionId,
          resultWithWake
        );
        if (fallback) {
          return fallback;
        }
      }

      if (
        hasPendingApprovals &&
        resultWithWake.intent === 'message' &&
        resultWithWake.confidence !== 'high' &&
        this.shouldClarifyApprovalIntent(transcription)
      ) {
        return {
          intent: 'clarify',
          confidence: resultWithWake.confidence,
          handled: true,
          transcription,
          spokenResponse: this.getSpokenResponse('clarify'),
          wakeWordDetected,
          strippedTranscription: transcription,
        };
      }

      return this.normalizeApprovalIntent(
        transcription,
        resultWithWake,
        hasPendingApprovals,
        options.hasWakeWordPrefix ?? true,
        options.wakeWords ?? []
      );
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : String(error);
      console.error(`❌ [VoiceIntentHandler] Classification failed/timeout:`, errorMsg);

      if (execute && hasPendingApprovals) {
        const fallback = await this.fallbackApprovalIntent(transcription, chatSessionId, {
          intent: 'message',
          confidence: 'low',
          handled: false,
          transcription,
          error: errorMsg,
        });
        if (fallback) {
          return fallback;
        }
      }

      // Default to message on timeout - let the user's speech be processed
      return {
        intent: 'message',
        confidence: 'low',
        handled: false,
        transcription,
        error: errorMsg,
        wakeWordDetected,
        strippedTranscription: transcription,
      };
    }
  }

  /**
   * Internal LLM classification (wrapped by timeout in classifyWithLLM)
   */
  private async classifyWithLLMInternal(
    transcription: string,
    chatSessionId: string,
    agentId: string,
    options: {
      hasPendingApprovals: boolean;
      fromInterrupt: boolean;
      voiceSessionId?: string;
      execute: boolean;
      isTTSPlaying?: boolean;
      wakeWords?: string[];
      hasWakeWordPrefix?: boolean;
    }
  ): Promise<VoiceIntentResult> {
    const { hasPendingApprovals, fromInterrupt, execute, isTTSPlaying = false } = options;

    const intentClassifierId = `${INTENT_CLASSIFIER_AGENT_PREFIX}-${chatSessionId}-${Date.now()}`;

    // Build context for the classifier
    let contextInfo = '';
    if (hasPendingApprovals) {
      const pending = this.getPendingApprovals(chatSessionId);
      const pendingList = pending
        .map((p, i) => `${i + 1}. ${p.displayName || p.toolName}`)
        .join('\n');
      contextInfo += `\nPENDING TOOL APPROVALS:\n${pendingList}\n`;
      if (options.wakeWords && options.wakeWords.length > 0) {
        contextInfo += `\nREQUIRED WAKE WORDS: ${options.wakeWords.join(', ')}\n`;
      }
    }
    if (fromInterrupt) {
      contextInfo += '\nCONTEXT: User interrupted while the AI was processing.\n';
    }
    if (isTTSPlaying) {
      contextInfo += '\nCONTEXT: The assistant is currently speaking (TTS is playing). ';
      contextInfo +=
        'Distinguish between real user speech ("message") and TTS echo/noise ("ignore").\n';
    }

    const intentClassifierConfig: AgentConfig = {
      id: intentClassifierId,
      name: 'Voice Intent Classifier',
      hidden: true,
      // Always include approvals tool so the LLM can execute immediately.
      toolIds: ['p1_approvals'],
      systemPrompt: `You are a voice intent classifier. Analyze the user's voice input and determine their intent.
${contextInfo}
POSSIBLE INTENTS:
- "approve": User wants to approve a pending tool (e.g., "approve", "go ahead", "do it", "yes")
- "reject": User wants to reject a pending tool (e.g., "reject", "don't do that", "cancel", "no") - extract their reason
- "approve_all": User wants to approve all pending tools (e.g., "approve all", "yes to all")
- "stop": User wants to stop/cancel the current task (e.g., "stop", "cancel", "that's enough")
- "ignore": Noise, gibberish, TTS echo, filler words, or speech recognition errors to discard (e.g., "um", "uh", partial words, Whisper hallucinations like "Thank you for watching")
- "message": Real user speech that should be sent to the agent (complete sentences, questions, or statements)

${`If the intent is approve/reject/approve_all, call the p1_approvals tool with the appropriate action.
The sessionId for approvals is: ${chatSessionId}`}

Respond with ONLY a JSON object:
{
  "intent": "approve" | "reject" | "approve_all" | "stop" | "ignore" | "message",
  "confidence": "high" | "medium" | "low",
  "reason": "extracted reason if rejecting"
}

IMPORTANT:
- Only return approve/reject/approve_all if the user explicitly says approve/approved/yes or reject/no/cancel.
- If the user did not include the wake word, return "clarify" instead of approving.
- If the speech is conversational or unrelated, return "message".
- "ignore" = noise, echo, incomplete fragments. "message" = coherent user speech.
- When in doubt between ignore/message, prefer "message" with low confidence.
${hasPendingApprovals ? '- If intent is approve/reject/approve_all, you MUST call p1_approvals tool.' : ''}`,
      providerSettings: {
        chatProvider: 'gemini',
        chatModel: 'gemini-2.0-flash',
      },
    };

    let hiddenAgent: AgentConfig | null = null;

    try {
      hiddenAgent = this.agentManagementService.registerEphemeralAgent(intentClassifierConfig, {
        ttlMs: INTENT_CLASSIFIER_TTL_MS,
      });

      const chatResult = await this.toolsProviderService.executeTool(
        'p1_chat',
        {
          action: 'send_message',
          message: `Classify this voice input: "${transcription}"`,
          agentId: hiddenAgent.id,
          sessionId: 'hidden',
        },
        {
          id: `voice-intent:${chatSessionId}`,
          agentId: hiddenAgent.id,
          sessionId: 'hidden',
        }
      );

      const parsedResult = this.parseLLMResult(chatResult, transcription, execute);

      // If execute is true and the intent is an approval action, execute it
      // The LLM was supposed to call p1_approvals but may not have, so we do it here
      if (
        execute &&
        (parsedResult.intent === 'approve' ||
          parsedResult.intent === 'reject' ||
          parsedResult.intent === 'approve_all')
      ) {
        console.log(`🎤 [VoiceIntentHandler] Executing approval action: ${parsedResult.intent}`);
        return this.executeIntent(parsedResult, chatSessionId, agentId);
      }

      return parsedResult;
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : String(error);
      console.error(`❌ [VoiceIntentHandler] LLM classification failed:`, error);

      // Default to message on error
      return {
        intent: 'message',
        confidence: 'low',
        handled: false,
        transcription,
        error: errorMsg,
        wakeWordDetected: true,
      };
    } finally {
      if (hiddenAgent) {
        this.agentManagementService.unregisterEphemeralAgent(hiddenAgent.id);
      }
    }
  }

  /**
   * Parse LLM classification result
   */
  private parseLLMResult(
    chatResult: CallToolResult,
    transcription: string,
    _execute: boolean
  ): VoiceIntentResult {
    try {
      const content = chatResult.content as Array<{ type: string; text?: string }> | undefined;
      const responseText = content?.[0]?.type === 'text' ? (content[0].text ?? '') : '';

      // Try to extract JSON from response
      const jsonMatch = responseText.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        const parsed = JSON.parse(jsonMatch[0]);
        const intent = parsed.intent || 'message';
        // Don't set handled=true for approval intents - executeIntent will do that
        // Only set handled=true for intents that don't require execution (ignore/clarify)
        const handled = intent === 'ignore' || intent === 'clarify';
        return {
          intent,
          confidence: parsed.confidence || 'medium',
          handled,
          reason: parsed.reason,
          transcription,
          spokenResponse: this.getSpokenResponse(intent, parsed.reason),
        };
      }

      // Couldn't parse - default to message
      return {
        intent: 'message',
        confidence: 'low',
        handled: false,
        transcription,
      };
    } catch (error) {
      return {
        intent: 'message',
        confidence: 'low',
        handled: false,
        transcription,
        error: 'Failed to parse LLM response',
      };
    }
  }

  private getSpokenResponse(intent: VoiceIntent, reason?: string): string {
    switch (intent) {
      case 'approve':
        return this.getApprovalSpokenResponse('approve', '');
      case 'reject':
        return this.getApprovalSpokenResponse(
          'reject',
          reason ? `Tool rejected: ${reason}` : 'Tool rejected.'
        );
      case 'approve_all':
        return this.getApprovalSpokenResponse('approve_all', '');
      case 'stop':
        return 'Stopping.';
      case 'clarify':
        return this.pickRandom([
          'I am not sure if that was an approval. Please say approve, reject, or details.',
          'I did not catch that clearly. Do you want me to approve, reject, or list details?',
          'Please say approve, reject, or details so I can proceed.',
          'I need a clear approve or reject before I continue.',
        ]);
      default:
        return '';
    }
  }

  private normalizeApprovalIntent(
    transcription: string,
    result: VoiceIntentResult,
    hasPendingApprovals: boolean,
    hasWakeWordPrefix: boolean,
    wakeWords: string[]
  ): VoiceIntentResult {
    if (!hasPendingApprovals) {
      return result;
    }

    if (
      result.intent !== 'approve' &&
      result.intent !== 'reject' &&
      result.intent !== 'approve_all'
    ) {
      return result;
    }

    const hasExplicitApproval =
      result.intent === 'approve_all'
        ? this.hasExplicitApproveAllKeyword(transcription)
        : result.intent === 'approve'
          ? this.hasExplicitApproveKeyword(transcription)
          : this.hasExplicitRejectKeyword(transcription);

    if (hasExplicitApproval && (wakeWords.length === 0 || hasWakeWordPrefix)) {
      return result;
    }

    return {
      intent: 'clarify',
      confidence: 'low',
      handled: true,
      transcription,
      spokenResponse: this.getSpokenResponse('clarify'),
      wakeWordDetected: result.wakeWordDetected,
    };
  }

  private extractRejectionDetails(transcription: string): string | undefined {
    const trimmed = transcription.trim();
    if (!trimmed) {
      return undefined;
    }

    const match = trimmed.match(
      /^(?:no|nope|nah|reject|cancel|stop|do not|don't)\b[\s,.;:-]*(.+)$/i
    );
    if (!match || !match[1]) {
      return undefined;
    }

    let remainder = match[1].trim();
    remainder = remainder.replace(/^(do\s+(it|that)|don['’]t\s+do\s+(it|that))\b[\s,.;:-]*/i, '');
    remainder = remainder.replace(/[\s,.;:!?]+$/g, '').trim();

    if (!remainder) {
      return undefined;
    }

    const wordCount = remainder.split(/\s+/).filter(Boolean).length;
    if (wordCount < 3 && remainder.length < 12) {
      return undefined;
    }

    return remainder;
  }

  private hasExplicitApproveAllKeyword(transcription: string): boolean {
    const lower = transcription.trim().toLowerCase();
    return (
      /\bapprove(?:d)?\s+(all|everything)\b/.test(lower) ||
      /\bapprove(?:d)?\s+(them|it)\s+all\b/.test(lower) ||
      /\bapprove(?:d)?\s+all\s+of\s+(them|it)\b/.test(lower) ||
      /\byes to all\b/.test(lower) ||
      /\bapprove the rest\b/.test(lower) ||
      /\bapprove the remainder\b/.test(lower)
    );
  }

  private hasExplicitApproveKeyword(transcription: string): boolean {
    const lower = transcription.trim().toLowerCase();
    return (
      /\b(approve|approved|approval|yes|yeah|yep|sure|do it|go ahead|ok(ay)?|proceed)\b/.test(
        lower
      ) || /\b(a?h?,? ?proved?|the prove|a prove)\b/.test(lower)
    );
  }

  private hasExplicitRejectKeyword(transcription: string): boolean {
    const lower = transcription.trim().toLowerCase();
    return /\b(no|nah|nope|cancel|reject|stop|don['’]t do (it|that)|avoid)\b/.test(lower);
  }

  private async resolveWakeWordContext(
    agentId: string,
    transcription: string
  ): Promise<{
    wakeWords: string[];
    hasWakeWordPrefix: boolean;
    strippedText: string;
  }> {
    const wakeWords = await this.getWakeWords(agentId);
    if (wakeWords.length === 0) {
      return { wakeWords, hasWakeWordPrefix: true, strippedText: transcription };
    }

    const match = this.matchWakeWordOccurrence(transcription, wakeWords);
    if (!match) {
      return { wakeWords, hasWakeWordPrefix: false, strippedText: transcription };
    }

    const strippedText = this.stripWakeWord(transcription, match.start, match.end);
    return {
      wakeWords,
      hasWakeWordPrefix: true,
      strippedText,
    };
  }

  private async getWakeWords(agentId: string): Promise<string[]> {
    const cached = this.wakeWordCache.get(agentId);
    if (cached && Date.now() - cached.updatedAt < VoiceIntentHandler.WAKE_WORD_CACHE_TTL_MS) {
      return cached.words;
    }

    let words: string[] = [];
    try {
      const agent = await this.agentManagementService.getAgent(agentId);
      if (agent) {
        const configured = Array.isArray(agent.wakeWords)
          ? agent.wakeWords.filter(word => typeof word === 'string' && word.trim().length > 0)
          : [];
        if (configured.length > 0) {
          words = configured;
        } else if (typeof agent.name === 'string' && agent.name.trim()) {
          words = [agent.name.trim()];
        }
      }
    } catch {
      // Ignore agent lookup failures; fall back to empty.
    }

    this.wakeWordCache.set(agentId, { words, updatedAt: Date.now() });
    return words;
  }

  private matchWakeWordOccurrence(
    transcription: string,
    wakeWords: string[]
  ): { start: number; end: number } | null {
    const raw = transcription;
    if (!raw.trim()) {
      return null;
    }

    const candidates = wakeWords
      .map(word => word.trim())
      .filter(Boolean)
      .sort((a, b) => b.length - a.length);

    let bestMatch: { start: number; end: number } | null = null;
    for (const candidate of candidates) {
      const escaped = candidate.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const regex = new RegExp(`\\b(?:hey\\s+)?${escaped}\\b`, 'i');
      const match = regex.exec(raw);
      if (!match || match.index === undefined) {
        continue;
      }
      const start = match.index;
      const end = match.index + match[0].length;
      if (!bestMatch || start < bestMatch.start) {
        bestMatch = { start, end };
      }
    }

    return bestMatch;
  }

  private stripWakeWord(transcription: string, start: number, end: number): string {
    const before = transcription.slice(0, start);
    const after = transcription.slice(end);
    return `${before} ${after}`.replace(/\s+/g, ' ').trim();
  }

  private shouldClarifyApprovalIntent(transcription: string): boolean {
    const trimmed = transcription.trim().toLowerCase();
    if (!trimmed) {
      return true;
    }

    const tokens = trimmed.split(/\s+/).filter(Boolean);
    if (tokens.length <= 1 && trimmed.length <= 5) {
      return true;
    }

    const ambiguousTokens = new Set([
      'you',
      'uh',
      'um',
      'huh',
      'hmm',
      'what',
      'wait',
      'hey',
      'hi',
      'hello',
    ]);
    if (tokens.length <= 2 && tokens.every(token => ambiguousTokens.has(token))) {
      return true;
    }

    return false;
  }

  private pickRandom<T>(options: T[]): T {
    return options[Math.floor(Math.random() * options.length)];
  }

  /**
   * Lightweight fallback when LLM classification fails or times out.
   * Uses lenient keyword checks to keep the approval flow moving.
   */
  private async fallbackApprovalIntent(
    transcription: string,
    chatSessionId: string,
    baseResult: VoiceIntentResult
  ): Promise<VoiceIntentResult | null> {
    const lower = transcription.trim().toLowerCase();
    const pendingCount = this.getPendingApprovals(chatSessionId).length;

    const approveAllMatch =
      this.hasExplicitApproveAllKeyword(transcription) ||
      (pendingCount > 1 &&
        (/\bfor approval\b/.test(lower) ||
          /\bapproval all\b/.test(lower) ||
          /\ball approvals\b/.test(lower) ||
          /\bapprove the rest\b/.test(lower) ||
          /\bapprove the remainder\b/.test(lower)));
    const approveMatch = approveAllMatch || this.hasExplicitApproveKeyword(transcription);
    const rejectMatch = this.hasExplicitRejectKeyword(transcription);

    let intent: VoiceIntent | null = null;
    if (approveAllMatch) {
      intent = 'approve_all';
    } else if (approveMatch) {
      intent = 'approve';
    } else if (rejectMatch) {
      intent = 'reject';
    }

    if (!intent) {
      return null;
    }

    return this.executeIntent(
      {
        ...baseResult,
        intent,
        confidence: 'low',
        handled: false,
      },
      chatSessionId,
      'voice-intent-fallback'
    );
  }
}
