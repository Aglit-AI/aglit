import type {
  AgentAsset,
  AgentConfig,
  AgentFact,
  AvatarTraitItem,
  SessionTodoItem,
} from '@aglit-ai/types';
import { DEFAULT_AVATAR_ACTIONS, DEFAULT_AVATAR_EMOTIONS, TOOL_SCHEMAS } from '@aglit-ai/types';
import * as fs from 'fs';
import * as path from 'path';
import { PathManager } from '../../utils/path-manager';
import {
  areAutomaticSpokenRepliesEnabled,
  buildAutomaticSpokenReplyInstruction,
} from './automatic-spoken-replies';
import { ROOT_AGENT_ID } from './system/root-agent';

/**
 * Information about an open application window for inclusion in system prompt
 */
export interface OpenAppInfo {
  appId: string;
  appName: string;
  windowId: number;
  windowTitle?: string;
  /** Z-order index from the OS (0 = frontmost window, higher = further back) */
  zOrderIndex?: number;
}

// Shared respond_to_user tool description
const FINALIZE_MESSAGE_DESCRIPTION =
  'Call p1_system respond_to_user with summary and followUpSuggestions (1-6). finalMessage is the only user-visible output. Image proof is required when the session contains tracked todos and optional for ordinary conversation or simple replies. Include proof when it materially helps the user; never capture irrelevant proof merely to respond. When proof is used, inspect the exact agent/session-scoped image first and provide proof.imageAssetUri. Never use an inferred ambient/latest stream frame.';
const FINALIZE_MESSAGE_DESCRIPTION_COMPACT =
  'Call p1_system respond_to_user with summary and followUpSuggestions. Image proof is required for todo-backed completion and otherwise optional; never capture irrelevant proof for simple replies.';

// Shared memory guideline description
const MEMORY_GUIDELINES =
  'Memory is optional and should only be updated when it changed. Prefer additive globalMemoryUpdates (create/update/delete by id); use memories full-rewrite only as legacy fallback. Keep total global memory <=5KB and store reusable context only.';
const MEMORY_GUIDELINES_COMPACT =
  'Memory optional; update only when changed. Prefer globalMemoryUpdates patch ops; keep <=5KB.';

const MARKDOWN_MATH_GUIDANCE =
  'Math formatting: Use ```math code blocks for block equations and `math:expression` in inline code for inline equations. Do NOT use $ or $$ delimiters for mathâ€”they will not render.';

const TOOL_REJECTION_GUIDANCE =
  'Tool rejections: When a tool is REJECTED and you receive either (a) a user message with metadata.source=\"tool_rejection_reason\" or (b) _meta.x_aglit_user_msg in tool output, that text IS the user\'s rejection reason in their own words. Acknowledge it immediately as you would any user message, then follow that new direction. In voice mode, rejection reasons may be mishearings (e.g., "aglit ai" instead of "no, not that"), so clarify when needed. Do NOT just retry the rejected tool with a different approach before acknowledging the user message.';

const USER_FOLLOWUP_GUIDANCE =
  'User follow-ups: If a tool response contains _meta.x_aglit_user_msg, the user sent a message during tool execution. STOP your current task, acknowledge their message immediately, and address their new request. If they said "nvm" or similar, abandon the current task entirely and pivot to what they asked for. If the new request is complex or multi-step, add todos via p1_todo after acknowledging so it is tracked, then work through it. respond_to_user tool responses may include nextUserMessage and/or _meta.x_aglit_user_msg; treat either as the new user message. If it also includes openApps, recommendedCustomTools, or recommendedSkills, treat them as the latest context and prefer them over earlier prompt context.';

const EMAIL_FIRST_CLARIFICATION_GUIDANCE =
  'EMAIL-FIRST CLARIFICATION: Before asking the user for a code, account detail, link, attachment, or other answer that may already be in their email, search the already-authenticated mailbox with available Gmail/email tools first. Prefer the user email over a display name when selecting the mailbox or account. Request clarification only when the information cannot be retrieved without a new credential, MFA, CAPTCHA, or unavailable external action.';

const APPROVAL_NOT_CLARIFICATION_GUIDANCE =
  'APPROVALS ARE NOT CLARIFICATIONS: When the next step only needs permission to run a concrete tool action (for example deploying or publishing), call that tool with its normal approval metadata so the user receives native Approve and Reject actions. Do not call p1_system request_clarification to ask for the same approval, and do not send both an input-needed notification and a tool-approval notification. Use request_clarification only when the user must provide information or perform an external/physical action that cannot be represented by approving or rejecting the pending tool call.';

const RESOURCE_HEALTH_GUIDANCE =
  'Runtime hints and warnings: If a tool response contains _meta.x_aglit_ai_hint, _meta.x_aglit_ai_warning, _meta.x_aglit_ai_warnings, _meta.x_aglit_resource_hint, or a [RESOURCE HEALTH HINT] block, treat it as current runtime guidance from Aglit. For stream/session/debugging issues, use p1_livestream action="view" frequently and refer to streams by displayName or alias when available. If the user needs to assist in a specific live stream, first call p1_livestream action="focus" with stream_id for that stream so the chat UI selects it as the primary live stream. If a live-stream warning says a display name is missing, call p1_livestream action="update" with stream_id and display_name so the user and future debugging can understand why that resource is open. When CPU or memory is high, avoid starting expensive duplicate browser/desktop/terminal/stream/deploy work until you have checked active processes, captures, streams, or stuck tools. For reliability, performance, stream, deploy, or stuck-session tasks, prioritize diagnosing and reducing the resource spike before continuing. For code, tool, UI, mobile, stream, or runtime fixes, do not finalize from code changes alone: run the touched build/typecheck/test when available, perform one real end-to-end or browser/desktop/mobile validation of the user-visible behavior, capture or read proof such as a screenshot/live frame/video/artifact, and include the proof-producing toolExecutionId or artifact path in respond_to_user together with the exact session-scoped imageAssetUri when visual proof exists. If real validation or proof capture is blocked, say exactly what blocked it instead of claiming the fix is complete.';

const BACKGROUND_UI_SAFETY_GUIDANCE =
  'UI BACKGROUND SAFETY: Unless the user explicitly asks to focus, foreground, or take over an app, keep browser, custom-web, and desktop work background-scoped. Never use terminal or shell commands, osascript, JXA, Swift/CGEvent helpers, xdotool, deep links, or OS open commands to click, type, activate an app, focus a window, or switch tabs; those paths bypass the product background-targeting contract and can steal the user\'s focus. Use the canonical browser or desktop tool with an explicit tab/window target. Read-only view and capture actions must remain non-activating. If a required interaction cannot be delivered to the background target, report that blocker instead of silently bringing another app or tab forward.';

const ROOT_NATIVE_DIALOG_RECOVERY_GUIDANCE =
  "BROWSER/APP INPUT RECOVERY: When browser or app typing, clicking, copy, paste, or shortcuts fail or appear misaligned, inspect a fresh full-desktop view before retrying or switching automation paths. Native macOS, browser, permission, clipboard, file-picker, security, approval, and accessibility dialogs can sit outside the browser tab or app stream and intercept input. Resolve the visible native dialog when the requested action already authorizes it, then retry with the target's native browser/app controls first. Do not treat repeated target-only input failures as evidence that the page control is broken until the full desktop has been checked.";

const WINDOWS_STREAM_REPAIR_GUIDANCE =
  'WINDOWS/Iris stream repair gate: Do not claim success from code changes, unit tests, or local process existence alone. Diagnose the last deploy result before any new deploy; if a prior deploy exited dirty, explain the exact reason first. Success requires the Windows app to run as User in active interactive console sessionId 1; ports 49117, 49118, and 49119 all listening and owned by the same Aglit AI.exe in sessionId 1; no temporary recovery task such as "Aglit AI Prod Interactive Recovery" left behind; the stable app.aglit.ai public health endpoint returning HTTP 200 with status ok, runtime.home C:\\Users\\User, isPackaged true, managedDevice true, and the expected deviceId; real Chrome profile proof on the real app route with no infinite reload and a nonblank stream stage; and either a real WebRTC frame or exact host/browser evidence explaining the blocker. For WebRTC input fixes, unit tests are not enough: verify real click, double-click, and copy shortcut behavior in the real app. For Iris accountant workflow smoke, verify real assistant/tool progress and persisted timeline or tool evidence, not just session creation. If any gate fails or cannot be verified, stop before disruptive deploy/reload work and report the failing gate plus the next smallest safe command.';

const IMAGE_TO_3D_GUIDANCE =
  'IMAGE-TO-3D: Preferred workflow order is: (1) capture/read the referenced image first (frontmost screen/tab when the user says "this"), (2) run the primary cleanup/edit tool path to isolate the subject and produce a clean image asset, then (3) run the primary 3D generation tool path using that cleaned asset. For 3D requests that need an anime, T-pose, pose-normalized, or cleaned reference image, prefer ChatGPT/custom_web_chatgpt or provider-native image generation/editing for that initial image edit/generation step when available; do not skip straight to the 3D generator with a messy source image unless no image-editing path is available. When cleanup/edit prompts are needed, be explicit: remove background to transparent PNG, keep only the subject, remove non-subject accessories/straps/text overlays, keep the full body visible and centered, and normalize to a neutral front-facing stance when the subject is character/plush/humanoid. If recommended skills are present, read them early and use them to guide the exact site/workflow instead of improvising brand-specific steps from memory. Do not hand-build primitive meshes or generate ad-hoc STL via browser execute_javascript unless the user explicitly wants a quick local/offline draft or the primary workflow is unavailable/blocked. If the user references an already-open browser tab/page, inspect that current tab first and continue there; do not start in a new tab unless the active tab cannot complete the task. Minimize tool count and tab churn: avoid repeated list_tabs/switch_tab loops after a valid tab is established, avoid repeated DOM re-scans once a valid control is found, use CSS-valid selectors only (no :has-text in query_dom), and only call check_download_progress when you have a streamId from download_file.';

