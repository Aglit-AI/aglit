import type { CustomToolRecordDef } from '@aglit-ai/types';

const TIMESTAMP = '2026-02-27T00:00:00.000Z';

export const CUSTOM_TOOLS: CustomToolRecordDef[] = [
  {
    id: 'custom_template_health_check',
    tool: {
      id: 'custom_template_health_check',
      name: 'Template Health Check',
      normalizedName: 'custom_template_health_check',
      displayName: 'Template Health Check',
      description: 'Dummy tool example used for template documentation and testing.',
      categories: ['Template', 'Operations'],
      inputSchema: {
        type: 'object',
        properties: {
          environment: { type: 'string' },
        },
        required: [],
      },
      outputSchema: {
        type: 'object',
        properties: {
          success: { type: 'boolean' },
          summary: { type: 'string' },
        },
      },
      type: 'script',
    },
    createdAt: TIMESTAMP,
    updatedAt: TIMESTAMP,
    testCases: [],
    version: 1,
    isLatest: true,
    storage: {
      sessionId: 'template-workspace',
      relativePath: 'tools/custom_template_health_check',
    },
  },
];

export const TEMPLATE_CUSTOM_TOOLS = CUSTOM_TOOLS;
