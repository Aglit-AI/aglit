import {
  CallToolResult,
  buildIntroPhraseFilename,
  INTRO_PHRASE_SESSION_ID,
  INTRO_PHRASE_ASSET_SUBDIR,
} from '@aglit-ai/types';
import { container } from 'tsyringe';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

import { emitEventToSession } from '../../../../chat/chat-orchestrator-service';
import {
  MotionRecordingService,
  MotionRecordingMeta,
} from '../../../../core/motion/motion-recording-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseTool } from '../../base-tool';
import {
  speak,
  playAudioFile,
  getVoiceForLanguage,
  isLanguageSupported,
  warmupKokoroEnvironment,
} from './kokoro-bridge';
import { resolveSessionDirectories } from '../../../utils/session-desktop-artifacts';
import { PathManager } from '../../../../../utils/path-manager';
import { AgentManagementService } from '../../../../agent/agent-management-service';

/** Get the sessions directory path for an agent */
function getAgentSessionsPath(agentId: string): string {
  const userDataDir = PathManager.getUserDataPath();
  return path.join(userDataDir, 'agents', agentId, 'sessions');
}

// Warmup Kokoro on module load
warmupKokoroEnvironment();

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
  | 'modify_material'
  | 'mimic';

type MimicMode = 'start' | 'stop' | 'record' | 'playback' | 'list_recordings' | 'delete_recording';
type FacingMode = 'user' | 'environment';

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

interface MimicConfig {
  mode: MimicMode;
  recordingId?: string;
  recordingName?: string;
  facingMode?: FacingMode;
  trackFace?: boolean;
  trackPose?: boolean;
  trackHands?: boolean;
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
  // Mimic parameters (inline for convenience, also in MimicConfig)
  mimicMode?: MimicMode;
  recordingId?: string;
  recordingName?: string;
  facingMode?: FacingMode;
  trackFace?: boolean;
  trackPose?: boolean;
  trackHands?: boolean;
  // TTS parameters for action=speak (voice comes from agent settings)
  language?: string;
  use_cached?: boolean;
  __remoteAccess?: boolean;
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
    return "Control the 3D VRM avatar's expressions, emotions, animations, and body language. Use this to make the avatar express emotions, play animations, speak text aloud, or mirror the user's movements in real-time via their device camera.";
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
        mimicMode,
        recordingId,
        recordingName,
        facingMode,
        trackFace,
        trackPose,
        trackHands,
        // TTS parameters (only language and use_cached can be passed, voice comes from agent settings)
        language = 'en',
        use_cached,
        __remoteAccess,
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
        'mimic',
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

