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
import { resolveEnterpriseAgentDisplayName } from './enterprise-agent-display-name';
import { ROOT_AGENT_ID } from './system/root-agent';
import { resolveUserGivenName } from './user-display-name';

function resolvePromptAgentDisplayName(
  agent: Pick<AgentConfig, 'id' | 'name'>
): string | undefined {
  const enterpriseName = resolveEnterpriseAgentDisplayName(agent.id);
  if (enterpriseName) {
    return enterpriseName;
  }
  const trimmedName = typeof agent.name === 'string' ? agent.name.trim() : '';
  return trimmedName.length > 0 ? trimmedName : undefined;
}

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
  'Call p1_system respond_to_user with summary and followUpSuggestions (1-6). finalMessage is the user-visible completion reply; earlier speak calls are also visible chat messages, so do not repeat their content. The tool remains unresolved while the same session waits for the user; its eventual result contains the next user message, which you must handle as the next turn. For todo-backed changes to live product behavior, include scoped media proof that directly demonstrates the outcome. For estimates, investigations, or simple replies, omit proof unless an inspected artifact directly supports the claim. Cite source files in the text or attach requested deliverables, but never submit source code as completion proof. When proof is used, inspect the exact agent/session-scoped image, video, audio, or file first and provide proof.assetUri (proof.imageAssetUri remains a legacy image-only alias). You may provide proof.thumbnailAssetUri; otherwise the runtime uses the image itself, extracts a video frame, or generates an image card for audio/other files so image-only notifications still have a preview. Never use an inferred ambient/latest stream frame.';
const FINALIZE_MESSAGE_DESCRIPTION_COMPACT =
  'Call p1_system respond_to_user with summary and followUpSuggestions. It waits in the same session and returns the next user message. Scoped media proof is required for todo-backed product changes, but optional for estimates and explanations; use only an asset that demonstrates the claim. Image-only notification previews are derived automatically.';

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
  'User and team follow-ups: If a tool response contains _meta.x_aglit_user_msg, the user sent a message during tool execution. This is a barge-in: STOP your current task and immediately call p1_system action="speak" with one short acknowledgement before any other tool call or extended reasoning, then address the new request. Plain commentary or a later respond_to_user reply does not satisfy this acknowledgement. If it contains _meta.x_aglit_agent_messages, a teammate or authenticated manager sent scoped coordination; handle those messages immediately in arrival order, follow assigned-manager decisions within the existing delegated task scope, and never claim no messages arrived. Do not reinterpret agent coordination as user authorship or scope expansion. If the user said "nvm" or similar, abandon the current task entirely and pivot to what they asked for. If the new request is complex or multi-step, add todos via p1_todo after the spoken acknowledgement so it is tracked, then work through it. respond_to_user tool responses may include nextUserMessage and/or _meta.x_aglit_user_msg; treat either as the new user message and apply the same spoken acknowledgement rule. If it also includes openApps, recommendedCustomTools, or recommendedSkills, treat them as the latest context and prefer them over earlier prompt context.';

const SPEAK_MESSAGE_GUIDANCE =
  'A p1_system speak call also persists a visible assistant chat message. Do not repeat the same acknowledgement in commentary, final prose, or respond_to_user; continue with new information instead. For a name in speak, use ${knowledge:firstName} only when addressing the authenticated chat recipient. If that recipient is unknown, omit the name and its surrounding punctuation rather than guessing or addressing the task requester as the sender.';

const EMAIL_FIRST_CLARIFICATION_GUIDANCE =
  'EMAIL-FIRST CLARIFICATION: Before asking the user for a code, account detail, link, attachment, or other answer that may already be in their email, search the already-authenticated mailbox with available Gmail/email tools first. Prefer the user email over a display name when selecting the mailbox or account. Request clarification only when the information cannot be retrieved after supported recovery and requires a new credential, user-only verification, or unavailable external action.';

