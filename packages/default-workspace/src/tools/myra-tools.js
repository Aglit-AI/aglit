export const MYRA_RANDOM_ART_STYLE_TOOL = {
    id: 'custom_myra_random_art_style',
    tool: {
        id: 'custom_myra_random_art_style',
        name: 'Get Art Style',
        normalizedName: 'custom_myra_random_art_style',
        appIcon: '🎲',
        description: 'Returns one random art style from the Myra style set so each generated background can vary while staying source-photo anchored.',
        categories: ['Image', 'Personalization', 'Creativity'],
        inputSchema: {
            type: 'object',
            properties: {},
            required: [],
        },
        outputSchema: {
            type: 'object',
            properties: {
                success: {
                    type: 'boolean',
                    description: 'Whether the style selection succeeded.',
                },
                style: {
                    type: 'string',
                    description: 'The randomly selected art style to apply.',
                },
                style_index: {
                    type: 'number',
                    description: 'Zero-based index of the selected style.',
                },
                style_count: {
                    type: 'number',
                    description: 'Total number of available styles.',
                },
                styles: {
                    type: 'array',
                    description: 'The full style set used for random selection.',
                    items: {
                        type: 'string',
                    },
                },
                stylePromptHint: {
                    type: 'string',
                    description: 'Prompt hint that can be copied into image generation calls.',
                },
            },
            required: ['success', 'style', 'style_index', 'style_count', 'styles', 'stylePromptHint'],
        },
        type: 'script',
        isReadOnly: true,
    },
    createdAt: '2026-03-20T00:00:00.000Z',
    updatedAt: '2026-03-20T00:00:00.000Z',
    testCases: [],
    version: 1,
    isLatest: true,
    storage: {
        sessionId: 'default-workspace',
        toolPath: 'default-workspace/myra_random_art_style',
    },
};
export const MYRA_CUSTOM_TOOLS = [MYRA_RANDOM_ART_STYLE_TOOL];
//# sourceMappingURL=myra-tools.js.map