import type { SampleUtteranceConfig } from '@aglit-ai/types';
import { CallToolResult } from '@aglit-ai/types';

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
import * as crypto from 'crypto';

import { FileStorageManager } from '../../../../core/file-storage-manager';
import { DesktopService } from '../../../../core/desktop-automation-service';
import { formatFrontmostWindowSummary } from '../../../../core/window/window-recording-service';
import { emitEventToSession } from '../../../../chat/chat-orchestrator-service';
import { deliverAssistantTimelineMessage } from '../../../../chat/assistant-message-delivery';
import { readSessionConfig } from '../../../../chat/chat-history-service';
import { resolveSessionPath } from '../../../../chat/session-path-resolver';
import { resolveOsLabel } from '../../../../agent/agent-system-prompt-service';
import { resolveUserGivenName } from '../../../../agent/user-display-name';
import { resolveAvatarSpeakProofForSession } from './avatar-speak-proof';
import { sanitizeDirectorSpeakText } from '../../../../chat/director-speak-sanitizer';
import { TaskEmailRelayService } from '../../../../task/task-email-relay-service';
import { DurableTaskRuntimeStore } from '../../../../../runtime/desktop-task-runtime';
import { TaskService } from '../../../../task/task-service';
import { deliverTaskStartNotification } from '../../../../task/task-start-notification';
import {
  buildTaskProgressContentEventKey,
  resolveTaskProgressCheckpoint,
} from '../../../../task/task-progress-update-contract';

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
  frontMostApps?: string;
  currentTime?: string;
  os?: string;
}

const SUBSTITUTE_DEBUG = process.env.AGLIT_SUBSTITUTE_DEBUG === '1';
const KNOWLEDGE_VAR_RE = /\$\{\s*knowledge:/i;

const emitTaskProgressNotification = async (
  context: ToolExecutionContext | undefined,
  statusText: string,
  imageUrl?: string
): Promise<boolean> => {
  const agentId = context?.agentId?.trim();
  const sessionId = context?.sessionId?.trim();
  const body = statusText.trim();
  if (!agentId || !sessionId || !body || !container.isRegistered(DurableTaskRuntimeStore)) {
    return false;
  }

  try {
    const runtime = container.resolve(DurableTaskRuntimeStore);
    const checkpoint = await resolveTaskProgressCheckpoint(runtime, context, Date.now(), true);
    if (!checkpoint) return false;

    const taskService = container.resolve(TaskService);
    const task = await taskService.getTaskForExecution(checkpoint.taskId);
    if (!task) return false;
    const taskRecord = task as typeof task & { ticketId?: string };
    const ticketId = taskRecord.ticketId?.trim() || undefined;
    if (checkpoint.interval === 0) {
      try {
        await deliverTaskStartNotification(
          runtime,
          checkpoint,
          {
            taskId: checkpoint.taskId,
            runId: checkpoint.runId,
            interval: 0,
            taskName: task.name,
            ticketId,
            body,
          },
          () =>
            container
              .resolve(AgentManagementService)
              .sendTaskUpdatedPushNotification(agentId, '', checkpoint.taskId, task.name, {
                ticketId,
                sessionId,
                status: 'progress',
                progressMessage: body,
                imageUrl,
                taskRunId: checkpoint.runId,
                taskUpdateInterval: 0,
                attentionKind: 'speak',
              })
        );
      } catch (error) {
        console.warn(
          '[AvatarTool] Initial task speech delivery failed; no generic fallback',
          error
        );
      }
      return true;
    }
    const contentEventKey = buildTaskProgressContentEventKey({
      taskId: checkpoint.taskId,
      runId: checkpoint.runId,
      interval: checkpoint.interval,
      body,
    });
    const claimed = await runtime.claimProgressUpdate({
      runId: checkpoint.runId,
      eventKey: contentEventKey,
      payload: {
        taskId: checkpoint.taskId,
        runId: checkpoint.runId,
        interval: checkpoint.interval,
        taskName: task.name,
        ticketId,
        body,
      },
    });
    if (!claimed) {
      await runtime.appendEvent({
        runId: checkpoint.runId,
        type: 'task.progress_interval_suppressed',
        idempotencyKey: checkpoint.eventKey,
        payload: {
          taskId: checkpoint.taskId,
          interval: checkpoint.interval,
          reason: 'duplicate_content',
          contentEventKey,
        },
      });
      return false;
    }

    const agentManagement = container.resolve(AgentManagementService);
    const delivered = await agentManagement.sendTaskUpdatedPushNotification(
      agentId,
      '',
      checkpoint.taskId,
      task.name,
      {
        ticketId,
        sessionId,
        status: 'progress',
        progressMessage: body,
        imageUrl,
        taskRunId: checkpoint.runId,
        taskUpdateInterval: checkpoint.interval,
        attentionKind: 'speak',
      }
    );
    if (!delivered) {
      await runtime.releaseProgressUpdate({
        eventKey: contentEventKey,
        nudgeEventKey: `task-progress-nudge:${checkpoint.taskId}:${checkpoint.runId}:${checkpoint.interval}`,
      });
      console.warn(
        '[AvatarTool] Task progress notification was not delivered; released retry claim',
        {
          taskId: checkpoint.taskId,
          runId: checkpoint.runId,
          interval: checkpoint.interval,
        }
      );
      return false;
    }
    await runtime.appendEvent({
      runId: checkpoint.runId,
      type: 'task.progress_interval_delivered',
      idempotencyKey: checkpoint.eventKey,
      payload: {
        taskId: checkpoint.taskId,
        interval: checkpoint.interval,
        contentEventKey,
      },
    });
    console.log('[AvatarTool] Task progress notification recorded', {
      taskId: checkpoint.taskId,
      runId: checkpoint.runId,
      interval: checkpoint.interval,
      ticketId,
      taskName: task.name,
      content: body,
    });
    return true;
  } catch (error) {
    console.warn('[AvatarTool] Failed to emit task progress notification:', error);
    return false;
  }
};

/**
 * Get user info for variable substitution.
 * Returns timezone/locale from the system and user name/email from OAuth storage.
 */
async function getUserInfoVariables(recipientEmail?: string): Promise<UserInfoVariables> {
  const vars: UserInfoVariables = {};

  // Always available from the system
  try {
    const resolvedOptions = Intl.DateTimeFormat().resolvedOptions();
    vars.timezone = resolvedOptions.timeZone;
    vars.locale = resolvedOptions.locale;
    const now = new Date();
    const locale = vars.locale || 'en-US';
    vars.currentTime = vars.timezone
      ? now.toLocaleTimeString(locale, {
          timeZone: vars.timezone,
          hour: 'numeric',
          minute: '2-digit',
          hour12: true,
        })
      : now.toLocaleTimeString(locale, {
          hour: 'numeric',
          minute: '2-digit',
          hour12: true,
        });
  } catch {
    // Ignore errors
  }
  vars.os = resolveOsLabel();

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
      const activeSession = recipientEmail
        ? sessions.find(s => s?.user?.email?.trim().toLowerCase() === recipientEmail.toLowerCase())
        : sessions.find(s => s?.session?.isActive) || sessions[0];
      if (activeSession?.user) {
        if (activeSession.user.firstName) vars.firstName = activeSession.user.firstName;
        if (activeSession.user.lastName) vars.lastName = activeSession.user.lastName;
        if (activeSession.user.email) vars.email = activeSession.user.email;
        vars.firstName = resolveUserGivenName(vars);
        if (vars.firstName || vars.lastName) {
          vars.name = [vars.firstName, vars.lastName].filter(Boolean).join(' ');
        }
      }
    }
  } catch {
    // Ignore errors - user info is optional
  }

  if (recipientEmail) {
    vars.email = recipientEmail;
    vars.firstName = resolveUserGivenName(vars);
    if (vars.firstName || vars.lastName) {
      vars.name = [vars.firstName, vars.lastName].filter(Boolean).join(' ');
    }
  }

  // Try to get frontmost app (best-effort, optional)
  try {
    if (container.isRegistered(DesktopService)) {
      const desktopService = container.resolve(DesktopService);
      const frontMostApps = await resolveFrontmostApp(desktopService);
      if (frontMostApps) {
        vars.frontMostApps = frontMostApps;
      }
    }
  } catch {
    // Ignore errors - frontmost app is optional
  }

  return vars;
}

const resolveFrontmostApp = async (desktopService: DesktopService): Promise<string | null> => {
  const windows = await desktopService.getWindows();
  const summary = formatFrontmostWindowSummary(windows, { maxApps: 10 });
  return summary?.label ?? null;
};

