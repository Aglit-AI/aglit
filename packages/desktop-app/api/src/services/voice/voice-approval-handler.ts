/**
 * Voice Approval Handler
 *
 * Handles voice-based tool approval by spawning a hidden intent-classifier agent.
 * When pending tool approvals exist for a session, this handler intercepts voice
 * transcriptions and routes them through a specialized agent that can:
 * - Approve pending tools
 * - Reject pending tools with a reason
 * - Approve all pending tools at once
 *
 * The intent classifier agent only has access to the p1_approvals tool,
 * preventing it from executing any other actions.
 */

import type { AgentConfig, CallToolResult } from '@aglit-ai/types';
import type { AgentManagementService } from '../agent/agent-management-service';
import type { ToolApprovalService, PendingApprovalEntry } from '../agent/tool-approval-service';
import type { ToolsProviderService } from '../tool/tools-provider-service';
import { ApprovalsTool } from '../tool/first-party-providers/system/tools/approvals-tool';

const INTENT_CLASSIFIER_AGENT_PREFIX = 'voice-approval-intent-classifier';
const INTENT_CLASSIFIER_TTL_MS = 60_000; // 1 minute TTL for ephemeral agent

/**
 * Normalize common voice transcription errors for approval commands.
 * STT models often mishear "approve" as similar-sounding words.
 */
function normalizeApprovalTranscription(text: string): string {
  let normalized = text;

  // Common mistranscriptions of "approve"
  const approvePatterns = [
    /\bto prove\b/gi, // "To prove all" → "Approve all"
    /\bim prove\b/gi, // "Im prove" → "Approve"
    /\ba prove\b/gi, // "A prove" → "Approve"
    /\bimprove\b(?!\s+(?:the|this|it|my|your|our))/gi, // "Improve" when not followed by article
  ];

  for (const pattern of approvePatterns) {
    normalized = normalized.replace(pattern, 'approve');
  }

  // Common mistranscriptions of "reject"
  const rejectPatterns = [
    /\bre-?ject\b/gi, // hyphenated version
  ];

  for (const pattern of rejectPatterns) {
    normalized = normalized.replace(pattern, 'reject');
  }

  if (normalized !== text) {
    console.log(`🎤 [VoiceApproval] Normalized transcription: "${text}" → "${normalized}"`);
  }

  return normalized;
}

/**
 * Result of voice approval handling
 */
export interface VoiceApprovalResult {
  /** Whether the transcription was handled as an approval command */
  handled: boolean;
  /** The action that was taken (if handled) */
  action?: 'approve' | 'reject' | 'approve_all' | 'list' | 'unknown';
  /** Human-readable message to speak back to the user */
  spokenResponse?: string;
  /** Detailed result data */
  result?: any;
  /** Error message if handling failed */
  error?: string;
}

/**
 * Voice Approval Handler Service
 *
 * Manages the intent classification flow for voice-based tool approvals.
 */
export class VoiceApprovalHandler {
  private approvalsTool: ApprovalsTool;

  constructor(
    private agentManagementService: AgentManagementService,
    private toolApprovalService: ToolApprovalService,
    private toolsProviderService: ToolsProviderService
  ) {
    // Create the approvals tool instance
    this.approvalsTool = new ApprovalsTool(agentManagementService, toolApprovalService);
  }

  /**
   * Check if there are pending approvals for the session that might need voice handling.
   */
  hasPendingApprovals(sessionId: string): boolean {
    const pending = this.toolApprovalService.listPendingApprovalsForSession(sessionId);
    return pending.length > 0;
  }

  /**
   * Get pending approvals for the session.
   */
  getPendingApprovals(sessionId: string): PendingApprovalEntry[] {
    return this.toolApprovalService.listPendingApprovalsForSession(sessionId);
  }

