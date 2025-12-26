import { CallToolResult } from '@aglit-ai/types';

import { emitEventToSession } from '../../../../chat/chat-orchestrator-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseTool } from '../../base-tool';

type AvatarAction = 'emotion' | 'animation' | 'speak' | 'look_at' | 'custom';
type AvatarEmotion = 'neutral' | 'happy' | 'sad' | 'angry' | 'surprised' | 'thinking' | 'confused';
type AvatarAnimation =
  | 'idle'
  | 'wave'
  | 'nod'
  | 'shake_head'
  | 'thinking'
  | 'celebrate'
  | 'listening';

interface AvatarToolArgs {
  action: AvatarAction;
  emotion?: AvatarEmotion;
  animation?: AvatarAnimation;
  text?: string;
  target?: { x: number; y: number; z: number };
  blend_shapes?: Record<string, number>;
  duration?: number;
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
      const { action, emotion, animation, text, target, blend_shapes, duration } =
        args as AvatarToolArgs;

      // Validate action
      if (!action) {
        return this.createErrorResult('action parameter is required', { windowId: 'system' });
      }

      const validActions: AvatarAction[] = ['emotion', 'animation', 'speak', 'look_at', 'custom'];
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
