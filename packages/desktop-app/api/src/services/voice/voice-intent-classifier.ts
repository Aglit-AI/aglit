/**
 * Voice Intent Classifier
 *
 * Processes voice transcriptions to:
 * 1. Determine if the speech is directed at the assistant
 * 2. Correct ASR errors based on conversation context
 * 3. Return the corrected text (or empty string if not directed at us)
 *
 * Key behavior:
 * - ALWAYS returns `processedText` - the corrected text user meant to say
 * - Returns empty string if speech is noise, background, or directed at someone else
 * - Uses LLM for ASR correction with conversation context
 *
 * Design:
 * - Uses ephemeral agent pattern (like voice-interrupt-handler.ts)
 * - Receives conversation history for context-aware processing
 * - Fast path filters obvious noise/background patterns
 * - LLM path for ASR correction and ambiguous cases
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

// ============================================================
// UTTERANCE COMPLETENESS: Detect if speech seems complete or mid-sentence
// ============================================================

// Patterns that suggest INCOMPLETE utterance (user paused mid-sentence)
const INCOMPLETE_PATTERNS = {
  // Trailing filler words/particles (user is thinking)
  fillers: /\b(um|uh|like|so|and|but|or|because|if|when|that|the|a|an)\s*$/i,
  // Command without object (e.g., "go to" without destination)
  partialCommand:
    /\b(go to|open|search for|search|find|show me|show|take me to|navigate to|look up|look for)\s*$/i,
  // Trailing preposition (incomplete phrase)
  trailingPrep: /\b(to|for|with|in|on|at|from|about|of)\s*$/i,
  // Trailing conjunction
  trailingConj: /\b(and|or|but|then|also)\s*$/i,
  // Very short (1-2 words) non-continuation phrases might be incomplete
  // (handled separately in checkCompleteness)
};

// Patterns that suggest COMPLETE utterance
const COMPLETE_PATTERNS = {
  // Ends with proper punctuation (from STT)
  punctuated: /[.!?]$/,
  // Short complete phrases
  shortComplete:
    /^(yes|no|yeah|yep|nope|okay|ok|sure|thanks|stop|cancel|never ?mind|go ahead|do it|that's? (it|all|fine)|done|correct|right)\s*$/i,
  // Questions (complete thought)
  question: /\?$/,
};

/**
 * Check if an utterance appears complete or incomplete.
 * Returns 'complete', 'incomplete', or 'uncertain'.
 */
function checkCompleteness(transcription: string): 'complete' | 'incomplete' | 'uncertain' {
  const text = transcription.trim();
  const wordCount = text.split(/\s+/).length;

  // Check COMPLETE patterns first
  if (COMPLETE_PATTERNS.punctuated.test(text)) {
    return 'complete';
  }
  if (COMPLETE_PATTERNS.shortComplete.test(text)) {
    return 'complete';
  }
  if (COMPLETE_PATTERNS.question.test(text)) {
    return 'complete';
  }

  // Check INCOMPLETE patterns
  if (INCOMPLETE_PATTERNS.fillers.test(text)) {
    return 'incomplete';
  }
  if (INCOMPLETE_PATTERNS.partialCommand.test(text)) {
    return 'incomplete';
  }
  if (INCOMPLETE_PATTERNS.trailingPrep.test(text)) {
    return 'incomplete';
  }
  if (INCOMPLETE_PATTERNS.trailingConj.test(text)) {
    return 'incomplete';
  }

  // Very short phrases (1-2 words) that aren't known complete phrases are uncertain
  if (wordCount <= 2 && !COMPLETE_PATTERNS.shortComplete.test(text)) {
    return 'uncertain';
  }

  // Longer phrases without incomplete markers are likely complete
  if (wordCount >= 4) {
    return 'complete';
  }

  return 'uncertain';
}

/**
 * Fast path acceptance for obvious direct commands/questions.
 * Returns result with processedText = transcription for PROCESS patterns.
 * Returns null for ambiguous cases that need LLM.
 */
