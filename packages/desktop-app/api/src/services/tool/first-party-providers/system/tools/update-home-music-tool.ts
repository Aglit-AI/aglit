import type { CallToolResult, ExtendedJSONSchema } from '@aglit-ai/types';

import {
  PersonalizationService,
  type PersonalizationMusicInputItem,
} from '../../../../home/personalization-service';
import { BaseTool } from '../../base-tool';
import type { ToolExecutionContext } from '../../../tool-provider-types';

export class UpdateHomeMusicTool extends BaseTool {
  constructor(private readonly personalizationService: PersonalizationService) {
    super();
  }

  get id(): string {
    return 'update_home_music';
  }

  get description(): string {
    return 'Save local generated audio and/or Spotify track entries for the chat page playlist.';
  }

  get inputSchema(): ExtendedJSONSchema {
    return {
      type: 'object',
      properties: {
        agentId: { type: 'string', description: 'Agent ID whose home page should be updated.' },
        items: {
          type: 'array',
          description: 'List of music items to store.',
          items: {
            type: 'object',
            properties: {
              filePath: {
                type: 'string',
                description:
                  'Absolute downloaded audio file path to persist (optional for Spotify entries).',
              },
              prompt: { type: 'string', description: 'Prompt used to generate the music.' },
              provider: { type: 'string', description: 'Provider used to generate the music.' },
              title: { type: 'string', description: 'Optional title for the generated track.' },
              artist: { type: 'string', description: 'Optional artist/creator label for display.' },
              source: {
                type: 'string',
                enum: ['generated', 'spotify', 'mixed', 'local'],
                description: 'Music source category.',
              },
              spotifyTrackUrl: {
                type: 'string',
                description: 'Spotify track URL or spotify:track URI.',
              },
              spotifyEmbedUrl: {
                type: 'string',
                description: 'Optional explicit Spotify embed URL.',
              },
              albumArtFilePath: {
                type: 'string',
                description: 'Optional absolute album art image file path to persist.',
              },
              albumArtUrl: {
                type: 'string',
                description: 'Optional remote album art URL for display.',
              },
            },
            anyOf: [{ required: ['filePath'] }, { required: ['spotifyTrackUrl'] }],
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
      const items: PersonalizationMusicInputItem[] = rawItems.map(item => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
          throw new Error('Each music item must be an object.');
        }
        const candidate = item as Record<string, unknown>;
        const filePath = typeof candidate.filePath === 'string' ? candidate.filePath.trim() : '';
        const spotifyTrackUrl =
          typeof candidate.spotifyTrackUrl === 'string' ? candidate.spotifyTrackUrl.trim() : '';
        if (!filePath && !spotifyTrackUrl) {
          throw new Error(
            'Each music item requires either filePath (downloaded audio) or spotifyTrackUrl.'
          );
        }
        return {
          ...(filePath ? { filePath } : {}),
          ...(typeof candidate.prompt === 'string' && candidate.prompt.trim().length > 0
            ? { prompt: candidate.prompt.trim() }
            : {}),
          ...(typeof candidate.provider === 'string' && candidate.provider.trim().length > 0
            ? { provider: candidate.provider.trim() }
            : {}),
          ...(typeof candidate.title === 'string' && candidate.title.trim().length > 0
            ? { title: candidate.title.trim() }
            : {}),
          ...(typeof candidate.artist === 'string' && candidate.artist.trim().length > 0
            ? { artist: candidate.artist.trim() }
            : {}),
          ...(candidate.source === 'generated' ||
          candidate.source === 'spotify' ||
          candidate.source === 'mixed' ||
          candidate.source === 'local'
            ? { source: candidate.source }
            : {}),
          ...(spotifyTrackUrl ? { spotifyTrackUrl } : {}),
          ...(typeof candidate.spotifyEmbedUrl === 'string' &&
          candidate.spotifyEmbedUrl.trim().length > 0
            ? { spotifyEmbedUrl: candidate.spotifyEmbedUrl.trim() }
            : {}),
          ...(typeof candidate.albumArtFilePath === 'string' &&
          candidate.albumArtFilePath.trim().length > 0
            ? { albumArtFilePath: candidate.albumArtFilePath.trim() }
            : {}),
          ...(typeof candidate.albumArtUrl === 'string' && candidate.albumArtUrl.trim().length > 0
            ? { albumArtUrl: candidate.albumArtUrl.trim() }
            : {}),
        };
      });
      const personalization = await this.personalizationService.setHomeMusic({
        agentId,
        items,
      });

      return this.createSuccessResult(
        {
          success: true,
          agentId,
          music: personalization.music,
          personalization,
        },
        'system',
        `Updated home music for ${agentId}.`
      );
    } catch (error) {
      return this.createErrorResult(
        error instanceof Error ? error.message : 'Failed to update home music.',
        { windowId: 'system', agentId }
      );
    }
  }
}
