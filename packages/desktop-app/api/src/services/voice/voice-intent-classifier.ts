/**
 * Voice Intent Classifier
 *
 * Classifies voice transcriptions to determine if they should be processed
 * or filtered out (noise, background conversation, etc.).
 *
 * Uses the configured chat provider for classification with conversation
 * history context. Can also correct ASR errors based on context.
 *
 * Design:
 * - Uses ephemeral agent pattern (like voice-interrupt-handler.ts)
 * - Receives conversation history for context-aware classification
 * - Returns shouldProcess decision + optional ASR correction
 * - Runs asynchronously (doesn't block main flow)
 */

import type { AgentConfig, CallToolResult } from '@aglit-ai/types';
import type { AgentManagementService } from '../agent/agent-management-service';
import type { ToolsProviderService } from '../tool/tools-provider-service';
import type { ChatHistoryEntry } from '../tool/first-party-providers/system/tools/chat-history-service';

const INTENT_CLASSIFIER_AGENT_PREFIX = 'voice-intent-classifier';
const INTENT_CLASSIFIER_TTL_MS = 30_000; // 30 seconds TTL

// ============================================================
// FAST PATH: Keyword-based classification (no LLM needed)
// ============================================================

// Patterns that indicate PROCESS (direct commands/questions)
const PROCESS_PATTERNS = {
  // Questions (what, when, where, who, how, why, which, can, could, would, will, is, are, do, does)
  questions:
    /^(what|when|where|who|how|why|which|can|could|would|will|is|are|do|does|did|have|has|should)\b/i,
  // Commands (open, go, search, find, show, tell, help, create, make, set, get, start, stop, play, pause)
  commands:
    /^(open|go|navigate|search|find|show|tell|help|create|make|set|get|start|play|pause|stop|close|turn|send|read|write|save|delete|remove|add|check|look|list)\b/i,
  // Continuations (yes, no, okay, sure, please, thanks, that, this, the first, the second)
  continuations:
    /^(yes|no|yeah|yep|nope|okay|ok|sure|please|thanks|that|this|the first|the second|the third|first one|second one|do that|go ahead|never ?mind|actually|wait)\b/i,
  // Direct address patterns
  directAddress: /^(hey|hi|hello|excuse me)\b/i,
};