function fastPathAccept(transcription: string): IntentClassificationResult | null {
  const text = transcription.trim();
  const completeness = checkCompleteness(text);

  // Direct commands (open, search, find, etc.)
  if (PROCESS_PATTERNS.commands.test(text)) {
    return {
      processedText: text,
      shouldProcess: true,
      confidence: 'high',
      intent: 'command',
      reason: 'Command pattern detected',
      transcription,
      completeness,
    };
  }

  // Questions (what, where, how, etc.)
  if (PROCESS_PATTERNS.questions.test(text)) {
    return {
      processedText: text,
      shouldProcess: true,
      confidence: 'high',
      intent: 'question',
      reason: 'Question pattern detected',
      transcription,
      completeness,
    };
  }

  // Continuations (yes, no, okay, etc.)
  if (PROCESS_PATTERNS.continuations.test(text)) {
    return {
      processedText: text,
      shouldProcess: true,
      confidence: 'high',
      intent: 'continuation',
      reason: 'Continuation pattern detected',
      transcription,
      completeness,
    };
  }

  // Direct address patterns (hey, hi, hello)
  if (PROCESS_PATTERNS.directAddress.test(text)) {
    return {
      processedText: text,
      shouldProcess: true,
      confidence: 'high',
      intent: 'other',
      reason: 'Greeting/direct address',
      transcription,
      completeness,
    };
  }

  // Check if text is a clear, complete sentence (3+ words, ends with punctuation)
  const words = text.split(/\s+/);
  if (words.length >= 3 && /[.!?]$/.test(text)) {
    return {
      processedText: text,
      shouldProcess: true,
      confidence: 'medium',
      intent: 'other',
      reason: 'Complete sentence',
      transcription,
      completeness: 'complete',
    };
  }

  // Not an obvious accept - might need LLM
  return null;
}

/**
 * Fast path rejection for obvious noise/background patterns.
 * Returns result with empty processedText for IGNORE patterns.
 * Returns null to force LLM processing for everything else (needed for ASR correction).
 */
function fastPathReject(transcription: string): IntentClassificationResult | null {
  const text = transcription.trim();

  // Fast rejection for obvious IGNORE patterns - no LLM needed
  if (IGNORE_PATTERNS.tvPatterns.test(text)) {
    return {
      processedText: '', // Empty = ignore
      shouldProcess: false,
      confidence: 'high',
      intent: 'background',
      reason: 'TV/radio pattern detected',
      transcription,
      completeness: 'complete',
    };
  }

  if (IGNORE_PATTERNS.addressingOther.test(text)) {
    return {
      processedText: '', // Empty = ignore
      shouldProcess: false,
      confidence: 'high',
      intent: 'other_person',
      reason: 'Addressing another person',
      transcription,
      completeness: 'complete',
    };
  }

  if (IGNORE_PATTERNS.toOtherPerson.test(text)) {
    return {
      processedText: '', // Empty = ignore
      shouldProcess: false,
      confidence: 'high',
      intent: 'other_person',
      reason: 'Request to another person',
      transcription,
      completeness: 'complete',
    };
  }

  // Everything else needs LLM for ASR correction
  return null;
}

/**
 * Result of intent classification
 */
export interface IntentClassificationResult {
  /**
   * The processed text - what the user actually meant to say.
   * - Contains the ASR-corrected transcription if directed at the assistant
   * - Empty string if speech is noise, background, or not directed at us
   *
   * This is the PRIMARY field to use. If processedText is empty, ignore the transcription.
   */
  processedText: string;
  /** Whether this transcription should be processed (convenience: processedText.length > 0) */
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
  /** @deprecated Use processedText instead */
  correctedText?: string;
  /** Brief explanation for debugging */
  reason?: string;
  /** The original transcription from STT */
  transcription: string;
  /** Classification latency in ms */
  latencyMs?: number;
  /** Error if classification failed */
  error?: string;
  /** Whether the utterance appears complete or user may continue speaking */
  completeness: 'complete' | 'incomplete' | 'uncertain';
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

