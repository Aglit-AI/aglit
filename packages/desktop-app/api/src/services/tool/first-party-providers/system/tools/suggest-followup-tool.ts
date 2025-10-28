import type { CallToolResult } from '@aglit-ai/types';

import { BaseTool } from '../../base-tool';
import type { ToolExecutionContext } from '../../../tool-provider-types';

const DEFAULT_SUGGESTION_LIMIT = 6;

const sanitizeSuggestions = (value: unknown): string[] => {
  if (!Array.isArray(value)) {
    return [];
  }

  const seen = new Set<string>();
  const normalized: string[] = [];

  value.forEach(entry => {
    if (typeof entry !== 'string') {
      return;
    }
    const trimmed = entry.trim();
    if (!trimmed) {
      return;
    }
    const key = trimmed.toLowerCase();
    if (seen.has(key)) {
      return;
    }
    seen.add(key);
    normalized.push(trimmed);
  });

  return normalized.slice(0, DEFAULT_SUGGESTION_LIMIT);
};

export class SuggestFollowUpTool extends BaseTool {
  get id(): string {
    return '1p_system_suggest_follow_up';
  }

  get description(): string {
    return 'Suggest concise follow-up actions the user can take next. Provide 1-6 short, actionable strings that the user can select from when continuing the conversation.';
  }

  get shortDescription(): string {
    return 'Provide follow-up options for the user.';
  }

  get categories(): string[] {
    return ['System'];
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        follow_up_suggestions: {
          type: 'array',
          description:
            'List of actionable follow-up suggestions to present to the user (1-6 items).',
          minItems: 1,
          maxItems: DEFAULT_SUGGESTION_LIMIT,
          items: {
            type: 'string',
            description: 'A short, actionable suggestion (e.g., "Open the terminal to run tests").',
          },
        },
      },
      required: ['follow_up_suggestions'],
    };
  }

  async execute(
    args: Record<string, unknown>,
    _context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const suggestions = sanitizeSuggestions(args.follow_up_suggestions);

    if (suggestions.length === 0) {
      return this.createErrorResult(
        'follow_up_suggestions must contain at least one non-empty string'
      );
    }

    const body = [
      'Suggested follow-up actions:',
      ...suggestions.map(suggestion => `• ${suggestion}`),
    ].join('\n');

    const response = this.createSuccessResult(
      { followUpSuggestions: suggestions },
      body
    ) as CallToolResult & { _meta?: Record<string, unknown> };

    response._meta = {
      ...(response._meta ?? {}),
      followUpSuggestions: suggestions,
    };

    return response;
  }
}
