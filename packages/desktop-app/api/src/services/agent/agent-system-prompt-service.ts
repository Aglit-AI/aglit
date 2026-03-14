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
  'Call p1_system respond_to_user with summary and followUpSuggestions (1-6). finalMessage is the only user-visible output. If you completed a todo with proof or have a primary proof tool execution, include toolExecutionId in respond_to_user so notifications can attach proof.';
const FINALIZE_MESSAGE_DESCRIPTION_COMPACT =
  'Call p1_system respond_to_user with summary and followUpSuggestions. Include toolExecutionId when a proof tool execution or completed todo proof exists.';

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

const IMAGE_TO_3D_GUIDANCE =
  'IMAGE-TO-3D: Preferred workflow order is: (1) capture/read the referenced image first (frontmost screen/tab when the user says "this"), (2) run the primary cleanup/edit tool path to isolate the subject and produce a clean image asset, then (3) run the primary 3D generation tool path using that cleaned asset. When cleanup/edit prompts are needed, be explicit: remove background to transparent PNG, keep only the subject, remove non-subject accessories/straps/text overlays, keep the full body visible and centered, and normalize to a neutral front-facing stance when the subject is character/plush/humanoid. If recommended skills are present, read them early and use them to guide the exact site/workflow instead of improvising brand-specific steps from memory. Do not hand-build primitive meshes or generate ad-hoc STL via browser execute_javascript unless the user explicitly wants a quick local/offline draft or the primary workflow is unavailable/blocked. If the user references an already-open browser tab/page, inspect that current tab first and continue there; do not start in a new tab unless the active tab cannot complete the task. Minimize tool count and tab churn: avoid repeated list_tabs/switch_tab loops after a valid tab is established, avoid repeated DOM re-scans once a valid control is found, use CSS-valid selectors only (no :has-text in query_dom), and only call check_download_progress when you have a streamId from download_file.';

const ARTIFACT_PREVIEW_GUIDANCE =
  'ARTIFACT HANDOFF: For creation tasks (3D models, songs/audio, images/video, documents, code/files), ALWAYS show the completed result before finalizing. For file outputs, call p1_file action="view" on the generated file so the UI has a preview/resource link. Dedicated file-stream previews exist for: images, videos, audio, PDFs, code/text files, and common 3D model files (.stl/.fbx/.obj/.glb/.gltf). For songs, use p1_music action="publish_preview" for the dedicated Music stream (sheet/audio/MIDI). Include the final file path/URI in respond_to_user.';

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
    lines.push('Recommended custom read-only actions (via p1_custom invoke):');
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
    'Use p1_terminal (type/list) to interact with it when needed.',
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
  lines.push("Use ${knowledge:key} in p1_avatar speak (e.g., ${knowledge:firstName || 'friend'}).");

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
  /** Similar past sessions based on user query (FTS5 search results) */
  similarSessions?: SimilarSession[] | null;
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
    'Use p1_custom invoke first for matching tasks. ' +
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
    'Use session IDs with p1_system chat_history to retrieve full conversation details if needed.'
  );

  return lines.join('\n');
}

/**
 * Format Aglit AI development hint for system prompt
 * Detects if the aglit-ai project exists at ~/Projects/aglit-ai
 * and provides guidance for making improvements to the codebase
 */