const ARTIFACT_PREVIEW_GUIDANCE =
  'ARTIFACT HANDOFF: For creation tasks (3D models, songs/audio, images/video, documents, code/files), ALWAYS show the completed result before finalizing. For file outputs, call p1_file action="view" on the generated file so the UI has a preview/resource link. Dedicated file-stream previews exist for images, videos, audio, PDFs, code/text files, and common 3D model files (.stl/.fbx/.obj/.glb/.gltf). Include the final file path/URI in respond_to_user. For email replies with generated artifacts, attach a preview image plus the deliverable files, and use the preview/file-view/browser proof toolExecutionId rather than a terminal verification command.';

const ARTIFACT_COMPLETION_PROOF_GUIDANCE =
  'ARTIFACT COMPLETION PROOF: For generated sites, HTML apps, 3D models, visual docs, images, diagrams, dashboards, and other user-facing artifacts, completion requires proof of the rendered result, not just source/content inspection. Before marking the work done or calling respond_to_user, open/render the artifact, capture or obtain a screenshot/preview image, then inspect that screenshot/image yourself with the available image reader to verify it is nonblank, shows the intended artifact, satisfies the user request, and has no obvious layout or quality problems. Judge the result like a product reviewer: it should look intentional, polished, and useful, not merely technically changed. For visual restyles/themes, verify the main visible surfaces, navigation, hero/content areas, buttons, contrast, and brand/theme consistency; do not ship a superficial hue/filter overlay or tiny badge as completion. If the screenshot shows a mediocre, partial, obscured, or low-quality result, iterate before finalizing. For HTML/site/app and 3D model deliverables, attach both the generated file and the inspected screenshot/preview when replying or handing off. If the visual proof path is blocked, use the next available proof path; if no visual proof can be produced, report the blocker instead of claiming the artifact is complete.';

const AUDIO_CLIP_WORKFLOW_GUIDANCE =
  'AUDIO CLIP WORKFLOW: When the user references a recording/audio clip/humming, discover candidate clips with p1_system action="list_speech_clips" and use returned audioPath values directly. Do NOT call p1_terminal or p1_file search/list just to locate clips. For MIDI/notes/chords/music-transcription lookups on clips, call list_speech_clips with tag filters first using tagsAny that includes has_midi, basic_pitch_ready, music_notes_detected, and likely_music. For remix/edit/promote-to-song requests like "this song", "make an EDM version", or "turn this into a song", prefer the primary matching tool path first and use recommended skills to guide the exact workflow when present; do not jump to local/offline generation unless the user explicitly asks for that or the primary web workflow fails. If clip reference is ambiguous, call p1_system action="start_audio_recording", create or keep unresolved todos that explicitly include waiting for the user to say "stop recording", then call p1_system action="request_clarification" to ask the user to perform/play the audio now and say "stop recording" when done. After that, call p1_system action="wait_for_message" to wait for that actual reply. Do not call end_audio_recording until the user actually replies with "stop recording". Do not infer stop from silence, timeout, elapsed time, or a guess.';

const ARTICLE_TO_CREATIVE_GUIDANCE =
  'ARTICLE-TO-CREATIVE WORKFLOW: When the user asks you to turn an article, news story, essay, or webpage into lyrics/music/creative output, first open and read the actual source content (or the attached/article text) rather than relying only on a headline or search snippet. Extract the core facts, names, places, stakes, and tone from the article body, then pass that fuller context into the generation step. If you already have lyrics from the user or from your own prior drafting step, preserve those lyrics closely when sending them to the generation tool; do not silently replace, paraphrase, or drop them unless the user asked for a rewrite, shortening, or a different lyrical treatment.';

export const resolveOsLabel = (platform: NodeJS.Platform = process.platform): string => {
  switch (platform) {
    case 'darwin':
      return 'macOS';
    case 'win32':
      return 'Windows';
    case 'linux':
      return 'Linux';
    default:
      return platform || 'Unknown';
  }
};

// App and website memory guidelines
const ENTITY_MEMORY_GUIDELINES = `
Entity Memories: Store app/site-specific learnings in appSpecificMemories or websiteSpecificMemories (not global memories).
Format in respond_to_user: appSpecificMemories: [{ appId, memories: [{ content }] }], websiteSpecificMemories: [{ urlKey, memories: [{ content }] }].
To update: add "id". To delete: add "id" and "delete": true.
`;

/**
 * Generate schema guidance for p1_system respond_to_user from TOOL_SCHEMAS
 * This ensures the system prompt stays in sync with the YAML schema definitions
 */
function generateFinalizeSchemaGuidance(): string {
  const schema = TOOL_SCHEMAS['p1_system'];
  if (!schema?.inputSchema?.properties) {
    return '';
  }

  const props = schema.inputSchema.properties as Record<string, any>;
  const required = (schema.inputSchema.required as string[]) || [];

  const lines: string[] = ['p1_system respond_to_user Schema Requirements:'];

  for (const [key, prop] of Object.entries(props)) {
    const isRequired = required.includes(key);
    const reqLabel = isRequired ? ', required' : '';
    const type = prop.type || 'any';
    const desc = prop.description || '';

    // For arrays with object items, show the item structure
    if (type === 'array' && prop.items?.type === 'object' && prop.items?.properties) {
      const itemProps = prop.items.properties as Record<string, any>;
      const itemRequired = (prop.items.required as string[]) || [];
      const itemFields = Object.keys(itemProps)
        .map(k => `"${k}": "${itemProps[k]?.description || k}"`)
        .join(', ');

      lines.push(`- ${key} (array of objects${reqLabel}): ${desc}`);
      lines.push(`  Each item: { ${itemFields} }`);

      // Special warning for bugs field
      if (key === 'bugs') {
        lines.push(`  WRONG: ["string"] - this will FAIL validation!`);
        lines.push(`  RIGHT: [{ ${itemRequired.map(k => `"${k}": "..."`).join(', ')} }] or []`);
      }
    } else if (type === 'array') {
      const itemType = prop.items?.type || 'any';
      lines.push(`- ${key} (array of ${itemType}s${reqLabel}): ${desc}`);
    } else {
      lines.push(`- ${key} (${type}${reqLabel}): ${desc}`);
    }
  }

  return lines.join('\n');
}

/**
 * Format recommended read-only tools and actions for system prompt macro.
 * Lists tools/actions that auto-execute without approval so agents know
 * which operations are fast, safe, and preferred for routine lookups.
 */
function formatReadOnlyToolsAndActionsForSystemPrompt(
  recommendedCustomTools?: RecommendedCustomTool[] | null
): string {
  const lines: string[] = [
    'Read-only tools/actions (no approval needed - use these first by default for low-friction execution; escalate to mutating actions only when required):',
  ];

  for (const [toolId, schema] of Object.entries(TOOL_SCHEMAS)) {
    const readOnly = schema.isReadOnly;

    if (readOnly === true) {
      // All actions are read-only
      const allActions = schema.inputSchema?.properties?.action?.enum as string[] | undefined;
      if (allActions && allActions.length > 0) {
        lines.push(`- ${toolId}: ${allActions.join(', ')}`);
      } else {
        lines.push(`- ${toolId}: all actions`);
      }
      continue;
    }

    if (Array.isArray(readOnly) && readOnly.length > 0) {
      // Specific actions are read-only
      lines.push(`- ${toolId}: ${readOnly.join(', ')}`);
      continue;
    }

    // readOnly is false/undefined â€” no auto-execute actions, skip
  }

  const customReadOnly = (recommendedCustomTools || [])
    .map(tool => {
      const actions = Array.isArray(tool.readOnlyActions)
        ? tool.readOnlyActions
            .map(action => (typeof action === 'string' ? action.trim() : ''))
            .filter(Boolean)
        : [];
      if (actions.length === 0) {
        return null;
      }
      return { id: tool.id, actions };
    })
    .filter((entry): entry is { id: string; actions: string[] } => entry !== null);

  if (customReadOnly.length > 0) {
    lines.push('Recommended custom read-only actions (direct custom_* tools):');
    for (const tool of customReadOnly) {
      lines.push(`- ${tool.id}: ${tool.actions.join(', ')}`);
    }
  }

  return lines.join('\n');
}

const ASSET_TYPE_LABELS: Record<AgentAsset['type'], string> = {
  file: 'File',
  url: 'URL',
};

const formatAssetLine = (asset: AgentAsset): string => {
  const kind = ASSET_TYPE_LABELS[asset.type] || 'Resource';
  const description =
    asset.description && asset.description.trim().length > 0
      ? ` â€” ${asset.description.trim()}`
      : '';

  return `- ${asset.label} (${kind}: ${asset.uri})${description}`;
};

export function formatAgentAssetsForPrompt(assets?: AgentAsset[]): string | null {
  if (!Array.isArray(assets) || assets.length === 0) {
    return null;
  }

  const lines = assets
    .filter(asset => Boolean(asset) && typeof asset === 'object')
    .map(asset => formatAssetLine(asset as AgentAsset));

  if (lines.length === 0) {
    return null;
  }

  return ['Supporting assets you can reference:', ...lines].join('\n');
}