  /**
   * Handle a voice transcription for potential approval commands.
   *
   * This method:
   * 1. Checks for pending approvals for the session
   * 2. If pending, creates a hidden intent-classifier agent
   * 3. Sends the transcription to the agent for classification
   * 4. The agent uses p1_approvals tool to execute the appropriate action
   * 5. Returns the result to indicate if the approval was handled
   *
   * @param voiceSessionId - The voice WebSocket session ID
   * @param transcription - The transcribed voice input
   * @param chatSessionId - The chat session ID with pending approvals
   * @param agentId - The agent ID that has pending approvals
   * @returns VoiceApprovalResult indicating if and how the transcription was handled
   */
  async handleVoiceApproval(
    voiceSessionId: string,
    transcription: string,
    chatSessionId: string,
    agentId: string
  ): Promise<VoiceApprovalResult> {
    // 1. Check for pending approvals
    const pendingApprovals = this.toolApprovalService.listPendingApprovalsForSession(chatSessionId);

    if (pendingApprovals.length === 0) {
      return { handled: false };
    }

    // 2. Normalize common transcription errors
    const normalizedTranscription = normalizeApprovalTranscription(transcription);

    console.log(
      `🎤 [VoiceApprovalHandler] Processing voice approval for session ${chatSessionId}`,
      {
        pendingCount: pendingApprovals.length,
        transcription: normalizedTranscription.substring(0, 100),
      }
    );

    // 3. Create hidden intent classifier agent
    const intentClassifierId = `${INTENT_CLASSIFIER_AGENT_PREFIX}-${voiceSessionId}`;

    const pendingToolsList = pendingApprovals
      .map((p, i) => `${i + 1}. ${p.displayName || p.toolName} (ID: ${p.id})`)
      .join('\n');

    const intentClassifierConfig: AgentConfig = {
      id: intentClassifierId,
      name: 'Voice Approval Intent Classifier',
      hidden: true,
      toolIds: ['p1_approvals'],
      systemPrompt: `You are a voice intent classifier for tool approvals. Your ONLY job is to interpret the user's voice command and call the appropriate p1_approvals action.

CURRENT PENDING APPROVALS:
${pendingToolsList}

INSTRUCTIONS:
1. Analyze the user's voice input to determine their intent
2. Call the appropriate p1_approvals action:
   - If they want to APPROVE (e.g., "yes", "approve", "go ahead", "do it", "okay", "proceed"):
     → Call p1_approvals with action: "approve"
   - If they want to REJECT (e.g., "no", "reject", "don't do that", "cancel", "stop"):
     → Call p1_approvals with action: "reject" and extract their reason
   - If they want to APPROVE ALL (e.g., "approve all", "yes to all", "approve everything"):
     → Call p1_approvals with action: "approve_all"
   - If they ask what's pending (e.g., "what tools?", "what's waiting?", "list pending"):
     → Call p1_approvals with action: "list"

3. Extract any reason from their speech:
   - "reject it because it's dangerous" → reason: "it's dangerous"
   - "no, I don't want to navigate there" → reason: "I don't want to navigate there"

4. If the intent is unclear, default to action: "list" to show what's pending

IMPORTANT:
- You MUST call p1_approvals - do not just respond with text
- The sessionId for the pending approvals is: ${chatSessionId}
- Only use the p1_approvals tool, nothing else`,
      providerSettings: {
        chatProvider: 'gemini', // Use gemini for fast response
        chatModel: 'gemini-2.5-flash', // Flash model for quick classification
      },
    };

    let hiddenAgent: AgentConfig | null = null;

    try {
      // 4. Register ephemeral agent
      hiddenAgent = this.agentManagementService.registerEphemeralAgent(intentClassifierConfig, {
        ttlMs: INTENT_CLASSIFIER_TTL_MS,
      });

      console.log(`🎤 [VoiceApprovalHandler] Created hidden agent: ${hiddenAgent.id}`);

      // 5. Execute chat with hidden agent
      // We use the p1_system_chat tool to send the normalized transcription to the intent classifier
      const chatResult = await this.toolsProviderService.executeTool(
        'p1_system_chat',
        {
          action: 'send_message',
          message: normalizedTranscription,
          agentId: hiddenAgent.id,
          sessionId: 'hidden', // Use hidden session to skip history
        },
        {
          id: `voice-approval:${voiceSessionId}`,
          agentId: hiddenAgent.id,
          sessionId: 'hidden',
        }
      );

      console.log(`🎤 [VoiceApprovalHandler] Intent classifier response:`, chatResult);

      // 6. Parse the result and generate spoken response
      return this.parseIntentClassifierResult(chatResult, pendingApprovals);
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      console.error(`❌ [VoiceApprovalHandler] Error handling voice approval:`, error);

      return {
        handled: false,
        error: errorMessage,
        spokenResponse: `Sorry, I couldn't process that approval command. ${errorMessage}`,
      };
    } finally {
      // 7. Cleanup ephemeral agent
      if (hiddenAgent) {
        this.agentManagementService.unregisterEphemeralAgent(hiddenAgent.id);
        console.log(`🎤 [VoiceApprovalHandler] Cleaned up hidden agent: ${hiddenAgent.id}`);
      }
    }
  }

