/**
 * Unified Voice Intent Handler
 *
 * Deterministic approval handling only:
 * - If there is a pending approval and speech explicitly matches approve keywords -> approve
 * - Otherwise -> reject with the utterance as rejection reason
 *
 * No hidden intent-classifier agent or LLM fallback is used.
 */

import type { AgentManagementService } from '../agent/agent-management-service';
import type { PausedToolService, PendingApprovalEntry } from '../agent/paused-tool-service';
import type { ToolsProviderService } from '../tool/tools-provider-service';
import type { SystemSettingsService } from '../system-settings-service';
import { ApprovalsTool } from '../tool/first-party-providers/system/tools/approvals-tool';
import { extractRejectionReason, getApprovalIntentMatch } from './voice-approval-keywords';

const WAKE_WORD_BYPASS_INTENTS: Record<string, VoiceIntent> = {
  approve: 'approve',
  reject: 'reject',
  'do not approve': 'reject',
  'dont approve': 'reject',
};

/**
 * Known Whisper hallucination patterns that should be ignored without intent routing.
 */
const WHISPER_HALLUCINATION_PATTERNS = [
  /^thanks?\s*(for\s*)?(watching|listening|viewing)/i,
  /^(please\s+)?(subscribe|like|comment)/i,
  /^see\s+you\s+(in\s+the\s+)?next\s+(one|video|episode)/i,
  /^(bye|goodbye)\.?$/i,
  /^\[.*\]$/i,
  /^♪.*♪$/i,
  /(.{5,})\1{2,}/i,
  /([\u3040-\u309F\u30A0-\u30FF\u4E00-\u9FFF]{3,})\1{2,}/,
  /^(um|uh|ah|oh|hmm|mm)\.?$/i,
  /^thank\s+you\.?$/i,
];

function isWhisperHallucination(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length < 2) return true;
  return WHISPER_HALLUCINATION_PATTERNS.some(pattern => pattern.test(trimmed));
}

export type VoiceIntent = 'approve' | 'reject' | 'stop' | 'ignore' | 'message';

export interface VoiceIntentResult {
  intent: VoiceIntent;
  confidence: 'high' | 'medium' | 'low';
  handled: boolean;
  reason?: string;
  followupMessage?: string;
  wakeWordDetected?: boolean;
  strippedTranscription?: string;
  spokenResponse?: string;
  result?: any;
  error?: string;
  transcription: string;
}

export class VoiceIntentHandler {
  private approvalsTool: ApprovalsTool;
  private wakeWordCache = new Map<string, { words: string[]; updatedAt: number }>();
  private static readonly WAKE_WORD_CACHE_TTL_MS = 5 * 60 * 1000;

  constructor(
    private agentManagementService: AgentManagementService,
    private toolApprovalService: PausedToolService,
    private _toolsProviderService: ToolsProviderService,
    private systemSettingsService?: SystemSettingsService
  ) {
    this.approvalsTool = new ApprovalsTool(
      agentManagementService,
      toolApprovalService,
      systemSettingsService
    );
  }

  hasPendingApprovals(sessionId: string): boolean {
    return this.toolApprovalService.listPendingApprovalsForSession(sessionId).length > 0;
  }

  getPendingApprovals(sessionId: string): PendingApprovalEntry[] {
    return this.toolApprovalService.listPendingApprovalsForSession(sessionId);
  }

