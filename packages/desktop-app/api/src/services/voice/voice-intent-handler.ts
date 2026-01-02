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
import type { ToolApprovalService, PendingApprovalEntry } from '../agent/tool-approval-service';
import type { ToolsProviderService } from '../tool/tools-provider-service';
import { ApprovalsTool } from '../tool/first-party-providers/system/tools/approvals-tool';

const INTENT_CLASSIFIER_AGENT_PREFIX = 'voice-intent-classifier';
const INTENT_CLASSIFIER_TTL_MS = 30_000; // 30 seconds TTL

/**
 * Possible voice intents
 */
export type VoiceIntent =
  | 'approve' // Approve pending tool
  | 'reject' // Reject pending tool
  | 'approve_all' // Approve all pending tools
  | 'stop' // Stop current session/task
  | 'ignore' // Noise/gibberish to discard (TTS echo, background noise, filler words)
  | 'message'; // Normal message (not a command)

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

  constructor(
    private agentManagementService: AgentManagementService,
    private toolApprovalService: ToolApprovalService,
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
    } = {}
  ): Promise<VoiceIntentResult> {
    const { execute = true, fromInterrupt = false, voiceSessionId } = options;
    const hasPending = this.hasPendingApprovals(chatSessionId);

    // Use LLM to classify intent
    return this.classifyWithLLM(transcription, chatSessionId, agentId, {
      hasPendingApprovals: hasPending,
      fromInterrupt,
      voiceSessionId,
      execute,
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
          return this.executeApprovalAction(result, chatSessionId);

        case 'stop':
          // Stop is handled by the caller (voice-websocket-service)
          // Just mark as handled to prevent sending as normal message
          return {
            ...result,
            handled: true,
            spokenResponse: 'Stopping.',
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
    chatSessionId: string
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
      agentId: 'voice-intent-handler',
      sessionId: chatSessionId,
    });

    const success = !toolResult.isError;
    const content = toolResult.content as Array<{ type: string; text?: string }> | undefined;
    const responseText = content?.[0]?.type === 'text' ? (content[0].text ?? '') : '';

    return {
      ...result,
      handled: success,
      result: toolResult,
      spokenResponse: success
        ? this.getApprovalSpokenResponse(action, responseText)
        : `Failed to ${action}.`,
    };
  }

  private getApprovalSpokenResponse(action: string, _responseText: string): string {
    switch (action) {
      case 'approve':
        return 'Tool approved.';
      case 'reject':
        return 'Tool rejected.';
      case 'approve_all':
        return 'All tools approved.';
      default:
        return 'Done.';
    }
  }

  /**
   * Use LLM for complex intent classification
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
    }
  ): Promise<VoiceIntentResult> {
    const { hasPendingApprovals, fromInterrupt, execute } = options;

    console.log(
      `🎤 [VoiceIntentHandler] LLM classification for: "${transcription.substring(0, 50)}..."`
    );

    const intentClassifierId = `${INTENT_CLASSIFIER_AGENT_PREFIX}-${chatSessionId}-${Date.now()}`;

    // Build context for the classifier
    let contextInfo = '';
    if (hasPendingApprovals) {
      const pending = this.getPendingApprovals(chatSessionId);
      const pendingList = pending
        .map((p, i) => `${i + 1}. ${p.displayName || p.toolName}`)
        .join('\n');
      contextInfo += `\nPENDING TOOL APPROVALS:\n${pendingList}\n`;
    }
    if (fromInterrupt) {
      contextInfo += '\nCONTEXT: User interrupted while the AI was processing.\n';
    }

    const intentClassifierConfig: AgentConfig = {
      id: intentClassifierId,
      name: 'Voice Intent Classifier',
      hidden: true,
      toolIds: hasPendingApprovals ? ['p1_approvals'] : [],
      systemPrompt: `You are a voice intent classifier. Analyze the user's voice input and determine their intent.
${contextInfo}
POSSIBLE INTENTS:
- "approve": User wants to approve a pending tool (e.g., "yes", "go ahead", "do it")
- "reject": User wants to reject a pending tool (e.g., "no", "don't do that") - extract their reason
- "approve_all": User wants to approve all pending tools (e.g., "approve all", "yes to all")
- "stop": User wants to stop/cancel the current task (e.g., "stop", "cancel", "that's enough")
- "ignore": Noise, gibberish, filler words, or speech recognition errors to discard (e.g., "um", "uh", Whisper hallucinations like "Thank you for watching")
- "message": User is saying something meaningful that should be sent to the agent

${
  hasPendingApprovals
    ? `If the intent is approve/reject/approve_all, call the p1_approvals tool with the appropriate action.
The sessionId for approvals is: ${chatSessionId}`
    : ''
}

Respond with ONLY a JSON object:
{
  "intent": "approve" | "reject" | "approve_all" | "stop" | "ignore" | "message",
  "confidence": "high" | "medium" | "low",
  "reason": "extracted reason if rejecting"
}

IMPORTANT:
- Speech recognition may have errors (e.g., "to prove" = "approve"). Infer intent from context.
- When in doubt, classify as "message" with low confidence.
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

      return this.parseLLMResult(chatResult, transcription, execute);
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
        return {
          intent: parsed.intent || 'message',
          confidence: parsed.confidence || 'medium',
          handled: chatResult.isError !== true && parsed.intent !== 'message',
          reason: parsed.reason,
          transcription,
          spokenResponse: this.getSpokenResponse(parsed.intent, parsed.reason),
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
        return 'Tool approved.';
      case 'reject':
        return reason ? `Tool rejected: ${reason}` : 'Tool rejected.';
      case 'approve_all':
        return 'All tools approved.';
      case 'stop':
        return 'Stopping.';
      default:
        return '';
    }
  }
}
