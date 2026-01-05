import {
  CallToolResult,
  buildIntroPhraseFilename,
  INTRO_PHRASE_SESSION_ID,
  INTRO_PHRASE_ASSET_SUBDIR,
} from '@aglit-ai/types';

// IDs of objects that cannot be removed by the agent (desk, monitor, keyboard)
const PROTECTED_OBJECT_IDS = [
  'office-desk-top',
  'office-desk-leg-left',
  'office-desk-leg-right',
  'office-monitor',
  'office-monitor-screen',
  'office-keyboard',
];
import { container } from 'tsyringe';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

import { FileStorageManager } from '../../../../core/file-storage-manager';
import { emitEventToSession } from '../../../../chat/chat-orchestrator-service';

/**
 * User info for variable substitution in avatar speak text
 */
interface UserInfoVariables {
  firstName?: string;
  lastName?: string;
  name?: string;
  email?: string;
  timezone?: string;
  locale?: string;
}

/**
 * Get user info for variable substitution.
 * Returns timezone/locale from the system and user name/email from OAuth storage.
 */
async function getUserInfoVariables(): Promise<UserInfoVariables> {
  const vars: UserInfoVariables = {};

  // Always available from the system
  try {
    const resolvedOptions = Intl.DateTimeFormat().resolvedOptions();
    vars.timezone = resolvedOptions.timeZone;
    vars.locale = resolvedOptions.locale;
  } catch {
    // Ignore errors
  }

  // Try to get user info from OAuth storage
  // OAuth sessions are stored under 'oauth' namespace with 'sessions' key
  try {
    const storageManager = container.resolve<FileStorageManager>('StorageManager');
    const oauthStorage = await storageManager.get<{
      userSessions?: Record<
        string,
        {
          session?: { isActive?: boolean };
          user: {
            firstName?: string;
            lastName?: string;
            email?: string;
          };
        }
      >;
    } | null>('oauth', 'sessions');

    if (oauthStorage?.userSessions) {
      const sessions = Object.values(oauthStorage.userSessions);
      // Find the active session
      const activeSession = sessions.find(s => s?.session?.isActive) || sessions[0];
      if (activeSession?.user) {
        if (activeSession.user.firstName) vars.firstName = activeSession.user.firstName;
        if (activeSession.user.lastName) vars.lastName = activeSession.user.lastName;
        if (activeSession.user.email) vars.email = activeSession.user.email;
        // Build full name
        if (vars.firstName || vars.lastName) {
          vars.name = [vars.firstName, vars.lastName].filter(Boolean).join(' ');
        }
      }
    }
  } catch {
    // Ignore errors - user info is optional
  }

  return vars;
}

/**
 * Substitute variables in text using JavaScript-like template syntax.
 *
 * Supported syntax:
 * - ${knowledge:variableName} - Namespace syntax for knowledge variables
 * - ${knowledge:variableName || 'fallback'} - With fallback value
 * - ${variableName} - Simple variable syntax
 * - ${variableName || 'fallback'} - Simple with fallback
 *
 * Supported variables:
 * - name - Full name
 * - firstName - First name
 * - lastName - Last name
 * - email - Email
 * - timezone - Timezone
 * - locale - Locale
 *
 * If a variable doesn't exist and no fallback is provided, it's removed from the text.
 * Handles cleanup of surrounding whitespace/punctuation gracefully.
 */
async function substituteVariables(text: string): Promise<string> {
  // Check if text contains any variable patterns
  if (!text.includes('${')) {
    return text;
  }

  const vars = await getUserInfoVariables();
  let result = text;

  // Replace namespace syntax with optional fallback: ${knowledge:variableName || 'fallback'}
  // Pattern: ${namespace:varName} or ${namespace:varName || 'fallback'} or ${namespace:varName || "fallback"}
  result = result.replace(
    /,?\s*\$\{knowledge:(\w+)(?:\s*\|\|\s*['"]([^'"]+)['"])?\}/g,
    (match, varName, fallback) => {
      const value = vars[varName as keyof UserInfoVariables];
      if (value) {
        // Keep the leading comma/space if present, add the value
        const prefix = match.startsWith(',') ? ', ' : match.match(/^\s*/)?.[0] || '';
        return prefix + value;
      }
      // Use fallback if provided, otherwise remove
      if (fallback) {
        const prefix = match.startsWith(',') ? ', ' : match.match(/^\s*/)?.[0] || '';
        return prefix + fallback;
      }
      return '';
    }
  );

  // Replace simple syntax with optional fallback: ${variableName || 'fallback'}
  // Pattern: ${varName} or ${varName || 'fallback'} or ${varName || "fallback"}
  result = result.replace(
    /,?\s*\$\{(\w+)(?:\s*\|\|\s*['"]([^'"]+)['"])?\}/g,
    (match, varName, fallback) => {
      const value = vars[varName as keyof UserInfoVariables];
      if (value) {
        const prefix = match.startsWith(',') ? ', ' : match.match(/^\s*/)?.[0] || '';
        return prefix + value;
      }
      // Use fallback if provided, otherwise remove
      if (fallback) {
        const prefix = match.startsWith(',') ? ', ' : match.match(/^\s*/)?.[0] || '';
        return prefix + fallback;
      }
      return '';
    }
  );

  // Clean up any double spaces left behind
  result = result.replace(/\s{2,}/g, ' ').trim();

  return result;
}