  async classifyIntent(
    transcription: string,
    chatSessionId: string,
    agentId: string,
    options: {
      execute?: boolean;
      fromInterrupt?: boolean;
      voiceSessionId?: string;
      isTTSPlaying?: boolean;
      language?: string;
    } = {}
  ): Promise<VoiceIntentResult> {
    const { execute = true, language } = options;

    const hasPending = this.hasPendingApprovals(chatSessionId);

    // No pending approvals: do not run approval intent routing.
    if (!hasPending) {
      if (isWhisperHallucination(transcription)) {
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

      return {
        intent: 'message',
        confidence: 'low',
        handled: false,
        transcription,
        wakeWordDetected: true,
        strippedTranscription: transcription,
      };
    }

    const { wakeWords, hasWakeWordPrefix, strippedText } = await this.resolveWakeWordContext(
      agentId,
      transcription
    );
    const wakeWordDetected = wakeWords.length === 0 || hasWakeWordPrefix;

    const bypassIntent = this.getWakeWordBypassIntent(strippedText, language);
    const approvalMatch = getApprovalIntentMatch(strippedText, language);
    const isApprove =
      bypassIntent === 'approve' ||
      (approvalMatch.approve === true && approvalMatch.reject !== true);

    const intent: VoiceIntent = isApprove ? 'approve' : 'reject';

    let reason: string | undefined;
    let followupMessage: string | undefined;
    if (intent === 'reject') {
      reason =
        extractRejectionReason(strippedText, language) ||
        strippedText.trim() ||
        'Rejected by voice';
      followupMessage = reason;
    }

    const result: VoiceIntentResult = {
      intent,
      confidence: 'high',
      handled: false,
      transcription,
      reason,
      followupMessage,
      spokenResponse:
        intent === 'reject' && reason ? this.getSpokenResponse(intent, reason) : undefined,
      wakeWordDetected,
      strippedTranscription: strippedText,
    };

    if (!execute) {
      return result;
    }

    return this.executeIntent(result, chatSessionId, agentId);
  }

  private async executeIntent(
    result: VoiceIntentResult,
    chatSessionId: string,
    agentId: string
  ): Promise<VoiceIntentResult> {
    try {
      switch (result.intent) {
        case 'approve':
        case 'reject':
          return this.executeApprovalAction(result, chatSessionId, agentId);

        case 'stop':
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

  private async executeApprovalAction(
    result: VoiceIntentResult,
    chatSessionId: string,
    agentId: string
  ): Promise<VoiceIntentResult> {
    const action = result.intent as 'approve' | 'reject';

    const pendingEntries = this.getPendingApprovals(chatSessionId);
    const pendingEntry =
      pendingEntries.length > 0 ? pendingEntries[pendingEntries.length - 1] : undefined;

    type ApprovalsInput =
      | { action: 'approve'; sessionId?: string; reason?: string }
      | { action: 'reject'; sessionId?: string; reason: string };

    let input: ApprovalsInput;
    if (action === 'reject') {
      input = {
        action: 'reject',
        sessionId: chatSessionId,
        reason: result.reason ?? 'Rejected by voice',
      };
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

    const fallbackResponse = success
      ? this.getApprovalSpokenResponse(action, responseText, pendingEntry)
      : responseText || `Failed to ${action}.`;

    return {
      ...result,
      handled: true,
      result: toolResult,
      spokenResponse: result.spokenResponse || fallbackResponse,
    };
  }

  private getApprovalSpokenResponse(
    action: string,
    _responseText: string,
    pendingEntry?: PendingApprovalEntry
  ): string {
    const actionPrefix =
      action === 'approve'
        ? '${action:head_nod_yes}'
        : action === 'reject'
          ? '${action:shake_head_no}'
          : '';
    const withPrefix = (message: string) => (actionPrefix ? `${actionPrefix} ${message}` : message);

    switch (action) {
      case 'approve': {
        const toolReason =
          typeof pendingEntry?.arguments?.x_aglit_ai_tool_reason === 'string'
            ? pendingEntry.arguments.x_aglit_ai_tool_reason.trim()
            : '';
        if (toolReason) {
          return withPrefix(toolReason);
        }
        return withPrefix('Thanks! Proceeding now.');
      }

      case 'reject':
        return withPrefix("Got it. I won't do that.");

      default:
        return withPrefix('Done.');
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
      case 'stop':
        return 'Stopping.';
      default:
        return '';
    }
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

  private getWakeWordBypassIntent(transcription: string, language?: string): VoiceIntent | null {
    const normalized = transcription
      .trim()
      .toLowerCase()
      .replace(/[.!?,]+$/g, '')
      .replace(/['’]/g, '')
      .replace(/\s+/g, ' ');

    if (WAKE_WORD_BYPASS_INTENTS[normalized]) {
      return WAKE_WORD_BYPASS_INTENTS[normalized] ?? null;
    }

    const match = getApprovalIntentMatch(normalized, language);
    if (match.approve && !match.reject) {
      return 'approve';
    }
    if (match.reject && !match.approve) {
      return 'reject';
    }
    return null;
  }
}