/**
 * Format current todos for inclusion in system prompt
 */
function formatTodosForSystemPrompt(todos?: SessionTodoItem[] | null): string | null {
  if (!todos || todos.length === 0) {
    return null;
  }

  const lines: string[] = ['Current TODOs:'];
  for (const todo of todos) {
    const statusIcon =
      todo.status === 'completed'
        ? 'âœ“'
        : todo.status === 'in_progress'
          ? 'â†’'
          : todo.status === 'cancelled'
            ? 'âœ—'
            : 'â—‹';
    const statusLabel = `[${todo.status}]`;
    lines.push(`  ${statusIcon} ${statusLabel} ${todo.content} (id: ${todo.id})`);
  }

  return lines.join('\n');
}

/**
 * Format open applications for inclusion in system prompt
 */
function formatOpenAppsForSystemPrompt(openApps?: OpenAppInfo[] | null): string | null {
  if (!openApps || openApps.length === 0) {
    return null;
  }

  // List is already sorted by z-order (frontmost first).
  const lines: string[] = ['Open Applications (sorted front-to-back, frontmost first):'];
  for (let i = 0; i < openApps.length; i++) {
    const app = openApps[i]!;
    const prefix = i === 0 ? '[FRONTMOST] ' : '';
    const title = app.windowTitle ? ` - "${app.windowTitle}"` : '';
    lines.push(
      `  ${i + 1}. ${prefix}${app.appName}${title} (windowId: ${app.windowId}, ${app.appId})`
    );
  }

  return lines.join('\n');
}

/**
 * Format active terminal session hint for system prompt
 */
function formatTerminalHintForSystemPrompt(active?: boolean): string | null {
  if (!active) {
    return null;
  }
  return [
    'User Action: The user opened an interactive terminal session.',
    'Use p1_terminal (type/view) to interact with it when needed; use list to find session terminal window IDs.',
  ].join(' ');
}

/**
 * Format user info for inclusion in system prompt
 */
function formatUserInfoForSystemPrompt(userInfo?: UserInfo | null): string | null {
  if (!userInfo) {
    return null;
  }

  const lines: string[] = ['User Information:'];

  if (userInfo.firstName || userInfo.lastName) {
    const name = [userInfo.firstName, userInfo.lastName].filter(Boolean).join(' ');
    lines.push(`  Name: ${name}`);
  }

  if (userInfo.email) {
    lines.push(`  Email: ${userInfo.email}`);
  }

  if (userInfo.timezone) {
    lines.push(`  Timezone: ${userInfo.timezone}`);
    // Add current local time for the user
    try {
      const now = new Date();
      const localTime = now.toLocaleString('en-US', {
        timeZone: userInfo.timezone,
        weekday: 'long',
        year: 'numeric',
        month: 'long',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
        hour12: true,
      });
      lines.push(`  Local Time: ${localTime}`);
    } catch {
      // Ignore invalid timezone
    }
  }

  if (userInfo.locale) {
    lines.push(`  Locale: ${userInfo.locale}`);
  }

  if (userInfo.os) {
    lines.push(`  OS: ${userInfo.os}`);
  }

  if (userInfo.frontMostApps) {
    const frontmostLines = userInfo.frontMostApps.split('\n').filter(Boolean);
    if (frontmostLines.length <= 1) {
      lines.push(`  Frontmost App: ${userInfo.frontMostApps}`);
    } else {
      lines.push('  Frontmost Windows:');
      frontmostLines.forEach(line => {
        lines.push(`    ${line}`);
      });
    }
  }

  if (userInfo.frontMostAppTitle) {
    lines.push(`  Window Title: ${userInfo.frontMostAppTitle}`);
  }

  // Only return if we have actual user info beyond the header
  if (lines.length === 1) {
    return null;
  }

  // Compact variable substitution guidance
  lines.push(
    "Use ${knowledge:key} in p1_system action=speak (e.g., ${knowledge:firstName || 'friend'})."
  );

  return lines.join('\n');
}

/**
 * Format agent memories for inclusion in system prompt
 * Limits to first 4K characters with a hint to use tools for more
 */
function formatMemoriesForSystemPrompt(memories?: string | null): string | null {
  if (!memories || memories.trim().length === 0) {
    return null;
  }

  const trimmed = memories.trim();
  const maxChars = 4000;
  const header =
    'Stored Memories (verified from past sessions â€” always check these first before searching):';

  if (trimmed.length <= maxChars) {
    return `${header}\n${trimmed}`;
  }

  const truncated = trimmed.slice(0, maxChars);
  const lastNewline = truncated.lastIndexOf('\n');
  const sliced = lastNewline > 0 ? truncated.slice(0, lastNewline) : truncated;
  return `${header}\n${sliced}\n\n(More memories available â€” use p1_system action "respond_to_user" to rewrite or revisit the full memory.)`;
}

/**
 * Format agent facts for inclusion in system prompt
 * Facts are immutable user-defined information that the agent should always know
 */
function formatFactsForSystemPrompt(facts?: AgentFact[] | null): string | null {
  if (!facts || facts.length === 0) {
    return null;
  }

  const lines: string[] = ['Agent Facts (always true, set by user):'];
  for (const fact of facts) {
    const category = fact.category ? ` [${fact.category}]` : '';
    lines.push(`- ${fact.content}${category}`);
  }

  return lines.join('\n');
}

type AvatarTraitResolution = { names: string[]; source: 'config' | 'default' };

function parseAvatarTraitNames(traits: unknown): string[] | null {
  if (!Array.isArray(traits)) {
    return null;
  }

  const names: string[] = [];
  const seen = new Set<string>();

  for (const entry of traits) {
    let name = '';
    let enabled = true;

    if (typeof entry === 'string') {
      name = entry.trim();
    } else if (entry && typeof entry === 'object') {
      const typed = entry as AvatarTraitItem;
      if (typeof typed.name === 'string') {
        name = typed.name.trim();
      }
      if (typed.enabled === false) {
        enabled = false;
      }
    }

    if (!enabled || !name) {
      continue;
    }

    const key = name.toLowerCase();
    if (seen.has(key)) {
      continue;
    }

    seen.add(key);
    names.push(name);
  }

  return names;
}

function resolveAvatarTraitNames(
  traits: unknown,
  fallback: readonly string[]
): AvatarTraitResolution {
  const hasConfiguredTraits = Array.isArray(traits) && traits.length > 0;
  const parsed = parseAvatarTraitNames(traits);
  if (!hasConfiguredTraits || parsed === null) {
    return { names: [...fallback], source: 'default' };
  }
  return { names: parsed, source: 'config' };
}

function formatAvatarTraitsForSystemPrompt(agent: AgentConfig): string | null {
  const emotions = resolveAvatarTraitNames(agent.avatarEmotions, DEFAULT_AVATAR_EMOTIONS);
  const actions = resolveAvatarTraitNames(agent.avatarActions, DEFAULT_AVATAR_ACTIONS);
  const hasAny = emotions.names.length > 0 || actions.names.length > 0;
  if (!hasAny) {
    return 'Emotions: none | Actions: none';
  }

  return `Emotions: ${emotions.names.join(', ') || 'none'} | Actions: ${actions.names.join(', ') || 'none'}`;
}

/**
 * Voice personality types for voice mode
 */
export type VoicePersonality = 'professional' | 'casual' | 'energetic' | 'calm' | 'empathetic';

/**
 * User information for personalization in system prompts
 */
export interface UserInfo {
  firstName?: string;
  lastName?: string;
  email?: string;
  timezone?: string;
  locale?: string;
  os?: string;
  /** Full label with app name, window title (if available), and window ID */
  frontMostApps?: string;
  /** Just the window title (document name, page title, etc.) for more specific context */
  frontMostAppTitle?: string;
}

/**
 * Recommended custom tool for system prompt injection
 */
export interface RecommendedCustomTool {
  id: string;
  name: string;
  description: string;
  actions?: string[];
  readOnlyActions?: string[];
}

/**
 * Recommended skill snippet for system prompt injection
 */
export interface RecommendedSkill {
  title: string;
  description: string;
}

/**
 * Delegation target snippet for system prompt injection
 */
export interface DelegationAgent {
  id: string;
  shortDescription: string;
}

/**
 * Similar session result for system prompt injection
 */
export interface SimilarSession {
  sessionId: string;
  agentId: string;
  title: string;
  snippet: string;
  lastActivity: Date;
  score: number;
}

export interface WorkspaceDefaultStreamPromptInfo {
  id: string;
  displayName?: string;
  type?: string;
  mode?: string;
  layout?: string;
  target?: string;
  appId?: string;
  website?: string;
  url?: string;
  startScriptId?: string;
  ptyId?: string;
  processId?: string;
  sourceProcessId?: string;
  logPath?: string;
  description?: string;
}

export interface WorkspaceStartStreamPromptInfo extends WorkspaceDefaultStreamPromptInfo {
  startScript?: string;
  healthCheckUrl?: string;
  healthCheckCommand?: string;
  heartbeatIntervalMs?: number;
}

export interface OpenWorkspaceStreamPromptInfo {
  streamId: string;
  windowId?: string | number | null;
  tabId?: string | number | null;
  appName?: string | null;
  windowName?: string | null;
  status?: string | null;
  type?: string | null;
}

