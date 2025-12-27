import { CallToolResult } from '@aglit-ai/types';

import { emitEventToSession } from '../../../../chat/chat-orchestrator-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseTool } from '../../base-tool';

type AvatarAction =
  | 'emotion'
  | 'animation'
  | 'speak'
  | 'look_at'
  | 'custom'
  | 'set_background'
  | 'set_lighting'
  | 'spawn_object'
  | 'remove_object'
  | 'modify_material';

type AvatarEmotion = 'neutral' | 'happy' | 'sad' | 'angry' | 'surprised' | 'thinking' | 'confused';
type AvatarAnimation =
  | 'idle'
  | 'wave'
  | 'nod'
  | 'shake_head'
  | 'thinking'
  | 'celebrate'
  | 'listening';

interface BackgroundConfig {
  type: 'color' | 'image';
  color?: string;
  imageUrl?: string;
}

interface LightingConfig {
  ambient?: {
    color?: string;
    intensity?: number;
  };
  directional?: {
    color?: string;
    intensity?: number;
    position?: { x: number; y: number; z: number };
  };
}

interface ObjectConfig {
  id?: string;
  type?: 'box' | 'sphere' | 'cylinder' | 'plane' | 'model';
  modelUrl?: string;
  position?: { x: number; y: number; z: number };
  scale?: { x: number; y: number; z: number };
  rotation?: { x: number; y: number; z: number };
  color?: string;
  texture?: string;
}

interface MaterialConfig {
  meshPattern?: string;
  color?: string;
  opacity?: number;
  metalness?: number;
  roughness?: number;
}

interface AvatarToolArgs {
  action: AvatarAction;
  emotion?: AvatarEmotion;
  animation?: AvatarAnimation;
  text?: string;
  target?: { x: number; y: number; z: number };
  blend_shapes?: Record<string, number>;
  duration?: number;
  background?: BackgroundConfig;
  lighting?: LightingConfig;
  object?: ObjectConfig;
  material?: MaterialConfig;
}

/**
 * Tool for controlling the 3D VRM avatar's expressions, animations, and speech.
 * Emits events to the UI for real-time avatar control.
 */
export class AvatarTool extends BaseTool {
  get id(): string {
    return 'p1_avatar';
  }

  get name(): string {
    return 'p1_avatar';
  }

  get description(): string {
    return "Control the 3D VRM avatar's expressions, emotions, and animations. Use this to make the avatar express emotions, play animations, or speak text aloud during conversation.";
  }

  get shortDescription(): string {
    return 'Control avatar expressions and animations';
  }

  get categories(): string[] {
    return ['System', 'Avatar'];
  }

  get providerId(): string {
    return 'system';
  }

