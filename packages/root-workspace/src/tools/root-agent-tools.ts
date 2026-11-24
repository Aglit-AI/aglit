import type { CustomToolRecordDef } from '@aglit-ai/types';

export const CUSTOM_XAI_TOOL: CustomToolRecordDef = {
  id: 'custom_xai',
  tool: {
    id: 'custom_xai',
    name: 'xAI',
    normalizedName: 'custom_xai',
    displayName: 'xAI',
    description:
      "Generate, edit, extend, and check xAI Grok video requests through Aglit's signed third-party API proxy.",
    categories: ['Video', 'Media', 'xAI'],
    inputSchema: {
      type: 'object',
      additionalProperties: true,
      required: ['action'],
      properties: {
        action: {
          type: 'string',
          enum: [
            'xai_generate_video',
            'xai_image_to_video',
            'xai_reference_to_video',
            'xai_edit_video',
            'xai_extend_video',
            'xai_get_video_status',
          ],
          description: 'xAI video action to run through the signed 3P API proxy.',
        },
        prompt: { type: 'string' },
        model: { type: 'string' },
        duration: { type: 'number' },
        resolution: { type: 'string' },
        aspect_ratio: { type: 'string' },
        seed: { type: 'number' },
        image_url: { type: 'string' },
        image_file_path: { type: 'string' },
        reference_image_urls: { type: 'array', items: { type: 'string' } },
        reference_image_file_paths: { type: 'array', items: { type: 'string' } },
        video_url: { type: 'string' },
        request_id: { type: 'string' },
        respect_moderation: { type: 'boolean' },
      },
    },
    outputSchema: {
      type: 'object',
      additionalProperties: true,
      properties: {
        success: { type: 'boolean' },
        action: { type: 'string' },
        request_id: { type: 'string' },
        status: { type: 'string' },
        video: { type: 'object', additionalProperties: true },
        data: { type: 'object', additionalProperties: true },
        error: { type: 'string' },
      },
      required: ['success'],
    },
    type: 'actions',
  },
  createdAt: '2026-05-28T00:00:00.000Z',
  updatedAt: '2026-05-28T00:00:00.000Z',
  testCases: [],
  version: 1,
  isLatest: true,
  storage: {
    sessionId: 'default-workspace',
    relativePath: 'tools/custom_xai',
  },
};

export const ROOT_AGENT_CUSTOM_TOOLS: CustomToolRecordDef[] = [
  CUSTOM_XAI_TOOL,
];
