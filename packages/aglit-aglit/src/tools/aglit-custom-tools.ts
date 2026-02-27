import type { CustomToolRecordDef } from '@aglit-ai/types';

const AGLIT_TIMESTAMP = '2026-02-27T00:00:00.000Z';

type ToolStubInput = {
  id: string;
  description: string;
  categories: string[];
  website?: string;
};

function createToolStub(input: ToolStubInput): CustomToolRecordDef {
  return {
    id: input.id,
    tool: {
      id: input.id,
      name: input.id,
      normalizedName: input.id,
      displayName: input.id,
      description: input.description,
      categories: input.categories,
      website: input.website,
      inputSchema: {
        type: 'object',
        properties: {
          action: { type: 'string' },
          payload: { type: 'object' },
        },
        required: ['action'],
      },
      outputSchema: {
        type: 'object',
        properties: {
          success: { type: 'boolean' },
          result: { type: 'object' },
          error: { type: 'string' },
        },
      },
      type: 'actions',
    },
    createdAt: AGLIT_TIMESTAMP,
    updatedAt: AGLIT_TIMESTAMP,
    testCases: [],
    version: 1,
    isLatest: true,
    storage: {
      sessionId: 'aglit-aglit',
      relativePath: `tools/${input.id}`,
    },
  };
}

export const AGLIT_CUSTOM_TOOLS: CustomToolRecordDef[] = [
  createToolStub({
    id: 'custom_web_chatgpt',
    description: 'ChatGPT web workflow helper for content and creative asset generation.',
    categories: ['Aglit', 'Marketing'],
    website: 'https://chatgpt.com',
  }),
  createToolStub({
    id: 'custom_web_gemini',
    description: 'Gemini web workflow helper for ideation and prompt iteration.',
    categories: ['Aglit', 'Marketing'],
    website: 'https://gemini.google.com',
  }),
  createToolStub({
    id: 'custom_web_grok',
    description: 'Grok/XAI workflow helper, including video generation actions.',
    categories: ['Aglit', 'Marketing'],
    website: 'https://grok.com',
  }),
  createToolStub({
    id: 'custom_web_reddit',
    description: 'Reddit web helper for subreddit/search navigation and moderation context.',
    categories: ['Aglit', 'Moderation'],
    website: 'https://www.reddit.com',
  }),
  createToolStub({
    id: 'custom_web_cloudflare',
    description: 'Cloudflare dashboard web helper for infra and error operations.',
    categories: ['Aglit', 'Ops'],
    website: 'https://dash.cloudflare.com',
  }),
  createToolStub({
    id: 'custom_web_linear',
    description: 'Linear web helper for issue/ticket operations.',
    categories: ['Aglit', 'Ops'],
    website: 'https://linear.app',
  }),
];