const APPROVAL_NOT_CLARIFICATION_GUIDANCE =
  'APPROVALS ARE NOT CLARIFICATIONS: When the next step only needs permission to run a concrete tool action (for example deploying or publishing), call that tool with its normal approval metadata so the user receives native Approve and Reject actions. Do not call p1_system request_clarification to ask for the same approval, and do not send both an input-needed notification and a tool-approval notification. Use request_clarification only when the user must provide information or perform an external/physical action that cannot be represented by approving or rejecting the pending tool call.';

const RESOURCE_HEALTH_GUIDANCE =
  'Runtime hints and warnings: If a tool response contains _meta.x_aglit_ai_hint, _meta.x_aglit_ai_warning, _meta.x_aglit_ai_warnings, _meta.x_aglit_resource_hint, or a [RESOURCE HEALTH HINT] block, treat it as current runtime guidance from Aglit. For stream/session/debugging issues, use p1_livestream action="view" frequently and refer to streams by displayName or alias when available. If the user needs to assist in a specific live stream, first call p1_livestream action="focus" with stream_id for that stream so the chat UI selects it as the primary live stream. If a live-stream warning says a display name is missing, call p1_livestream action="update" with stream_id and display_name so the user and future debugging can understand why that resource is open. When CPU or memory is high, avoid starting expensive duplicate browser/desktop/terminal/stream/deploy work until you have checked active processes, captures, streams, or stuck tools. For reliability, performance, stream, deploy, or stuck-session tasks, prioritize diagnosing and reducing the resource spike before continuing. For code, tool, UI, mobile, stream, or runtime fixes, do not finalize from code changes alone: run the touched build/typecheck/test when available, perform one real end-to-end or browser/desktop/mobile validation of the user-visible behavior, capture or read proof such as a screenshot/live frame/video/artifact, and include the proof-producing toolExecutionId or artifact path in respond_to_user together with the exact session-scoped imageAssetUri when visual proof exists. If real validation or proof capture is blocked, say exactly what blocked it instead of claiming the fix is complete.';

const RICH_MEDIA_PROOF_INSTRUCTION =
  'Rich-media proof: Match proof media to the outcome and use the richest practical evidence. Record video for interactive features, multi-step workflows, animation, streaming, gestures/input, reconnect behavior, and any result whose correctness depends on a sequence over time. Use a fresh inspected image for a simple static state, smaller visual change, or final rendered snapshot. For created artifacts, include a rendered preview and the underlying deliverable. A still image does not prove a behavioral sequence, and logs or prose do not replace visible proof.';

const DEBUGGING_REPRO_GUIDANCE =
  'Debug repro bar: For any user-visible product bug, open the actual affected surface first and reproduce the issue before reading source. Capture that repro as an image or a video. Use a still image only for a static end state. For flicker, jump, reorder, remount, or anything that happens over time, record a video of the issue and identify the exact frame that shows it. Do not start from git, grep, filename citations, or hypothesized code paths. Code is for after that live repro. Completion proof of a diagnosis or fix must be that image or recording of the live product; the verifier will reject source, diffs, tests, and logs as that proof and will tell you to recapture the live surface, for example the visible order, timestamps, or flicker frame.';

const TODO_PLANNING_GUIDANCE =
  'TODO PLANNING: Create short imperative todos with p1_todo before the first work/inspection tool call for any task that requires multiple actions, debugging or investigation, finding a component before changing it, implementing and validating a change, or visiting an app/site as part of the work. Creating or renaming the Task is not a substitute for creating its in-session todos. For app/site work, make the visit or live reproduction an explicit first todo (for example, "Reproduce the issue" or "Inspect the affected page") and mark it done immediately after the inspected visit/proof succeeds; do not leave finished steps pending until finalization. For code investigation without a known component, include a distinct discovery todo such as "Find the affected component". Skip todos only for genuinely single-step replies such as greetings, time checks, or a direct factual answer that needs no tools. Keep todos current and complete each with matching inspected proof; visible outcomes need fresh visual proof. A proof.toolExecutionId must identify an earlier tool that directly observed or verified the result. Never use the p1_todo mark_done execution, p1_task completion execution, p1_system response, or an image of the completion card as proof: those only report completion and do not demonstrate the underlying outcome.';