// Patterns that indicate IGNORE (background/noise/other person)
const IGNORE_PATTERNS = {
  // TV/Radio patterns
  tvPatterns:
    /^(previously on|coming up next|and now|stay tuned|we'll be right back|brought to you by|this is|welcome back|tonight on|breaking news|in other news|the stock market|weather forecast|sports update)\b/i,
  // Addressing someone else (Mom, Dad, Honey, Babe, Hey John, etc.)
  addressingOther: /^(mom|dad|honey|babe|sweetie|darling|dear|hey [A-Z][a-z]+|[A-Z][a-z]+,)/,
  // Common phrases to others
  toOtherPerson:
    /\b(grab me|pass me|hand me|get me a|bring me|can you get|where are my|did you see my|have you seen)\b/i,
};

/**
 * Fast path classification using keyword patterns.
 * Returns null if LLM is needed for ambiguous cases.
 */
function fastPathClassify(transcription: string): IntentClassificationResult | null {
  const text = transcription.trim();

  // Check PROCESS patterns
  if (PROCESS_PATTERNS.questions.test(text)) {
    return {
      shouldProcess: true,
      confidence: 'high',
      intent: 'question',
      reason: 'Question pattern detected',
      transcription,
    };
  }

  if (PROCESS_PATTERNS.commands.test(text)) {
    return {
      shouldProcess: true,
      confidence: 'high',
      intent: 'command',
      reason: 'Command pattern detected',
      transcription,
    };
  }

  if (PROCESS_PATTERNS.continuations.test(text)) {
    return {
      shouldProcess: true,
      confidence: 'high',
      intent: 'continuation',
      reason: 'Continuation pattern detected',
      transcription,
    };
  }

  if (PROCESS_PATTERNS.directAddress.test(text)) {
    return {
      shouldProcess: true,
      confidence: 'medium',
      intent: 'command',
      reason: 'Direct address pattern',
      transcription,
    };
  }

  // Check IGNORE patterns
  if (IGNORE_PATTERNS.tvPatterns.test(text)) {
    return {
      shouldProcess: false,
      confidence: 'high',
      intent: 'background',
      reason: 'TV/radio pattern detected',
      transcription,
    };
  }

  if (IGNORE_PATTERNS.addressingOther.test(text)) {
    return {
      shouldProcess: false,
      confidence: 'high',
      intent: 'other_person',
      reason: 'Addressing another person',
      transcription,
    };
  }

  if (IGNORE_PATTERNS.toOtherPerson.test(text)) {
    return {
      shouldProcess: false,
      confidence: 'high',
      intent: 'other_person',
      reason: 'Request to another person',
      transcription,
    };
  }

  // Ambiguous - need LLM
  return null;
}

/**
 * Result of intent classification
 */
export interface IntentClassificationResult {
  /** Whether this transcription should be processed */
  shouldProcess: boolean;
  /** Confidence level */
  confidence: 'high' | 'medium' | 'low';
  /** The detected intent category */
  intent:
    | 'command'
    | 'question'
    | 'continuation'
    | 'noise'
    | 'background'
    | 'other_person'
    | 'gibberish'
    | 'other';
  /** Corrected text if ASR made errors (based on conversation context) */
  correctedText?: string;
  /** Brief explanation for debugging */
  reason?: string;
  /** The original transcription */
  transcription: string;
  /** Classification latency in ms */
  latencyMs?: number;
  /** Error if classification failed */
  error?: string;
}

/**
 * Context for classification
 */
export interface IntentClassifierContext {
  /** The transcribed text to classify */
  transcription: string;
  /** Recent conversation history for context */
  conversationHistory: ChatHistoryEntry[];
  /** Session ID for the current chat */
  sessionId: string;
  /** Agent ID */
  agentId: string;
  /** Agent name (for detecting direct address) */
  agentName?: string;
  /** Whether this is a noisy environment (affects classification threshold) */
  noisyEnvironment?: boolean;
}

/**
 * Format conversation history for the classifier prompt
 */
function formatHistoryForClassifier(history: ChatHistoryEntry[], limit: number = 10): string {
  if (history.length === 0) {
    return '(no previous conversation)';
  }

  // Take last N entries
  const recent = history.slice(-limit);

  return recent
    .map(entry => {
      const role =
        entry.role === 'user' ? 'User' : entry.role === 'assistant' ? 'Assistant' : entry.role;
      // Truncate long messages
      const content =
        entry.content.length > 200 ? entry.content.slice(0, 200) + '...' : entry.content;
      return `${role}: ${content}`;
    })
    .join('\n');
}

/**
 * Build the classifier system prompt
 */
function buildClassifierPrompt(agentName?: string, noisyEnvironment?: boolean): string {
  const agentNameHint = agentName
    ? `The assistant's name is "${agentName}". Direct address includes variations like "hey ${agentName}", "${agentName}", etc.`
    : '';

  const noiseHint = noisyEnvironment
    ? `\nNOTE: This is a noisy environment. Be more lenient with unclear speech that seems directed at the assistant.`
    : '';

  return `You are a voice intent classifier for a continuous listening assistant.

Your job is to determine if transcribed speech should be PROCESSED by the assistant or IGNORED.

${agentNameHint}${noiseHint}

PROCESS (shouldProcess: true) if the speech is:
- A direct question ("what time is it", "how do I...")
- A command ("open youtube", "create a reminder")
- A continuation of the conversation ("yes", "do that", "the second one")
- Clearly directed at the assistant

IGNORE (shouldProcess: false) if the speech is:
- Background noise transcribed as speech
- TV/radio/music playing in the background
- User talking to someone else ("hey can you grab me water")
- Gibberish or fragments that don't make sense
- System sounds or non-speech audio

ASR CORRECTION:
If you determine shouldProcess: true AND the transcription seems like an ASR error based on conversation context, provide the correctedText.
Example: If conversation mentions "Slack" and user says "open slacker", correct to "open Slack".

Respond with ONLY a JSON object (no markdown, no explanation):
{
  "shouldProcess": boolean,
  "confidence": "high" | "medium" | "low",
  "intent": "command" | "question" | "continuation" | "noise" | "background" | "other_person" | "gibberish" | "other",
  "correctedText": "optional - only if ASR needs correction based on context",
  "reason": "brief 5-10 word explanation"
}`;
}

/**
 * Voice Intent Classifier Service
 *
 * Determines whether voice transcriptions should be processed or filtered.
 */
export class VoiceIntentClassifier {
  constructor(
    private agentManagementService: AgentManagementService,
    private toolsProviderService: ToolsProviderService
  ) {}

  /**
   * Classify a voice transcription.
   *
   * @param context - Classification context including transcription and history
   * @returns Classification result
   */
  async classifyIntent(context: IntentClassifierContext): Promise<IntentClassificationResult> {
    const startTime = Date.now();
    const { transcription, conversationHistory, sessionId, agentId, agentName, noisyEnvironment } =
      context;

    // Skip empty transcriptions
    if (!transcription || !transcription.trim()) {
      return {
        shouldProcess: false,
        confidence: 'high',
        intent: 'gibberish',
        reason: 'Empty transcription',
        transcription,
        latencyMs: Date.now() - startTime,
      };
    }

    // FAST PATH: Try keyword-based classification first (no LLM call needed)
    const fastResult = fastPathClassify(transcription);
    if (fastResult) {
      fastResult.latencyMs = Date.now() - startTime;
      console.log(
        `🎤 [VoiceIntentClassifier] FAST PATH: ${fastResult.shouldProcess ? 'PROCESS' : 'IGNORE'} ` +
          `(${fastResult.latencyMs}ms): "${transcription}" → ${fastResult.intent} (${fastResult.reason})`
      );
      return fastResult;
    }

    // SLOW PATH: Use LLM for ambiguous cases
    const intentClassifierId = `${INTENT_CLASSIFIER_AGENT_PREFIX}-${sessionId}-${Date.now()}`;

    // Build the classification prompt with conversation history
    const historyText = formatHistoryForClassifier(conversationHistory);
    const systemPrompt = buildClassifierPrompt(agentName, noisyEnvironment);

    const intentClassifierConfig: AgentConfig = {
      id: intentClassifierId,
      name: 'Voice Intent Classifier',
      hidden: true,
      toolIds: [], // No tools needed - just classification
      systemPrompt,
      // Use configured provider settings (will inherit from parent or use defaults)
      providerSettings: {
        chatProvider: 'gemini',
        chatModel: 'gemini-2.0-flash', // Fast model for classification
      },
    };

    let hiddenAgent: AgentConfig | null = null;

    try {
      // Register ephemeral agent
      hiddenAgent = this.agentManagementService.registerEphemeralAgent(intentClassifierConfig, {
        ttlMs: INTENT_CLASSIFIER_TTL_MS,
      });

      // Build the classification request
      const classificationRequest = `CONVERSATION HISTORY:
${historyText}

NEW TRANSCRIPTION TO CLASSIFY:
"${transcription}"

Classify this transcription.`;

      // Execute classification
      const chatResult = await this.toolsProviderService.executeTool(
        'p1_system_chat',
        {
          action: 'send_message',
          message: classificationRequest,
          agentId: hiddenAgent.id,
          sessionId: 'hidden',
        },
        {
          id: `voice-intent:${sessionId}`,
          agentId: hiddenAgent.id,
          sessionId: 'hidden',
        }
      );

      const result = this.parseClassificationResult(chatResult, transcription);
      result.latencyMs = Date.now() - startTime;

      console.log(
        `🎤 [VoiceIntentClassifier] ${result.shouldProcess ? 'PROCESS' : 'IGNORE'} ` +
          `(${result.confidence}, ${result.latencyMs}ms): "${transcription}" → ${result.intent}` +
          (result.correctedText ? ` [corrected: "${result.correctedText}"]` : '') +
          (result.reason ? ` (${result.reason})` : '')
      );

      return result;
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      console.error(`❌ [VoiceIntentClassifier] Classification failed:`, error);

      // On error, default to PROCESSING (fail open - don't lose valid input)
      return {
        shouldProcess: true,
        confidence: 'low',
        intent: 'other',
        transcription,
        latencyMs: Date.now() - startTime,
        error: errorMessage,
        reason: 'Classification error - defaulting to process',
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
  ): IntentClassificationResult {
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
          shouldProcess: Boolean(parsed.shouldProcess),
          confidence: parsed.confidence || 'low',
          intent: parsed.intent || 'other',
          correctedText: parsed.correctedText || undefined,
          reason: parsed.reason || undefined,
          transcription,
        };
      }
    } catch {
      // JSON parse failed - fallback to text analysis
    }

    // Fallback: analyze response text for keywords
    const lowerText = resultText.toLowerCase();
    const shouldProcess =
      lowerText.includes('"shouldprocess": true') ||
      lowerText.includes('"shouldprocess":true') ||
      lowerText.includes('should process') ||
      lowerText.includes('process: true');

    return {
      shouldProcess,
      confidence: 'low',
      intent: 'other',
      transcription,
      reason: 'Fallback parsing',
    };
  }
}