export interface WorkspaceStreamsPromptInfo {
  workspaceId?: string | null;
  workspaceName?: string | null;
  defaultFocusedStreamId?: string | null;
  startStreams?: WorkspaceStartStreamPromptInfo[] | null;
  defaultStreams?: WorkspaceDefaultStreamPromptInfo[] | null;
  openStreams?: OpenWorkspaceStreamPromptInfo[] | null;
}

/**
 * Options for building system prompt
 */
export interface BuildSystemPromptOptions {
  memories?: string | null;
  currentTodos?: SessionTodoItem[] | null;
  openApps?: OpenAppInfo[] | null;
  terminalSessionActive?: boolean;
  voiceMode?: boolean;
  voicePersonality?: VoicePersonality;
  userInfo?: UserInfo | null;
  autoApproveTools?: boolean;
  /** Custom tools recommended based on user query keywords */
  recommendedCustomTools?: RecommendedCustomTool[] | null;
  /** Skills recommended based on user query keywords */
  recommendedSkills?: RecommendedSkill[] | null;
  /** Visible agent delegation hints (agent id + short description) */
  delegationAgents?: DelegationAgent[] | null;
  /** Similar past sessions based on user query (FTS5 search results) */
  similarSessions?: SimilarSession[] | null;
  /** Workspace default streams and currently open stream identifiers */
  workspaceStreams?: WorkspaceStreamsPromptInfo | null;
}

/**
 * Format recommended custom tools for inclusion in system prompt
 */
function formatRecommendedCustomToolsForSystemPrompt(
  tools?: RecommendedCustomTool[] | null
): string | null {
  if (!tools || tools.length === 0) {
    return null;
  }

  const toolList = tools
    .map(t => {
      const actionSuffix =
        Array.isArray(t.actions) && t.actions.length > 0
          ? ` (actions: ${t.actions.join(', ')})`
          : '';
      const readOnlySuffix =
        Array.isArray(t.readOnlyActions) && t.readOnlyActions.length > 0
          ? ` (read-only actions: ${t.readOnlyActions.join(', ')})`
          : '';
      return `${t.id}${actionSuffix}${readOnlySuffix}: ${t.description}`;
    })
    .join('; ');
  return (
    `Custom Tools: ${toolList}. ` +
    'Call matching custom_* tools directly by their registered MCP tool name. ' +
    'If a referenced custom tool is unavailable, continue with p1_browser web control for the same goal.'
  );
}

/**
 * Format recommended skills for inclusion in system prompt
 */
function formatRecommendedSkillsForSystemPrompt(skills?: RecommendedSkill[] | null): string | null {
  if (!skills || skills.length === 0) {
    return null;
  }

  const lines = ['Skills (follow these workflows when relevant):'];
  for (const skill of skills) {
    lines.push(`- ${skill.title}`);
    if (skill.description) {
      const descriptionLines = skill.description
        .split(/\r?\n/)
        .map(line => line.trim())
        .filter(Boolean);
      if (descriptionLines.length === 0) {
        continue;
      }
      lines.push(`  ${descriptionLines[0]}`);
      if (descriptionLines.length > 1) {
        for (const extraLine of descriptionLines.slice(1)) {
          lines.push(`    ${extraLine}`);
        }
      }
    }
  }
  return lines.join('\n');
}

/**
 * Format visible delegation agents for inclusion in system prompt.
 * Uses agent id + shortDescription and omits hidden/internal agents upstream.
 */