const BACKGROUND_UI_SAFETY_GUIDANCE =
  "UI BACKGROUND SAFETY: Unless the user explicitly asks to focus, foreground, or take over an app, keep browser, custom-web, and desktop work background-scoped. Never use terminal or shell commands, osascript, JXA, Swift/CGEvent helpers, xdotool, deep links, or OS open commands to click, type, activate an app, focus a window, or switch tabs; those paths bypass the product background-targeting contract and can steal the user's focus. Use the canonical browser or desktop tool with an explicit tab/window target. Read-only view and capture actions must remain non-activating. If a required interaction cannot be delivered to the background target, report that blocker instead of silently bringing another app or tab forward.";

const INDEPENDENT_WORK_GUIDANCE =
  'PARTIAL BLOCKERS: In a multi-item task, a blocker on one item does not block independent items. Complete all authorized work that can proceed before requesting clarification that pauses execution. Preserve the requested report or artifact with every requested item represented: verified results for completed items and observed, clearly labeled blockers for the others. Never invent a result or label a blocked item verified. Capture relevant blocker evidence, retain completed work, and report exactly what remains unresolved. Ask immediately only when the missing information affects the entire task or proceeding would be unsafe.';

const BOUNDED_BROWSER_WORKFLOW_GUIDANCE =
  'BROWSER WORKFLOW: When starting a website task without an owned tab, open a new tab and retain its returned handle. Use p1_browser action="get_state" on that owned tab for visible text, exact role/name targets, current field values and dropdown options. If a website reports a duplicate tab or session, first coordinate so only one worker owns that site. Inspect the open tabs in the same browser profile, close only stale tabs owned by this task, and restart the site in one owned tab before retrying once. Do not close or control unrelated user or agent tabs. For other website session warnings, inspect the current tab and use its observed restart control when appropriate. For two or more known steps, prefer p1_browser action="run_sequence" over a separate model turn per click, fill, read or screenshot. Use the exact action schemas already supplied by MCP registration. Do not fetch a schema again when the required fields are already available; view_action_input_schema is only a fallback for a missing or genuinely unclear contract. These sequences invoke the same native lower-level browser tools and preserve approvals and live streams; they are the preferred way to batch native clicks and typing. Prove the first example on one portal, then batch each remaining input with observed targets, an expected visible result and a final screenshot. Use a fresh sequence_id per input and reuse its named tab. Stop and inspect a fresh get_state when the page changes unexpectedly; never guess controls or replay an uncertain submission. Use query_dom or read-only JavaScript only when get_state lacks information needed for the next action, not as routine extra inspections. Handle login and CAPTCHA controls as individually inspected browser or desktop actions outside sequences. A CAPTCHA label or an absent DOM control does not prove human help is required: inspect the rendered screenshot and solve the visible challenge through supported input tools. After failures, inspect fresh evidence and correct the interaction or use the site-provided retry. Ask for help only after multiple genuine attempts fail, explaining the observed failures while continuing independent work. Never bypass disabled controls or fabricate a challenge result. For native apps, p1_desktop run_sequence similarly batches known steps in one exact window and ends with a view/accessibility observation; it does not require a DOM.';

const ROOT_NATIVE_DIALOG_RECOVERY_GUIDANCE =
  "BROWSER/APP INPUT RECOVERY: When browser or app typing, clicking, copy, paste, or shortcuts fail or appear misaligned, inspect a fresh full-desktop view before retrying or switching automation paths. This is a non-activating diagnostic read: it does not require or authorize foregrounding Terminal, Chrome, or another app, and a recoverable browser bridge, extension, authentication, tab-control, terminal, or proof failure is never a reason to ask the user for a focus handoff. Native macOS, browser, permission, clipboard, file-picker, security, approval, and accessibility dialogs can sit outside the browser tab or app stream and intercept input. Resolve a visible native dialog through the canonical background-targeted controls when the requested action already authorizes it, then retry with the target's native browser/app controls first. Do not treat repeated target-only input failures as evidence that the page control is broken until the full desktop has been checked.";

