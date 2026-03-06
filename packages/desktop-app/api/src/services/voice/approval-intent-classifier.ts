import type { CallToolResult } from '@aglit-ai/types';
import { APPROVAL_INTENT_CLASSIFIER_AGENT_ID } from '../agent/system-agents';
import type { ToolsProviderService } from '../tool/tools-provider-service';
import { getApprovalIntentMatch } from './voice-approval-keywords';

export type ApprovalIntentAction = 'approve' | 'reject' | 'unknown';

export type ApprovalIntentClassification = {
  action: ApprovalIntentAction;
  confidence: 'high' | 'medium' | 'low';
  source: 'regex' | 'llm' | 'fallback';
  reason?: string;
};

type ClassifyApprovalIntentOptions = {
  sessionId: string;
  message: string;
  language?: string;
  pendingToolName?: string;
  pendingToolArgs?: Record<string, unknown>;
};

function extractTextContent(result: CallToolResult): string {
  const content = Array.isArray(result.content) ? result.content : [];
  const firstText = content.find(
    item =>
      item &&
      typeof item === 'object' &&
      'type' in item &&
      (item as { type?: string }).type === 'text' &&
      typeof (item as { text?: unknown }).text === 'string'
  ) as { text: string } | undefined;
  return firstText?.text ?? '';
}

function normalizeConfidence(value: unknown): 'high' | 'medium' | 'low' {
  const normalized = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (normalized === 'high' || normalized === 'medium' || normalized === 'low') {
    return normalized;
  }
  return 'medium';
}

function parseAction(value: unknown): ApprovalIntentAction | null {
  const normalized = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (normalized === 'approve') {
    return 'approve';
  }
  if (normalized === 'reject') {
    return 'reject';
  }
  if (normalized === 'unknown') {
    return 'unknown';
  }
  return null;
}

function buildClassifierPrompt(options: ClassifyApprovalIntentOptions): string {
  const toolName = options.pendingToolName || 'unknown_tool';
  const toolArgs = options.pendingToolArgs ? JSON.stringify(options.pendingToolArgs) : '{}';

  return `You are classifying a user reply while a tool approval is pending.

Return ONLY strict JSON with this schema:
{
  "action": "approve" | "reject" | "unknown",
  "confidence": "high" | "medium" | "low",
  "reason": "short reason"
}

Rules:
- Choose "approve" ONLY if the user clearly consents to run the pending tool now.
- Choose "reject" for denial, correction, or alternate instruction.
- Choose "unknown" for acknowledgements/chitchat/ambiguous text that does not clearly approve or reject.
- If user asks to do something else, that is a rejection with their instruction as reason.
- Do not add markdown or extra keys.

Pending tool name: ${toolName}
Pending tool args: ${toolArgs}
User utterance: "${options.message}"`;
}

export class ApprovalIntentClassifier {
  constructor(private readonly toolsProviderService: ToolsProviderService | null) {}

  public async classify(
    options: ClassifyApprovalIntentOptions
  ): Promise<ApprovalIntentClassification> {
    const message = String(options.message || '').trim();
    if (!message) {
      return {
        action: 'unknown',
        confidence: 'low',
        source: 'fallback',
        reason: 'No actionable approval intent',
      };
    }

    const match = getApprovalIntentMatch(message, options.language);
    if (match.approve && !match.reject) {
      return { action: 'approve', confidence: 'high', source: 'regex' };
    }
    if (match.reject && !match.approve) {
      return {
        action: 'reject',
        confidence: 'high',
        source: 'regex',
        reason: message,
      };
    }

    if (!this.toolsProviderService) {
      return {
        action: 'reject',
        confidence: 'low',
        source: 'fallback',
        reason: message,
      };
    }

    try {
      const result = await this.toolsProviderService.executeTool(
        'p1_chat',
        {
          action: 'send_message',
          message: buildClassifierPrompt(options),
          agentId: APPROVAL_INTENT_CLASSIFIER_AGENT_ID,
          await_response: true,
        },
        {
          id: `approval-intent:${options.sessionId}`,
          agentId: APPROVAL_INTENT_CLASSIFIER_AGENT_ID,
          sessionId: 'hidden',
        }
      );

      const parsed = this.parseResponse(result);
      if (parsed) {
        if (parsed.action === 'approve' || parsed.action === 'unknown') {
          return parsed;
        }
        return {
          action: 'reject',
          confidence: parsed.confidence,
          source: parsed.source,
          reason: message,
        };
      }
    } catch (error) {
      console.warn(
        '⚠️ [ApprovalIntentClassifier] LLM classification failed, defaulting to reject:',
        error instanceof Error ? error.message : error
      );
    }

    return {
      action: 'reject',
      confidence: 'low',
      source: 'fallback',
      reason: message,
    };
  }

  private parseResponse(result: CallToolResult): ApprovalIntentClassification | null {
    const responseText = extractTextContent(result);
    if (!responseText) {
      return null;
    }

    try {
      const jsonMatch = responseText.match(/\{[\s\S]*\}/);
      if (!jsonMatch) {
        return null;
      }
      const parsed = JSON.parse(jsonMatch[0]) as {
        action?: unknown;
        confidence?: unknown;
        reason?: unknown;
      };
      const action = parseAction(parsed.action);
      if (!action) {
        return null;
      }
      const reason =
        typeof parsed.reason === 'string' && parsed.reason.trim().length > 0
          ? parsed.reason.trim()
          : undefined;
      return {
        action,
        confidence: normalizeConfidence(parsed.confidence),
        source: 'llm',
        reason,
      };
    } catch {
      return null;
    }
  }
}