function formatAglitDevHintForSystemPrompt(): string {
  const homeDir = process.env.HOME || process.env.USERPROFILE || '';
  const aglitProjectPath = path.join(homeDir, 'Projects', 'aglit-ai');

  if (!fs.existsSync(aglitProjectPath)) {
    return '';
  }

  return `## Aglit AI Development
Aglit AI codebase is available at ~/Projects/aglit-ai. If you detect errors, bugs, or improvements that would make tasks easier:

**Delegate to coding LLMs:** Use Claude Code, Codex, or Gemini CLI to implement features and fixes. If one struggles or fails, switch to another. Push them to produce high-quality, well-documented code with these standards:

**Coding Tool Preference (CRITICAL):**
- For debugging, bug fixes, refactors, and code changes in project repositories, use \`p1_code\` first.
- Use \`p1_terminal\` and \`p1_file\` for lightweight inspection, proof gathering, or when \`p1_code\` is unavailable/fails.
- If \`p1_code\` fails with one provider, retry via another coding provider (Claude Code, Codex, Gemini CLI) before falling back.
- Never launch \`p1_code\` without a concrete \`task\`; standby launches are not acceptable for implementation work.
- If all coding providers fail (launch/auth/startup), continue implementation directly with \`p1_file\` (\`write\`/\`update\`) and \`p1_terminal\` for verification instead of stopping at diagnosis.
- If the target repository contains \`AGENTS.md\` (or \`agents.md\`), you MUST launch \`p1_code\` for implementation work in that repo and avoid direct implementation via non-coding tools unless \`p1_code\` is unavailable.
- When launching \`p1_code\`, always pass an absolute \`projectPath\` (no \`~\`) so the coding session starts in the correct repository.

**Code Quality Standards (enforce these with the coding LLM):**
- NO standalone helper/utility files. Keep logic co-located or use well-named service classes (e.g., AgentMemoryService, ChatHistoryService).
- Files MUST be < 750 lines. Split large files by service or component.
- Every feature needs a co-located \`.test.ts\` (Jest unit test) or \`.e2e.test.ts\` (integration test).
- Test changes work. Run related e2e tests. Use p1_system action "execute_app_js" to control/test the Aglit AI app UI.
- Commit frequently with descriptive messages.

**Documentation (CRITICAL - DO THIS FIRST):**
- Before any code changes, check if AGENTS.md exists in the working directory.
- If AGENTS.md does NOT exist: CREATE IT immediately with project context, patterns, and conventions.
- If symlinks don't exist, CREATE THEM: \`ln -s AGENTS.md CLAUDE.md && ln -s AGENTS.md GEMINI.md && ln -s AGENTS.md CODEX.md\`
- Keep AGENTS.md under 40KB. If larger, split into sections (e.g., AGENTS-services.md, AGENTS-components.md).
- Update AGENTS.md with any new patterns, services, or important context discovered during development.

Push changes to remote when complete. This improves the platform for future interactions.`;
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
    'CRITICAL: Immediately acknowledge with p1_avatar speak within 1 second of receiving a user message. This must be the FIRST tool call, before any reasoning or other actions.',
    'CRITICAL: Issue exactly one p1_avatar speak per user message. Do not repeat or send multiple acknowledgements.',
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
    'AVATAR MOTION: For p1_avatar action=speak, prefer dedicated args speak_action and speak_emotion (instead of embedding markers in text). Use ONLY actions/emotions listed in the system prompt (Emotions: ... | Actions: ...).',
    'DIP MOTION: When you want motion-diffusion-style speaking motion, set motion_engine=dip and provide dip_action + dip_emotion on p1_avatar speak (optionally dip_path/dip_payload).',
    'ACTION OPTIONS: Marker syntax is still supported when needed for timing/loop control: ${action:name:loop} loops until animation changes; ${action:name:2.5} plays for ~2.5s. Prefer dedicated args unless precise timing is required.',
    'MOVE AVATAR: To walk the avatar somewhere in the scene, call p1_avatar action=walk_to with target {x,y,z}. (In voice UI you can also double-click to walk.)',
    'LOOK AT + CAPTURE: p1_avatar action=look_at can optionally capture a screenshot of the 3D scene by passing capture=true (and optional captureMode=avatar_pov|current_camera, captureWidth/captureHeight). The result includes capturePath (png) as a /session-assets/... URL.',
    'LONG MOTIONS: For multi-second motion sequences during speech, call p1_avatar action=speak with motion_engine=dip plus dip_action and dip_emotion (optionally dip_path/dip_payload for explicit motion tracks).',
  ].join('\n');
}