/**
 * Strip namespace markers (action, emotion, knowledge) from text for display.
 * These markers are for TTS animation/emotion control and shouldn't appear in UI.
 * Pattern: ${namespace:value}, ${namespace:value:option}, ${namespace:value || 'fallback'}
 */
function stripNamespaceMarkers(text: string): string {
  if (!text || !text.includes('${')) {
    return text;
  }
  // Strip ${action:...}, ${emotion:...}, ${knowledge:...} markers
  // Pattern matches: ${namespace:value} or ${namespace:value:option} or ${namespace:value || 'fallback'}
  const result = text
    .replace(
      /\$\{(?:action|emotion|knowledge):[\w]+(?::[^}|]+)?(?:\s*\|\|\s*['"][^'"]+['"])?\}\s*/gi,
      ''
    )
    .replace(/\s{2,}/g, ' ')
    .trim();
  return result;
}
import {
  addSpawnedObjectToSession,
  removeSpawnedObjectFromSession,
  updateSessionBackground,
  updateSessionDialogContent,
  updateSessionLighting,
} from '../../../../chat/chat-history-service';
import {
  MotionRecordingService,
  MotionRecordingMeta,
} from '../../../../core/motion/motion-recording-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseTool } from '../../base-tool';
import {
  speak,
  speakStreaming,
  playAudioFile,
  getVoiceForLanguage,
  isLanguageSupported,
  warmupKokoroEnvironment,
  resolveVoiceAndLanguage,
  parseActionMarkers,
  TTSAnimation,
  TTSEmotion,
  TTSPhoneme,
} from './kokoro-bridge';
import {
  speakWithCustomEndpoint,
  findCustomEndpoint,
  endpointSupportsTTS,
} from './custom-tts-bridge';
import { resolveSessionDirectories } from '../../../utils/session-desktop-artifacts';
import { PathManager } from '../../../../../utils/path-manager';
import { AgentManagementService } from '../../../../agent/agent-management-service';
import { SystemSettingsService } from '../../../../system-settings-service';
import { AVATAR_MODELS, getAvatarModel, DEFAULT_NEW_AGENT_VOICE_ID } from '@aglit-ai/types';
import { voiceWebSocketService } from '../../../../voice/voice-websocket-service';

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
  | 'mimic'
  | 'list_avatars'
  | 'test_avatar';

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
  // TTS parameters for action=speak
  language?: string;
  /** Explicit voice ID override (if not provided, uses agent's configured voice) */
  voice?: string;
  speed?: number;
  use_cached?: boolean;
  /** Optional custom output path for pre-caching audio (internal use) */
  output_path?: string;
  /** Follow-up suggestions to show after speaking (1-3 contextual prompts) */
  suggestions?: string[];
  /** Optional avatar ID - uses avatar's voice for speak action */
  avatarId?: string;
  /** Sample text for test_avatar action */
  testText?: string;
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

  /**
   * Auto-execute all avatar actions without requiring approval.
   * Avatar actions are visual/audio only and don't affect system state.
   */
  get autoExecute(): string[] {
    return [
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
      'list_avatars',
      'test_avatar',
    ];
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
        // TTS parameters
        language = 'en',
        voice: explicitVoice,
        speed,
        use_cached,
        output_path,
        suggestions,
        avatarId,
        testText,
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
        'list_avatars',
        'test_avatar',
      ];
      if (!validActions.includes(action)) {
        return this.createErrorResult(
          `Invalid action: ${action}. Must be one of: ${validActions.join(', ')}`,
          { windowId: 'system' }
        );
      }

      // Handle list_avatars action early (no further validation needed)
      if (action === 'list_avatars') {
        const avatars = AVATAR_MODELS.map(avatar => ({
          id: avatar.id,
          name: avatar.name,
          description: avatar.description,
          path: avatar.path,
          category: avatar.category,
          isDefault: avatar.isDefault,
        }));

        return this.createSuccessResult(
          {
            success: true,
            action: 'list_avatars',
            avatars,
            message: `Found ${avatars.length} available avatars`,
          },
          'system',
          `Listed ${avatars.length} available avatars`
        );
      }

      // Handle test_avatar action
      if (action === 'test_avatar') {
        return this.executeTestAvatar(avatarId, testText, language, speed, context);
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
          return this.createErrorResult(`recordingId is required for mimicMode=${mimicMode}`, {
            windowId: 'system',
          });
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
      let spawnObject: ObjectConfig | undefined;
      if (action === 'spawn_object' && object) {
        objectId = object.id || `obj_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
        // Default position is on the floor (y=0) in front of avatar
        spawnObject = {
          ...object,
          id: objectId,
          position: object.position || { x: 0, y: 0, z: -1 },
          scale: object.scale || { x: 1, y: 1, z: 1 },
        };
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
            object: spawnObject || object,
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
          // Substitute variables in text (e.g., ${name} -> "John Doe", ${firstName || 'there'} -> "John")
          const processedText = await substituteVariables(text!);

          // Get agent's TTS settings (SSOT for voice config)
          let voice: string | undefined = explicitVoice;
          let agentSpeed: number | undefined;

          // Agent config is the single source of truth for voice settings
          if (context?.agentId) {
            try {
              const agentService = container.resolve(AgentManagementService);
              const agent = await agentService.getAgent(context.agentId);
              const configuredSpeed = agent?.providerSettings?.ttsSpeed;
              if (typeof configuredSpeed === 'number' && Number.isFinite(configuredSpeed)) {
                agentSpeed = configuredSpeed;
              }
              // Use agent's voice if no explicit voice provided
              if (!voice && agent?.providerSettings?.ttsVoice) {
                voice = agent.providerSettings.ttsVoice;
              }
            } catch (err) {
              console.warn('[AvatarTool] Failed to get agent TTS settings:', err);
            }
          }

          // Calculate effective TTS speed early (for cache key and TTS generation)
          const ttsSpeed = typeof speed === 'number' && Number.isFinite(speed) ? speed : agentSpeed;

          // Check for cached TTS audio (text + voice + speed hash based caching)
          // Always check cache first for short phrases - saves TTS latency
          const cachedFilename =
            context?.agentId && text ? buildIntroPhraseFilename(text, voice, ttsSpeed) : null;
          const cacheDir = context?.agentId
            ? path.join(getAgentSessionsPath(context.agentId), '_tts_cache')
            : null;
          const cachedFilePath =
            cachedFilename && cacheDir ? path.join(cacheDir, cachedFilename) : null;

          if (cachedFilePath && !output_path && fs.existsSync(cachedFilePath)) {
            const audioPath = `/session-assets/${encodeURIComponent(
              context!.agentId ?? ''
            )}/_tts_cache/${encodeURIComponent(cachedFilename!)}`;
            // Strip namespace markers for display (${action:wave}, etc. shouldn't show in UI)
            const displayText = stripNamespaceMarkers(processedText);
            const preview =
              displayText.length > 100 ? displayText.slice(0, 100) + '...' : displayText;

            // Parse animation markers from text even when using cached audio
            // The ${action:wave} markers should still trigger animations
            const { parseActionMarkers } = await import('./kokoro-bridge');
            const animations = parseActionMarkers(processedText);

            console.log('[AvatarTool] 📦 Returning cached TTS audio:', {
              text: text?.slice(0, 30) ?? '',
              cached: true,
              hasAnimations: animations.length > 0,
            });

            return this.createSuccessResult(
              {
                success: true,
                audioPath,
                text: displayText,
                cached: true,
                animations: animations.length > 0 ? animations : undefined,
              },
              'system',
              `🔊 **Avatar Speaking (Cached)**\n\n"${preview}"`
            );
          }

          // Resolve voice and language with auto-detection and voice blending
          // - Auto-detects language from text if not explicitly provided
          // - Blends voices when speaking a different language (70% user + 30% native)
          const resolved = resolveVoiceAndLanguage(voice, language || undefined, processedText);
          const ttsVoice = resolved.voice;
          const ttsLang = resolved.lang;

          if (resolved.blended) {
            console.log(
              `[AvatarTool] Using blended voice for ${resolved.detectedLang || language}: ${ttsVoice}`
            );
          } else if (resolved.detectedLang) {
            console.log(`[AvatarTool] Auto-detected language: ${resolved.detectedLang}`);
          }

          // Check if language is supported (requires espeak-ng for CJK languages)
          const effectiveLang = resolved.detectedLang || language || 'en';
          if (!isLanguageSupported(effectiveLang)) {
            return this.createErrorResult(
              `Language "${effectiveLang}" requires espeak-ng to be installed. On macOS: brew install espeak-ng`,
              { windowId: 'system' }
            );
          }

          // Determine output path - use custom path if provided (for pre-caching)
          let outputPath: string;
          let audioPath: string;
          if (output_path) {
            // Custom output path for pre-caching intro phrases
            outputPath = output_path;
            audioPath = output_path; // Internal use, not returned as URL
            fs.mkdirSync(path.dirname(outputPath), { recursive: true });
          } else {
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
            } else if (context?.agentId) {
              // No session - use intro phrase session directory for audio
              // This happens during lazy sessions before a session is created
              const agentSessionsPath = getAgentSessionsPath(context.agentId);
              const sessionDir = path.join(agentSessionsPath, INTRO_PHRASE_SESSION_ID, 'speech');
              fs.mkdirSync(sessionDir, { recursive: true });
              const fileName = `speak-${Date.now()}.wav`;
              outputPath = path.join(sessionDir, fileName);
              audioPath = `/session-assets/${encodeURIComponent(
                context.agentId
              )}/${INTRO_PHRASE_SESSION_ID}/speech/${encodeURIComponent(fileName)}`;
            } else {
              // Fallback to tmpdir if no agent context (shouldn't normally happen)
              const fileName = `speak-${Date.now()}.wav`;
              outputPath = path.join(os.tmpdir(), fileName);
              audioPath = outputPath;
            }
          }

          // Check for custom TTS provider
          let ttsResult: {
            path?: string;
            error?: string;
            durationMs?: number;
            animations?: TTSAnimation[];
            emotions?: TTSEmotion[];
            phonemes?: TTSPhoneme[];
          } | null = null;
          let streamed = false;
          const voiceSessionId = context?.sessionId;
          // Don't stream via WebSocket when use_cached is true (intro phrases, acks)
          // This prevents duplicate audio - WebSocket streaming AND file playback
          const canStreamTTS =
            !output_path &&
            !use_cached &&
            Boolean(voiceSessionId && voiceWebSocketService.hasVoiceSession(voiceSessionId));

          // Get custom TTS settings from agent first, then fall back to system settings
          try {
            let providerSettings = null;

            // Check agent-level settings first
            if (context?.agentId) {
              const agentService = container.resolve(AgentManagementService);
              const agent = await agentService.getAgent(context.agentId);
              if (agent?.providerSettings?.ttsProvider === 'custom') {
                providerSettings = agent.providerSettings;
              }
            }

            // Fall back to system settings if agent doesn't have custom TTS
            if (!providerSettings) {
              const systemSettingsService = container.resolve(SystemSettingsService);
              const systemSettings = await systemSettingsService.getSettings();
              if (systemSettings.providerSettings?.ttsProvider === 'custom') {
                providerSettings = systemSettings.providerSettings;
              }
            }

            if (providerSettings?.ttsProvider === 'custom' && providerSettings?.ttsEndpointId) {
              const customEndpoint = findCustomEndpoint(
                providerSettings.customEndpoints,
                providerSettings.ttsEndpointId
              );

              if (customEndpoint && endpointSupportsTTS(customEndpoint)) {
                console.log('[AvatarTool] 🎤 Using custom TTS endpoint:', customEndpoint.name);
                try {
                  const customResult = await speakWithCustomEndpoint(
                    customEndpoint,
                    processedText,
                    ttsVoice,
                    providerSettings.ttsModel,
                    ttsSpeed,
                    ttsLang,
                    outputPath
                  );
                  ttsResult = { path: customResult.path, durationMs: customResult.durationMs };
                } catch (customErr) {
                  console.error('[AvatarTool] ❌ Custom TTS error:', customErr);
                  console.log('[AvatarTool] 📢 Falling back to Kokoro TTS');
                  // Fall through to Kokoro
                }
              } else {
                console.warn('[AvatarTool] Custom TTS endpoint not found or lacks TTS capability');
              }
            }
          } catch (err) {
            console.warn('[AvatarTool] Error checking custom TTS settings:', err);
          }

          // Fall back to Kokoro TTS if custom endpoint not used or failed
          if (!ttsResult) {
            console.log('[AvatarTool] 🎤 Generating TTS with Kokoro:', {
              voice: ttsVoice,
              lang: ttsLang,
              speed: ttsSpeed,
              outputPath,
            });

            // For voice sessions, use the speech queue for proper ordering
            // This ensures tool reasons are spoken BEFORE the actual speech content
            // Queue processing handles sentence-level chunking for low latency
            if (canStreamTTS && voiceSessionId && context?.sessionId) {
              console.log('[AvatarTool] 🔊 Queueing speech via voice session queue');
              // Parse animations from text BEFORE queueing (independent of TTS generation)
              // ${action:wave}, ${action:nod:loop}, etc.
              const animations = parseActionMarkers(processedText);

              // Queue the speech - will be processed with sentence chunking
              // Don't await - we return immediately and let queue process async
              void voiceWebSocketService.queueSpeech(context.sessionId, processedText, 'speech');

              // Mark as streamed (handled by queue processor)
              streamed = true;
              ttsResult = {
                path: 'streamed',
                durationMs: undefined,
                animations: animations.length > 0 ? animations : undefined,
              };
            } else if (!ttsResult) {
              // Non-voice session: generate audio file directly
              const kokoroResult = await speak({
                text: processedText,
                voice: ttsVoice,
                lang: ttsLang,
                speed: ttsSpeed,
                outputPath,
              });

              if (kokoroResult.error) {
                console.error('[AvatarTool] ❌ Kokoro TTS error:', kokoroResult.error);
                return this.createErrorResult(kokoroResult.error, { windowId: 'system' });
              }
              ttsResult = {
                path: kokoroResult.outputPath,
                animations: kokoroResult.animations,
                emotions: kokoroResult.emotions,
                phonemes: kokoroResult.phonemes,
              };
            }
          }

          if (!ttsResult?.path && !streamed) {
            console.error('[AvatarTool] ❌ TTS failed to produce audio file');
            return this.createErrorResult('TTS failed to produce audio file', {
              windowId: 'system',
            });
          }

          console.log('[AvatarTool] ✅ TTS generated successfully, audioPath:', audioPath);
          // Strip namespace markers for display (${action:wave}, etc. shouldn't show in UI)
          const displayText = stripNamespaceMarkers(processedText);
          const preview =
            displayText && displayText.length > 100
              ? displayText.slice(0, 100) + '...'
              : displayText;
          message = `Avatar speaking: "${preview}"`;
          resultData.text = displayText;
          if (!streamed) {
            resultData.audioPath = audioPath;

            // Cache the synthesized audio for future reuse (text + voice hash)
            if (
              cachedFilePath &&
              cacheDir &&
              !output_path &&
              ttsResult?.path &&
              ttsResult.path !== 'streamed'
            ) {
              try {
                fs.mkdirSync(cacheDir, { recursive: true });
                fs.copyFileSync(ttsResult.path, cachedFilePath);
                console.log('[AvatarTool] 💾 Cached TTS audio:', text?.slice(0, 30) ?? '');
              } catch (cacheErr) {
                console.warn('[AvatarTool] Failed to cache TTS audio:', cacheErr);
              }
            }
          } else {
            resultData.audioPath = 'streamed';
            resultData.streamed = true;
            resultData.playedLocally = true;
          }
          // Include follow-up suggestions if provided
          if (suggestions && Array.isArray(suggestions) && suggestions.length > 0) {
            const validSuggestions = suggestions
              .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
              .slice(0, 3); // Max 3 suggestions
            if (validSuggestions.length > 0) {
              resultData.followUpSuggestions = validSuggestions;
            }
          }
          // Include animation timeline if TTS returned any
          if (ttsResult?.animations && ttsResult.animations.length > 0) {
            resultData.animations = ttsResult.animations;
            console.log('[AvatarTool] 🎭 Animation timeline:', ttsResult.animations);
          }
          // Include emotion markers if TTS returned any
          if (ttsResult?.emotions && ttsResult.emotions.length > 0) {
            resultData.emotions = ttsResult.emotions;
            console.log('[AvatarTool] 😊 Emotion markers:', ttsResult.emotions);
          }
          // Include phoneme timing for lip sync
          if (ttsResult?.phonemes && ttsResult.phonemes.length > 0) {
            resultData.phonemes = ttsResult.phonemes;
            console.log('[AvatarTool] 👄 Phoneme timing:', ttsResult.phonemes.length, 'phonemes');
          }
          // Persist dialog content for session reopen (same pattern as scene state)
          if (context?.agentId && context?.sessionId && displayText) {
            const sessionPath = path.join(
              PathManager.getUserDataPath(),
              'agents',
              context.agentId,
              'sessions',
              context.sessionId
            );
            void updateSessionDialogContent(sessionPath, displayText);
          }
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
        case 'set_background': {
          if (background?.type === 'color') {
            message = `Scene background set to color: ${background.color}`;
          } else {
            message = `Scene background set to image`;
          }
          resultData.background = background;
          // Persist background to session config
          if (context?.agentId && context?.sessionId && background) {
            const sessionPath = path.join(
              PathManager.getUserDataPath(),
              'agents',
              context.agentId,
              'sessions',
              context.sessionId
            );
            void updateSessionBackground(sessionPath, background);
          }
          break;
        }
        case 'set_lighting': {
          const lightParts: string[] = [];
          if (lighting?.ambient) lightParts.push('ambient');
          if (lighting?.directional) lightParts.push('directional');
          message = `Scene lighting updated: ${lightParts.join(', ') || 'default'}`;
          resultData.lighting = lighting;
          // Persist lighting to session config
          if (context?.agentId && context?.sessionId && lighting) {
            const sessionPath = path.join(
              PathManager.getUserDataPath(),
              'agents',
              context.agentId,
              'sessions',
              context.sessionId
            );
            void updateSessionLighting(sessionPath, lighting);
          }
          break;
        }
        case 'spawn_object': {
          message = `Spawned ${spawnObject?.type} object with ID: ${objectId} at position (${spawnObject?.position?.x}, ${spawnObject?.position?.y}, ${spawnObject?.position?.z})`;
          resultData.objectId = objectId;
          resultData.object = spawnObject;
          // Persist spawned object to session config
          if (context?.agentId && context?.sessionId && spawnObject && objectId) {
            const sessionPath = path.join(
              PathManager.getUserDataPath(),
              'agents',
              context.agentId,
              'sessions',
              context.sessionId
            );
            void addSpawnedObjectToSession(sessionPath, {
              id: objectId,
              type: spawnObject.type as 'box' | 'sphere' | 'cylinder' | 'plane' | 'model',
              modelUrl: spawnObject.modelUrl,
              position: spawnObject.position,
              scale: spawnObject.scale,
              rotation: spawnObject.rotation,
              color: spawnObject.color,
              texture: spawnObject.texture,
            });
          }
          break;
        }
        case 'remove_object': {
          // Check if the object is protected (desk, monitor, keyboard)
          if (object?.id && PROTECTED_OBJECT_IDS.includes(object.id)) {
            return this.createSuccessResult(
              {
                success: false,
                action,
                message: `Cannot remove protected object: ${object.id}. The desk, monitor, and keyboard are essential for the avatar's workspace.`,
              },
              'system'
            );
          }
          message = `Removed object with ID: ${object?.id}`;
          resultData.objectId = object?.id;
          // Remove spawned object from session config
          if (context?.agentId && context?.sessionId && object?.id) {
            const sessionPath = path.join(
              PathManager.getUserDataPath(),
              'agents',
              context.agentId,
              'sessions',
              context.sessionId
            );
            void removeSpawnedObjectFromSession(sessionPath, object.id);
          }
          break;
        }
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

      // Debug: log resultData before returning to trace animation flow
      if (action === 'speak') {
        console.log('[AvatarTool] 📦 Returning resultData:', {
          action,
          hasAnimations: !!resultData.animations,
          animationCount: resultData.animations?.length ?? 0,
          animations: resultData.animations,
          hasText: !!resultData.text,
          textPreview: resultData.text?.slice(0, 50),
        });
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
          const recordingsMeta: MotionRecordingMeta[] = recordings.map(r => ({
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

  /**
   * Execute test_avatar action - preview an avatar by displaying it and speaking sample text
   */
  private async executeTestAvatar(
    avatarId: string | undefined,
    testText: string | undefined,
    language: string,
    speed: number | undefined,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      // Get the target avatar (use default if not specified)
      const avatarInfo = avatarId ? getAvatarModel(avatarId) : getAvatarModel(undefined);
      if (!avatarInfo) {
        return this.createErrorResult(`Avatar not found: ${avatarId}`, { windowId: 'system' });
      }

      const sessionId = context?.sessionId;
      const sampleText = testText || "Hello! I'm ready to assist you. How can I help today?";

      // Emit event to switch avatar display
      if (sessionId) {
        emitEventToSession(sessionId, {
          type: 'avatar_action' as const,
          payload: {
            action: 'set_avatar',
            avatarId: avatarInfo.id,
            avatarPath: avatarInfo.path,
          },
          timestamp: Date.now(),
        });
        console.log(`[AvatarTool] Switched to avatar: ${avatarInfo.id}`);
      }

      // Use default voice for testing (agent config is SSOT for actual usage)
      const testVoice = DEFAULT_NEW_AGENT_VOICE_ID;

      // Resolve voice and language with auto-detection from sample text
      const resolved = resolveVoiceAndLanguage(testVoice, language || undefined, sampleText);
      const ttsVoice = resolved.voice;
      const ttsLang = resolved.lang;

      // Check if language is supported
      const effectiveLang = resolved.detectedLang || language || 'en';
      if (!isLanguageSupported(effectiveLang)) {
        return this.createErrorResult(
          `Language "${effectiveLang}" requires espeak-ng to be installed. On macOS: brew install espeak-ng`,
          { windowId: 'system' }
        );
      }

      // Generate output path
      const sessionDirs = resolveSessionDirectories(context);
      let outputPath: string;
      let audioPath: string;
      if (sessionDirs && context?.agentId && context?.sessionId) {
        const sessionDir = path.join(sessionDirs.sessionPath, 'artifacts', 'speech');
        fs.mkdirSync(sessionDir, { recursive: true });
        const fileName = `test-avatar-${Date.now()}.wav`;
        outputPath = path.join(sessionDir, fileName);
        audioPath = `/session-assets/${encodeURIComponent(
          context.agentId
        )}/${encodeURIComponent(context.sessionId)}/artifacts/speech/${encodeURIComponent(
          fileName
        )}`;
      } else {
        const fileName = `test-avatar-${Date.now()}.wav`;
        outputPath = path.join(os.tmpdir(), fileName);
        audioPath = outputPath;
      }

      // Generate TTS with avatar's voice
      console.log('[AvatarTool] 🎤 Testing avatar with TTS:', {
        avatar: avatarInfo.id,
        voice: ttsVoice,
        lang: ttsLang,
        speed,
      });
      const result = await speak({
        text: sampleText,
        voice: ttsVoice,
        lang: ttsLang,
        speed,
        outputPath,
      });

      if (result.error) {
        console.error('[AvatarTool] ❌ Test avatar TTS error:', result.error);
        return this.createErrorResult(result.error, { windowId: 'system' });
      }

      // Emit speak event with audio
      if (sessionId) {
        emitEventToSession(sessionId, {
          type: 'avatar_action' as const,
          payload: {
            action: 'speak',
            text: sampleText,
            audioPath,
          },
          timestamp: Date.now(),
        });
      }

      console.log('[AvatarTool] ✅ Avatar test completed:', avatarInfo.id);
      return this.createSuccessResult(
        {
          success: true,
          action: 'test_avatar',
          avatarId: avatarInfo.id,
          avatarConfig: {
            id: avatarInfo.id,
            name: avatarInfo.name,
            description: avatarInfo.description,
            path: avatarInfo.path,
            category: avatarInfo.category,
          },
          audioPath,
          message: `Testing avatar: ${avatarInfo.name} (voice: ${ttsVoice})`,
        },
        'system',
        `Testing avatar: ${avatarInfo.name} with voice ${ttsVoice}`
      );
    } catch (error: any) {
      console.error('[AvatarTool] Test avatar error:', error);
      return this.createErrorResult(error.message || 'Test avatar failed', {
        windowId: 'system',
      });
    }
  }
}
