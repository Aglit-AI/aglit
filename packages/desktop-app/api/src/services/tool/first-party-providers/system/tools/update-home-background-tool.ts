import type { CallToolResult, ExtendedJSONSchema } from '@aglit-ai/types';

import {
  PersonalizationService,
  type PersonalizationBackgroundInputItem,
} from '../../../../home/personalization-service';
import { BaseTool } from '../../base-tool';
import type { ToolExecutionContext } from '../../../tool-provider-types';

export class UpdateHomeBackgroundTool extends BaseTool {
  constructor(private readonly personalizationService: PersonalizationService) {
    super();
  }

  get id(): string {
    return 'update_home_background';
  }

  get description(): string {
    return 'Save a downloaded image or video file as the current chat page background.';
  }

  get inputSchema(): ExtendedJSONSchema {
    return {
      type: 'object',
      properties: {
        agentId: { type: 'string', description: 'Agent ID whose home page should be updated.' },
        items: {
          type: 'array',
          description: 'List of background media items to store.',
          items: {
            type: 'object',
            properties: {
              filePath: {
                type: 'string',
                description: 'Absolute downloaded file path to persist.',
              },
              mediaType: {
                type: 'string',
                enum: ['image', 'video'],
                description: 'Background media type.',
              },
              prompt: { type: 'string', description: 'Prompt used to generate the background.' },
              provider: {
                type: 'string',
                description: 'Provider used to generate the background.',
              },
              source: {
                type: 'string',
                enum: ['generated', 'photo_edit'],
                description: 'Whether the background was generated or edited from a photo.',
              },
              thumbnailFilePath: {
                type: 'string',
                description: 'Optional absolute thumbnail file path for video backgrounds.',
              },
            },
            required: ['filePath', 'mediaType'],
          },
        },
      },
      required: ['items'],
    };
  }

  async execute(
    args: Record<string, unknown>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const agentId =
      typeof args.agentId === 'string' && args.agentId.trim().length > 0
        ? args.agentId.trim()
        : context?.agentId;
    if (!agentId) {
      return this.createErrorResult('agentId is required.', { windowId: 'system' });
    }
    if (!Array.isArray(args.items)) {
      return this.createErrorResult('items is required and must be an array.', {
        windowId: 'system',
        agentId,
      });
    }
    const rawItems = args.items;

    try {
      const items: PersonalizationBackgroundInputItem[] = rawItems.map(item => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
          throw new Error('Each background item must be an object.');
        }
        const candidate = item as Record<string, unknown>;
        const filePath = typeof candidate.filePath === 'string' ? candidate.filePath.trim() : '';
        const mediaTypeRaw = candidate.mediaType;
        if (!filePath) {
          throw new Error('Each background item requires filePath.');
        }
        if (mediaTypeRaw !== 'image' && mediaTypeRaw !== 'video') {
          throw new Error('Each background item requires mediaType "image" or "video".');
        }
        const mediaType = mediaTypeRaw === 'video' ? 'video' : 'image';
        return {
          filePath,
          mediaType,
          ...(typeof candidate.prompt === 'string' && candidate.prompt.trim().length > 0
            ? { prompt: candidate.prompt.trim() }
            : {}),
          ...(typeof candidate.provider === 'string' && candidate.provider.trim().length > 0
            ? { provider: candidate.provider.trim() }
            : {}),
          ...(candidate.source === 'generated' || candidate.source === 'photo_edit'
            ? { source: candidate.source }
            : {}),
          ...(typeof candidate.thumbnailFilePath === 'string' &&
          candidate.thumbnailFilePath.trim().length > 0
            ? { thumbnailFilePath: candidate.thumbnailFilePath.trim() }
            : {}),
        };
      });
      const personalization = await this.personalizationService.setHomeBackgrounds({
        agentId,
        items,
      });

      return this.createSuccessResult(
        {
          success: true,
          agentId,
          backgrounds: personalization.backgrounds ?? [],
          personalization,
        },
        'system',
        `Updated home background for ${agentId}.`
      );
    } catch (error) {
      return this.createErrorResult(
        error instanceof Error ? error.message : 'Failed to update home background.',
        { windowId: 'system', agentId }
      );
    }
  }
}
