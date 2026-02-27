import type { CustomToolRecordDef } from '@aglit-ai/types';

const TEMPLATE_TIMESTAMP = '2026-02-27T00:00:00.000Z';

export const TEMPLATE_CUSTOM_TOOLS: CustomToolRecordDef[] = [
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
    createdAt: TEMPLATE_TIMESTAMP,
    updatedAt: TEMPLATE_TIMESTAMP,
    testCases: [],
    version: 1,
    isLatest: true,
    storage: {
      sessionId: 'template-aglit',
      relativePath: 'tools/custom_template_health_check',
    },
  },
];
