/**
 * Voice Interrupt Handler
 *
 * Validates interrupt intents via the intent manager agent.
 * When an audio interrupt is detected (user speaking during processing),
 * this handler runs in the background to determine if the user actually
 * wants to stop/cancel the current session.
 *
 * Design:
 * - Runs asynchronously (doesn't block the main flow)
 * - Uses a lightweight LLM call to classify intent
 * - Only triggers session stop on high-confidence interrupt intent
 */

import type { AgentConfig, CallToolResult } from '@aglit-ai/types';
import type { AgentManagementService } from '../agent/agent-management-service';
import type { ToolsProviderService } from '../tool/tools-provider-service';

const INTERRUPT_CLASSIFIER_AGENT_PREFIX = 'voice-interrupt-classifier';
const INTERRUPT_CLASSIFIER_TTL_MS = 30_000; // 30 seconds TTL

/**
 * Result of interrupt intent validation
 */
export interface InterruptValidationResult {
  /** Whether this is a valid interrupt command */
  isInterrupt: boolean;
  /** Confidence level */
  confidence: 'high' | 'medium' | 'low';
  /** The detected intent */
  intent?: 'stop' | 'cancel' | 'wait' | 'pause' | 'continue' | 'other';
  /** The transcription that was analyzed */
  transcription: string;
  /** Error if validation failed */
  error?: string;
}

// Fast path: keywords that definitely mean interrupt
const INTERRUPT_KEYWORDS = new Set([
  'stop',
  'cancel',
  'abort',
  'quit',
  'exit',
  'end',
  'halt',
  'pause',
  'wait',
  'hold',
  'enough',
  'nevermind',
  'never mind',
  "that's enough",
  'stop it',
  'stop that',
  'hold on',
  'wait a minute',
  'wait a second',
]);

// Fast path: keywords that definitely mean continue (not interrupt)
const CONTINUE_KEYWORDS = new Set([
  'continue',
  'go on',
  'keep going',
  'proceed',
  'go ahead',
  'yes',
  'okay',
  'ok',
]);

/**
 * Voice Interrupt Handler Service
 *
 * Validates whether an audio interrupt represents a genuine stop/cancel command.
 */
export class VoiceInterruptHandler {
  constructor(
    private agentManagementService: AgentManagementService,
    private toolsProviderService: ToolsProviderService
  ) {}

  /**
   * Fast check for obvious interrupt keywords.
   * Returns result if found, null if LLM validation needed.
   */
  private fastKeywordCheck(transcription: string): InterruptValidationResult | null {
    const cleaned = transcription.trim().toLowerCase();

    // Check for interrupt keywords
    for (const keyword of INTERRUPT_KEYWORDS) {
      if (cleaned === keyword || cleaned.includes(keyword)) {
        return {
          isInterrupt: true,
          confidence: 'high',
          intent: this.mapKeywordToIntent(keyword),
          transcription,
        };
      }
    }

    // Check for continue keywords (definitely NOT an interrupt)
    for (const keyword of CONTINUE_KEYWORDS) {
      if (cleaned === keyword || cleaned.includes(keyword)) {
        return {
          isInterrupt: false,
          confidence: 'high',
          intent: 'continue',
          transcription,
        };
      }
    }

    // Need LLM validation
    return null;
  }

  private mapKeywordToIntent(
    keyword: string
  ): 'stop' | 'cancel' | 'wait' | 'pause' | 'continue' | 'other' {
    if (
      ['stop', 'stop it', 'stop that', 'halt', 'end', 'enough', "that's enough"].includes(keyword)
    )
      return 'stop';
    if (['cancel', 'abort', 'quit', 'exit', 'nevermind', 'never mind'].includes(keyword))
      return 'cancel';
    if (['wait', 'hold', 'hold on', 'wait a minute', 'wait a second'].includes(keyword))
      return 'wait';
    if (['pause'].includes(keyword)) return 'pause';
    return 'other';
  }