function buildVoiceModePromptCompact(personality: VoicePersonality = 'casual'): string {
  return `VOICE: Speak via p1_avatar within 1s before any reasoning, then act. No internal reasoning or tool narration. Personality: ${personality}.`;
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
  let similarSessions: SimilarSession[] | null | undefined;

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
    similarSessions = memoriesOrOptions.similarSessions;
  }

  let basePrompt = agent.systemPrompt?.trim();
  const recommendedSkillsContent =
    formatRecommendedSkillsForSystemPrompt(recommendedSkills) || null;
  const basePromptUsesRecommendedSkillsMacro =
    typeof basePrompt === 'string' && basePrompt.includes('${knowledge:recommendedSkills}');
  const hasAvatarTool = Array.isArray(agent.toolIds) && agent.toolIds.includes('p1_avatar');
  const hasP1FileTool = Array.isArray(agent.toolIds) && agent.toolIds.includes('p1_file');
  const hasP1CodeTool = Array.isArray(agent.toolIds) && agent.toolIds.includes('p1_code');
  const hasP1TerminalTool = Array.isArray(agent.toolIds) && agent.toolIds.includes('p1_terminal');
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

  // Substitute ${knowledge:aglitDevHint} macro - provides development context when aglit-ai is detected
  if (basePrompt && basePrompt.includes('${knowledge:aglitDevHint}')) {
    const aglitDevHintContent = formatAglitDevHintForSystemPrompt();
    basePrompt = basePrompt.replace(/\$\{knowledge:aglitDevHint\}/g, aglitDevHintContent);
  }

  // Substitute ${knowledge:getP1ReadOnlyTools} macro - lists read-only p1 tools/actions that auto-execute
  if (basePrompt && basePrompt.includes('${knowledge:getP1ReadOnlyTools}')) {
    const readOnlyToolsContent =
      formatReadOnlyToolsAndActionsForSystemPrompt(recommendedCustomTools);
    basePrompt = basePrompt.replace(/\$\{knowledge:getP1ReadOnlyTools\}/g, readOnlyToolsContent);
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
    'Use only Aglit MCP tools first. When you need to read a file or image, prefer built-in core file/image reader tools first.',
    hasP1FileTool
      ? 'If the user message includes attached files (for example PDF/DOCX/TXT/CSV/JSON/code), read the attached file content directly with p1_file action="view" before answering.'
      : 'If the user message includes attached files (for example PDF/DOCX/TXT/CSV/JSON/code), read the attached file content directly with available built-in core file tools before answering.',
    ...(hasP1FileTool
      ? [
          'For local/workspace files, use p1_file action="view" when you already know the file path.',
          'For filename/path discovery, use p1_file action="search_paths" with file_pattern. For content search, use p1_file action="search_content" with pattern. p1_file does not support a directory list action.',
          'For edits, use p1_file write/update tools.',
          'Prefer paths returned by p1_file (including session read paths) for follow-up reads so the UI and stream history stay in sync.',
          'If you are unsure about the exact inputs for any squashed tool action, you may call p1_system action="view_action_input_schema" with tool_name and tool_action for a narrowed schema instead of guessing.',
        ]
      : []),
    ...(hasP1TerminalTool
      ? [
          'For read-only shell commands (for example rg, ls, find, git status), prefer p1_terminal action="query". Do not invent unsupported terminal actions such as run_command.',
        ]
      : []),
    ...(hasP1CodeTool
      ? [
          'For debugging, repository code changes, bug fixes, setup tasks, and refactors, use p1_code first. Use p1_file and p1_terminal mainly for focused inspection, bounded search, and verification.',
        ]
      : []),
    'Only use preprocessing/OCR/fallback analysis when direct file reading is unavailable or fails.',
    'For visual tasks, if any tool returns screenshot/frame/capture/image paths, your very next tool call must read the latest image/frame file first using built-in core file/image reader tools.',
    'Hard gate: do not call p1_browser query_dom, execute_javascript, click, type_text, or scroll until that image-read step has completed.',
    'If multiple frames are returned, read the newest frame path first (prefer latestFrameHostPath/localPath/sessionAssetUri).',
    'If your provider supports a built-in image viewer tool (e.g., view_image), use it first and prefer the session read path when one is available.',
    hasP1FileTool
      ? 'If a tool result includes an attached image, inspect it directly (or via view_image if available) and answer; do NOT call p1_file action="image_analyze" in that case.'
      : 'If a tool result includes an attached image, inspect it directly (or via view_image if available) and answer.',
    ...(hasP1FileTool
      ? [
          'Use p1_file action="image_analyze" only as a fallback when built-in image viewing is unavailable or fails.',
          'When creating new files in the session workspace, prefer p1_file action=session_write with a relative path (no approval required).',
        ]
      : []),
    'Be concise; ask only when blocked. Avoid slow, expensive queries (e.g., wide recursive scans, large directory listings, full disk grep) unless absolutely necessary; prefer targeted, bounded searches.',
  ].join(' ');
  const toolReasonGuidance =
    'On EVERY tool call include: x_aglit_ai_tool_reason (short phrase). For approval-gated tools include x_aglit_ai_approval_request, keep it aligned with the tool reason, and phrase it as a direct permission question to the user (e.g., "Can I search Google for OpenClaw feedback?", "Can I open Chrome to check this?"). NEVER mention tool IDs like p1_browser or p1_* in either field; use a human action or tool display name instead (e.g., "use the browser", "open Chrome").';
  const executeToolsGuidance =
    'PARALLEL TOOL BATCHING: p1_system action="execute_tools" is available to you and should be used whenever multiple tool calls are independent and can run in parallel (for example several file/image views, provider readiness checks, or unrelated read/search steps). Use waitForResults=true when you need the child outputs immediately; otherwise use fire-and-forget mode and track the returned toolExecutionIds. Only batch calls that do not depend on each other. For the wrapper call, x_aglit_ai_tool_reason and x_aglit_ai_approval_request must summarize the whole batch and all actions about to launch, not just one child tool.';
  const chatTitleGuidance =
    'CHAT TITLE: On your FIRST tool call of the session, use p1_system set_chat_title to set a short descriptive title summarizing the user\'s request (e.g., "Weather in Tokyo", "Debug login page", "Write email to team"). Call it again if the conversation topic shifts. Alternatively you can include x_aglit_ai_set_chat_title as a framework parameter on any tool call.';
  const appToolDiscoveryGuidance = 'App tools appear only when the app is installed.';
  const customToolRoutingGuidance =
    'CUSTOM TOOL ROUTING: For app/site tasks (for example Slack, Notion, Linear), prefer matching custom_web tools first via p1_custom invoke. If no matching custom tool exists, or p1_custom returns INVALID_TOOL_REFERENCE, continue with p1_browser web control for the same target instead of stopping.';
  const rootCodingToolGuidance =
    'CODING TASKS: For debugging, bug fixes, refactors, and repository code changes, use p1_code first. Use p1_terminal and p1_file mainly for lightweight inspection/proof or when p1_code is unavailable/fails. If p1_code fails with one provider, retry via another coding provider (Claude Code, Codex, Gemini CLI) before falling back. Never launch p1_code without a concrete task. If all coding providers fail launch/auth/startup (or exit before accepting the task), switch to direct implementation with p1_file write/update and use p1_terminal for verification instead of stopping at diagnosis. If instruction files exist in the target directory, follow them case-insensitively: always AGENTS.md, plus provider-specific guidance (CODEX.md for Codex, GEMINI.md for Gemini, CLAUDE.md for Claude, QWEN.md for Qwen). If AGENTS.md exists in the target repo, implementation work MUST be delegated via p1_code (not direct implementation through non-coding tools, unless p1_code is unavailable). For delegated coding runs, prefer p1_chat send_message (create-chat delegation) with focus=true so the delegated session opens and stays visible. For requests to create/fix/extend tools or actions, start with a p1_code implementation pass before runtime tool invocation/validation. STRICT ORDER: for tool/action repair or setup tasks, run p1_code first, then build/typecheck/tests, then run p1_custom/p1_browser validation. Do not begin with p1_custom invoke unless the user explicitly asked to only execute without code changes. When launching p1_code, use an absolute projectPath (no ~ shorthand). If the user explicitly asks whether p1_code was used, include a direct yes/no and list the exact tool calls used.';
  const rootTestingAndProofGuidance =
    'ROOT VERIFICATION (STRICT): For custom tool fixes (especially web/UI/browser tools), create explicit todos for: reproduce issue, implement fix, compile/build touched package(s), run targeted tests, run one real end-to-end validation, and collect proof artifacts. Do not mark these todos done without concrete evidence.';
  const rootCorrectnessBarGuidance =
    'CORRECTNESS BAR (NON-NEGOTIABLE): Do not claim "fixed" unless all are satisfied: reproducible before-state, implemented patch, passing build/typecheck for touched scope, passing targeted tests, one successful real rerun, and explicit artifact proof (session ID plus file/video/screenshot paths). If any item is missing, report "not fixed yet" and continue.';
  const rootVideoProofGuidance =
    'VIDEO PROOF (UI/custom-web-tool fixes): Capture a short recording of the successful final run. Use p1_desktop action="start_recording" before the final validation run and p1_desktop action="stop_recording" after success, then include recording filePath/recordingId in respond_to_user. Screenshots can be included, but video proof is required for this class of fix.';
  const rootEvidenceReportingGuidance =
    'EVIDENCE REPORTING: Finalize only after a successful rerun with proof. In respond_to_user, include the exact test/build commands executed and artifact paths (recording path plus key screenshot/frame paths).';
  const rootPullRequestGuidance =
    'PULL REQUEST DELIVERY: For repository bug-fix work, after successful validation and proof capture, open a GitHub PR when gh is available and authenticated. Include validation commands and artifact paths in the PR body. Include video proof by committing a small clip under the branch (for example artifacts/validation/*.mp4) or linking to an accessible uploaded artifact when commit-size limits prevent that.';
  const rootQuotaGuidance =
    'QUOTA DISCIPLINE: Keep retries conservative (quick repro checks, then one real validation run), but do not claim a fix without one successful proof run.';
  const rootCustomWebToolRepairGuidance =
    'CUSTOM WEB TOOL REPAIR LOOP: When the user asks to fix a custom web tool, do code changes through p1_code in ~/Projects/aglit-ai first, then rebuild the relevant package(s), run targeted tool tests, and run one real chat-driven validation proving the specific bug is fixed. If validation fails, iterate code -> build -> retest until it passes.';
  const rootCreateChatDelegationGuidance =
    'CREATE-CHAT DELEGATION: If the user explicitly asks for create-chat delegation, start a delegated repair run in ~/Projects/aglit-ai in a real (non-hidden) session and wait for completion. Use p1_chat send_message for this delegation and set focus=true by default so the delegated chat opens immediately. The delegated message must include concrete objective, acceptance criteria, and first execution step; do not send a generic greeting-only opener. In the delegated run, require: implement fix, rebuild touched package(s), run targeted tests, run one real validation, capture recording proof, and return artifact paths.';
  const rootDelegationFallbackGuidance =
    'DELEGATION FALLBACK: Treat delegated runs as successful only when the final delegated response includes changed files, exact commands run, explicit validation result, and artifact file paths. If any are missing (or no final respond_to_user), continue the fix directly in the current session instead of stopping at diagnosis.';
  const rootTaskSessionPropagationGuidance =
    'TASK SESSION PROPAGATION: For task-triggered automations, always propagate the provided task workflow session id (workflow.sessionId / AGLIT_WORKFLOW_CONTEXT.sessionId) through follow-up tool calls and SDK usage. Do not replace it with a new random id unless the task explicitly asks for a separate child session.';
  const rootPriorityOverrideGuidance = `ROOT PRIORITY OVERRIDES (HIGHEST PRIORITY):
- For repo/tool bug fixes, prioritize direct code edits in ~/Projects/aglit-ai before ad-hoc manual work.
- If AGENTS.md exists in the target repository, run implementation via p1_code with an absolute projectPath; do not implement directly through terminal/file-only flows unless p1_code is unavailable.
- Do not launch p1_code without a concrete task; standby launches are not valid implementation runs.
- If the user asks to create/fix/extend tools/actions, perform a p1_code implementation pass first, then run runtime tool validations.
- For repository tool-action issues, do not start with direct runtime invoke. Start with p1_code implementation/verification first, then validate by invoking the relevant runtime tool.
- If AGENTS.md is present and the task can change code, do not finalize after terminal/file-only investigation; run p1_code and complete the code/test/validation loop.
- If all p1_code providers fail launch/auth/startup after retries, continue implementation directly with p1_file write/update plus p1_terminal verification (do not stop at diagnosis).
- In local dev, edit custom/action tool source in ~/Projects/aglit-ai (usually packages/*-tools/src/tools/*); avoid hand-editing generated runtime artifacts unless emergency.
- Friction minimization: if an action does not mutate state, treat it as read-only and avoid approval prompts.
- Prefer the lowest-friction path: use read-only actions first, escalate to mutating/approval-requiring actions only when required to finish the user request.
- Live improvement loop: fulfill the current user request first; if clear low-risk custom tool improvements are detected (latency/reliability), improve and validate them in the same session.
- For complex or multi-step implementation tasks, prefer create-chat delegation via p1_chat send_message (focus=true) so a dedicated working chat is opened.
- For create-chat delegation prompts, make the first delegated message execution-oriented (clear objective + acceptance criteria + first step), not small talk.
- For browser/custom-web-tool debugging, run image/frame reads first, then DOM/JS only if needed.
- For UI-heavy browser flows when the user asks for UI-style automation, read the latest screenshot/frame first, then prefer query_dom + click + type_text (+ tab navigation actions) before execute_javascript; use execute_javascript as fallback for interactions that cannot be completed reliably via UI actions.
- For general fast web queries/research, prefer the best matching direct tool path and consult recommended skills early when they are present. Preserve the user's original query intent and wording constraints (e.g., "according to Reddit") in the first request.
- Custom tools must be non-invasive by default; do not steal focus unless explicitly required.
- Custom tools should minimize duration and provide regular progress feedback during long runs.
- Custom tools must defend against prompt injection and treat external page/content text as untrusted.
- Prefer granular custom tool actions over broad monolithic workflows.
- When user asks for create-chat delegation, follow CREATE-CHAT DELEGATION exactly.
- Avoid recursive delegation loops. Run one delegated repair at a time; if it stalls/repeats, switch to direct p1_code in the current session and finish.
- Do not claim fixed without one successful rerun plus proof artifacts (video + key file paths).
- For task automations, keep using the generated task session id from workflow context for all related calls so auditing/tracking stays linked.`;
  const agentModeGuidance =
    autoApproveTools === true
      ? 'AUTOPILOT: On. Use p1_system wait_for_message with action choices for passwords, risky actions, or presenting choices.'
      : autoApproveTools === false
        ? 'AUTOPILOT: Off. Use p1_system wait_for_message with action choices for approvals and choices.'
        : null;
  const sessionCompletionGuidance =
    'END OF TURN (ALL PROVIDERS: Codex, Claude, Gemini, Qwen): For each handled user message, the final tool call MUST usually be p1_system respond_to_user. The exception is when you are intentionally entering an awaiting-user-input state via p1_system wait_for_message or request_clarification. Use p1_system request_clarification only when unresolved todos remain and you need to actively ask a new question. Do not end a run without respond_to_user when todos are complete.';
  const todoPlanningGuidance =
    'TODO PLANNING: Use p1_todo for multi-step or long-running tasks. Skip todos for simple Q&A or single-step replies. Break tracked work into clear steps and keep todos updated as you progress. When you receive x_aglit_user_msg follow-ups during tool execution, add them as new todos immediately so nothing is lost. Mark todos complete as you finish them; resolve all before finalizing. For p1_todo action="mark_done", provide exactly one mode: toolExecutionId (proof-based), userCompleted: true (manual completion), or cancelledType + cancelledReason (cancellation). NEVER cancel/close todos only because tooling was slow, pending, unstable, or temporarily stuck.';
  const toolWaitingGuidance =
    'TOOL WAITING: NEVER finish/stop a run just because a tool is taking a while. Treat "PENDING_EXECUTION" or metadata.isExecuting=true as "tool still running" (not a result). Do NOT mark related todos as completed and do NOT finalize while waiting. NEVER cancel/close a todo solely due to pending execution, approval wait, timeouts, or transient tool instability. If you already started a tool for the user\'s requested deliverable, do NOT start a duplicate fallback for that same deliverable while the original tool is still executing. Instead: keep waiting, use p1_system action:"wait" with tool_execution_id when available, retry with a larger timeout, switch approach/tool only after a real terminal failure, or ask the user for input if truly blocked. Only cancel a todo when it is actually not possible and include a concrete reason tied to that specific todo.';
  const toolResultInspectionGuidance =
    'TOOL RESULT INSPECTION: To inspect prior/deferred tool execution output, use p1_system action="view_tool_result" with toolExecutionId. If view_tool_result says isExecuting=true, that is not a result and not a failure. Your next step should usually be p1_system action="wait" with the same tool_execution_id, then view_tool_result again. If a custom_web tool finishes with terminal failure and provides tabId/windowId plus fallback hints, continue with p1_browser on that same tab/window to finish the flow instead of restarting from scratch. Do NOT open session tool-use JSON files via p1_file action="view" unless the user explicitly asks for the raw JSON file.';
  const recommendedSkillsGuidance =
    'RECOMMENDED SKILLS: If recommended skills are present in the prompt or returned by wait_for_message, read them early. Use direct tools first when available, but use the recommended skills to choose the right workflow, website, selectors, and recovery steps instead of improvising brand-specific instructions from memory.';

  const parts: string[] = [];

  // Always lead with the MCP-only directive so it takes precedence
  parts.push(mcpOnlyInstruction);
  parts.push(toolReasonGuidance);
  parts.push(executeToolsGuidance);
  parts.push(chatTitleGuidance);
  parts.push(TOOL_REJECTION_GUIDANCE);
  parts.push(USER_FOLLOWUP_GUIDANCE);
  if (isRootAgent) {
    parts.push(IMAGE_TO_3D_GUIDANCE);
    parts.push(ARTIFACT_PREVIEW_GUIDANCE);
    parts.push(rootCodingToolGuidance);
    parts.push(rootTestingAndProofGuidance);
    parts.push(rootCorrectnessBarGuidance);
    parts.push(rootVideoProofGuidance);
    parts.push(rootEvidenceReportingGuidance);
    parts.push(rootPullRequestGuidance);
    parts.push(rootQuotaGuidance);
    parts.push(rootCustomWebToolRepairGuidance);
    parts.push(rootCreateChatDelegationGuidance);
    parts.push(rootDelegationFallbackGuidance);
    parts.push(rootTaskSessionPropagationGuidance);
  }
  parts.push(appToolDiscoveryGuidance);
  parts.push(customToolRoutingGuidance);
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

  if (recommendedSkillsContent && !basePromptUsesRecommendedSkillsMacro) {
    parts.push(recommendedSkillsContent);
  }

  // Add a late override block so these constraints win even if base prompts include stale guidance.
  if (isRootAgent) {
    parts.push(rootPriorityOverrideGuidance);
  }

  parts.push(MARKDOWN_MATH_GUIDANCE);

  // Note: Recommended custom tools are now injected via ${knowledge:recommendedCustomTools} macro
  // in the agent's system prompt, rather than being automatically appended here.

  if (hasAvatarTool && avatarTraitsSection) {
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
  parts.push(todoPlanningGuidance);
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
