import { CallToolResult } from '@aglit-ai/types';
import { BaseTool } from '../../tool-base';
import { ToolExecutionContext } from '../../../tool-provider-types';

interface AnnotateAssetArgs {
  assetPath: string;
  boundingBox: {
    topLeft: { x: number; y: number };
    topRight: { x: number; y: number };
    bottomRight: { x: number; y: number };
    bottomLeft: { x: number; y: number };
  };
  label: string;
}

export class AnnotateAssetTool extends BaseTool {
  get id(): string {
    return '1p_annotate_asset';
  }

  get name(): string {
    return '1p_annotate_asset';
  }

  get description(): string {
    return 'Create a highlighted overlay on a session asset using a bounding box and caption text.';
  }

  get shortDescription(): string {
    return 'Highlight evidence on an asset';
  }

  get categories(): string[] {
    return ['Desktop', 'Research'];
  }

  get providerId(): string {
    return 'annotations';
  }

  get inputSchema() {
    return {
      type: 'object',
      properties: {
        assetPath: {
          type: 'string',
          description: 'Session asset path previously returned by the router (e.g. session-assets://... )',
        },
        boundingBox: {
          type: 'object',
          description: 'Bounding box coordinates (pixels) describing the highlighted region.',
          properties: {
            topLeft: {
              type: 'object',
              properties: {
                x: { type: 'number' },
                y: { type: 'number' },
              },
              required: ['x', 'y'],
            },
            topRight: {
              type: 'object',
              properties: {
                x: { type: 'number' },
                y: { type: 'number' },
              },
              required: ['x', 'y'],
            },
            bottomRight: {
              type: 'object',
              properties: {
                x: { type: 'number' },
                y: { type: 'number' },
              },
              required: ['x', 'y'],
            },
            bottomLeft: {
              type: 'object',
              properties: {
                x: { type: 'number' },
                y: { type: 'number' },
              },
              required: ['x', 'y'],
            },
          },
          required: ['topLeft', 'topRight', 'bottomRight', 'bottomLeft'],
        },
        label: {
          type: 'string',
          description: 'Caption explaining what the highlighted region represents.',
        },
      },
      required: ['assetPath', 'boundingBox', 'label'],
    } as const;
  }

  async execute(args: AnnotateAssetArgs, context?: ToolExecutionContext): Promise<CallToolResult> {
    throw new Error('Not implemented');
  }
}