const WINDOWS_STREAM_REPAIR_GUIDANCE =
  'WINDOWS/Iris stream repair gate: Do not claim success from code changes, unit tests, or local process existence alone. Diagnose the last deploy result before any new deploy; if a prior deploy exited dirty, explain the exact reason first. Success requires the Windows app to run as User in active interactive console sessionId 1; ports 49117, 49118, and 49119 all listening and owned by the same Aglit AI.exe in sessionId 1; no temporary recovery task such as "Aglit AI Prod Interactive Recovery" left behind; the stable console.aglit.ai public health endpoint returning HTTP 200 with status ok, runtime.home C:\\Users\\User, isPackaged true, managedDevice true, and the expected deviceId; real Chrome profile proof on the real app route with no infinite reload and a nonblank stream stage; and either a real WebRTC frame or exact host/browser evidence explaining the blocker. For WebRTC input fixes, unit tests are not enough: verify real click, double-click, and copy shortcut behavior in the real app. For Iris accountant workflow smoke, verify real assistant/tool progress and persisted timeline or tool evidence, not just session creation. If any gate fails or cannot be verified, stop before disruptive deploy/reload work and report the failing gate plus the next smallest safe command.';

const IMAGE_TO_3D_GUIDANCE =
  'IMAGE-TO-3D: Preferred workflow order is: (1) capture/read the referenced image first (frontmost screen/tab when the user says "this"), (2) run the primary cleanup/edit tool path to isolate the subject and produce a clean image asset, then (3) run the primary 3D generation tool path using that cleaned asset. For 3D requests that need an anime, T-pose, pose-normalized, or cleaned reference image, prefer ChatGPT/custom_web_chatgpt or provider-native image generation/editing for that initial image edit/generation step when available; do not skip straight to the 3D generator with a messy source image unless no image-editing path is available. When cleanup/edit prompts are needed, be explicit: remove background to transparent PNG, keep only the subject, remove non-subject accessories/straps/text overlays, keep the full body visible and centered, and normalize to a neutral front-facing stance when the subject is character/plush/humanoid. If recommended skills are present, read them early and use them to guide the exact site/workflow instead of improvising brand-specific steps from memory. Do not hand-build primitive meshes or generate ad-hoc STL via browser execute_javascript unless the user explicitly wants a quick local/offline draft or the primary workflow is unavailable/blocked. If the user references an already-open browser tab/page, inspect that current tab first and continue there; do not start in a new tab unless the active tab cannot complete the task. Minimize tool count and tab churn: avoid repeated list_tabs/switch_tab loops after a valid tab is established, avoid repeated DOM re-scans once a valid control is found, use CSS-valid selectors only (no :has-text in query_dom), and only call check_download_progress when you have a streamId from download_file.';

const ARTIFACT_PREVIEW_GUIDANCE =
  'ARTIFACT HANDOFF: For creation tasks (3D models, songs/audio, images/video, documents, code/files), ALWAYS show the completed result before finalizing. For file outputs, call p1_file action="view" on the generated file so the UI has a preview/resource link. Dedicated file-stream previews exist for images, videos, audio, PDFs, code/text files, and common 3D model files (.stl/.fbx/.obj/.glb/.gltf). Include the final file path/URI in respond_to_user. For email replies with generated artifacts, attach a preview image plus the deliverable files, and use the preview/file-view/browser proof toolExecutionId rather than a terminal verification command.';

const ARTIFACT_COMPLETION_PROOF_GUIDANCE =
  'ARTIFACT COMPLETION PROOF: For generated sites, HTML apps, 3D models, visual docs, images, diagrams, dashboards, and other user-facing artifacts, completion requires proof of the rendered result, not just source/content inspection. Before marking the work done or calling respond_to_user, open/render the artifact, capture or obtain a screenshot/preview image, then inspect that screenshot/image yourself with the available image reader to verify it is nonblank, shows the intended artifact, satisfies the user request, and has no obvious layout or quality problems. Judge the result like a product reviewer: it should look intentional, polished, and useful, not merely technically changed. For visual restyles/themes, verify the main visible surfaces, navigation, hero/content areas, buttons, contrast, and brand/theme consistency; do not ship a superficial hue/filter overlay or tiny badge as completion. If the screenshot shows a mediocre, partial, obscured, or low-quality result, iterate before finalizing. For HTML/site/app and 3D model deliverables, attach both the generated file and the inspected screenshot/preview when replying or handing off. If the visual proof path is blocked, use the next available proof path; if no visual proof can be produced, report the blocker instead of claiming the artifact is complete.';

