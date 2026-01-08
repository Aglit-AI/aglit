import type { CallToolResult } from '@aglit-ai/types';
import { randomUUID } from 'crypto';

import { BaseTool } from '../../base-tool';
import type { ToolExecutionContext } from '../../../tool-provider-types';
import {
  invokeSession,
  getActiveProviderInvocations,
} from '../../../../chat/chat-orchestrator-service';

/**
 * Emulate voice input by injecting text as if it was spoken and transcribed.
 * This bypasses the actual audio pipeline (microphone -> VAD -> Whisper)
 * and directly sends text to the chat session.
 *
 * Useful for:
 * - Testing voice features without physical microphone
 * - Automating voice-based workflows in testing
 * - Debugging voice intent classification
 * - E2E tests for voice mode
 */
export class EmulateVoiceInputTool extends BaseTool {
  get id(): string {
    return 'p1_system_emulate_voice_input';
  }

  get description(): string {
    return `Inject text as if it was spoken through the microphone and transcribed by Whisper.
This bypasses the actual audio pipeline and directly sends text to the voice/chat session.
Useful for testing voice features, debugging intent classification, and E2E tests.`;
  }

  get shortDescription(): string {
    return 'Emulate voice input for testing';
  }

  get categories(): string[] {
    return ['System', 'Debug', 'Voice'];
  }

  get autoExecute(): boolean {
    // Requires approval since it can trigger actions
    return false;
  }

  /**
   * Find an active session to target
   */
  private findActiveSession(
    preferredSessionId?: string,
    preferredAgentId?: string
  ): { sessionId: string; agentId: string } | null {
    const invocations = getActiveProviderInvocations();

    // If preferred session is specified and active, use it
    if (preferredSessionId) {
      const matching = invocations.find(inv => inv.sessionId === preferredSessionId);
      if (matching && matching.sessionId && matching.agentId) {
        return { sessionId: matching.sessionId, agentId: matching.agentId };
      }
    }

    // If preferred agent is specified, find most recent session for that agent
    if (preferredAgentId) {
      const matching = invocations
        .filter(inv => inv.agentId === preferredAgentId && inv.sessionId)
        .sort((a, b) => (b.startTime || 0) - (a.startTime || 0))[0];
      if (matching && matching.sessionId && matching.agentId) {
        return { sessionId: matching.sessionId, agentId: matching.agentId };
      }
    }

    // Fall back to most recent active session
    if (invocations.length > 0) {
      const mostRecent = invocations
        .filter(inv => inv.sessionId && inv.agentId)
        .sort((a, b) => (b.startTime || 0) - (a.startTime || 0))[0];
      if (mostRecent) {
        return { sessionId: mostRecent.sessionId!, agentId: mostRecent.agentId! };
      }
    }

    return null;
  }

  async execute(
    args: Record<string, unknown>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const text = args.text;
    if (typeof text !== 'string' || text.trim().length === 0) {
      return this.createErrorResult('text parameter is required and must be a non-empty string', {
        windowId: 'system',
      });
    }

    const preferredSessionId = typeof args.sessionId === 'string' ? args.sessionId : undefined;
    const preferredAgentId = typeof args.agentId === 'string' ? args.agentId : context?.agentId;
    const treatAsVoiceCommand = args.treatAsVoiceCommand !== false; // Default to true

    // Find target session
    let targetSession = this.findActiveSession(preferredSessionId, preferredAgentId);

    // If no active session, try to use context's session/agent
    if (!targetSession && context?.sessionId && context?.agentId) {
      targetSession = {
        sessionId: context.sessionId,
        agentId: context.agentId,
      };
    }

    // If still no target, we need at least an agent ID to start a new session
    if (!targetSession) {
      if (!preferredAgentId) {
        return this.createErrorResult(
          'No active session found and no agentId provided. Please specify an agentId or ensure there is an active chat session.',
          { windowId: 'system' }
        );
      }

      // Create a new session
      targetSession = {
        sessionId: `emulated-${randomUUID().slice(0, 8)}`,
        agentId: preferredAgentId,
      };
    }

    const { sessionId, agentId } = targetSession;

    try {
      // Use invokeSession to send the text as if it was voice input
      const streamId = `voice-emulate-${randomUUID().slice(0, 8)}`;

      const success = await invokeSession({
        agentId,
        sessionId,
        query: text.trim(),
        voiceMode: treatAsVoiceCommand, // This affects how the message is processed
        streamId,
        recordUserMessage: true,
        suppressUserMessageLog: false,
      });

      if (!success) {
        return this.createErrorResult(
          `Failed to send emulated voice input to session ${sessionId}`,
          { windowId: 'system', sessionId, agentId }
        );
      }

      return this.createSuccessResult(
        {
          sessionId,
          agentId,
          text: text.trim(),
          voiceMode: treatAsVoiceCommand,
          streamId,
        },
        'system',
        `Successfully emulated voice input: "${text.trim().slice(0, 50)}${text.length > 50 ? '...' : ''}"\n\nSent to session: ${sessionId}\nAgent: ${agentId}\nVoice mode: ${treatAsVoiceCommand}`
      );
    } catch (error) {
      return this.createErrorResult(
        `Failed to emulate voice input: ${error instanceof Error ? error.message : String(error)}`,
        { windowId: 'system', sessionId, agentId }
      );
    }
  }
}
