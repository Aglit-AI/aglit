import type { CallToolResult, ExtendedJSONSchema } from '@aglit-ai/types';

import {
  PersonalizationService,
  type PersonalizationMusicInputItem,
} from '../../../../home/personalization-service';
import { buildHomePersonalizationScopeId } from '../../../../../utils/home-personalization-scope';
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
              sourceTypes: {
                type: 'array',
                description:
                  'Optional ordered list of music source/provider labels to show in the UI, for example Suno or Spotify.',
                items: { type: 'string' },
              },
              title: { type: 'string', description: 'Title for the generated track.' },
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
              thumbnailFilePath: {
                type: 'string',
                description: 'Alias for albumArtFilePath.',
              },
              albumArtUrl: {
                type: 'string',
                description: 'Optional remote album art URL for display.',
              },
              thumbnailUrl: {
                type: 'string',
                description: 'Alias for albumArtUrl.',
              },
              originalAudioFilePath: {
                type: 'string',
                description:
                  'Optional absolute source/input audio clip path used to create the track.',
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
    const workspaceId =
      typeof args.workspaceId === 'string' && args.workspaceId.trim().length > 0
        ? args.workspaceId.trim()
        : undefined;
    const scopeId = buildHomePersonalizationScopeId(workspaceId);
    if (!Array.isArray(args.items)) {
      return this.createErrorResult('items is required and must be an array.', {
        windowId: 'system',
        agentId: scopeId,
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
        const albumArtFilePath =
          typeof candidate.albumArtFilePath === 'string' &&
          candidate.albumArtFilePath.trim().length > 0
            ? candidate.albumArtFilePath.trim()
            : typeof candidate.thumbnailFilePath === 'string' &&
                candidate.thumbnailFilePath.trim().length > 0
              ? candidate.thumbnailFilePath.trim()
              : '';
        const albumArtUrl =
          typeof candidate.albumArtUrl === 'string' && candidate.albumArtUrl.trim().length > 0
            ? candidate.albumArtUrl.trim()
            : typeof candidate.thumbnailUrl === 'string' && candidate.thumbnailUrl.trim().length > 0
              ? candidate.thumbnailUrl.trim()
              : '';
        if (!filePath && !spotifyTrackUrl) {
          throw new Error(
            'Each music item requires either filePath (downloaded audio) or spotifyTrackUrl.'
          );
        }
        const title = typeof candidate.title === 'string' ? candidate.title.trim() : '';
        const prompt = typeof candidate.prompt === 'string' ? candidate.prompt.trim() : '';
        if (filePath && !title) {
          throw new Error('Each generated/local music item requires title.');
        }
        if (filePath && !prompt) {
          throw new Error('Each generated/local music item requires prompt.');
        }
        return {
          ...(filePath ? { filePath } : {}),
          ...(prompt ? { prompt } : {}),
          ...(typeof candidate.provider === 'string' && candidate.provider.trim().length > 0
            ? { provider: candidate.provider.trim() }
            : {}),
          ...(Array.isArray(candidate.sourceTypes)
            ? {
                sourceTypes: candidate.sourceTypes
                  .map(value => (typeof value === 'string' ? value.trim() : ''))
                  .filter(Boolean),
              }
            : {}),
          ...(title ? { title } : {}),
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
          ...(albumArtFilePath ? { albumArtFilePath } : {}),
          ...(albumArtUrl ? { albumArtUrl } : {}),
          ...(typeof candidate.originalAudioFilePath === 'string' &&
          candidate.originalAudioFilePath.trim().length > 0
            ? { originalAudioFilePath: candidate.originalAudioFilePath.trim() }
            : {}),
        };
      });
      const personalization = await this.personalizationService.setHomeMusic({
        scopeId,
        items,
      });

      return this.createSuccessResult(
        {
          success: true,
          scopeId,
          music: personalization.music,
          personalization,
        },
        'system',
        'Updated home music for the current Aglit.'
      );
    } catch (error) {
      return this.createErrorResult(
        error instanceof Error ? error.message : 'Failed to update home music.',
        { windowId: 'system', agentId: scopeId }
      );
    }
  }
}