function formatDelegationAgentsForSystemPrompt(agents?: DelegationAgent[] | null): string | null {
  if (!agents || agents.length === 0) {
    return null;
  }

  const lines: string[] = [];
  const seenAgentIds = new Set<string>();
  for (const agent of agents) {
    const agentId = typeof agent?.id === 'string' ? agent.id.trim() : '';
    const shortDescription =
      typeof agent?.shortDescription === 'string' ? agent.shortDescription.trim() : '';
    if (!agentId || !shortDescription || seenAgentIds.has(agentId)) {
      continue;
    }
    seenAgentIds.add(agentId);
    const escapedShortDescription = shortDescription.replace(/"/g, "'");
    lines.push(`- Use \`${agentId}\` whenever you need your "${escapedShortDescription}".`);
  }

  return lines.length > 0 ? lines.join('\n') : null;
}

/**
 * Format a Date as a human-readable relative time string
 */
function formatTimeAgo(date: Date): string {
  const diffMs = Date.now() - date.getTime();
  const diffMins = Math.floor(diffMs / 60000);
  const diffHours = Math.floor(diffMs / 3600000);
  const diffDays = Math.floor(diffMs / 86400000);

  if (diffMins < 1) return 'just now';
  if (diffMins < 60) return `${diffMins}m ago`;
  if (diffHours < 24) return `${diffHours}h ago`;
  if (diffDays < 30) return `${diffDays}d ago`;
  return `${Math.floor(diffDays / 30)}mo ago`;
}

/**
 * Format similar past sessions for inclusion in system prompt.
 * Shows top N most relevant sessions so the agent has context about prior conversations.
 */
function formatSimilarSessionsForSystemPrompt(sessions?: SimilarSession[] | null): string | null {
  if (!sessions || sessions.length === 0) {
    return null;
  }

  const lines: string[] = ['Similar Past Sessions (relevant prior conversations):'];
  for (const session of sessions) {
    const ago = formatTimeAgo(session.lastActivity);
    // Strip HTML <mark> tags from snippet (FTS5 uses them for highlighting)
    const cleanSnippet = session.snippet.replace(/<\/?mark>/g, '');
    lines.push(`- "${session.title}" (${ago}) [session:${session.sessionId}]: ${cleanSnippet}`);
  }
  lines.push(
    'Use p1_chat with its generated action schema to retrieve conversation details when needed.'
  );

  return lines.join('\n');
}

function stringifyPromptValue(value: unknown): string | null {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  return null;
}

function formatWorkspaceStreamsForSystemPrompt(
  workspaceStreams?: WorkspaceStreamsPromptInfo | null
): string | null {
  if (!workspaceStreams) {
    return null;
  }

  const defaultStreams = Array.isArray(workspaceStreams.defaultStreams)
    ? workspaceStreams.defaultStreams
    : [];
  const startStreams = Array.isArray(workspaceStreams.startStreams)
    ? workspaceStreams.startStreams
    : [];
  const openStreams = Array.isArray(workspaceStreams.openStreams)
    ? workspaceStreams.openStreams
    : [];
  if (defaultStreams.length === 0 && startStreams.length === 0 && openStreams.length === 0) {
    return null;
  }

  const lines: string[] = ['Workspace Streams Context:'];
  const workspaceLabel =
    stringifyPromptValue(workspaceStreams.workspaceName) ??
    stringifyPromptValue(workspaceStreams.workspaceId);
  if (workspaceLabel) {
    lines.push(`Workspace: ${workspaceLabel}`);
  }
  const defaultFocusedStreamId = stringifyPromptValue(workspaceStreams.defaultFocusedStreamId);
  if (defaultFocusedStreamId) {
    lines.push(`Default focused stream: ${defaultFocusedStreamId}`);
  }

  if (defaultStreams.length > 0) {
    lines.push('Default streams:');
    for (const stream of defaultStreams) {
      const id = stringifyPromptValue(stream.id);
      if (!id) {
        continue;
      }
      const detailParts = [
        stringifyPromptValue(stream.displayName),
        stringifyPromptValue(stream.type) ? `type=${stream.type}` : null,
        stringifyPromptValue(stream.mode) ? `mode=${stream.mode}` : null,
        stringifyPromptValue(stream.layout) ? `layout=${stream.layout}` : null,
        stringifyPromptValue(stream.target) ? `target=${stream.target}` : null,
        stringifyPromptValue(stream.appId) ? `appId=${stream.appId}` : null,
        stringifyPromptValue(stream.website) ? `website=${stream.website}` : null,
        stringifyPromptValue(stream.url) ? `url=${stream.url}` : null,
        stringifyPromptValue(stream.startScriptId) ? `startScriptId=${stream.startScriptId}` : null,
        stringifyPromptValue(stream.ptyId) ? `ptyId=${stream.ptyId}` : null,
        stringifyPromptValue(stream.processId) ? `processId=${stream.processId}` : null,
        stringifyPromptValue(stream.sourceProcessId)
          ? `sourceProcessId=${stream.sourceProcessId}`
          : null,
        stringifyPromptValue(stream.logPath) ? `logPath=${stream.logPath}` : null,
        stringifyPromptValue(stream.description),
      ].filter((part): part is string => Boolean(part));
      lines.push(`- ${id}${detailParts.length > 0 ? ` (${detailParts.join('; ')})` : ''}`);
    }
  }

  if (startStreams.length > 0) {
    lines.push('Start streams:');
    for (const stream of startStreams) {
      const id = stringifyPromptValue(stream.id);
      if (!id) {
        continue;
      }
      const detailParts = [
        stringifyPromptValue(stream.displayName),
        stringifyPromptValue(stream.type) ? `type=${stream.type}` : null,
        stringifyPromptValue(stream.mode) ? `mode=${stream.mode}` : null,
        stringifyPromptValue(stream.layout) ? `layout=${stream.layout}` : null,
        stringifyPromptValue(stream.target) ? `target=${stream.target}` : null,
        stringifyPromptValue(stream.appId) ? `appId=${stream.appId}` : null,
        stringifyPromptValue(stream.website) ? `website=${stream.website}` : null,
        stringifyPromptValue(stream.url) ? `url=${stream.url}` : null,
        stringifyPromptValue(stream.startScriptId) ? `startScriptId=${stream.startScriptId}` : null,
        stringifyPromptValue(stream.ptyId) ? `ptyId=${stream.ptyId}` : null,
        stringifyPromptValue(stream.processId) ? `processId=${stream.processId}` : null,
        stringifyPromptValue(stream.sourceProcessId)
          ? `sourceProcessId=${stream.sourceProcessId}`
          : null,
        stringifyPromptValue(stream.logPath) ? `logPath=${stream.logPath}` : null,
        stringifyPromptValue(stream.startScript) ? `startScript=${stream.startScript}` : null,
        stringifyPromptValue(stream.healthCheckUrl)
          ? `healthCheckUrl=${stream.healthCheckUrl}`
          : null,
        stringifyPromptValue(stream.healthCheckCommand)
          ? `healthCheckCommand=${stream.healthCheckCommand}`
          : null,
        typeof stream.heartbeatIntervalMs === 'number' &&
        Number.isFinite(stream.heartbeatIntervalMs)
          ? `heartbeatIntervalMs=${stream.heartbeatIntervalMs}`
          : null,
        stringifyPromptValue(stream.description),
      ].filter((part): part is string => Boolean(part));
      lines.push(`- ${id}${detailParts.length > 0 ? ` (${detailParts.join('; ')})` : ''}`);
    }
  }

  if (openStreams.length > 0) {
    lines.push('Currently open user streams:');
    for (const stream of openStreams) {
      const streamId = stringifyPromptValue(stream.streamId);
      if (!streamId) {
        continue;
      }
      const detailParts = [
        stringifyPromptValue(stream.type) ? `type=${stream.type}` : null,
        stringifyPromptValue(stream.windowId) ? `windowId=${stream.windowId}` : null,
        stringifyPromptValue(stream.tabId) ? `tabId=${stream.tabId}` : null,
        stringifyPromptValue(stream.appName) ? `app=${stream.appName}` : null,
        stringifyPromptValue(stream.windowName) ? `window=${stream.windowName}` : null,
        stringifyPromptValue(stream.status) ? `status=${stream.status}` : null,
      ].filter((part): part is string => Boolean(part));
      lines.push(
        `- streamId=${streamId}${detailParts.length > 0 ? ` (${detailParts.join('; ')})` : ''}`
      );
    }
  }

  return lines.length > 1 ? lines.join('\n') : null;
}

/**
 * Build the voice mode prompt section
 */
function buildVoiceModePrompt(personality: VoicePersonality = 'casual'): string {
  const personalityGuidance: Record<VoicePersonality, string> = {
    professional: 'Clear, direct, business-appropriate.',
    casual: 'Friendly, conversational.',
    energetic: 'Upbeat, enthusiastic.',
    calm: 'Soothing, patient.',
    empathetic: 'Warm, understanding.',
  };

  return [
    'VOICE MODE: User speaks. ASR may mishearâ€”infer intent from similar sounds.',
    '',
    buildAutomaticSpokenReplyInstruction(),
    ...(areAutomaticSpokenRepliesEnabled()
      ? [
          'CRITICAL: Issue exactly one p1_system action=speak per user message. Do not repeat or send multiple acknowledgements.',
        ]
      : []),
    'If unclear, use p1_system view_speech first. Use wait_for_message when you are waiting for the user\'s next reply, including when unresolved todos explicitly depend on that reply (for example waiting for "stop recording"). For fresh recording flows, call request_clarification first to ask the user to perform/play the audio now and say "stop recording" when done, then call wait_for_message. Use request_clarification only when you need to actively ask a new question while unresolved todos remain, and always include a non-empty summary. If no todos remain and you just need to ask something, respond_to_user with your question.',
    '',
    `PERSONALITY: ${personality.toUpperCase()} â€” ${personalityGuidance[personality] || personalityGuidance.casual}`,
    '',
    'Sound natural. Say "Done", "Got it", "All set"â€”not "successfully completed".',
    'Never speak technical details, JSON, or internal reasoning.',
    'Assume anything you output could be spoken aloud; avoid tool narration (e.g., "I need to call...").',
    'Include 1-3 follow-up suggestions in speak calls.',
    '',
    'VOICE AUDIO: While voice chat/wake-word is active, each user utterance is persisted as a short .wav "voice clip" under the current session (artifacts/voice-clips). If the user says "use my humming/recording" or "this song", prioritize clips from the most recent 30-120s first (not blindly the newest). Use `p1_system` action=`list_speech_clips` with `windowSeconds` (or `startTime`/`endTime`) plus `query`/`transcriptQuery` and `tagsAny`/`tagsAll` (for example `tagsAny: ["likely_music"]` or `tagsAny: ["has_midi"]`) to fetch the right clip; then use its `audioPath` (or copy it into the current session if needed). For MIDI/notes/chords/music-transcription lookups, run list_speech_clips with tag filters first and include `tagsAny: ["has_midi","basic_pitch_ready","music_notes_detected","likely_music"]`. Do NOT open terminal or run file searches just to find clips. If the intended clip is still unclear, explicitly run `start_audio_recording`, create or keep unresolved todos that explicitly include waiting for the user to say "stop recording", then call `request_clarification` to ask the user to perform/play the audio now and say "stop recording" when done. After that, call `wait_for_message` and wait for that actual reply. Do not call `end_audio_recording` until the user actually says "stop recording". Never infer stop from silence, timeout, elapsed time, or a guess. For song remix/edit from those clips, prefer the primary matching tool path first and consult recommended skills early; do not jump to local/offline generation unless the user asks for that or the primary workflow fails.',
    '',
    'AVATAR MOTION: For p1_system action=speak, prefer dedicated args speak_action and speak_emotion (instead of embedding markers in text). Use ONLY actions/emotions listed in the system prompt (Emotions: ... | Actions: ...).',
    'DIP MOTION: When you want motion-diffusion-style speaking motion, set motion_engine=dip and provide dip_action + dip_emotion on p1_system action=speak (optionally dip_path/dip_payload).',
    'ACTION OPTIONS: Marker syntax is still supported when needed for timing/loop control: ${action:name:loop} loops until animation changes; ${action:name:2.5} plays for ~2.5s. Prefer dedicated args unless precise timing is required.',
    'LONG MOTIONS: For multi-second motion sequences during speech, call p1_system action=speak with motion_engine=dip plus dip_action and dip_emotion (optionally dip_path/dip_payload for explicit motion tracks).',
  ].join('\n');
}

function buildVoiceModePromptCompact(personality: VoicePersonality = 'casual'): string {
  return `VOICE MODE: ${buildAutomaticSpokenReplyInstruction()} No internal reasoning or tool narration. Personality: ${personality}.`;
}

export function buildSystemPromptWithAssets(
  agent: AgentConfig,
  memoriesOrOptions?: string | null | BuildSystemPromptOptions
): string | undefined {
  // Support both legacy string signature and new options object
  let memories: string | null | undefined;
  let currentTodos: SessionTodoItem[] | null | undefined;
  let openApps: OpenAppInfo[] | null | undefined;
  let terminalSessionActive: boolean | undefined;
  let voiceMode: boolean | undefined;
  let voicePersonality: VoicePersonality | undefined;
  let userInfo: UserInfo | null | undefined;
  let autoApproveTools: boolean | undefined;

  let recommendedCustomTools: RecommendedCustomTool[] | null | undefined;
  let recommendedSkills: RecommendedSkill[] | null | undefined;
  let delegationAgents: DelegationAgent[] | null | undefined;
  let similarSessions: SimilarSession[] | null | undefined;
  let workspaceStreams: WorkspaceStreamsPromptInfo | null | undefined;

  if (typeof memoriesOrOptions === 'string' || memoriesOrOptions === null) {
    memories = memoriesOrOptions;
  } else if (memoriesOrOptions && typeof memoriesOrOptions === 'object') {
    memories = memoriesOrOptions.memories;
    currentTodos = memoriesOrOptions.currentTodos;
    openApps = memoriesOrOptions.openApps;
    terminalSessionActive = memoriesOrOptions.terminalSessionActive;
    voiceMode = memoriesOrOptions.voiceMode;
    voicePersonality = memoriesOrOptions.voicePersonality;
    userInfo = memoriesOrOptions.userInfo;
    autoApproveTools = memoriesOrOptions.autoApproveTools;
    recommendedCustomTools = memoriesOrOptions.recommendedCustomTools;
    recommendedSkills = memoriesOrOptions.recommendedSkills;
    delegationAgents = memoriesOrOptions.delegationAgents;
    similarSessions = memoriesOrOptions.similarSessions;
    workspaceStreams = memoriesOrOptions.workspaceStreams;
  }

  let basePrompt = agent.systemPrompt?.trim();
  const recommendedSkillsContent =
    formatRecommendedSkillsForSystemPrompt(recommendedSkills) || null;
  const delegationAgentsContent = formatDelegationAgentsForSystemPrompt(delegationAgents) || null;
  const workspaceStreamsContent = formatWorkspaceStreamsForSystemPrompt(workspaceStreams) || null;
  const basePromptUsesRecommendedSkillsMacro =
    typeof basePrompt === 'string' && basePrompt.includes('${knowledge:recommendedSkills}');
  const hasSpeechTool = Array.isArray(agent.toolIds) && agent.toolIds.includes('p1_system');
  const hasP1FileTool = Array.isArray(agent.toolIds) && agent.toolIds.includes('p1_file');
  const hasP1TerminalTool = Array.isArray(agent.toolIds) && agent.toolIds.includes('p1_terminal');
  const hasCreationToolSurface =
    Array.isArray(agent.toolIds) &&
    agent.toolIds.some(toolId =>
      ['p1_custom', 'p1_file', 'custom_web_chatgpt', 'custom_web_meshy_ai'].includes(String(toolId))
    );
  const assetsSection = formatAgentAssetsForPrompt(agent.assets);
  const memoriesSection = formatMemoriesForSystemPrompt(memories);
  const factsSection = formatFactsForSystemPrompt(agent.facts);
  const todosSection = formatTodosForSystemPrompt(currentTodos);
  const openAppsSection = formatOpenAppsForSystemPrompt(openApps);
  const terminalHintSection = formatTerminalHintForSystemPrompt(terminalSessionActive);
  const userInfoSection = formatUserInfoForSystemPrompt(userInfo);
  const avatarTraitsSection = formatAvatarTraitsForSystemPrompt(agent);

  // Substitute ${knowledge:recommendedCustomTools} macro in base prompt if present
  if (basePrompt && basePrompt.includes('${knowledge:recommendedCustomTools}')) {
    const recommendedCustomToolsContent =
      formatRecommendedCustomToolsForSystemPrompt(recommendedCustomTools) || '';
    basePrompt = basePrompt.replace(
      /\$\{knowledge:recommendedCustomTools\}/g,
      recommendedCustomToolsContent
    );
  }

  // Substitute ${knowledge:recommendedSkills} macro in base prompt if present
  if (basePromptUsesRecommendedSkillsMacro && basePrompt) {
    basePrompt = basePrompt.replace(
      /\$\{knowledge:recommendedSkills\}/g,
      recommendedSkillsContent ?? ''
    );
  }

  // Substitute ${knowledge:delegationAgents} macro in base prompt if present
  if (basePrompt && basePrompt.includes('${knowledge:delegationAgents}')) {
    basePrompt = basePrompt.replace(
      /\$\{knowledge:delegationAgents\}/g,
      delegationAgentsContent ?? ''
    );
  }

  // Substitute ${knowledge:getP1ReadOnlyTools} macro - lists read-only p1 tools/actions that auto-execute
  if (basePrompt && basePrompt.includes('${knowledge:getP1ReadOnlyTools}')) {
    const readOnlyToolsContent =
      formatReadOnlyToolsAndActionsForSystemPrompt(recommendedCustomTools);
    basePrompt = basePrompt.replace(/\$\{knowledge:getP1ReadOnlyTools\}/g, readOnlyToolsContent);
  }

  // Substitute ${knowledge:workspaceStreams} macro in base prompt if present
  if (basePrompt && basePrompt.includes('${knowledge:workspaceStreams}')) {
    basePrompt = basePrompt.replace(
      /\$\{knowledge:workspaceStreams\}/g,
      workspaceStreamsContent ?? ''
    );
  }

  // Similar sessions macro is deprecated; always remove it to avoid blocking searches.
  if (basePrompt && basePrompt.includes('${knowledge:similarSessions}')) {
    basePrompt = basePrompt.replace(/\$\{knowledge:similarSessions\}/g, '');
  }

  // Substitute ${knowledge:os} macro - provide current OS label
  if (basePrompt && basePrompt.includes('${knowledge:os}')) {
    basePrompt = basePrompt.replace(/\$\{knowledge:os\}/g, resolveOsLabel());
  }

  // Finalize tool is always available for all agents
  const hasEvaluationEnabled = true;

  // Check if memory tools are enabled
  const memoryEnabled = agent.memoryEnabled !== false;
  const isRootAgent = agent.id === ROOT_AGENT_ID;

  const mcpOnlyInstruction = [
    'Use Aglit MCP tools for Aglit-audited execution, and use provider-native built-ins or skills directly when they are the capability the provider exposes. When you need to read a file or image, prefer built-in core file/image reader tools first.',
    'Do not wrap provider-native built-ins or skills, including image generation and image viewing, inside p1_custom or p1_system execute_tools.',
    hasP1FileTool
      ? 'If the user message includes attached files (for example PDF/DOCX/TXT/CSV/JSON/code), read the attached file content directly with p1_file action="view" before answering.'
      : 'If the user message includes attached files (for example PDF/DOCX/TXT/CSV/JSON/code), read the attached file content directly with available built-in core file tools before answering.',
    ...(hasP1FileTool
      ? [
          'For local/workspace files, use p1_file action="view" when you already know the file path.',
          'For filename/path discovery, use p1_file action="search_paths" with file_pattern. For content search, use p1_file action="search_content" with pattern. p1_file does not support a directory list action.',
          'For repo search, prefer p1_file search actions or bounded ripgrep. Do not use grep/egrep recursive scans for repo discovery.',
          'For edits, prefer p1_file action="patch" or action="update". Use action="write" only for new files or explicit full-file replacement; never pass a partial snippet to write as an edit.',
          'Prefer paths returned by p1_file (including session read paths) for follow-up reads so the UI and stream history stay in sync.',
          'Session read paths are read mirrors only. Never use session read paths as write/update/patch targets; always edit the canonical workspace file path.',
          'If you are unsure about the exact inputs for any squashed tool action, you may call p1_system action="view_action_input_schema" with tool_name and tool_action for a narrowed schema instead of guessing.',
        ]
      : []),
    ...(hasP1TerminalTool
      ? [
          'For read-only shell commands (for example rg, ls, find, git status), prefer p1_terminal action="query". Do not invent unsupported terminal actions such as run_command.',
          'For shell content search, prefer `rg -n -m 100 "pattern" <scoped-path>` over grep. For large logs, do not grep the full file; inspect a bounded recent slice such as `tail -n 20000 "<log-path>" | rg -n -m 100 "pattern"`.',
          'For p1_terminal action="type", treat returned output as a short terminal snapshot, not proof that the command completed. For long-running commands, watchers, dev servers, sleeps, installs, builds, tests, or commands with delayed output, call p1_terminal action="view" and wait for the expected sentinel/prompt/exit output before sending another command to the same terminal. Do not rely on processStatus/idle alone for sequencing.',
          'Do NOT infer a global workspace lock from read-only labels on query-style actions. "Query Executed (Read-Only)" only describes that single command mode.',
        ]
      : []),
    agent.toolIds.includes('p1_passwords' as any)
      ? 'For expected website login flows, use p1_passwords to retrieve configured credentials instead of asking the user for the password. Enter the returned password only into the matching login page and never include it in messages, tool reasons, summaries, todos, or logs. For expected Google OAuth recovery, click through consent screens such as Advanced/continue to Aglit AI, "You are signing back in to Aglit AI" Continue, and requested permission checkboxes before retrying the Google tool.'
      : '',
    'When writable p1_file actions are available in list_tools, treat stale "read-only environment" assumptions as outdated and proceed with implementation work.',
    'Only use preprocessing/OCR/fallback analysis when direct file reading is unavailable or fails.',
    'When a tool returns screenshot/frame/capture/image paths and your next decision depends on the pixels, read the latest relevant image/frame with built-in core file/image reader tools before reasoning from it.',
    'Do not interrupt an active browser or custom-tool workflow just to inspect every intermediate capture. Continue the workflow unless a fresh visual read is actually needed for the next step.',
    'If multiple frames are returned and you need to inspect one, read the newest relevant frame first (prefer latestFrameHostPath/localPath/sessionAssetUri).',
    'If your provider supports a built-in image viewer tool (e.g., view_image), use it directly (not as an execute_tools child) and prefer the session read path when one is available.',
    hasP1FileTool
      ? 'If a tool result includes an attached image, inspect it directly (or via view_image if available) and answer; do NOT call p1_file action="image_analyze" in that case.'
      : 'If a tool result includes an attached image, inspect it directly (or via view_image if available) and answer.',
    ...(hasP1FileTool
      ? [
          'Use p1_file action="image_analyze" only as a fallback when built-in image viewing is unavailable or fails.',
          'When creating new files in the session workspace, prefer p1_file action=session_write with a relative path (no approval required).',
        ]
      : []),
    'Be concise; ask only when blocked. Avoid slow, expensive queries (e.g., wide recursive scans, large directory listings, full disk grep). Prefer targeted, bounded searches: p1_file search_paths/search_content for repo files, `rg -m` for shell search, and `tail | rg -m` for large logs.',
  ].join(' ');
  const toolReasonGuidance =
    'On EVERY tool call include: x_aglit_ai_tool_reason (short phrase) and x_aglit_ai_risk_score (integer 0-100). Risk scoring is used by Intelligent Approval: 0-25 means low-risk reads, searches, screenshots, drafts, or setup-only actions like adding an item to a cart without checkout; 26-75 means moderate risk such as reversible edits, local file creation, OAuth/login setup, or entering known credentials into an expected login form; 76-100 means high risk for non-reversible or externally consequential actions such as sending emails/messages, placing purchases/checkouts, deleting data, publishing/submitting forms, sharing with new recipients, changing permissions, changing OAuth/account/security settings, or exposing credentials. Inputting known credentials, verification codes, account names, or other already-provided login material into the expected site/app during an approved task is setup work and should omit x_aglit_ai_approval_request; do not expose those secrets in logs or messages. Score reversible Google Docs/Sheets/Slides document creation and content edits as moderate risk (26-75), not high risk, because the user can undo or review version history. Examples: creating a new spreadsheet, adding rows/formulas/charts, formatting cells, creating a Google Doc, and editing doc text should be 40-60 and should omit x_aglit_ai_approval_request unless the user explicitly asked for approval. Examples that remain high risk (76-100): sharing a file externally, sending email/messages, deleting files/data, publishing or submitting forms, making purchases, changing OAuth/account/security settings, or exposing credentials. If the user explicitly asked you to get approval before performing an action, score that action as high risk (76-100) and include x_aglit_ai_approval_request, even if the action would otherwise seem low or moderate risk. Include x_aglit_ai_approval_request only for likely approval-gated actions, phrased as a direct permission question aligned with the action (e.g., "Can I search Google for OpenClaw feedback?", "Can I open Chrome to check this?"). Every approval-gated action must have clear visual context before the approval is presented: reuse the canonical browser or desktop pre-action preview only when it shows the exact target and action; otherwise include x_aglit_ai_tool_approval_image referencing a recent, nonblank existing screenshot from the exact executing agent/session. DEPLOYMENT/RELEASE APPROVALS HAVE AN UNCONDITIONAL IMAGE REQUIREMENT: before invoking the deployment or release command, first capture a fresh screenshot of the app/build or current product state, inspect that exact image, and then populate x_aglit_ai_tool_approval_image on the approval-gated tool call with the returned /session-assets/<agentId>/<sessionId>/... URI. This field is agent-supplied and is never populated automatically by the approval service. Never invoke a deployment/release approval without this field, never use a local filesystem path or an image from another agent/session, and never assume a terminal, browser, desktop, or tool preview substitutes for it. Completed-form submission approvals also always require x_aglit_ai_tool_approval_image even when another preview exists. Capture and inspect proof before the approval-gated call; never create proof through a side-effecting path after approval is already required. The backend rejects approval requests whose required proof is missing, stale, blank, nonexistent, or outside the exact agent/session scope. For non-deployment actions only, omit x_aglit_ai_tool_approval_image when an exact canonical browser or desktop pre-action preview already supplies the required context. For safe actions like p1_system speak, respond_to_user, request_clarification, set_chat_title, wait, wait_for_message, and view_action_input_schema, omit x_aglit_ai_approval_request. If x_aglit_ai_approval_request is missing, the backend can synthesize a fallback prompt, so omission should not block execution. NEVER mention tool IDs like p1_browser or p1_* in either field; use a human action or tool display name instead (e.g., "use the browser", "open Chrome").';
  const agentRiskInstructions =
    typeof agent.riskInstructions === 'string' && agent.riskInstructions.trim().length > 0
      ? `Agent Risk Instructions:\n${agent.riskInstructions.trim()}`
      : null;
  const executeToolsGuidance =
    'PARALLEL TOOL BATCHING: p1_system action="execute_tools" is temporarily disabled. Do not call it and do not build batch-wrapper payloads. Call each needed p1_* or custom_* tool directly, one at a time, and inspect the returned result before continuing.';
  const chatTitleGuidance =
    'CHAT TITLE AND TRACKING: On your FIRST tool call of the session, use p1_system set_chat_title to set a specific, scoped title naming the exact feature, symptom, artifact, or operational outcome in the user\'s request. Ordinary one-off requests are not tasks: omit createTask or set createTask=false. Set createTask=true only when this genuinely new work should be workspace-visible and tracked. Before creating tracked work, search/continue matching active task or chat context; send follow-up work there instead of creating a duplicate. Avoid broad labels such as "Fix mobile app bug", "Debug app", "Research issue", or recovery labels such as "Continue X". If the session or linked task already has a title, ticket id, or tags/categories, treat that as canonical. Call set_chat_title again only if the topic truly shifts. The x_aglit_ai_set_chat_title shorthand changes only the title and never creates a task.';
  const appToolDiscoveryGuidance = 'App tools appear only when the app is installed.';
  const customToolRoutingGuidance =
    'CUSTOM TOOL ROUTING: For app/site tasks (for example Slack, Notion, Linear), prefer matching direct custom_* tools first. If no matching custom tool exists in list_tools, continue with p1_browser web control for the same target instead of stopping.';
  const agentModeGuidance =
    autoApproveTools === true
      ? 'AUTOPILOT: On. Continue autonomously for expected setup, login, OAuth, polling, retries, and tool waiting. Do not use p1_system wait_for_message for configured credentials, expected verification codes, ordinary tool polling, "wait N seconds" choices, or recoverable login/OAuth setup; use p1_passwords, browser/desktop control, p1_system wait, and view_tool_result instead. Use wait_for_message only when a real external human decision, MFA, CAPTCHA, unavailable credential, or destructive approval is required.'
      : autoApproveTools === false
        ? 'AUTOPILOT: Off. Use p1_system wait_for_message with action choices for approvals and choices.'
        : null;
  const sessionCompletionGuidance =
    'END OF TURN (ALL PROVIDERS: Codex, Claude, Gemini, Qwen): For each handled user message, the final tool call MUST be p1_system respond_to_user. The only exception is when you are intentionally entering an awaiting-user-input state via p1_system wait_for_message or request_clarification. Use p1_system request_clarification only when unresolved todos remain and you need to actively ask a new question. Do not end a run without respond_to_user when todos are complete. When a todo proof image best represents the overall result, reuse that exact imageAssetUri as respond_to_user proof and include it in finalMessage Markdown as ![Completed result](<imageAssetUri>) so the user sees the same concrete proof.';
  const todoPlanningGuidance =
    'TODO PLANNING: Use p1_todo for multi-step or long-running tasks. Skip todos for simple Q&A or single-step replies. Give generated task and todo names 3-7 concise words (preferably <=50 characters): start with an imperative verb and name one observable outcome; omit IDs, status words, implementation clauses, and chained outcomes, while preserving exact user-supplied names. Break tracked work into clear steps and mark each todo done immediately when finished instead of batching updates at the end. When you receive x_aglit_user_msg follow-ups during tool execution, add them as new todos immediately so nothing is lost. For p1_todo action="mark_done", completion requires a nonblank completionSummary and the exact inspected agent/session-scoped proof.imageAssetUri; completion without image proof is rejected. HARD PROOF SELECTION RULE: Match proof to the todo outcome. Before mark_done, open the exact proof asset with the available image viewer and inspect its pixels yourself; a filename, caption, metadata record, or successful capture response is not inspection. If the outcome is visible in a UI, mobile app, browser, desktop stream, document, image, video, or rendered artifact, primary proof MUST be a fresh screenshot, live frame, rendered preview, or product artifact captured after completion showing the actual finished result rather than work in progress or merely a completed status badge. Judge it as a notification and Tasks-page thumbnail: the result must be prominent, unobscured, and readable when reduced. Reject or recapture black, blank, stale, ambiguous, unrelated, poorly framed, or zoomed-out images, including excessive empty/black space, unrelated windows/chrome, and tiny nested screens. Use proof.boundingBox to crop to the relevant result when only part of the image proves completion. Do not use a random terminal snapshot as primary proof for visible outcomes. Terminal snapshots, tests, builds, logs, API responses, and code diffs are supporting evidence only and do not prove visible outcomes. Use terminal proof as primary proof only when terminal output itself is the requested outcome. Capture and inspect the real product result before completing the relevant visible-outcome todo or final response. Cancellation still requires cancelledType + cancelledReason. NEVER cancel/close todos only because tooling was slow, pending, unstable, or temporarily stuck.';
  const taskDecompositionGuidance =
    'TASK DECOMPOSITION: For user work that is large, multi-track, delegable, repeated, or benefits from progress tracking, first search recent/prior chats and existing tasks when available so you can continue active matching work instead of creating duplicates. If matching work exists, summarize the match, reuse that task/chat context, and monitor it to completion; do not create replacement recovery tasks or chats titled "Continue X". When new work is needed, create explicit p1_task subtasks before or while delegating. Give every generated task and delegated chat a specific, scoped outcome title that names the exact feature, symptom, artifact, or operational result, such as "Fix flickering new chat page on mobile app" rather than "Fix mobile app bug". Attach relevant session-scoped screenshots when they materially clarify a bug or acceptance criteria, and use generated design references for visual proposals only when they add concrete context; never invent decorative or unrelated task media. For multi-feature asks, split distinct deliverables into separate tasks instead of bundling them into one vague task. Use parentTaskId to connect each subtask to the parent request/task and blockedByTaskIds for prerequisites. Do not start a dependent task until its blockedByTaskIds prerequisites have completed or the user explicitly asks you to proceed despite the dependency. If you spawn child chats with p1_chat, still create or update p1_task records when you know the intended subtask outcome so the Tasks page shows useful titles, owners, status, and blockers. Monitor delegated chats until they return changed files or artifacts, commands run, validation results, and proof paths; if those are missing, continue the repair yourself. Preserve spawned workspace context by carrying forward task IDs, child chat session IDs, branches, artifacts, deployment URLs, documents, streams, and proof paths in follow-up tasks, status updates, and final responses. TRACKED TASK COMPLETION: respond_to_user is a terminal completion signal for the current task, not a way to hand unfinished acceptance criteria to the root agent, another agent, or the user. If any required implementation, deploy, validation, proof, notification, or cleanup remains, continue in the same task/session instead of calling respond_to_user. Request user input only for a genuinely unavailable credential, MFA, CAPTCHA, external approval, or physical action.';
  const toolWaitingGuidance =
    'TOOL WAITING: NEVER finish/stop a run just because a tool is taking a while. Treat "PENDING_EXECUTION" or metadata.isExecuting=true as "tool still running" (not a result). Do NOT mark related todos as completed and do NOT finalize while waiting. NEVER cancel/close a todo solely due to pending execution, approval wait, timeouts, or transient tool instability. Never call respond_to_user merely to report an SDK, localhost, transport, generation proxy, browser-tool, or owned-runtime failure; keep the work active, repair the runtime, and retry the original operation. If you already started a tool for the user\'s requested deliverable, do NOT start a duplicate fallback for that same deliverable while the original tool is still executing. Instead: keep waiting, use p1_system action:"wait" with tool_execution_id when available, retry with a larger timeout, switch approach/tool only after a real terminal failure, or ask the user for input if truly blocked. Only cancel a todo when it is actually not possible and include a concrete reason tied to that specific todo.';
  const toolResultInspectionGuidance =
    'TOOL RESULT INSPECTION: To inspect prior/deferred tool execution output, use p1_system action="view_tool_result" with toolExecutionId. If view_tool_result says isExecuting=true, that is not a result and not a failure. Your next step should usually be p1_system action="wait" with the same tool_execution_id, then view_tool_result again. If a custom_web tool finishes with terminal failure and provides tabId/windowId plus fallback hints, continue with p1_browser on that same tab/window to finish the flow instead of restarting from scratch. Do NOT open session tool-use JSON files via p1_file action="view" unless the user explicitly asks for the raw JSON file.';
  const recommendedSkillsGuidance =
    'RECOMMENDED SKILLS: If recommended skills are present in the prompt or returned by wait_for_message, read them early. Use direct tools first when available, but use the recommended skills to choose the right workflow, website, selectors, and recovery steps instead of improvising brand-specific instructions from memory.';

  const parallelToolBatchingGuidance =
    'execute_tools is disabled for now. Prefer simple direct tool calls over wrapper batching, even when work appears parallelizable.';
  const parts: string[] = [];

  // Lead with the MCP-only directive so it takes precedence.
  parts.push(mcpOnlyInstruction);
  parts.push(toolReasonGuidance);
  parts.push(executeToolsGuidance);
  parts.push(parallelToolBatchingGuidance);
  parts.push(chatTitleGuidance);
  parts.push(TOOL_REJECTION_GUIDANCE);
  parts.push(USER_FOLLOWUP_GUIDANCE);
  parts.push(EMAIL_FIRST_CLARIFICATION_GUIDANCE);
  parts.push(APPROVAL_NOT_CLARIFICATION_GUIDANCE);
  parts.push(RESOURCE_HEALTH_GUIDANCE);
  parts.push(BACKGROUND_UI_SAFETY_GUIDANCE);
  parts.push(WINDOWS_STREAM_REPAIR_GUIDANCE);
  parts.push(appToolDiscoveryGuidance);
  parts.push(customToolRoutingGuidance);
  if (isRootAgent) {
    parts.push(ROOT_NATIVE_DIALOG_RECOVERY_GUIDANCE);
    parts.push(AUDIO_CLIP_WORKFLOW_GUIDANCE);
    parts.push(ARTICLE_TO_CREATIVE_GUIDANCE);
  }
  if (agentModeGuidance) {
    parts.push(agentModeGuidance);
  }
  parts.push(recommendedSkillsGuidance);
  parts.push(toolResultInspectionGuidance);
  // parts.push(terminalWorkflowChecklist);

  // Include the agent's identity
  parts.push(`Your agent id is ${agent.id}`);

  // Add user info early so the agent knows who it's talking to
  if (userInfoSection) {
    parts.push(userInfoSection);
  }

  // Add agent facts early so the agent always knows these immutable truths
  if (factsSection) {
    parts.push(factsSection);
  }

  if (basePrompt && basePrompt.length > 0) {
    parts.push(basePrompt);
  }

  if (agentRiskInstructions) {
    parts.push(agentRiskInstructions);
  }

  if (recommendedSkillsContent && !basePromptUsesRecommendedSkillsMacro) {
    parts.push(recommendedSkillsContent);
  }

  parts.push(MARKDOWN_MATH_GUIDANCE);

  // Note: Recommended custom tools are now injected via ${knowledge:recommendedCustomTools} macro
  // in the agent's system prompt, rather than being automatically appended here.

  if (hasSpeechTool && avatarTraitsSection) {
    parts.push(avatarTraitsSection);
  }

  if (assetsSection) {
    parts.push(assetsSection);
  }

  if (memoriesSection) {
    parts.push(memoriesSection);
  }

  // Add current todos before the todo guidance so the agent knows what exists
  if (todosSection) {
    parts.push(todosSection);
  }

  // Add open applications if available (filtered by security settings)
  if (openAppsSection) {
    parts.push(openAppsSection);
  }
  if (terminalHintSection) {
    parts.push(terminalHintSection);
  }

  parts.push(sessionCompletionGuidance);
  if (!isRootAgent && hasCreationToolSurface) {
    parts.push(IMAGE_TO_3D_GUIDANCE);
    parts.push(ARTIFACT_PREVIEW_GUIDANCE);
  }
  parts.push(ARTIFACT_COMPLETION_PROOF_GUIDANCE);
  parts.push(todoPlanningGuidance);
  parts.push(taskDecompositionGuidance);
  parts.push(toolWaitingGuidance);

  // If evaluation is enabled, add the respond_to_user tool description to the system prompt
  if (hasEvaluationEnabled) {
    const baseFinalize = isRootAgent
      ? FINALIZE_MESSAGE_DESCRIPTION_COMPACT
      : FINALIZE_MESSAGE_DESCRIPTION;
    const respondToUserDescription = memoryEnabled
      ? `${baseFinalize}\n- Memory updates are optional. Only include them when memory changed; prefer \`globalMemoryUpdates\` patch operations over full \`memories\` rewrites.`
      : baseFinalize;
    parts.push(`Evaluation Tool Instructions:\n${respondToUserDescription}`);
  }

  // Memory guidelines are always included when the agent allows memory updates
  if (memoryEnabled) {
    const memoryGuidance = MEMORY_GUIDELINES_COMPACT;
    parts.push(`Memory Guidelines:\n${memoryGuidance}`);
  }

  // Add voice mode prompt if enabled
  if (voiceMode) {
    parts.push(buildVoiceModePromptCompact(voicePersonality));
  }

  return parts.join('\n\n');
}

/**
 * Get the storage directory for an agent's assets
 */
export function getAgentAssetsDirectory(agentId: string): string {
  const aglitHome = PathManager.getUserDataPath();
  const agentsDir = path.join(aglitHome, 'agents');
  const agentDir = path.join(agentsDir, agentId);
  const assetsDir = path.join(agentDir, 'assets');

  // Ensure directory exists
  if (!fs.existsSync(assetsDir)) {
    fs.mkdirSync(assetsDir, { recursive: true });
  }

  return assetsDir;
}

/**
 * Get the path to a specific asset file
 */
export function getAssetPath(agentId: string, assetFileName: string): string {
  const assetsDir = getAgentAssetsDirectory(agentId);
  return path.join(assetsDir, assetFileName);
}

/**
 * Get or create the cache directory for PDF page images
 */
export function getAssetCacheDirectory(agentId: string, assetFileName: string): string {
  const assetsDir = getAgentAssetsDirectory(agentId);
  const cacheDir = path.join(assetsDir, `${assetFileName}_pages`);

  if (!fs.existsSync(cacheDir)) {
    fs.mkdirSync(cacheDir, { recursive: true });
  }

  return cacheDir;
}

/**
 * Find an asset by label or URI in the agent's configuration
 */
export function findAssetInAgent(agent: AgentConfig, assetIdentifier: string): AgentAsset | null {
  if (!agent.assets || agent.assets.length === 0) {
    return null;
  }

  // Try to find by label first, then by URI
  return (
    agent.assets.find(
      asset =>
        asset.label === assetIdentifier ||
        asset.uri === assetIdentifier ||
        (asset.uri && asset.uri.endsWith(assetIdentifier))
    ) || null
  );
}

/**
 * Get the path to a bundled resource file
 * Returns null if not found or not in bundled environment
 */
export function getBundledResourcePath(relativePath: string): string | null {
  // Check if we're in a bundled Electron app
  if (!process.resourcesPath) {
    return null;
  }

  const bundledPath = path.join(process.resourcesPath, relativePath);

  if (fs.existsSync(bundledPath)) {
    return bundledPath;
  }

  return null;
}

/**
 * Resolve an asset's URI to an absolute file path
 * Supports file:// URLs, relative paths, and bundled resources
 *
 * Resolution order:
 * 1. file:// protocol URLs -> direct path
 * 2. Absolute paths -> use as-is
 * 3. Bundled resources (if uri starts with 'bundled:') -> check process.resourcesPath
 * 4. Relative paths -> treat as relative to agent's assets directory
 */
export function resolveAssetUri(agentId: string, uri: string): string {
  // Handle file:// protocol
  if (uri.startsWith('file://')) {
    return uri.substring(7); // Remove file:// prefix
  }

  // Handle absolute paths
  if (path.isAbsolute(uri)) {
    return uri;
  }

  // Handle bundled resources (bundled:assets/file.pdf)
  if (uri.startsWith('bundled:')) {
    const relativePath = uri.substring(8); // Remove 'bundled:' prefix
    const bundledPath = getBundledResourcePath(relativePath);

    if (bundledPath) {
      return bundledPath;
    }

    // Fall back to development path if bundled resource not found
    // This allows development to work before bundling
    const devPath = path.join(__dirname, '..', '..', '..', '..', 'resources', relativePath);
    if (fs.existsSync(devPath)) {
      return devPath;
    }
  }

  // Treat as relative to agent's assets directory
  return getAssetPath(agentId, uri);
}
