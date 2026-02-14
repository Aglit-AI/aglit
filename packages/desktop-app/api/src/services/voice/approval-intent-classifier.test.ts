/// <reference types="jest" />
/** @jest-environment node */

import type { CallToolResult } from '@aglit-ai/types';
import { APPROVAL_INTENT_CLASSIFIER_AGENT_ID } from '../agent/system-agents';
import type { ToolsProviderService } from '../tool/tools-provider-service';
import { ApprovalIntentClassifier } from './approval-intent-classifier';

function textResult(text: string): CallToolResult {
  return {
    isError: false,
    content: [{ type: 'text', text }],
  };
}

describe('ApprovalIntentClassifier', () => {
  it('uses regex fast path for explicit approve', async () => {
    const executeTool = jest.fn();
    const classifier = new ApprovalIntentClassifier({
      executeTool,
    } as unknown as ToolsProviderService);

    const result = await classifier.classify({
      sessionId: 'session-1',
      message: 'approve',
      language: 'en',
      pendingToolName: 'p1_custom',
    });

    expect(result).toEqual({
      action: 'approve',
      confidence: 'high',
      source: 'regex',
    });
    expect(executeTool).not.toHaveBeenCalled();
  });

  it('uses regex fast path for explicit reject and preserves full message as reason', async () => {
    const executeTool = jest.fn();
    const classifier = new ApprovalIntentClassifier({
      executeTool,
    } as unknown as ToolsProviderService);

    const reason = 'no use meshy instead';
    const result = await classifier.classify({
      sessionId: 'session-1',
      message: reason,
      language: 'en',
      pendingToolName: 'p1_custom',
    });

    expect(result).toEqual({
      action: 'reject',
      confidence: 'high',
      source: 'regex',
      reason,
    });
    expect(executeTool).not.toHaveBeenCalled();
  });

  it('uses LLM fallback when regex is inconclusive', async () => {
    const executeTool = jest
      .fn()
      .mockResolvedValue(
        textResult('{"action":"reject","confidence":"high","reason":"Use meshy instead"}')
      );
    const classifier = new ApprovalIntentClassifier({
      executeTool,
    } as unknown as ToolsProviderService);

    const result = await classifier.classify({
      sessionId: 'session-2',
      message: 'Use meshy instead',
      language: 'en',
      pendingToolName: 'p1_custom',
      pendingToolArgs: { action: 'execute', toolName: 'custom_web_chatgpt' },
    });

    expect(executeTool).toHaveBeenCalledWith(
      'p1_chat',
      expect.objectContaining({
        action: 'send_message',
        agentId: APPROVAL_INTENT_CLASSIFIER_AGENT_ID,
        await_response: true,
      }),
      expect.objectContaining({
        agentId: APPROVAL_INTENT_CLASSIFIER_AGENT_ID,
        sessionId: 'hidden',
      })
    );
    expect(result).toEqual({
      action: 'reject',
      confidence: 'high',
      source: 'llm',
      reason: 'Use meshy instead',
    });
  });

  it('falls back to reject with utterance when LLM response is invalid', async () => {
    const executeTool = jest.fn().mockResolvedValue(textResult('not json'));
    const classifier = new ApprovalIntentClassifier({
      executeTool,
    } as unknown as ToolsProviderService);

    const message = 'please choose best option';
    const result = await classifier.classify({
      sessionId: 'session-3',
      message,
      language: 'en',
      pendingToolName: 'p1_custom',
    });

    expect(result).toEqual({
      action: 'reject',
      confidence: 'low',
      source: 'fallback',
      reason: message,
    });
  });

  it('maps ambiguous LLM result to reject with original utterance', async () => {
    const executeTool = jest
      .fn()
      .mockResolvedValue(
        textResult('{"action":"unknown","confidence":"medium","reason":"Acknowledgement only"}')
      );
    const classifier = new ApprovalIntentClassifier({
      executeTool,
    } as unknown as ToolsProviderService);

    const result = await classifier.classify({
      sessionId: 'session-4',
      message: 'thank you',
      language: 'en',
      pendingToolName: 'p1_custom',
    });

    expect(result).toEqual({
      action: 'reject',
      confidence: 'medium',
      source: 'llm',
      reason: 'thank you',
    });
  });
});