  /**
   * Validate an interrupt transcription.
   *
   * @param transcription - The transcribed text from the interrupt
   * @param sessionId - The session ID for context
   * @returns Validation result indicating if this is a real interrupt
   */
  async validateInterrupt(
    transcription: string,
    sessionId: string
  ): Promise<InterruptValidationResult> {
    // 1. Fast keyword check first
    const fastResult = this.fastKeywordCheck(transcription);
    if (fastResult) {
      console.log(
        `🎤 [VoiceInterruptHandler] Fast path: ${fastResult.isInterrupt ? 'INTERRUPT' : 'CONTINUE'} - "${transcription}"`
      );
      return fastResult;
    }

    // 2. For ambiguous text, use LLM classification
    console.log(`🎤 [VoiceInterruptHandler] LLM validation needed for: "${transcription}"`);

    const intentClassifierId = `${INTERRUPT_CLASSIFIER_AGENT_PREFIX}-${sessionId}-${Date.now()}`;

    const intentClassifierConfig: AgentConfig = {
      id: intentClassifierId,
      name: 'Interrupt Intent Classifier',
      hidden: true,
      toolIds: [], // No tools needed - just classification
      systemPrompt: `You are an interrupt intent classifier. Your job is to determine if the user's voice input represents an intent to STOP or CANCEL the current AI assistant task.

CONTEXT: The user spoke while the AI was working on a task. You need to determine if they want to interrupt the task.

ANALYZE the transcription and respond with ONLY a JSON object (no markdown, no explanation):
{
  "isInterrupt": boolean,  // true if user wants to stop/cancel/interrupt
  "confidence": "high" | "medium" | "low",
  "intent": "stop" | "cancel" | "wait" | "pause" | "continue" | "question" | "other"
}

GUIDELINES:
- "stop", "cancel", "wait", "hold on", "that's enough" → isInterrupt: true, intent: stop/cancel/wait
- Questions about the task, clarifications → isInterrupt: false, intent: question
- Random speech, background conversation → isInterrupt: false, intent: other
- Affirmations like "yes", "okay", "go ahead" → isInterrupt: false, intent: continue
- Uncertainty or gibberish → isInterrupt: false, confidence: low

IMPORTANT: Only mark isInterrupt: true if you're confident the user wants to stop the current task.
When in doubt, return isInterrupt: false with low confidence.`,
      providerSettings: {
        chatProvider: 'gemini',
        chatModel: 'gemini-2.0-flash', // Fast model for quick classification
      },
    };

    let hiddenAgent: AgentConfig | null = null;

    try {
      // Register ephemeral agent
      hiddenAgent = this.agentManagementService.registerEphemeralAgent(intentClassifierConfig, {
        ttlMs: INTERRUPT_CLASSIFIER_TTL_MS,
      });

      // Execute classification
      const chatResult = await this.toolsProviderService.executeTool(
        'p1_system_chat',
        {
          action: 'send_message',
          message: `Classify this voice input: "${transcription}"`,
          agentId: hiddenAgent.id,
          sessionId: 'hidden',
        },
        {
          id: `voice-interrupt:${sessionId}`,
          agentId: hiddenAgent.id,
          sessionId: 'hidden',
        }
      );

      return this.parseClassificationResult(chatResult, transcription);
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      console.error(`❌ [VoiceInterruptHandler] Classification failed:`, error);

      // On error, default to NOT interrupting (safer)
      return {
        isInterrupt: false,
        confidence: 'low',
        transcription,
        error: errorMessage,
      };
    } finally {
      // Cleanup ephemeral agent
      if (hiddenAgent) {
        this.agentManagementService.unregisterEphemeralAgent(hiddenAgent.id);
      }
    }
  }

  /**
   * Parse the LLM classification result.
   */
  private parseClassificationResult(
    chatResult: CallToolResult,
    transcription: string
  ): InterruptValidationResult {
    const contentArray = Array.isArray(chatResult.content) ? chatResult.content : [];
    const firstContent = contentArray[0] as { type?: string; text?: string } | undefined;
    const resultText = firstContent?.type === 'text' && firstContent?.text ? firstContent.text : '';

    // Try to parse JSON from response
    try {
      // Extract JSON from response (might have markdown wrapper)
      const jsonMatch = resultText.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        const parsed = JSON.parse(jsonMatch[0]);
        return {
          isInterrupt: Boolean(parsed.isInterrupt),
          confidence: parsed.confidence || 'low',
          intent: parsed.intent || 'other',
          transcription,
        };
      }
    } catch {
      // JSON parse failed - fallback to text analysis
    }

    // Fallback: analyze response text
    const lowerText = resultText.toLowerCase();
    const isInterrupt =
      lowerText.includes('"isinterrupt": true') || lowerText.includes('"isinterrupt":true');

    return {
      isInterrupt,
      confidence: 'low',
      intent: 'other',
      transcription,
    };
  }
}