/**
 * Substitute variables in text using JavaScript-like template syntax.
 *
 * Supported syntax:
 * - ${knowledge:variableName} - Namespace syntax for knowledge variables
 * - ${knowledge:variableName || 'fallback'} - With fallback value
 *
 * Supported variables:
 * - name - Full name
 * - firstName - First name
 * - lastName - Last name
 * - email - Email
 * - timezone - Timezone
 * - locale - Locale
 * - frontMostApps - Frontmost apps (up to 10) with window list
 * - currentTime - Local time (hour:minute)
 * - os - Operating system label
 *
 * If a variable doesn't exist and no fallback is provided, it's removed from the text.
 * Handles cleanup of surrounding whitespace/punctuation gracefully.
 */
export async function substituteVariables(text: string, recipientEmail?: string): Promise<string> {
  // Check if text contains any variable patterns
  if (!text.includes('${') || !KNOWLEDGE_VAR_RE.test(text)) {
    return text;
  }

  const vars = await getUserInfoVariables(recipientEmail);
  let result = text;

  // Debug: Log input and vars for troubleshooting
  if (SUBSTITUTE_DEBUG) {
    console.log('[substituteVariables] Input:', JSON.stringify(text));
    console.log('[substituteVariables] vars.currentTime:', vars.currentTime);
  }

  // Replace namespace syntax with optional fallback: ${knowledge:variableName || 'fallback'}
  // Pattern: ${namespace:varName} or ${namespace:varName || 'fallback'} or ${namespace:varName || "fallback"}
  result = result.replace(
    /,?\s*\$\{knowledge:(\w+)(?:\s*\|\|\s*['"]([^'"]+)['"])?\}/g,
    (match, varName, fallback) => {
      if (SUBSTITUTE_DEBUG) {
        console.log(
          '[substituteVariables] Match:',
          JSON.stringify(match),
          'varName:',
          varName,
          'fallback:',
          fallback
        );
      }
      const value = vars[varName as keyof UserInfoVariables];
      if (SUBSTITUTE_DEBUG) {
        console.log('[substituteVariables] Value for', varName, ':', value);
      }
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

  // Clean up any double spaces left behind
  result = result.replace(/\s{2,}/g, ' ').trim();

  if (SUBSTITUTE_DEBUG) {
    console.log('[substituteVariables] Output:', JSON.stringify(result));
  }
  return result;
}

/**
 * Strip namespace markers (action, emotion, knowledge) from text for display.
 * These markers are for TTS animation/emotion control and shouldn't appear in UI.
 * Pattern: ${namespace:value}, ${namespace:value:option}, ${namespace:value || 'fallback'}
 */
export function stripNamespaceMarkers(text: string): string {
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

function estimateSpeechDurationSeconds(text: string): number {
  const cleaned = stripNamespaceMarkers(text || '');
  if (!cleaned) {
    return 2;
  }
  const estimated = cleaned.length / 14;
  return Math.max(1.5, Math.min(12, estimated));
}

const avatarSessionStorageManager = new FileStorageManager();

function resolveAvatarSessionPath(sessionId: string, agentId?: string): string {
  return resolveSessionPath(avatarSessionStorageManager, {
    agentId,
    sessionId,
    ensureDirectory: true,
  });
}

const DEFAULT_AVATAR_FILE_TTS_TIMEOUT_MS = 20_000;

function getAvatarFileTtsTimeoutMs(): number {
  const raw = Number.parseInt(process.env.AGLIT_AVATAR_FILE_TTS_TIMEOUT_MS || '', 10);
  if (Number.isFinite(raw) && raw > 0) {
    return raw;
  }
  return DEFAULT_AVATAR_FILE_TTS_TIMEOUT_MS;
}

function hasReadyAudioFile(filePath: string): boolean {
  try {
    return fs.existsSync(filePath) && fs.statSync(filePath).size > 0;
  } catch {
    return false;
  }
}

function addLeadingSpeakAnimation(
  animations: TTSAnimation[],
  speakAnimation: AvatarAnimation | undefined,
  durationSeconds: number
): TTSAnimation[] {
  if (!speakAnimation) {
    return animations;
  }
  const hasExplicitLead = animations.some(anim => anim.name === speakAnimation && anim.time <= 0);
  if (hasExplicitLead) {
    return animations;
  }
  return [{ name: speakAnimation, time: 0, duration: durationSeconds }, ...animations];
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
  MotionRecording,
  MotionFrame,
} from '../../../../core/motion/motion-recording-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseTool } from '../../base-tool';
import {
  speak,
  isLanguageSupported,
  resolveVoiceAndLanguage,
  parseActionMarkers,
  TTSAnimation,
  TTSEmotion,
  TTSPhoneme,
} from '../../../../voice/cartesia-speech-service';
import { generateSpeechWithSentenceSplitting } from '../../../../voice/voice-tts-service';
import {
  speakWithCustomEndpoint,
  findCustomEndpoint,
  endpointSupportsTTS,
} from './custom-tts-bridge';
import { resolveSessionDirectories } from '../../../utils/session-desktop-artifacts';
import { AgentManagementService } from '../../../../agent/agent-management-service';
import { SystemSettingsService } from '../../../../system-settings-service';
import { CARTESIA_VOICE_AGENT_VOICE_IDS } from '@aglit-ai/types';
import { voiceWebSocketService } from '../../../../voice/voice-websocket-service';

// NOTE: Cartesia warmup is handled by voice-websocket-service.initialize() and server.ts.

type AvatarAction =
  | 'emotion'
  | 'animation'
  | 'speak'
  | 'walk_to'
  | 'look_at'
  | 'custom'
  | 'set_background'
  | 'set_lighting'
  | 'spawn_object'
  | 'remove_object'
  | 'modify_material'
  | 'mimic';

type MimicMode =
  | 'start'
  | 'stop'
  | 'record'
  | 'playback'
  | 'list_recordings'
  | 'delete_recording'
  | 'import_recording';
type FacingMode = 'user' | 'environment';
type SpeakMotionEngine = 'native' | 'dip';

type AvatarEmotion = 'neutral' | 'happy' | 'sad' | 'angry' | 'surprised' | 'thinking' | 'confused';
type AvatarAnimation =
  | 'idle'
  | 'walk'
  | 'walking'
  | 'jump'
  | 'wave'
  | 'greeting'
  | 'nod'
  | 'head_nod_yes'
  | 'shake_head'
  | 'shake_head_no'
  | 'arm_stretching'
  | 'neck_stretching'
  | 'thinking'
  | 'dance'
  | 'celebrate'
  | 'listening'
  | 'typing'
  | 'running';

const DEFAULT_SPEAK_ACTION: AvatarAnimation = 'nod';
const DEFAULT_SPEAK_EMOTION: AvatarEmotion = 'neutral';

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
  recording?: {
    name?: string;
    fps?: number;
    createdAt?: string;
    frames: MotionFrame[];
  };
}

interface AvatarToolArgs {
  action: AvatarAction;
  emotion?: AvatarEmotion;
  animation?: AvatarAnimation;
  /** Preferred animation for action=speak (dedicated speak parameter). */
  speak_action?: AvatarAnimation;
  /** Preferred emotion for action=speak (dedicated speak parameter). */
  speak_emotion?: AvatarEmotion;
  text?: string;
  proof?: {
    imageAssetUri: string;
    caption?: string;
  };
  target?: { x: number; y: number; z: number };
  /** If true (look_at only), capture a screenshot of the 3D scene and return capturePath. */
  capture?: boolean;
  /** Capture camera mode (look_at only). */
  captureMode?: 'avatar_pov' | 'current_camera';
  captureWidth?: number;
  captureHeight?: number;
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
  recording?: MimicConfig['recording'];
  // Speak + DiP motion parameters
  motion_engine?: SpeakMotionEngine;
  dip_action?: AvatarAnimation;
  dip_emotion?: AvatarEmotion;
  dip_duration?: number;
  dip_path?: string;
  dip_payload?: Record<string, unknown>;
  // TTS parameters for action=speak
  language?: string;
  /** Explicit voice ID override (if not provided, uses agent's configured voice) */
  voice?: string;
  speed?: number;
  use_cached?: boolean;
  /** Force file-based TTS even if voice session is active (for UI-initiated calls like intro phrases) */
  force_file?: boolean;
  /** Optional custom output path for pre-caching audio (internal use) */
  output_path?: string;
  /** Optional avatar ID - uses avatar's voice for speak action */
  avatarId?: string;
  /** Sample text for test_avatar action */
  testText?: string;
  __remoteAccess?: boolean;
}

type QuaternionTuple = [number, number, number, number];

const MIXAMO_TO_VRM_BONE_MAP: Record<string, string> = {
  mixamorigHips: 'hips',
  mixamorigSpine: 'spine',
  mixamorigSpine1: 'chest',
  mixamorigSpine2: 'upperChest',
  mixamorigNeck: 'neck',
  mixamorigHead: 'head',
  mixamorigLeftShoulder: 'leftShoulder',
  mixamorigLeftArm: 'leftUpperArm',
  mixamorigLeftForeArm: 'leftLowerArm',
  mixamorigLeftHand: 'leftHand',
  mixamorigRightShoulder: 'rightShoulder',
  mixamorigRightArm: 'rightUpperArm',
  mixamorigRightForeArm: 'rightLowerArm',
  mixamorigRightHand: 'rightHand',
  mixamorigLeftUpLeg: 'leftUpperLeg',
  mixamorigLeftLeg: 'leftLowerLeg',
  mixamorigLeftFoot: 'leftFoot',
  mixamorigLeftToeBase: 'leftToes',
  mixamorigRightUpLeg: 'rightUpperLeg',
  mixamorigRightLeg: 'rightLowerLeg',
  mixamorigRightFoot: 'rightFoot',
  mixamorigRightToeBase: 'rightToes',
};

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function toQuaternionTuple(value: unknown): QuaternionTuple | null {
  if (!Array.isArray(value) || value.length !== 4) {
    return null;
  }
  const [x, y, z, w] = value;
  if (!isFiniteNumber(x) || !isFiniteNumber(y) || !isFiniteNumber(z) || !isFiniteNumber(w)) {
    return null;
  }
  return [x, y, z, w];
}

function normalizeBoneName(rawBoneName: string): string {
  const directMatch = MIXAMO_TO_VRM_BONE_MAP[rawBoneName];
  if (directMatch) return directMatch;

  const normalized = rawBoneName.trim();
  const lower = normalized.toLowerCase();
  const caseInsensitiveMatch = Object.entries(MIXAMO_TO_VRM_BONE_MAP).find(
    ([key]) => key.toLowerCase() === lower
  );
  return caseInsensitiveMatch?.[1] || normalized;
}

function extractQuaternionTracks(input: unknown): Record<string, QuaternionTuple[]> | undefined {
  if (!input || typeof input !== 'object') return undefined;

  const out: Record<string, QuaternionTuple[]> = {};
  for (const [boneName, frames] of Object.entries(input as Record<string, unknown>)) {
    if (!Array.isArray(frames)) continue;
    const quats: QuaternionTuple[] = [];
    for (const frameValue of frames) {
      const parsed = toQuaternionTuple(frameValue);
      if (parsed) {
        quats.push(parsed);
      }
    }
    if (quats.length > 0) {
      out[normalizeBoneName(boneName)] = quats;
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function extractScalarTracks(input: unknown): Record<string, number[]> | undefined {
  if (!input || typeof input !== 'object') return undefined;

  const out: Record<string, number[]> = {};
  for (const [trackName, values] of Object.entries(input as Record<string, unknown>)) {
    if (!Array.isArray(values)) continue;
    const nums = values.filter(isFiniteNumber);
    if (nums.length > 0) {
      out[trackName] = nums;
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function axisAngleToQuat(
  axis: { x: number; y: number; z: number },
  angleRad: number
): QuaternionTuple {
  const half = angleRad * 0.5;
  const s = Math.sin(half);
  return [axis.x * s, axis.y * s, axis.z * s, Math.cos(half)];
}

/**
 * Tool for controlling the 3D VRM avatar's expressions, animations, and speech.
 * Emits events to the UI for real-time avatar control.
 */
export class AvatarTool extends BaseTool {
  get id(): string {
    return 'p1_system';
  }

  get name(): string {
    return 'p1_system';
  }

  get categories(): string[] {
    return ['System', 'Avatar'];
  }

  get providerId(): string {
    return 'system';
  }

  get sampleUtterances(): SampleUtteranceConfig[] {
    return [
      {
        utterance: 'what time is it',
        fixedInputs: {
          action: 'speak',
          text: 'It is ${knowledge:currentTime}',
        },
      },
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
        speak_action,
        speak_emotion,
        motion_engine,
        dip_action,
        dip_emotion,
        dip_duration,
        text,
        target,
        capture,
        captureMode,
        captureWidth,
        captureHeight,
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
        recording,
        dip_path,
        dip_payload,
        // TTS parameters
        language = 'en',
        voice: explicitVoice,
        speed,
        use_cached,
        force_file,
        output_path,
        proof,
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
        'walk_to',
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

      const nativeSpeechOwner = action === 'speak' && context?.sessionId && context.agentId && context.id
        ? (await import('../../../../provider/codex-native-invocation')).nativeFinalOwnerForTool(
            context.sessionId, context.agentId, context.id
          )
        : null;
      let nativeSpeechReceipt: Record<string, unknown> | undefined;
      let resolvedSpeakProof: { imageAssetUri: string; caption?: string } | undefined;
      if (action === 'speak' && proof !== undefined) {
        if (!proof || typeof proof !== 'object' || Array.isArray(proof)) {
          return this.createErrorResult('proof must be an object for action=speak', {
            windowId: 'system',
          });
        }
        const imageAssetUri =
          typeof proof.imageAssetUri === 'string' ? proof.imageAssetUri.trim() : '';
        if (!imageAssetUri || !context?.agentId || !context.sessionId) {
          return this.createErrorResult(
            'speak proof requires proof.imageAssetUri plus agent and session context',
            { windowId: 'system' }
          );
        }
        resolvedSpeakProof =
          (await resolveAvatarSpeakProofForSession(
            {
              imageAssetUri,
              ...(typeof proof.caption === 'string' ? { caption: proof.caption } : {}),
              agentId: context.agentId,
              sessionId: context.sessionId,
            },
            avatarSessionStorageManager
          )) ?? undefined;
        if (!resolvedSpeakProof) {
          return this.createErrorResult(
            'proof.imageAssetUri must be a recent, nonblank image from this exact agent/session scope',
            { windowId: 'system' }
          );
        }
      }

      const resolvedSpeakAction: AvatarAnimation | undefined =
        action === 'speak'
          ? (speak_action ?? dip_action ?? animation ?? DEFAULT_SPEAK_ACTION)
          : (speak_action ?? dip_action ?? animation);
      const resolvedSpeakEmotion: AvatarEmotion | undefined =
        action === 'speak'
          ? (speak_emotion ?? dip_emotion ?? emotion ?? DEFAULT_SPEAK_EMOTION)
          : (speak_emotion ?? dip_emotion ?? emotion);

      if (action === 'look_at' && !target) {
        return this.createErrorResult('target parameter is required for action=look_at', {
          windowId: 'system',
        });
      }

      if (action === 'walk_to' && !target) {
        return this.createErrorResult('target parameter is required for action=walk_to', {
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
          'import_recording',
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

        if (mimicMode === 'import_recording') {
          if (!recording || !Array.isArray(recording.frames) || recording.frames.length === 0) {
            return this.createErrorResult(
              'recording.frames is required for mimicMode=import_recording',
              { windowId: 'system' }
            );
          }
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
            recording,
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

      // Best-effort: download remote GLB/GLTF into the session so the renderer can load it
      // without running into CORS issues (common on model hosting CDNs).
      if (
        action === 'spawn_object' &&
        spawnObject?.type === 'model' &&
        typeof spawnObject.modelUrl === 'string' &&
        /^https?:\/\//i.test(spawnObject.modelUrl) &&
        context?.agentId &&
        context?.sessionId
      ) {
        const localUrl = await this.downloadModelToSessionAssets({
          agentId: context.agentId,
          sessionId: context.sessionId,
          sourceUrl: spawnObject.modelUrl,
          objectId: spawnObject.id || objectId || 'model',
        });
        if (localUrl) {
          spawnObject = { ...spawnObject, modelUrl: localUrl };
        }
      }

      // Emit avatar action event to UI
      // Skip early emit for speak with force_file - it has its own handling after TTS generation
      const sessionId = context?.sessionId;
      const skipEarlyEmit = action === 'speak' && force_file;
      if (sessionId && !skipEarlyEmit) {
        const event = {
          type: 'avatar_action' as const,
          payload: {
            action,
            emotion,
            animation,
            text:
              action === 'speak' && typeof text === 'string'
                ? sanitizeDirectorSpeakText(text)
                : text,
            target,
            blend_shapes,
            duration,
            background,
            lighting,
            object: spawnObject || object,
            material,
            ...(resolvedSpeakProof ? { proofImageUrl: resolvedSpeakProof.imageAssetUri } : {}),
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
        case 'walk_to':
          message = `Avatar walking to: (${target?.x}, ${target?.y}, ${target?.z})`;
          resultData.target = target;
          break;
        case 'speak': {
          // Substitute variables in text (e.g., ${name} -> "John Doe", ${firstName || 'there'} -> "John")
          const remoteAuth = context?.metadata?.remoteAuth as { userEmail?: unknown } | undefined;
          const currentRecipient =
            context?.metadata?.userInitiated === true && typeof remoteAuth?.userEmail === 'string'
              ? remoteAuth.userEmail.trim()
              : '';
          const sessionRecipient =
            !currentRecipient && context?.sessionId
              ? readSessionConfig(
                  resolveAvatarSessionPath(context.sessionId, context.agentId)
                )?.remoteAuth?.userEmail?.trim()
              : undefined;
          const processedText = sanitizeDirectorSpeakText(
            await substituteVariables(text!, currentRecipient || sessionRecipient)
          );
          // Avatar speech is UI/audio output only. Email-bound sessions are delivered by
          // respond_to_user or final-message fallback so progress acknowledgements do not
          // become duplicate outbound emails.
          const speakAnimation = resolvedSpeakAction;
          const speakEmotion = resolvedSpeakEmotion;
          const shouldUseDipMotion =
            motion_engine === 'dip' ||
            Boolean(dip_path || dip_payload || dip_action || dip_emotion);
          const estimatedSpeechDurationSec = estimateSpeechDurationSeconds(processedText);
          const dipDurationSeconds =
            typeof dip_duration === 'number' && Number.isFinite(dip_duration) && dip_duration > 0
              ? dip_duration
              : estimatedSpeechDurationSec;

          if (sessionId && speakAnimation) {
            try {
              emitEventToSession(sessionId, {
                type: 'avatar_action' as const,
                payload: {
                  action: 'animation',
                  animation: speakAnimation,
                  duration: estimatedSpeechDurationSec,
                },
                timestamp: Date.now(),
              });
            } catch (emitError) {
              console.warn('[AvatarTool] Failed to emit speak animation event:', emitError);
            }
          }
          if (sessionId && speakEmotion) {
            try {
              emitEventToSession(sessionId, {
                type: 'avatar_action' as const,
                payload: {
                  action: 'emotion',
                  emotion: speakEmotion,
                  duration: estimatedSpeechDurationSec,
                },
                timestamp: Date.now(),
              });
            } catch (emitError) {
              console.warn('[AvatarTool] Failed to emit speak emotion event:', emitError);
            }
          }

          if (sessionId && shouldUseDipMotion) {
            try {
              const dipRecording =
                dip_path || dip_payload
                  ? this.convertDipToPlaybackRecording(
                      await this.loadDipPayload({ dip_path, dip_payload }),
                      {
                        agentId: context?.agentId || 'root-agent',
                        recordingName: recordingName || 'speak-dip',
                        fallbackFps: 30,
                      }
                    )
                  : this.buildSpeakDipRecording({
                      agentId: context?.agentId || 'root-agent',
                      action: speakAnimation!,
                      emotion: speakEmotion!,
                      durationSeconds: dipDurationSeconds,
                    });

              emitEventToSession(sessionId, {
                type: 'avatar_mimic_playback',
                recording: dipRecording,
              });
              resultData.motion_engine = 'dip';
              resultData.dip_recording_id = dipRecording.id;
              resultData.dip_frame_count = dipRecording.frameCount;
            } catch (dipError) {
              if (dip_path || dip_payload) {
                throw dipError;
              }
              console.warn('[AvatarTool] Failed to generate/play DiP motion:', dipError);
            }
          }

          // Get agent's TTS settings (SSOT for voice config)
          const voiceSessionId = context?.sessionId;
          const hasVoiceSession = voiceSessionId
            ? voiceWebSocketService.hasVoiceSession(voiceSessionId)
            : false;
          const canStreamTTS =
            !output_path && !force_file && Boolean(voiceSessionId && hasVoiceSession);
          const shouldGenerateFileTts = Boolean(output_path || force_file);
          const shouldSynthesizeAudio = canStreamTTS || shouldGenerateFileTts;
          let voice: string | undefined = explicitVoice;
          let agentSpeed: number | undefined;

          // Agent voice settings are irrelevant for the normal text-only acknowledgement path.
          // Avoid a durable agent lookup when no audio will be synthesized.
          if (shouldSynthesizeAudio && context?.agentId) {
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

          // Calculate effective TTS speed
          const ttsSpeed = typeof speed === 'number' && Number.isFinite(speed) ? speed : agentSpeed;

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
          const langToCheck = resolved.detectedLang || language || 'en';
          if (!isLanguageSupported(langToCheck)) {
            return this.createErrorResult(
              `Language "${langToCheck}" requires espeak-ng to be installed. On macOS: brew install espeak-ng`,
              { windowId: 'system' }
            );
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
          let outputPath: string | null = null;
          let audioPath: string | null = null;
          if (shouldSynthesizeAudio) {
            // Determine output path lazily. Text-mode speak calls should not create
            // phantom speech artifacts or persist a non-existent audio URL.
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
                audioPath = `/session-assets/sessions/${encodeURIComponent(context.sessionId)}/artifacts/speech/${encodeURIComponent(
                  fileName
                )}`;
              } else {
                // No session - use tmpdir (lazy sessions before session is created)
                const fileName = `speak-${Date.now()}.wav`;
                outputPath = path.join(os.tmpdir(), fileName);
                audioPath = outputPath;
              }
            }
          }
          console.log('[AvatarTool] TTS check:', {
            sessionId: voiceSessionId,
            output_path: !!output_path,
            force_file: !!force_file,
            hasVoiceSession,
            canStreamTTS,
            shouldSynthesizeAudio,
          });

          const textAnimations = addLeadingSpeakAnimation(
            parseActionMarkers(processedText),
            speakAnimation,
            estimatedSpeechDurationSec
          );
          const textEmotions = speakEmotion
            ? [{ name: speakEmotion, position: 0, intensity: 1 }]
            : undefined;

          if (!shouldSynthesizeAudio) {
            ttsResult = {
              path: 'text-only',
              animations: textAnimations.length > 0 ? textAnimations : undefined,
              emotions: textEmotions,
            };
          } else {
            // Get custom TTS settings from agent first, then fall back to system settings
            // IMPORTANT: Only use system's custom TTS if agent has NO ttsProvider set at all.
            // If agent explicitly has ttsProvider (even if not 'custom'), don't inherit system's custom endpoint.
            try {
              let providerSettings = null;
              let agentHasTTSProvider = false;

              // Check agent-level settings first
              if (context?.agentId) {
                const agentService = container.resolve(AgentManagementService);
                const agent = await agentService.getAgent(context.agentId);
                console.log('[AvatarTool] Agent TTS config:', {
                  agentId: context.agentId,
                  ttsProvider: agent?.providerSettings?.ttsProvider ?? 'not set',
                  hasProviderSettings: !!agent?.providerSettings,
                });
                // Check if agent has any TTS provider setting.
                if (agent?.providerSettings?.ttsProvider) {
                  agentHasTTSProvider = true;
                  if (agent.providerSettings.ttsProvider === 'custom') {
                    providerSettings = agent.providerSettings;
                  }
                  // If agent has ttsProvider but it's not 'custom', don't use custom TTS
                }
              }

              // Only fall back to system settings if agent doesn't have ANY ttsProvider set
              // This prevents agents with their own default provider from inheriting system custom endpoints.
              if (!providerSettings && !agentHasTTSProvider) {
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
                      outputPath!
                    );
                    ttsResult = { path: customResult.path, durationMs: customResult.durationMs };
                  } catch (customErr) {
                    console.error('[AvatarTool] ❌ Custom TTS error:', customErr);
                    console.log('[AvatarTool] 📢 Falling back to Cartesia TTS');
                    // Fall through to Cartesia
                  }
                } else {
                  console.warn(
                    '[AvatarTool] Custom TTS endpoint not found or lacks TTS capability'
                  );
                }
              }
            } catch (err) {
              console.warn('[AvatarTool] Error checking custom TTS settings:', err);
            }
          }

          // Fall back to Cartesia TTS if custom endpoint not used or failed
          let ttsDegradedReason: string | null = null;
          let ttsRecoveredFromTimeout = false;
          if (!ttsResult) {
            console.log('[AvatarTool] 🎤 Generating TTS with Cartesia:', {
              voice: ttsVoice,
              lang: ttsLang,
              speed: ttsSpeed,
              outputPath,
            });

            // For voice sessions, use the speech queue for proper ordering
            // This ensures tool reasons are spoken BEFORE the actual speech content
            // Queue processing handles sentence-level chunking for low latency
            if (canStreamTTS && voiceSessionId && context?.sessionId) {
              console.log(
                '[AvatarTool] 🔊 Voice session active; streaming handled by provider events'
              );

              // Mark as streamed; VoiceWebSocketService will speak on tool_start events.
              streamed = true;
              ttsResult = {
                path: 'streamed',
                durationMs: undefined,
                animations: textAnimations.length > 0 ? textAnimations : undefined,
                emotions: textEmotions,
              };
            } else if (!ttsResult) {
              // Non-voice session: generate audio file with sentence splitting for lower latency
              // Send text immediately to dialog so UI shows it before TTS generation completes
              const displayTextEarly = stripNamespaceMarkers(processedText);
              console.log('[AvatarTool] 📝 Sending early text:', {
                voiceSessionId,
                hasVoiceSession: voiceSessionId
                  ? voiceWebSocketService.hasVoiceSession(voiceSessionId)
                  : false,
                textPreview: displayTextEarly.slice(0, 50),
              });
              if (voiceSessionId) {
                const sent = voiceWebSocketService.sendTextToDialog(
                  voiceSessionId,
                  displayTextEarly
                );
                console.log('[AvatarTool] 📝 Early text sent:', sent);
              }

              // Use sentence-splitting TTS for pipelined generation (reduces total time)
              const fileTtsTimeoutMs = getAvatarFileTtsTimeoutMs();
              const splitOutcome = (await Promise.race([
                generateSpeechWithSentenceSplitting(processedText, outputPath!, {
                  voice: ttsVoice || CARTESIA_VOICE_AGENT_VOICE_IDS.masculine,
                  speed: ttsSpeed || 1.2,
                  lang: ttsLang || 'en-us',
                }).then(result => ({ kind: 'resolved' as const, result })),
                new Promise<{ kind: 'timeout' }>(resolve =>
                  setTimeout(() => resolve({ kind: 'timeout' }), fileTtsTimeoutMs)
                ),
              ])) as
                | {
                    kind: 'resolved';
                    result: Awaited<ReturnType<typeof generateSpeechWithSentenceSplitting>>;
                  }
                | { kind: 'timeout' };

              console.log('[AvatarTool] 🎬 Parsed animations from text:', {
                processedTextPreview: processedText.slice(0, 100),
                hasActionMarker: processedText.includes('${action:'),
                animations: textAnimations,
                animationsLength: textAnimations.length,
              });

              if (splitOutcome.kind === 'timeout') {
                if (hasReadyAudioFile(outputPath!)) {
                  console.warn(
                    `[AvatarTool] ⏱️ File TTS timed out after ${fileTtsTimeoutMs}ms, but audio file exists. Recovering with generated audio.`
                  );
                  ttsRecoveredFromTimeout = true;
                  ttsResult = {
                    path: outputPath!,
                    animations: textAnimations.length > 0 ? textAnimations : undefined,
                    emotions: textEmotions,
                  };
                } else {
                  ttsDegradedReason = `File TTS timed out after ${fileTtsTimeoutMs}ms`;
                  console.warn(
                    `[AvatarTool] ⏱️ ${ttsDegradedReason}. Proceeding without audio to avoid blocking the session.`
                  );
                  ttsResult = {
                    path: 'degraded-no-audio',
                    animations: textAnimations.length > 0 ? textAnimations : undefined,
                    emotions: textEmotions,
                  };
                }
              } else {
                if (splitOutcome.result.error) {
                  console.error(
                    '[AvatarTool] ❌ Sentence-split TTS error:',
                    splitOutcome.result.error
                  );
                  return this.createErrorResult(splitOutcome.result.error, { windowId: 'system' });
                }

                ttsResult = {
                  path: outputPath!,
                  animations: textAnimations.length > 0 ? textAnimations : undefined,
                  emotions: textEmotions,
                };
              }
            }
          }

          if (!ttsResult?.path && !streamed) {
            console.error('[AvatarTool] ❌ TTS failed to produce audio file');
            return this.createErrorResult('TTS failed to produce audio file', {
              windowId: 'system',
            });
          }

          const audioSkipped = ttsResult?.path === 'text-only';
          console.log(
            audioSkipped
              ? '[AvatarTool] ✅ Text-mode avatar acknowledgement completed without audio'
              : '[AvatarTool] ✅ TTS generated successfully, audioPath:',
            audioSkipped ? { sessionId: voiceSessionId } : audioPath
          );
          // Strip namespace markers for display (${action:wave}, etc. shouldn't show in UI)
          const displayText = stripNamespaceMarkers(processedText);
          const preview =
            displayText && displayText.length > 100
              ? displayText.slice(0, 100) + '...'
              : displayText;
          message = `Avatar speaking: "${preview}"`;
          resultData.text = displayText;
          if (resolvedSpeakProof) {
            resultData.proof = resolvedSpeakProof;
            resultData.framePath = resolvedSpeakProof.imageAssetUri;
          }
          if (speakAnimation) {
            resultData.speak_action = speakAnimation;
          }
          if (speakEmotion) {
            resultData.speak_emotion = speakEmotion;
          }
          if (ttsRecoveredFromTimeout) {
            resultData.ttsRecoveredFromTimeout = true;
            resultData.ttsTimeoutMs = getAvatarFileTtsTimeoutMs();
          }
          if (ttsDegradedReason) {
            resultData.ttsDegraded = true;
            resultData.ttsError = ttsDegradedReason;
            resultData.ttsTimeoutMs = getAvatarFileTtsTimeoutMs();
          }
          if (!streamed) {
            if (audioSkipped) {
              resultData.audioSkipped = true;
              resultData.audioSkipReason = 'text_mode';
            } else if (!ttsDegradedReason && audioPath) {
              resultData.audioPath = audioPath;
            }
            // Emit speak event with audioPath for non-streaming TTS so client can play it
            // This is important for smart summons where voice WebSocket isn't connected yet
            // Skip when force_file is set - the UI caller handles audio directly from the result
            if (sessionId && !force_file) {
              console.log('[AvatarTool] 📢 Emitting speak event for non-streaming TTS');
              emitEventToSession(sessionId, {
                type: 'avatar_action' as const,
                payload: {
                  action: 'speak',
                  text: displayText,
                  ...(ttsDegradedReason || audioSkipped ? {} : { audioPath }),
                  animations: ttsResult?.animations,
                  emotions: ttsResult?.emotions,
                  phonemes: ttsResult?.phonemes,
                  ...(resolvedSpeakProof
                    ? { proofImageUrl: resolvedSpeakProof.imageAssetUri }
                    : {}),
                },
                timestamp: Date.now(),
              });
            }
          } else {
            resultData.audioPath = 'streamed';
            resultData.streamed = true;
            resultData.playedLocally = true;
          }
          // Include animation timeline if TTS returned any
          if (ttsResult?.animations && ttsResult.animations.length > 0) {
            resultData.animations = ttsResult.animations;
            console.log('[AvatarTool] 🎭 Animation timeline:', ttsResult.animations);
          } else if (speakAnimation) {
            resultData.animations = [
              { name: speakAnimation, time: 0, duration: estimatedSpeechDurationSec },
            ];
          }
          // Include emotion markers if TTS returned any
          if (ttsResult?.emotions && ttsResult.emotions.length > 0) {
            resultData.emotions = ttsResult.emotions;
            console.log('[AvatarTool] 😊 Emotion markers:', ttsResult.emotions);
          } else if (speakEmotion) {
            resultData.emotions = [{ name: speakEmotion, position: 0, intensity: 1 }];
          }
          // Include phoneme timing for lip sync
          if (ttsResult?.phonemes && ttsResult.phonemes.length > 0) {
            resultData.phonemes = ttsResult.phonemes;
            console.log('[AvatarTool] 👄 Phoneme timing:', ttsResult.phonemes.length, 'phonemes');
          }
          // Persist dialog content for session reopen (same pattern as scene state)
          if (context?.agentId && context?.sessionId && displayText) {
            const sessionPath = resolveAvatarSessionPath(context.sessionId, context.agentId);
            void updateSessionDialogContent(sessionPath, displayText, {
              audioPath: streamed || audioSkipped || ttsDegradedReason ? null : audioPath,
              kind: 'spoken',
              updatedAt: Date.now(),
            });
          }
          if (nativeSpeechOwner) {
            nativeSpeechReceipt = {
              executionId: context!.id,
              ...nativeSpeechOwner,
              ...(!streamed && !audioSkipped && !ttsDegradedReason && audioPath ? { audioPath } : {}),
              ...(resolvedSpeakProof ? { proof: {
                assetUri: resolvedSpeakProof.imageAssetUri,
                mimeType: 'image/png',
                thumbnailAssetUri: resolvedSpeakProof.imageAssetUri,
                caption: resolvedSpeakProof.caption,
              } } : {}),
            };
          } else {
          deliverAssistantTimelineMessage({
            agentId: context?.agentId,
            sessionId: context?.sessionId,
            content: displayText,
            source: force_file
              ? 'avatar_speak_file'
              : streamed
                ? 'avatar_speak_stream'
                : 'avatar_speak',
            metadata: {
              fromVoiceSpeech: true,
              ...(typeof context?.id === 'string' && context.id.trim()
                ? { toolExecutionId: context.id.trim() }
                : {}),
              ...(streamed || audioSkipped || ttsDegradedReason || !audioPath ? {} : { audioPath }),
            },
            proof: resolvedSpeakProof
              ? {
                  assetUri: resolvedSpeakProof.imageAssetUri,
                  mimeType: 'image/png',
                  thumbnailAssetUri: resolvedSpeakProof.imageAssetUri,
                  caption: resolvedSpeakProof.caption,
                }
              : undefined,
          });
          void this.postEmailRelayForSpeak(displayText, context);
          }
          break;
        }
        case 'look_at':
          message = `Avatar looking at: (${target?.x}, ${target?.y}, ${target?.z})`;
          resultData.target = target;

          if (
            capture === true &&
            context?.agentId &&
            context?.sessionId &&
            __remoteAccess !== true // best-effort; remote access clients won't have local electron renderer
          ) {
            // Give the renderer a frame to apply look target before capture.
            await new Promise(resolve => setTimeout(resolve, 80));
            const capturePath = await this.captureAvatarSceneView({
              agentId: context.agentId,
              sessionId: context.sessionId,
              mode: captureMode ?? 'avatar_pov',
              width: captureWidth,
              height: captureHeight,
            });
            if (capturePath) {
              resultData.capturePath = capturePath;
              message += ` (captured: ${capturePath})`;
            }
          }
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
            const sessionPath = resolveAvatarSessionPath(context.sessionId, context.agentId);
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
            const sessionPath = resolveAvatarSessionPath(context.sessionId, context.agentId);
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
            const sessionPath = resolveAvatarSessionPath(context.sessionId, context.agentId);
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
            const sessionPath = resolveAvatarSessionPath(context.sessionId, context.agentId);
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
        if (!nativeSpeechOwner && typeof resultData.text === 'string') {
          // The visible acknowledgement is already persisted by this point. Push delivery can
          // involve durable-store and network work, so it must never delay the speak response.
          setImmediate(() => {
            void (async () => {
              try {
                const handledTaskProgress = await emitTaskProgressNotification(
                  context,
                  resultData.text,
                  resolvedSpeakProof?.imageAssetUri
                );
                if (!handledTaskProgress && context?.agentId && context.sessionId) {
                  const agentManagement = container.resolve(AgentManagementService);
                  const agent = await agentManagement.getAgent(context.agentId).catch(() => null);
                  await agentManagement.sendSessionCompletedPushNotification(
                    context.agentId,
                    agent?.name || context.agentId,
                    context.sessionId,
                    resultData.text,
                    '',
                    resolvedSpeakProof?.imageAssetUri,
                    'speak'
                  );
                }
              } catch (notificationError) {
                console.warn(
                  '[AvatarTool] Failed to deliver speak notification:',
                  notificationError
                );
              }
            })();
          });
        }
        console.log('[AvatarTool] 📦 Returning resultData:', {
          action,
          hasAnimations: !!resultData.animations,
          animationCount: resultData.animations?.length ?? 0,
          animations: resultData.animations,
          hasText: !!resultData.text,
          textPreview: resultData.text?.slice(0, 50),
        });
      }

      const result = this.createSuccessResult(resultData, 'system', message);
      if (nativeSpeechReceipt) result._meta = { ...result._meta, nativeSpeechReceipt };
      return result;
    } catch (error: any) {
      console.error('[AvatarTool] Error:', error);
      return this.createErrorResult(error.message || 'Avatar action failed', {
        windowId: 'system',
      });
    }
  }

  private async postEmailRelayForSpeak(
    text: string,
    context?: ToolExecutionContext
  ): Promise<void> {
    const trimmedSessionId =
      typeof context?.sessionId === 'string' && context.sessionId.trim().length > 0
        ? context.sessionId.trim()
        : null;
    const trimmedText = typeof text === 'string' ? text.trim() : '';
    if (!trimmedSessionId || !trimmedText) {
      return;
    }

    const executionId =
      typeof context?.id === 'string' && context.id.trim().length > 0 ? context.id.trim() : '';
    if (executionId.includes('email_relay_speak')) {
      return;
    }

    try {
      const emailRelayService = container.resolve(TaskEmailRelayService);
      if (!emailRelayService.claimProgressMessageRelay(trimmedSessionId)) {
        return;
      }

      const result = await emailRelayService.postSessionMessage(trimmedSessionId, trimmedText, {
        auditLinkLabel: 'View task',
      });
      if (!result.sent && result.reason && result.reason !== 'no_target') {
        console.warn(
          `[AvatarTool] Failed to post email progress message for session ${trimmedSessionId}: ${result.reason}${result.error ? ` (${result.error})` : ''}`
        );
      }
    } catch (error) {
      console.warn(
        `[AvatarTool] Failed to post email progress message for session ${trimmedSessionId}:`,
        error
      );
    }
  }

  private async loadDipPayload(config: {
    dip_path?: string;
    dip_payload?: Record<string, unknown>;
  }): Promise<Record<string, unknown>> {
    if (config.dip_payload && typeof config.dip_payload === 'object') {
      return config.dip_payload;
    }

    const rawPath = typeof config.dip_path === 'string' ? config.dip_path.trim() : '';
    if (!rawPath) {
      throw new Error('dip_path or dip_payload is required for DiP motion');
    }

    const expandedPath = rawPath.startsWith('~/')
      ? path.join(os.homedir(), rawPath.slice(2))
      : rawPath;
    const absolutePath = path.isAbsolute(expandedPath)
      ? expandedPath
      : path.resolve(process.cwd(), expandedPath);

    const content = await fs.promises.readFile(absolutePath, 'utf-8');
    let parsed: unknown;
    try {
      parsed = JSON.parse(content);
    } catch (error) {
      throw new Error(
        `dip_path is not valid JSON: ${absolutePath} (${(error as Error)?.message || 'parse error'})`
      );
    }

    if (!parsed || typeof parsed !== 'object') {
      throw new Error(`dip_path JSON must contain an object payload: ${absolutePath}`);
    }

    return parsed as Record<string, unknown>;
  }

  private convertDipPayloadToRecordingInput(payload: Record<string, unknown>): {
    name?: string;
    fps?: number;
    createdAt?: string;
    frames: MotionFrame[];
    inferredTrackFace: boolean;
    inferredTrackPose: boolean;
    inferredTrackHands: boolean;
  } {
    const rootCandidate =
      payload.recording && typeof payload.recording === 'object'
        ? (payload.recording as Record<string, unknown>)
        : payload;

    const explicitFrames = Array.isArray(rootCandidate.frames)
      ? (rootCandidate.frames as unknown[])
      : null;
    if (explicitFrames && explicitFrames.length > 0) {
      const frames: MotionFrame[] = [];
      let hasFace = false;
      let hasPose = false;
      let hasHands = false;
      for (const entry of explicitFrames) {
        if (!entry || typeof entry !== 'object') continue;
        const frameObj = entry as Record<string, unknown>;
        const tRaw = frameObj.t;
        const t = isFiniteNumber(tRaw) ? tRaw : frames.length * (1000 / 30);
        const frame: MotionFrame = { t };

        if (frameObj.face && typeof frameObj.face === 'object') {
          const face = Object.fromEntries(
            Object.entries(frameObj.face as Record<string, unknown>).filter(([, v]) =>
              isFiniteNumber(v)
            )
          ) as Record<string, number>;
          if (Object.keys(face).length > 0) {
            frame.face = face;
            hasFace = true;
          }
        }

        const poseTracks = extractQuaternionTracks(frameObj.pose);
        if (poseTracks) {
          frame.pose = Object.fromEntries(
            Object.entries(poseTracks).map(([bone, quats]) => [bone, quats[0]])
          ) as Record<string, QuaternionTuple>;
          hasPose = true;
        }

        const leftHandTracks = extractQuaternionTracks(frameObj.leftHand);
        if (leftHandTracks) {
          frame.leftHand = Object.fromEntries(
            Object.entries(leftHandTracks).map(([bone, quats]) => [bone, quats[0]])
          ) as Record<string, QuaternionTuple>;
          hasHands = true;
        }

        const rightHandTracks = extractQuaternionTracks(frameObj.rightHand);
        if (rightHandTracks) {
          frame.rightHand = Object.fromEntries(
            Object.entries(rightHandTracks).map(([bone, quats]) => [bone, quats[0]])
          ) as Record<string, QuaternionTuple>;
          hasHands = true;
        }

        frames.push(frame);
      }

      if (frames.length === 0) {
        throw new Error('dip payload contains frames but none were valid');
      }

      return {
        name: typeof rootCandidate.name === 'string' ? rootCandidate.name : undefined,
        fps: isFiniteNumber(rootCandidate.fps) ? rootCandidate.fps : undefined,
        createdAt:
          typeof rootCandidate.createdAt === 'string' ? rootCandidate.createdAt : undefined,
        frames,
        inferredTrackFace: hasFace,
        inferredTrackPose: hasPose,
        inferredTrackHands: hasHands,
      };
    }

    const fps = isFiniteNumber(rootCandidate.fps) ? rootCandidate.fps : 30;
    const frameDurationMs = 1000 / Math.max(1, fps);

    const poseTracks = extractQuaternionTracks(
      rootCandidate.pose ??
        rootCandidate.bones ??
        rootCandidate.joints ??
        rootCandidate.jointRotations
    );
    const leftHandTracks = extractQuaternionTracks(rootCandidate.leftHand);
    const rightHandTracks = extractQuaternionTracks(rootCandidate.rightHand);
    const faceTracks = extractScalarTracks(rootCandidate.face ?? rootCandidate.blendShapes);
    const timestampsMs = Array.isArray(rootCandidate.timestampsMs)
      ? (rootCandidate.timestampsMs.filter(isFiniteNumber) as number[])
      : [];

    let frameCount = timestampsMs.length;
    const allQuatTracks = [poseTracks, leftHandTracks, rightHandTracks].filter(Boolean) as Array<
      Record<string, QuaternionTuple[]>
    >;
    for (const trackGroup of allQuatTracks) {
      for (const quats of Object.values(trackGroup)) {
        frameCount = Math.max(frameCount, quats.length);
      }
    }
    if (faceTracks) {
      for (const values of Object.values(faceTracks)) {
        frameCount = Math.max(frameCount, values.length);
      }
    }

    if (frameCount <= 0) {
      throw new Error(
        'dip payload must provide either frames[] or quaternion/scalar tracks (pose/bones/face)'
      );
    }

    const frames: MotionFrame[] = [];
    for (let i = 0; i < frameCount; i += 1) {
      const frame: MotionFrame = {
        t: isFiniteNumber(timestampsMs[i]) ? timestampsMs[i] : i * frameDurationMs,
      };

      if (poseTracks) {
        const poseFrame: Record<string, QuaternionTuple> = {};
        for (const [bone, quats] of Object.entries(poseTracks)) {
          if (quats[i]) {
            poseFrame[bone] = quats[i];
          }
        }
        if (Object.keys(poseFrame).length > 0) {
          frame.pose = poseFrame;
        }
      }

      if (leftHandTracks) {
        const leftFrame: Record<string, QuaternionTuple> = {};
        for (const [bone, quats] of Object.entries(leftHandTracks)) {
          if (quats[i]) {
            leftFrame[bone] = quats[i];
          }
        }
        if (Object.keys(leftFrame).length > 0) {
          frame.leftHand = leftFrame;
        }
      }

      if (rightHandTracks) {
        const rightFrame: Record<string, QuaternionTuple> = {};
        for (const [bone, quats] of Object.entries(rightHandTracks)) {
          if (quats[i]) {
            rightFrame[bone] = quats[i];
          }
        }
        if (Object.keys(rightFrame).length > 0) {
          frame.rightHand = rightFrame;
        }
      }

      if (faceTracks) {
        const faceFrame: Record<string, number> = {};
        for (const [blendShape, values] of Object.entries(faceTracks)) {
          const rawValue = values[i];
          if (isFiniteNumber(rawValue)) {
            faceFrame[blendShape] = rawValue;
          }
        }
        if (Object.keys(faceFrame).length > 0) {
          frame.face = faceFrame;
        }
      }

      frames.push(frame);
    }

    return {
      name: typeof rootCandidate.name === 'string' ? rootCandidate.name : undefined,
      fps,
      createdAt: typeof rootCandidate.createdAt === 'string' ? rootCandidate.createdAt : undefined,
      frames,
      inferredTrackFace: Boolean(faceTracks),
      inferredTrackPose: Boolean(poseTracks),
      inferredTrackHands: Boolean(leftHandTracks || rightHandTracks),
    };
  }

  private convertDipToPlaybackRecording(
    payload: Record<string, unknown>,
    options: {
      agentId: string;
      recordingName?: string;
      fallbackFps?: number;
    }
  ): MotionRecording {
    const converted = this.convertDipPayloadToRecordingInput(payload);
    const fps =
      typeof converted.fps === 'number' && Number.isFinite(converted.fps) && converted.fps > 0
        ? converted.fps
        : options.fallbackFps || 30;
    const frameCount = converted.frames.length;
    const firstT = frameCount > 0 ? (converted.frames[0]?.t ?? 0) : 0;
    const lastT = frameCount > 0 ? (converted.frames[frameCount - 1]?.t ?? firstT) : 0;
    const duration = Math.max(0, (lastT - firstT) / 1000);

    return {
      version: 1,
      id: `dip_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
      name: converted.name || options.recordingName || 'dip-motion',
      fps,
      duration,
      frameCount,
      createdAt: converted.createdAt || new Date().toISOString(),
      agentId: options.agentId,
      tracks: {
        face: converted.inferredTrackFace,
        pose: converted.inferredTrackPose,
        hands: converted.inferredTrackHands,
      },
      frames: converted.frames,
    };
  }

  private buildSpeakDipRecording(params: {
    agentId: string;
    action: AvatarAnimation;
    emotion: AvatarEmotion;
    durationSeconds: number;
    fps?: number;
  }): MotionRecording {
    const fps =
      typeof params.fps === 'number' && Number.isFinite(params.fps) && params.fps > 0
        ? params.fps
        : 30;
    const durationSeconds = Math.max(0.8, Math.min(20, params.durationSeconds || 2));
    const frameCount = Math.max(2, Math.round(durationSeconds * fps));
    const frames: MotionFrame[] = [];

    const emotionFaceMap: Record<AvatarEmotion, Record<string, number>> = {
      neutral: {},
      happy: { happy: 0.65, mouthSmileLeft: 0.45, mouthSmileRight: 0.45 },
      sad: { sad: 0.7 },
      angry: { angry: 0.7, browDownLeft: 0.4, browDownRight: 0.4 },
      surprised: { surprised: 0.8, jawOpen: 0.35 },
      thinking: { blink: 0.18, oh: 0.2 },
      confused: { blink: 0.24, oh: 0.3 },
    };

    for (let i = 0; i < frameCount; i += 1) {
      const tMs = (1000 / fps) * i;
      const phase = i / Math.max(1, frameCount - 1);
      const cycle = Math.sin(phase * Math.PI * 2);
      const cycle2 = Math.sin(phase * Math.PI * 4);
      const pose: Record<string, QuaternionTuple> = {};

      switch (params.action) {
        case 'wave': {
          const angle = cycle * 0.7;
          pose.leftUpperArm = axisAngleToQuat({ x: 1, y: 0, z: 0 }, angle);
          pose.leftLowerArm = axisAngleToQuat({ x: 1, y: 0, z: 0 }, angle * 0.65);
          pose.leftHand = axisAngleToQuat({ x: 0, y: 1, z: 0 }, cycle2 * 0.35);
          break;
        }
        case 'dance':
        case 'celebrate': {
          pose.hips = axisAngleToQuat({ x: 0, y: 1, z: 0 }, cycle * 0.32);
          pose.spine = axisAngleToQuat({ x: 0, y: 1, z: 0 }, -cycle * 0.25);
          pose.leftUpperArm = axisAngleToQuat({ x: 1, y: 0, z: 0 }, 0.35 + cycle2 * 0.5);
          pose.rightUpperArm = axisAngleToQuat({ x: 1, y: 0, z: 0 }, 0.35 - cycle2 * 0.5);
          break;
        }
        case 'jump': {
          const jumpBeat = Math.max(0, Math.sin(phase * Math.PI * 3));
          pose.leftUpperLeg = axisAngleToQuat({ x: 1, y: 0, z: 0 }, jumpBeat * 0.55);
          pose.rightUpperLeg = axisAngleToQuat({ x: 1, y: 0, z: 0 }, jumpBeat * 0.55);
          pose.leftLowerLeg = axisAngleToQuat({ x: 1, y: 0, z: 0 }, -jumpBeat * 0.45);
          pose.rightLowerLeg = axisAngleToQuat({ x: 1, y: 0, z: 0 }, -jumpBeat * 0.45);
          break;
        }
        case 'nod':
        case 'head_nod_yes': {
          pose.neck = axisAngleToQuat({ x: 1, y: 0, z: 0 }, cycle * 0.28);
          break;
        }
        case 'shake_head':
        case 'shake_head_no': {
          pose.neck = axisAngleToQuat({ x: 0, y: 1, z: 0 }, cycle * 0.28);
          break;
        }
        case 'walk':
        case 'walking':
        case 'running': {
          const armSwing = cycle * (params.action === 'running' ? 0.85 : 0.5);
          pose.leftUpperArm = axisAngleToQuat({ x: 1, y: 0, z: 0 }, armSwing);
          pose.rightUpperArm = axisAngleToQuat({ x: 1, y: 0, z: 0 }, -armSwing);
          pose.leftUpperLeg = axisAngleToQuat({ x: 1, y: 0, z: 0 }, -armSwing * 0.9);
          pose.rightUpperLeg = axisAngleToQuat({ x: 1, y: 0, z: 0 }, armSwing * 0.9);
          break;
        }
        default: {
          pose.neck = axisAngleToQuat({ x: 0, y: 1, z: 0 }, cycle * 0.08);
          break;
        }
      }

      const talkViseme = 0.1 + Math.max(0, Math.sin(phase * Math.PI * 6)) * 0.28;
      const face = {
        ...emotionFaceMap[params.emotion],
        jawOpen: Math.max(0, talkViseme),
      };

      frames.push({
        t: tMs,
        pose,
        face,
      });
    }

    return {
      version: 1,
      id: `speak_dip_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
      name: `speak-${params.action}-${params.emotion}`,
      fps,
      duration: durationSeconds,
      frameCount,
      createdAt: new Date().toISOString(),
      agentId: params.agentId,
      tracks: { face: true, pose: true, hands: false },
      frames,
    };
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

        case 'import_recording': {
          const payload = config.recording;
          if (!payload || !Array.isArray(payload.frames) || payload.frames.length === 0) {
            return this.createErrorResult(
              'recording.frames is required for mimicMode=import_recording',
              {
                windowId: 'system',
              }
            );
          }

          const saved = await recordingService.saveRecording({
            agentId,
            recordingId,
            name: payload.name || recordingName,
            fps: payload.fps,
            trackFace,
            trackPose,
            trackHands,
            createdAt: payload.createdAt,
            frames: payload.frames,
          });

          return this.createSuccessResult(
            {
              success: true,
              action: 'mimic',
              recordingId: saved.id,
              duration: saved.duration,
              frameCount: saved.frameCount,
              message: `Imported recording: ${saved.name} (${saved.duration.toFixed(1)}s)`,
            },
            'system',
            `Imported mimic recording: ${saved.name}`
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

  private async downloadModelToSessionAssets(params: {
    agentId: string;
    sessionId: string;
    sourceUrl: string;
    objectId: string;
  }): Promise<string | null> {
    const { agentId, sessionId, sourceUrl, objectId } = params;

    const sessionDirs = resolveSessionDirectories({ agentId, sessionId } as ToolExecutionContext);
    if (!sessionDirs) {
      return null;
    }

    let parsed: URL;
    try {
      parsed = new URL(sourceUrl);
    } catch {
      return null;
    }

    const extFromPath = path.extname(parsed.pathname || '').toLowerCase();
    const ext = extFromPath === '.gltf' ? '.gltf' : extFromPath === '.stl' ? '.stl' : '.glb';

    const safeId = String(objectId || 'model')
      .replace(/[^a-zA-Z0-9_-]/g, '_')
      .slice(0, 60);
    const hash = crypto.createHash('sha1').update(sourceUrl).digest('hex').slice(0, 10);
    const fileName = `${safeId}-${hash}${ext}`;

    const modelsDir = path.join(sessionDirs.sessionPath, 'artifacts', 'models');
    const outPath = path.join(modelsDir, fileName);
    const assetUrl = `/session-assets/sessions/${encodeURIComponent(
      sessionId
    )}/artifacts/models/${encodeURIComponent(fileName)}`;

    try {
      if (fs.existsSync(outPath) && fs.statSync(outPath).size > 0) {
        return assetUrl;
      }
    } catch {
      // Continue to download.
    }

    try {
      fs.mkdirSync(modelsDir, { recursive: true });
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timeout = controller ? setTimeout(() => controller.abort(), 15000) : null;
      const res = await fetch(sourceUrl, {
        method: 'GET',
        ...(controller ? { signal: controller.signal } : {}),
      }).finally(() => {
        if (timeout) clearTimeout(timeout);
      });
      if (!res.ok) {
        return null;
      }
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length === 0) {
        return null;
      }
      await fs.promises.writeFile(outPath, buf);
      return assetUrl;
    } catch (error) {
      console.warn('[AvatarTool] Failed to download model asset for spawn_object:', error);
      return null;
    }
  }

  private async captureAvatarSceneView(params: {
    agentId: string;
    sessionId: string;
    mode: 'avatar_pov' | 'current_camera';
    width?: number;
    height?: number;
  }): Promise<string | null> {
    const { agentId, sessionId, mode } = params;
    const width =
      typeof params.width === 'number' && Number.isFinite(params.width) ? params.width : 800;
    const height =
      typeof params.height === 'number' && Number.isFinite(params.height) ? params.height : 450;

    const sessionDirs = resolveSessionDirectories({ agentId, sessionId } as ToolExecutionContext);
    if (!sessionDirs) {
      return null;
    }

    let electron: any = null;
    try {
      // Only available when running inside Electron main process.
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      electron = require('electron');
    } catch {
      return null;
    }

    const BrowserWindow = electron?.BrowserWindow;
    if (!BrowserWindow?.getAllWindows) {
      return null;
    }

    const allWindows: any[] = BrowserWindow.getAllWindows?.() ?? [];
    const candidates = allWindows.filter(w => w && !w.isDestroyed?.() && w.webContents);
    if (candidates.length === 0) {
      return null;
    }

    const probeJs =
      '({ sid: (window.__AGLIT_ACTIVE_SESSION_ID__ ?? null), can: (typeof window.__AGLIT_CAPTURE_AVATAR_VIEW__ === \"function\") })';

    let chosen: any | null = null;
    let fallback: any | null = null;
    for (const win of candidates) {
      try {
        const probe = await win.webContents.executeJavaScript(probeJs, true);
        if (probe?.can) {
          if (!fallback) fallback = win;
          if (probe?.sid === sessionId) {
            chosen = win;
            break;
          }
        }
      } catch {
        // Ignore and continue.
      }
    }
    const windowToUse = chosen ?? fallback;
    if (!windowToUse) {
      return null;
    }

    const captureOpts = { mode, width, height };
    const captureJs = `window.__AGLIT_CAPTURE_AVATAR_VIEW__(${JSON.stringify(captureOpts)})`;
    let captureResult: any = null;
    try {
      captureResult = await windowToUse.webContents.executeJavaScript(captureJs, true);
    } catch (error) {
      console.warn('[AvatarTool] Failed to execute avatar capture JS:', error);
      return null;
    }

    const dataUrl = captureResult?.dataUrl;
    if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/png;base64,')) {
      return null;
    }
    const base64 = dataUrl.split(',', 2)[1] ?? '';
    if (!base64) {
      return null;
    }

    const capturesDir = path.join(sessionDirs.sessionPath, 'artifacts', 'captures');
    try {
      fs.mkdirSync(capturesDir, { recursive: true });
    } catch {
      // ignore
    }

    const stamp = Date.now();
    const rand = crypto.randomBytes(4).toString('hex');
    const fileName = `avatar-${mode}-${stamp}-${rand}.png`;
    const outPath = path.join(capturesDir, fileName);

    try {
      const buf = Buffer.from(base64, 'base64');
      await fs.promises.writeFile(outPath, buf);
    } catch (error) {
      console.warn('[AvatarTool] Failed to write captured avatar screenshot:', error);
      return null;
    }

    return `/session-assets/sessions/${encodeURIComponent(
      sessionId
    )}/artifacts/captures/${encodeURIComponent(fileName)}`;
  }
}