  async execute(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      const {
        action,
        emotion,
        animation,
        text,
        target,
        blend_shapes,
        duration,
        background,
        lighting,
        object,
        material,
      } = args as AvatarToolArgs;

      // Validate action
      if (!action) {
        return this.createErrorResult('action parameter is required', { windowId: 'system' });
      }

      const validActions: AvatarAction[] = [
        'emotion',
        'animation',
        'speak',
        'look_at',
        'custom',
        'set_background',
        'set_lighting',
        'spawn_object',
        'remove_object',
        'modify_material',
      ];
      if (!validActions.includes(action)) {
        return this.createErrorResult(
          `Invalid action: ${action}. Must be one of: ${validActions.join(', ')}`,
          { windowId: 'system' }
        );
      }

      // Validate action-specific parameters
      if (action === 'emotion' && !emotion) {
        return this.createErrorResult('emotion parameter is required for action=emotion', {
          windowId: 'system',
        });
      }

      if (action === 'animation' && !animation) {
        return this.createErrorResult('animation parameter is required for action=animation', {
          windowId: 'system',
        });
      }

      if (action === 'speak' && !text) {
        return this.createErrorResult('text parameter is required for action=speak', {
          windowId: 'system',
        });
      }

      if (action === 'look_at' && !target) {
        return this.createErrorResult('target parameter is required for action=look_at', {
          windowId: 'system',
        });
      }

      if (action === 'custom' && !blend_shapes) {
        return this.createErrorResult('blend_shapes parameter is required for action=custom', {
          windowId: 'system',
        });
      }

      if (action === 'set_background' && !background) {
        return this.createErrorResult(
          'background parameter is required for action=set_background',
          {
            windowId: 'system',
          }
        );
      }

      if (action === 'set_background' && background) {
        if (background.type === 'color' && !background.color) {
          return this.createErrorResult('background.color is required for background.type=color', {
            windowId: 'system',
          });
        }
        if (background.type === 'image' && !background.imageUrl) {
          return this.createErrorResult(
            'background.imageUrl is required for background.type=image',
            { windowId: 'system' }
          );
        }
      }

      if (action === 'spawn_object' && !object) {
        return this.createErrorResult('object parameter is required for action=spawn_object', {
          windowId: 'system',
        });
      }

      if (action === 'spawn_object' && object && !object.type) {
        return this.createErrorResult('object.type is required for action=spawn_object', {
          windowId: 'system',
        });
      }

      if (action === 'spawn_object' && object?.type === 'model' && !object.modelUrl) {
        return this.createErrorResult('object.modelUrl is required when object.type=model', {
          windowId: 'system',
        });
      }

      if (action === 'remove_object' && (!object || !object.id)) {
        return this.createErrorResult('object.id is required for action=remove_object', {
          windowId: 'system',
        });
      }

      if (action === 'modify_material' && !material) {
        return this.createErrorResult('material parameter is required for action=modify_material', {
          windowId: 'system',
        });
      }

      if (action === 'modify_material' && material && !material.meshPattern) {
        return this.createErrorResult(
          'material.meshPattern is required for action=modify_material',
          { windowId: 'system' }
        );
      }

      // Generate object ID if not provided for spawn_object
      let objectId: string | undefined;
      if (action === 'spawn_object' && object) {
        objectId = object.id || `obj_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
      }

      // Emit avatar action event to UI
      const sessionId = context?.sessionId;
      if (sessionId) {
        const event = {
          type: 'avatar_action' as const,
          payload: {
            action,
            emotion,
            animation,
            text,
            target,
            blend_shapes,
            duration,
            background,
            lighting,
            object: object ? { ...object, id: objectId || object.id } : undefined,
            material,
          },
          timestamp: Date.now(),
        };

        try {
          emitEventToSession(sessionId, event);
          console.log(`[AvatarTool] Emitted avatar action to session ${sessionId}:`, action);
        } catch (emitError) {
          console.warn('[AvatarTool] Failed to emit event:', emitError);
        }
      }

      // Build response based on action
      let message: string;
      const resultData: Record<string, any> = {
        success: true,
        action,
      };

      switch (action) {
        case 'emotion':
          message = `Avatar now expressing: ${emotion}`;
          resultData.emotion = emotion;
          break;
        case 'animation':
          message = `Avatar playing animation: ${animation}`;
          resultData.animation = animation;
          break;
        case 'speak':
          message = `Avatar speaking: "${text?.substring(0, 50)}${text && text.length > 50 ? '...' : ''}"`;
          resultData.text = text;
          // TTS audio generation will be handled by the UI when it receives the event
          break;
        case 'look_at':
          message = `Avatar looking at: (${target?.x}, ${target?.y}, ${target?.z})`;
          resultData.target = target;
          break;
        case 'custom':
          const shapeNames = Object.keys(blend_shapes || {}).join(', ');
          message = `Avatar applying custom blend shapes: ${shapeNames}`;
          resultData.blend_shapes = blend_shapes;
          break;
        case 'set_background':
          if (background?.type === 'color') {
            message = `Scene background set to color: ${background.color}`;
          } else {
            message = `Scene background set to image`;
          }
          resultData.background = background;
          break;
        case 'set_lighting':
          const lightParts: string[] = [];
          if (lighting?.ambient) lightParts.push('ambient');
          if (lighting?.directional) lightParts.push('directional');
          message = `Scene lighting updated: ${lightParts.join(', ') || 'default'}`;
          resultData.lighting = lighting;
          break;
        case 'spawn_object':
          message = `Spawned ${object?.type} object with ID: ${objectId}`;
          resultData.objectId = objectId;
          resultData.object = { ...object, id: objectId };
          break;
        case 'remove_object':
          message = `Removed object with ID: ${object?.id}`;
          resultData.objectId = object?.id;
          break;
        case 'modify_material':
          message = `Modified material for meshes matching: ${material?.meshPattern}`;
          resultData.material = material;
          break;
        default:
          message = `Avatar action executed: ${action}`;
      }

      if (duration) {
        resultData.duration = duration;
      }

      return this.createSuccessResult(resultData, 'system', message);
    } catch (error: any) {
      console.error('[AvatarTool] Error:', error);
      return this.createErrorResult(error.message || 'Avatar action failed', {
        windowId: 'system',
      });
    }
  }
}
