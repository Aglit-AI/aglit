import type { CustomToolRecordDef } from '@aglit-ai/types';

/** A demo-team-only lead handoff through the same endpoint used by the home page hire form. */
export const DEMO_REQUEST_TOOL: CustomToolRecordDef = {
  id: 'custom_demo_request',
  tool: {
    id: 'custom_demo_request',
    name: 'Submit Aglit team inquiry',
    normalizedName: 'custom_demo_request',
    displayName: 'Submit Aglit team inquiry',
    description:
      'Send a customer-requested team inquiry with a concise work summary. The tool reads the signed-in customer email from the authenticated chat session; do not supply or guess an email.',
    categories: ['Aglit', 'Demo', 'Inquiry'],
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['request_summary'],
      properties: {
        request_summary: {
          type: 'string',
          minLength: 1,
          maxLength: 4000,
          description: 'What the customer wants their Aglit team to do or try.',
        },
      },
    },
    outputSchema: {
      type: 'object',
      required: ['success', 'email', 'request_type', 'summary'],
      properties: {
        success: { type: 'boolean' },
        email: { type: 'string', format: 'email' },
        request_type: { type: 'string', enum: ['hire_employee'] },
        summary: { type: 'string' },
        requested_at: { type: 'string' },
      },
    },
    type: 'script',
  },
  createdAt: '2026-09-29T00:00:00.000Z',
  updatedAt: '2026-09-29T00:00:00.000Z',
  testCases: [],
  version: 1,
  isLatest: true,
  storage: {
    sessionId: 'aglit-workspace',
    relativePath: 'scripts/custom_demo_request',
  },
};