      // Mimic action validation
      if (action === 'mimic') {
        if (!mimicMode) {
          return this.createErrorResult('mimicMode parameter is required for action=mimic', {
            windowId: 'system',
          });
        }

        const validMimicModes: MimicMode[] = [
          'start',
          'stop',
          'record',
          'playback',
          'list_recordings',
          'delete_recording',
        ];
        if (!validMimicModes.includes(mimicMode)) {
          return this.createErrorResult(
            `Invalid mimicMode: ${mimicMode}. Must be one of: ${validMimicModes.join(', ')}`,
            { windowId: 'system' }
          );
        }

        if ((mimicMode === 'playback' || mimicMode === 'delete_recording') && !recordingId) {
          return this.createErrorResult(
            `recordingId is required for mimicMode=${mimicMode}`,
            { windowId: 'system' }
          );
        }

        // Handle mimic actions
        return this.executeMimic(
          {
            mode: mimicMode,
            recordingId,
            recordingName,
            facingMode: facingMode ?? 'user',
            trackFace: trackFace ?? true,
            trackPose: trackPose ?? true,
            trackHands: trackHands ?? true,
          },
          context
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
        case 'speak': {
          console.log('[AvatarTool] 🎤 SPEAK action called with:', {
            text: text?.substring(0, 50),
            language,
            use_cached,
            agentId: context?.agentId,
            sessionId: context?.sessionId,
          });

          // Get agent's TTS settings
          let voice: string | undefined;
          if (context?.agentId) {
            try {
              const agentService = container.resolve(AgentManagementService);
              const agent = await agentService.getAgent(context.agentId);
              voice = agent?.providerSettings?.ttsVoice;
              console.log(`[AvatarTool] Agent ${context.agentId} TTS voice: ${voice || 'default'}`);
            } catch (err) {
              console.warn('[AvatarTool] Failed to get agent TTS settings:', err);
            }
          }

          // Check for cached intro phrase audio if requested
          if (use_cached && context?.agentId && text) {
            const cachedFilename = buildIntroPhraseFilename(text);
            const agentSessionsPath = getAgentSessionsPath(context.agentId);
            const cachedFilePath = path.join(
              agentSessionsPath,
              INTRO_PHRASE_SESSION_ID,
              INTRO_PHRASE_ASSET_SUBDIR,
              cachedFilename
            );

            if (fs.existsSync(cachedFilePath)) {
              console.log('[AvatarTool] Found cached intro audio:', cachedFilePath);
              const audioPath = `/session-assets/${encodeURIComponent(
                context.agentId
              )}/${INTRO_PHRASE_SESSION_ID}/${INTRO_PHRASE_ASSET_SUBDIR}/${encodeURIComponent(
                cachedFilename
              )}`;
              const preview = text.length > 100 ? text.slice(0, 100) + '...' : text;
              return this.createSuccessResult(
                { success: true, audioPath, text, cached: true },
                'system',
                `🔊 **Avatar Speaking (Cached)**\n\n"${preview}"`
              );
            }
            console.log('[AvatarTool] No cached audio found at:', cachedFilePath);
          }

          // Check if language is supported
          if (!isLanguageSupported(language)) {
            return this.createErrorResult(
              `Language "${language}" requires espeak-ng to be installed. On macOS: brew install espeak-ng`,
              { windowId: 'system' }
            );
          }

          // Get voice and language settings based on language parameter
          const langConfig = getVoiceForLanguage(language);
          const ttsVoice = voice || langConfig.voice;
          const ttsLang = langConfig.lang;

          // Determine output path
          let outputPath: string;
          let audioPath: string;
          const sessionDirs = resolveSessionDirectories(context);
          if (sessionDirs && context?.agentId && context?.sessionId) {
            const sessionDir = path.join(sessionDirs.sessionPath, 'artifacts', 'speech');
            fs.mkdirSync(sessionDir, { recursive: true });
            const fileName = `speak-${Date.now()}.wav`;
            outputPath = path.join(sessionDir, fileName);
            audioPath = `/session-assets/${encodeURIComponent(
              context.agentId
            )}/${encodeURIComponent(context.sessionId)}/artifacts/speech/${encodeURIComponent(
              fileName
            )}`;
          } else {
            const fileName = `speak-${Date.now()}.wav`;
            outputPath = path.join(os.tmpdir(), fileName);
            audioPath = outputPath;
          }

          // Generate TTS
          console.log('[AvatarTool] 🎤 Generating TTS with:', { voice: ttsVoice, lang: ttsLang, outputPath });
          const result = await speak({
            text: text!,
            voice: ttsVoice,
            lang: ttsLang,
            outputPath,
          });

          if (result.error) {
            console.error('[AvatarTool] ❌ TTS error:', result.error);
            return this.createErrorResult(result.error, { windowId: 'system' });
          }

          console.log('[AvatarTool] ✅ TTS generated successfully, audioPath:', audioPath);
          const preview = text && text.length > 100 ? text.slice(0, 100) + '...' : text;
          message = `Avatar speaking: "${preview}"`;
          resultData.text = text;
          resultData.audioPath = audioPath;
          break;
        }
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

  /**
   * Execute mimic action - controls motion capture from user's device camera
   */
  private async executeMimic(
    config: MimicConfig,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const { mode, recordingId, recordingName, facingMode, trackFace, trackPose, trackHands } =
      config;
    const sessionId = context?.sessionId;
    const agentId = context?.agentId || 'root-agent';

    try {
      const recordingService = container.resolve(MotionRecordingService);

      switch (mode) {
        case 'start': {
          // Emit event to client to start motion capture
          const streamId = `mimic_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
          if (sessionId) {
            emitEventToSession(sessionId, {
              type: 'avatar_mimic_request',
              streamId,
              facingMode,
              trackFace,
              trackPose,
              trackHands,
            });
          }
          console.log(`[AvatarTool] Started mimic session: ${streamId}`);
          return this.createSuccessResult(
            {
              success: true,
              action: 'mimic',
              streamId,
              isMimicking: true,
              message: 'Motion capture started. The avatar will now mirror your movements.',
            },
            'system',
            'Avatar mimic session started'
          );
        }

        case 'stop': {
          // Emit event to client to stop motion capture
          if (sessionId) {
            emitEventToSession(sessionId, {
              type: 'avatar_mimic_stop',
            });
          }
          console.log('[AvatarTool] Stopped mimic session');
          return this.createSuccessResult(
            {
              success: true,
              action: 'mimic',
              isMimicking: false,
              message: 'Motion capture stopped.',
            },
            'system',
            'Avatar mimic session stopped'
          );
        }

        case 'record': {
          // Start recording (also starts capture if not already active)
          const streamId = `mimic_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
          const recording = recordingService.startRecording({
            agentId,
            recordingId,
            name: recordingName,
            trackFace,
            trackPose,
            trackHands,
          });

          if (sessionId) {
            emitEventToSession(sessionId, {
              type: 'avatar_mimic_request',
              streamId,
              recordingId: recording.id,
              facingMode,
              trackFace,
              trackPose,
              trackHands,
            });
          }

          console.log(`[AvatarTool] Started mimic recording: ${recording.id}`);
          return this.createSuccessResult(
            {
              success: true,
              action: 'mimic',
              streamId,
              recordingId: recording.id,
              isMimicking: true,
              isRecording: true,
              message: `Recording started: ${recording.name}. Perform the movements you want to save.`,
            },
            'system',
            'Avatar mimic recording started'
          );
        }

        case 'playback': {
          // Load and play back a saved recording
          const recording = await recordingService.getRecording(agentId, recordingId!);
          if (!recording) {
            return this.createErrorResult(`Recording not found: ${recordingId}`, {
              windowId: 'system',
            });
          }

          if (sessionId) {
            emitEventToSession(sessionId, {
              type: 'avatar_mimic_playback',
              recording,
            });
          }

          console.log(
            `[AvatarTool] Playing back recording: ${recordingId} (${recording.frameCount} frames)`
          );
          return this.createSuccessResult(
            {
              success: true,
              action: 'mimic',
              recordingId,
              duration: recording.duration,
              frameCount: recording.frameCount,
              message: `Playing recording: ${recording.name} (${recording.duration.toFixed(1)}s)`,
            },
            'system',
            `Avatar playing mimic recording: ${recording.name}`
          );
        }

        case 'list_recordings': {
          const recordings = await recordingService.listRecordings(agentId);
          const recordingsMeta: MotionRecordingMeta[] = recordings.map((r) => ({
            id: r.id,
            name: r.name,
            fps: r.fps,
            duration: r.duration,
            frameCount: r.frameCount,
            createdAt: r.createdAt,
            tracks: r.tracks,
          }));

          return this.createSuccessResult(
            {
              success: true,
              action: 'mimic',
              recordings: recordingsMeta,
              message:
                recordings.length > 0
                  ? `Found ${recordings.length} motion recordings`
                  : 'No motion recordings found',
            },
            'system',
            `Listed ${recordings.length} mimic recordings`
          );
        }

        case 'delete_recording': {
          const deleted = await recordingService.deleteRecording(agentId, recordingId!);
          if (!deleted) {
            return this.createErrorResult(`Recording not found: ${recordingId}`, {
              windowId: 'system',
            });
          }

          return this.createSuccessResult(
            {
              success: true,
              action: 'mimic',
              recordingId,
              message: `Deleted recording: ${recordingId}`,
            },
            'system',
            'Avatar mimic recording deleted'
          );
        }

        default:
          return this.createErrorResult(`Unknown mimic mode: ${mode}`, { windowId: 'system' });
      }
    } catch (error: any) {
      console.error('[AvatarTool] Mimic error:', error);
      return this.createErrorResult(error.message || 'Mimic action failed', {
        windowId: 'system',
      });
    }
  }
}