  return `You are a voice processor for a continuous listening assistant.

Your job is to:
1. Determine if the speech is directed at the assistant
2. Correct any ASR (speech recognition) errors based on conversation context
3. Return the corrected text the user MEANT to say

${agentNameHint}${noiseHint}

DIRECT AT ASSISTANT if the speech is:
- A direct question ("what time is it", "how do I...")
- A command ("open youtube", "go to yahoo", "create a reminder")
- A continuation of the conversation ("yes", "do that", "the second one")
- Clearly directed at the assistant

NOT DIRECTED AT ASSISTANT if the speech is:
- Background noise transcribed as speech
- TV/radio/music playing in the background
- User talking to someone else ("hey can you grab me water")
- Gibberish or fragments that don't make sense

ASR CORRECTION (ALWAYS DO THIS):
Speech recognition often makes errors. Based on the conversation context, correct the text.
Examples:
- "ya who" → "yahoo" (common phonetic error)
- "you too" → "YouTube" (if context suggests video/streaming)
- "open slacker" → "open Slack" (if Slack was mentioned)
- "go to read it" → "go to Reddit"
- Merge split words: "face book" → "Facebook"
- Fix homophones based on context

Respond with ONLY a JSON object (no markdown, no explanation):
{
  "processedText": "the corrected text user meant to say, or empty string if not directed at assistant",
  "intent": "command" | "question" | "continuation" | "noise" | "background" | "other_person" | "gibberish" | "other",
  "confidence": "high" | "medium" | "low",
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
        processedText: '', // Empty = nothing to process
        shouldProcess: false,
        confidence: 'high',
        intent: 'gibberish',
        reason: 'Empty transcription',
        transcription,
        latencyMs: Date.now() - startTime,
        completeness: 'complete',
      };
    }

    // FAST PATH: Reject obvious noise/background patterns (no LLM needed)
    const rejectResult = fastPathReject(transcription);
    if (rejectResult) {
      rejectResult.latencyMs = Date.now() - startTime;
      console.log(
        `🎤 [VoiceIntentClassifier] FAST REJECT: ` +
          `(${rejectResult.latencyMs}ms): "${transcription}" → ${rejectResult.intent} (${rejectResult.reason})`
      );
      return rejectResult;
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

      // Execute classification (await_response: true = synchronous, waits for LLM response)
      const chatResult = await this.toolsProviderService.executeTool(
        'p1_chat',
        {
          action: 'send_message',
          message: classificationRequest,
          agentId: hiddenAgent.id,
          await_response: true, // Wait for the response instead of fire-and-forget
        },
        {
          id: `voice-intent:${sessionId}`,
          agentId: hiddenAgent.id,
          sessionId: '', // No session - will create a new hidden one
        }
      );

      const result = this.parseClassificationResult(chatResult, transcription);
      result.latencyMs = Date.now() - startTime;

      console.log(
        `🎤 [VoiceIntentClassifier] ${result.processedText ? 'PROCESS' : 'IGNORE'} ` +
          `(${result.confidence}, ${result.latencyMs}ms): "${transcription}"` +
          (result.processedText ? ` → "${result.processedText}"` : '') +
          ` [${result.intent}]` +
          (result.reason ? ` (${result.reason})` : '')
      );

      return result;
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      console.error(`❌ [VoiceIntentClassifier] Classification failed:`, error);

      // On error, default to PROCESSING (fail open - don't lose valid input)
      // Use the original transcription as processedText since we can't correct it
      return {
        processedText: transcription.trim(), // Fail open - use original text
        shouldProcess: true,
        confidence: 'low',
        intent: 'other',
        transcription,
        latencyMs: Date.now() - startTime,
        error: errorMessage,
        reason: 'Classification error - defaulting to process',
        completeness: checkCompleteness(transcription),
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
   *
   * Expected JSON format from LLM:
   * {
   *   "processedText": "corrected text or empty string",
   *   "intent": "command" | "question" | etc.,
   *   "confidence": "high" | "medium" | "low",
   *   "reason": "brief explanation"
   * }
   */
  private parseClassificationResult(
    chatResult: CallToolResult,
    transcription: string
  ): IntentClassificationResult {
    const contentArray = Array.isArray(chatResult.content) ? chatResult.content : [];
    const firstContent = contentArray[0] as { type?: string; text?: string } | undefined;
    const resultText = firstContent?.type === 'text' && firstContent?.text ? firstContent.text : '';
    const completeness = checkCompleteness(transcription);

    // Try to parse JSON from response
    try {
      // Extract JSON from response (might have markdown wrapper)
      const jsonMatch = resultText.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        const parsed = JSON.parse(jsonMatch[0]);

        // processedText is the primary field - derive shouldProcess from it
        const processedText =
          typeof parsed.processedText === 'string' ? parsed.processedText.trim() : '';

        return {
          processedText,
          shouldProcess: processedText.length > 0,
          confidence: parsed.confidence || 'medium',
          intent: parsed.intent || 'other',
          correctedText: processedText || undefined, // @deprecated - backwards compat
          reason: parsed.reason || undefined,
          transcription,
          completeness,
        };
      }
    } catch {
      // JSON parse failed - fallback to text analysis
    }

    // Fallback: LLM didn't return valid JSON
    // Default to processing with original text (fail open)
    console.warn(
      `⚠️ [VoiceIntentClassifier] Failed to parse LLM response, using original text: ${resultText.slice(0, 100)}`
    );

    return {
      processedText: transcription.trim(), // Fail open - use original text
      shouldProcess: true,
      confidence: 'low',
      intent: 'other',
      transcription,
      reason: 'Fallback parsing - LLM response invalid',
      completeness,
    };
  }
}

/**
 * Quick completeness check for external use (e.g., utterance buffering).
 * Re-exported for use by voice-websocket-service.
 */
export { checkCompleteness };