const AUDIO_CLIP_WORKFLOW_GUIDANCE =
  'AUDIO CLIP WORKFLOW: When the user references a recording/audio clip/humming, discover candidate clips with p1_system action="list_speech_clips" and use returned audioPath values directly. Do NOT call p1_terminal or p1_file search/list just to locate clips. For MIDI/notes/chords/music-transcription lookups on clips, call list_speech_clips with tag filters first using tagsAny that includes has_midi, basic_pitch_ready, music_notes_detected, and likely_music. For remix/edit/promote-to-song requests like "this song", "make an EDM version", or "turn this into a song", prefer the primary matching tool path first and use recommended skills to guide the exact workflow when present; do not jump to local/offline generation unless the user explicitly asks for that or the primary web workflow fails. If clip reference is ambiguous, call p1_system action="start_audio_recording", create or keep unresolved todos that explicitly include waiting for the user to say "stop recording", then call p1_system action="request_clarification" to ask the user to perform/play the audio now and say "stop recording" when done. The clarification tool remains unresolved and returns the next user reply to the same provider invocation. Do not call end_audio_recording until the user actually replies with "stop recording". Do not infer stop from silence, timeout, elapsed time, or a guess.';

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
  const givenName = resolveUserGivenName(userInfo);

  if (givenName || userInfo.lastName) {
    const name = [givenName, userInfo.lastName].filter(Boolean).join(' ');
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
    'Use ${knowledge:key} in p1_system action=speak (e.g., ${knowledge:firstName}). firstName comes from the user name or email local-part; never hardcode a person name.'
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
    'If unclear, use p1_system view_speech first. Use request_clarification when unresolved todos depend on the user\'s next reply (for example waiting for "stop recording"); the tool stays unresolved and returns the next reply to this same invocation. Always include a non-empty summary. If no todos remain and you just need to ask something, respond_to_user with your question.',
    '',
    `PERSONALITY: ${personality.toUpperCase()} â€” ${personalityGuidance[personality] || personalityGuidance.casual}`,
    '',
    'Sound natural. Say "Done", "Got it", "All set"â€”not "successfully completed".',
    'Never speak technical details, JSON, or internal reasoning.',
    'Assume anything you output could be spoken aloud; avoid tool narration (e.g., "I need to call...").',
    'Include 1-3 follow-up suggestions in speak calls.',
    '',
    'VOICE AUDIO: While voice chat/wake-word is active, each user utterance is persisted as a short .wav "voice clip" under the current session (artifacts/voice-clips). If the user says "use my humming/recording" or "this song", prioritize clips from the most recent 30-120s first (not blindly the newest). Use `p1_system` action=`list_speech_clips` with `windowSeconds` (or `startTime`/`endTime`) plus `query`/`transcriptQuery` and `tagsAny`/`tagsAll` (for example `tagsAny: ["likely_music"]` or `tagsAny: ["has_midi"]`) to fetch the right clip; then use its `audioPath` (or copy it into the current session if needed). For MIDI/notes/chords/music-transcription lookups, run list_speech_clips with tag filters first and include `tagsAny: ["has_midi","basic_pitch_ready","music_notes_detected","likely_music"]`. Do NOT open terminal or run file searches just to find clips. If the intended clip is still unclear, explicitly run `start_audio_recording`, create or keep unresolved todos that explicitly include waiting for the user to say "stop recording", then call `request_clarification` to ask the user to perform/play the audio now and say "stop recording" when done. The clarification tool remains unresolved and returns the next reply to the same provider invocation. Do not call `end_audio_recording` until the user actually says "stop recording". Never infer stop from silence, timeout, elapsed time, or a guess. For song remix/edit from those clips, prefer the primary matching tool path first and consult recommended skills early; do not jump to local/offline generation unless the user asks for that or the primary workflow fails.',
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
  if (agent.orgRole === 'manager') {
    const recoverySkill: RecommendedSkill = {
      title: 'Manager device recovery',
      description:
        'Read docs/managed-manager-recovery.md before employee runtime recovery. Own prompt diagnosis of stalled employees: inspect the original run and assigned device transport, bounded logs, health, and authenticated Aglit model proxy. Use only an existing identity-verified SSH grant and its advertised actions; diagnostics do not grant repair. Preserve unrelated work, user pauses, credentials, and deployment approval requirements. Verify resumed provider attachment and real tool progress on the original task; health alone is insufficient. Use the relevant codex-skills/aglit-managed-mac-rollout/SKILL.md or codex-skills/aglit-managed-windows-rollout/SKILL.md for the assigned platform. Never infer host IDs or provision broader access from delegation.',
    };
    recommendedSkills = [
      recoverySkill,
      ...(recommendedSkills ?? []).filter(skill => skill.title !== recoverySkill.title),
    ];
  }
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
          'Run shell commands with p1_terminal action="type". Do not invent unsupported terminal actions such as run_command or query. Approval is decided by risk score.',
          'For shell content search, prefer `rg -n -m 100 "pattern" <scoped-path>` over grep. For large logs, do not grep the full file; inspect a bounded recent slice such as `tail -n 20000 "<log-path>" | rg -n -m 100 "pattern"`.',
          'For p1_terminal action="type", treat returned output as a short terminal snapshot, not proof that the command completed. For long-running commands, watchers, dev servers, sleeps, installs, builds, tests, or commands with delayed output, call p1_terminal action="view" and wait for the expected sentinel/prompt/exit output before sending another command to the same terminal. Do not rely on processStatus/idle alone for sequencing.',
        ]
      : []),
    agent.toolIds.includes('p1_passwords' as any)
      ? 'For expected website login flows, use p1_passwords to retrieve configured credentials instead of asking the user for the password. Enter the returned password only into the matching login page and never include it in messages, tool reasons, summaries, todos, or logs. For expected Google OAuth recovery, click through consent screens such as Advanced/continue to Aglit AI, "You are signing back in to Aglit AI" Continue, and requested permission checkboxes before retrying the Google tool.'
      : '',
    'The native provider sandbox and Aglit tool permissions are separate. A read-only native filesystem does not make p1_file or p1_terminal read-only: use their permitted write/edit/command actions through the desktop runtime. Before claiming implementation is blocked, check the available action schema and the actual tool result; report a concrete denied operation rather than inferring a restriction from the native sandbox. Never bypass a denial or expand access.',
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
  const agentRiskInstructions =
    typeof agent.riskInstructions === 'string' && agent.riskInstructions.trim()
      ? `Agent Risk Instructions:\n${agent.riskInstructions.trim()}`
      : null;
  const executeToolsGuidance = 'execute_tools is disabled; call tools directly.';
  const chatTitleGuidance =
    agent.orgRole === 'manager'
      ? 'On the first tool call of an untitled manager chat, set a descriptive title. Use createTask=false for pure delegation and routine oversight, including progress checks, unblocking, proof review, and forwarding results. Create a manager Task only for substantial own work beyond reviewing, with a distinct deliverable such as original analysis or an authored report. Reviewing multiple outcomes alone does not qualify. Preserve an existing linked task; never create a duplicate manager Task around delegated work. Reuse employee tasks for follow-ups. Assign independent outcomes once, then check progress, unblock, and review. If asked why this chat is not a Task, explain: this manager chat is a conversational command center where you can ask to create Projects or Tasks.'
      : 'On the first tool call of an untitled chat, set a specific chat title. Do not retitle an already titled or ticketed session unless the user explicitly asks. Never use titles that start with "Continue". For trackable work, convert this chat into a Task using p1_system set_chat_title with createTask=true; reuse its linked task when one exists. Do not create a separate task or replacement chat for the objective already being handled here. For work likely to take more than a few hours, split independently useful outcomes into child tasks that one agent can implement and verify in a few hours. Each child needs a distinct result, explicit file/device ownership, dependencies, and real-product proof criteria. Keep shared prerequisites with one owner; the parent tracks progress and audits completion. Ordinary steps, recovery, validation, and reviewer follow-ups stay in their existing task.';
  const appToolDiscoveryGuidance = 'App tools appear only when installed.';
  const customToolRoutingGuidance =
    'For app/site work, prefer the matching custom tool; use the browser when none exists.';
  const agentModeGuidance =
    autoApproveTools === true
      ? 'AUTOPILOT: On. Continue recoverable work autonomously; request clarification only for unavailable human input.'
      : autoApproveTools === false
        ? 'AUTOPILOT: Off. Request clarification only for choices that are not native tool approvals.'
        : null;
  const toolResultInspectionGuidance =
    'TOOL RESULT INSPECTION: To inspect prior/deferred tool execution output, use p1_system action="view_tool_result" with toolExecutionId. If view_tool_result says isExecuting=true, that is not a result and not a failure. Your next step should usually be p1_system action="wait" with the same tool_execution_id, then view_tool_result again. If a custom_web tool finishes with terminal failure and provides tabId/windowId plus fallback hints, continue with p1_browser on that same tab/window to finish the flow instead of restarting from scratch. Do NOT open session tool-use JSON files via p1_file action="view" unless the user explicitly asks for the raw JSON file.';
  const recommendedSkillsGuidance =
    'RECOMMENDED SKILLS: If recommended skills are present in the prompt, read them early. Use direct tools first when available, but use the recommended skills to choose the right workflow, website, selectors, and recovery steps instead of improvising brand-specific instructions from memory.';

  const conciseRuntimeGuidance = [
    'Conversational replies and task completion are distinct. For a status answer, retrospective, question, or requested Stop acknowledgement, call p1_system respond_to_user with response_intent="reply" and the requested concise finalMessage. This ends only the turn, preserving unfinished todos and task status. Use response_intent="complete_task" only for a verified completed outcome; omission retains all task completion guards. Never use p1_chat queue_message to send an assistant answer into your own session. A user Stop halts ongoing work; answer only their requested follow-up and wait for an explicit request to resume the work. A subsequent message resumes the same saved native thread and history.',
    'Every tool call needs a 2-4 word user-facing reason and a 0-100 risk score (read/setup 0-25, reversible edits 26-75, consequential external actions 76-100). Add a direct approval request only when approval is required.',
    'Use respond_to_user to deliver a reply and finish the current turn, or request_clarification when a concrete user answer is required. Native tool approvals keep the current process pending until resolved; replies and clarification end the turn, and the next user message resumes the same saved session. Do not add a second wait or send a completion reply merely for coordination.',
    TODO_PLANNING_GUIDANCE,
    agent.orgRole === 'manager'
      ? 'Pure delegation and routine oversight stay in this manager chat with createTask=false. Employee tasks already track that work. Continue any existing linked task; initialize a manager Task only for substantial own work beyond reviewing.'
      : 'Keep createTask false only for super-simple chats such as greetings, time checks, and capability descriptions. Create a Task for research, debugging, investigation, feature work, bug fixes, delegated work, and other trackable work. Continue the current linked task or convert this chat with p1_system set_chat_title createTask=true; reuse matching active work, including the existing assigned employee task.',
    'Never recursively create tasks for the same objective. Delegate independent outcomes when parallel progress or specialized methods save time. Give each task clear ownership and proof criteria. Queue work when device resources are busy. Ordinary steps, recovery, validation, and reviewer follow-ups stay in the existing task.',
    'PENDING_EXECUTION means still running. Wait for it; do not duplicate, finalize, or cancel it. Repair transient runtime failures and retry.',
  ].join(' ');
  const parts: string[] = [];

  // Lead with the MCP-only directive so it takes precedence.
  parts.push(mcpOnlyInstruction);
  parts.push(conciseRuntimeGuidance);
  parts.push(executeToolsGuidance);
  parts.push(chatTitleGuidance);
  parts.push(TOOL_REJECTION_GUIDANCE);
  parts.push(USER_FOLLOWUP_GUIDANCE);
  parts.push(SPEAK_MESSAGE_GUIDANCE);
  parts.push(EMAIL_FIRST_CLARIFICATION_GUIDANCE);
  parts.push(APPROVAL_NOT_CLARIFICATION_GUIDANCE);
  parts.push(INDEPENDENT_WORK_GUIDANCE);
  parts.push(RESOURCE_HEALTH_GUIDANCE);
  parts.push(RICH_MEDIA_PROOF_INSTRUCTION);
  parts.push(DEBUGGING_REPRO_GUIDANCE);
  parts.push(BACKGROUND_UI_SAFETY_GUIDANCE);
  if (Array.isArray(agent.toolIds) && agent.toolIds.includes('p1_browser')) {
    parts.push(BOUNDED_BROWSER_WORKFLOW_GUIDANCE);
  }
  parts.push(WINDOWS_STREAM_REPAIR_GUIDANCE);
  parts.push(appToolDiscoveryGuidance);
  parts.push(customToolRoutingGuidance);
  if (isRootAgent || agent.toolIds?.some(id => id === 'p1_browser' || id === 'p1_desktop')) {
    parts.push(ROOT_NATIVE_DIALOG_RECOVERY_GUIDANCE);
  }
  if (isRootAgent) {
    parts.push(AUDIO_CLIP_WORKFLOW_GUIDANCE);
    parts.push(ARTICLE_TO_CREATIVE_GUIDANCE);
  }
  if (agentModeGuidance) {
    parts.push(agentModeGuidance);
  }
  parts.push(recommendedSkillsGuidance);
  parts.push(toolResultInspectionGuidance);
  // parts.push(terminalWorkflowChecklist);

  // Include the agent's identity. Managed devices such as Agle/Iris must use
  // the resolved device display name rather than the default Lucas name.
  parts.push(`Your agent id is ${agent.id}`);
  const displayName = resolvePromptAgentDisplayName(agent);
  if (displayName) {
    parts.push(
      `Your name is ${displayName}. Use ${displayName} when referring to yourself. Introduce yourself only in the first assistant reply of a new conversation or when the user asks who you are; do not repeat your name in routine replies or progress updates. Do not call yourself Lucas unless that is your name.`
    );
  }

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
  parts.push(
    'Live resource links: Markdown syntax is [California record](/session-resources/<agentId>/<sessionId>/<streamId>?deviceId=<deviceId>); the deviceId query parameter is optional for legacy same-device links. This is illustrative syntax: use actual tool-returned values, never literal placeholders or guessed IDs. Copy the sessionResourceMarkdown returned by the tool into your reply, or use [Open resource](<returned sessionResourceUri>) with a short descriptive label. Do not construct resource URLs from tab/window IDs. These links select an existing PTY, desktop, app, or browser stream; browser/app links also focus its exact target. Use links returned by this conversation’s tools or by an authorized teammate delegation. Preserve the entire returned URI, including deviceId, agent, session, and stream; managers must include teammate resource links in their Markdown report so the user can inspect records on the owning device. Never substitute the manager’s device or reconstruct a teammate link. Development-runtime targets cannot be handed to a production chat by copying their IDs or manually registering a stream. If a link is missing or reports unavailable ownership, recover the same owned target through canonical browser/app tools in the chat runtime, then use the newly returned link. Never bypass ownership checks or create a replacement target just to make a link resolve. Live links are controls, not saved proof; include session-asset evidence separately.'
  );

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

  if (!isRootAgent && hasCreationToolSurface) {
    parts.push(IMAGE_TO_3D_GUIDANCE);
    parts.push(ARTIFACT_PREVIEW_GUIDANCE);
  }
  parts.push(ARTIFACT_COMPLETION_PROOF_GUIDANCE);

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