  /**
   * Directly process an approval action without going through the LLM.
   * Useful for simple commands like "yes" or "no" that don't need classification.
   */
  async processDirectApproval(
    sessionId: string,
    action: 'approve' | 'reject' | 'approve_all',
    reason?: string
  ): Promise<VoiceApprovalResult> {
    try {
      // Build the appropriate input based on action type
      let input: Record<string, unknown>;
      if (action === 'reject') {
        input = { action, reason: reason || 'User rejected via voice', sessionId };
      } else {
        input = { action, reason, sessionId };
      }

      const result = await this.approvalsTool.execute(input as any, {
        id: `voice-approval-${Date.now()}`,
        agentId: 'voice-approval',
        sessionId,
      });

      const resultData = (result as any)?._meta?.result;
      const success = resultData?.success === true;

      let spokenResponse: string;
      if (action === 'approve') {
        spokenResponse = success
          ? `Approved ${resultData?.toolName || 'the tool'}.`
          : `Failed to approve: ${resultData?.message || 'unknown error'}`;
      } else if (action === 'reject') {
        spokenResponse = success
          ? `Rejected ${resultData?.toolName || 'the tool'}. ${reason ? `Reason: ${reason}` : ''}`
          : `Failed to reject: ${resultData?.message || 'unknown error'}`;
      } else {
        spokenResponse = success
          ? `Approved all ${resultData?.approvedCount || 0} pending tools.`
          : `Failed to approve all: ${resultData?.message || 'unknown error'}`;
      }

      return {
        handled: true,
        action,
        spokenResponse,
        result: resultData,
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      return {
        handled: false,
        error: errorMessage,
        spokenResponse: `Sorry, I couldn't ${action} the tool. ${errorMessage}`,
      };
    }
  }

  /**
   * Parse the result from the intent classifier agent.
   */
  private parseIntentClassifierResult(
    chatResult: CallToolResult,
    pendingApprovals: PendingApprovalEntry[]
  ): VoiceApprovalResult {
    // The intent classifier should have called p1_approvals, which would have
    // executed the approval/rejection. We need to determine what happened.

    const resultMeta = (chatResult as any)?._meta;
    // Extract text from result content - handle different content formats
    const contentArray = Array.isArray(chatResult.content) ? chatResult.content : [];
    const firstContent = contentArray[0] as { type?: string; text?: string } | undefined;
    const resultText = firstContent?.type === 'text' && firstContent?.text ? firstContent.text : '';

    // Check if there was an error
    if (chatResult.isError) {
      return {
        handled: false,
        error: resultText || 'Unknown error from intent classifier',
        spokenResponse: 'Sorry, I had trouble understanding that command.',
      };
    }

    // Try to extract the action from the result
    // The p1_approvals tool should have been called, look for its output
    let action: VoiceApprovalResult['action'] = 'unknown';
    let spokenResponse = '';

    // Parse the text response to determine what happened
    const lowerText = resultText.toLowerCase();

    if (lowerText.includes('approved all') || lowerText.includes('approve_all')) {
      action = 'approve_all';
      const match = resultText.match(/approved\s+(\d+)/i);
      const count = match ? match[1] : pendingApprovals.length;
      spokenResponse = `Approved all ${count} pending tools.`;
    } else if (lowerText.includes('approved') || lowerText.includes('"action":"approve"')) {
      action = 'approve';
      // Try to extract tool name
      const toolMatch =
        resultText.match(/approved\s+tool[:\s]+([^.]+)/i) ||
        resultText.match(/toolName["\s:]+([^"]+)/i);
      const toolName = toolMatch
        ? toolMatch[1].trim()
        : pendingApprovals[0]?.displayName || 'the tool';
      spokenResponse = `Approved ${toolName}.`;
    } else if (lowerText.includes('rejected') || lowerText.includes('"action":"reject"')) {
      action = 'reject';
      const toolMatch =
        resultText.match(/rejected\s+tool[:\s]+([^.]+)/i) ||
        resultText.match(/toolName["\s:]+([^"]+)/i);
      const toolName = toolMatch
        ? toolMatch[1].trim()
        : pendingApprovals[0]?.displayName || 'the tool';
      const reasonMatch = resultText.match(/reason[:\s]+([^.]+)/i);
      const reason = reasonMatch ? reasonMatch[1].trim() : '';
      spokenResponse = `Rejected ${toolName}.${reason ? ` Reason: ${reason}` : ''}`;
    } else if (lowerText.includes('pending approval') || lowerText.includes('"action":"list"')) {
      action = 'list';
      const count = pendingApprovals.length;
      if (count === 0) {
        spokenResponse = 'No pending tool approvals.';
      } else if (count === 1) {
        spokenResponse = `One pending approval: ${pendingApprovals[0].displayName || pendingApprovals[0].toolName}. Say yes to approve or no to reject.`;
      } else {
        spokenResponse = `${count} pending approvals. ${pendingApprovals.map(p => p.displayName || p.toolName).join(', ')}. Say yes to approve, no to reject, or approve all.`;
      }
    } else {
      // Couldn't determine the action
      spokenResponse =
        "I'm not sure what you want to do. Say approve, reject, or list pending tools.";
    }

    return {
      handled: action !== 'unknown',
      action,
      spokenResponse,
      result: resultMeta?.result,
    };
  }
}
