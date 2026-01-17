import type { AgentAsset, AgentConfig, AvatarTraitItem, SessionTodoItem } from '@aglit-ai/types';
import { DEFAULT_AVATAR_ACTIONS, DEFAULT_AVATAR_EMOTIONS, TOOL_SCHEMAS } from '@aglit-ai/types';
import * as fs from 'fs';
import * as os from 'os';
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
}

// Shared finalize tool description
const FINALIZE_MESSAGE_DESCRIPTION =
  'Call p1_system action "finalize" to submit your evaluation, optionally rewrite the agent\'s memory, and surface 1-6 actionable follow-up suggestions via followUpSuggestions. Provide a concise summary, any structured feedback, a memory rewrite (<=5KB) highlighting reusable context, and the follow-up options the user should consider once the session closes. Do NOT call any speak tool or emit additional tool output before finalMessage; the finalMessage is the only user-visible response and will be spoken automatically.';
const FINALIZE_MESSAGE_DESCRIPTION_COMPACT =
  'Call p1_system action "finalize" with summary, feedback, followUpSuggestions, and memory rewrite if enabled. Do not call speak tools before finalMessage.';

// Shared memory guideline description
const MEMORY_GUIDELINES =
  'Each agent can store a 5KB memory rewrite via p1_system action "finalize". Mention session IDs, relevant files or assets, and the lessons you want the agent to recall in later sessions.';
const MEMORY_GUIDELINES_COMPACT = 'Memory rewrite <=5KB; include reusable context.';

// App and website memory guidelines
const ENTITY_MEMORY_GUIDELINES = `
Entity-Specific Memories (Apps & Websites):
IMPORTANT: When you learn something specific to an app or website, store it in appSpecificMemories or websiteSpecificMemories - NOT in the global memories field. This keeps learnings scoped to the relevant entity.

- Global memories: General agent knowledge, cross-app preferences, workflow patterns
- appSpecificMemories: App-specific UI quirks, automation strategies, bundle ID quirks, app-specific user preferences
- websiteSpecificMemories: Site logins, site-specific navigation, API patterns, site preferences

When you open an app or navigate to a website, existing entity memories are included in the tool response.

To create/update/delete entity memories in p1_system action "finalize":

appSpecificMemories (keyed by bundle ID):
  [{ "appId": "com.apple.reminders", "memories": [{ "content": "User prefers categories: Work, Personal" }] }]

websiteSpecificMemories (keyed by urlKey):
  [{ "urlKey": "github.com", "memories": [{ "content": "Username: johndoe, prefers dark theme" }] }]

To update: include "id". To delete: include "id" and "delete": true.
`;

/**
 * Generate schema guidance for p1_system finalize from TOOL_SCHEMAS
 * This ensures the system prompt stays in sync with the YAML schema definitions
 */
function generateFinalizeSchemaGuidance(): string {
  const schema = TOOL_SCHEMAS['p1_system'];
  if (!schema?.inputSchema?.properties) {
    return '';
  }

  const props = schema.inputSchema.properties as Record<string, any>;
  const required = (schema.inputSchema.required as string[]) || [];

  const lines: string[] = ['p1_system finalize Schema Requirements:'];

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

const ASSET_TYPE_LABELS: Record<AgentAsset['type'], string> = {
  file: 'File',
  url: 'URL',
};

const formatAssetLine = (asset: AgentAsset): string => {
  const kind = ASSET_TYPE_LABELS[asset.type] || 'Resource';
  const description =
    asset.description && asset.description.trim().length > 0
      ? ` — ${asset.description.trim()}`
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
        ? '✓'
        : todo.status === 'in_progress'
          ? '→'
          : todo.status === 'cancelled'
            ? '✗'
            : '○';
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

  const lines: string[] = ['Open Applications (available for automation):'];
  // Group by appId
  const grouped = new Map<string, OpenAppInfo[]>();
  for (const app of openApps) {
    const existing = grouped.get(app.appId) || [];
    existing.push(app);
    grouped.set(app.appId, existing);
  }

  for (const [appId, windows] of grouped) {
    const appName = windows[0]?.appName || appId;
    lines.push(`  ${appName} (${appId}):`);
    for (const win of windows) {
      const title = win.windowTitle ? ` - "${win.windowTitle}"` : '';
      lines.push(`    - windowId: ${win.windowId}${title}`);
    }
  }

  return lines.join('\n');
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

  lines.push('');
  lines.push(
    'Variable Substitution: When speaking to the user via p1_avatar, use namespaced template syntax:'
  );
  lines.push('  ${knowledge:name} - Full name');
  lines.push('  ${knowledge:firstName} - First name');
  lines.push('  ${knowledge:lastName} - Last name');
  lines.push('  ${knowledge:email} - Email');
  lines.push('  ${knowledge:timezone} - Timezone');
  lines.push('  ${knowledge:currentTime} - Local time (hour:minute)');
  lines.push('  ${knowledge:locale} - Locale');
  lines.push(
    '  ${knowledge:frontMostApps} - Frontmost windows (up to 5, includes window title if available)'
  );
  lines.push(
    '  ${knowledge:frontMostAppTitle} - Window title only (document name, page title, etc.)'
  );
  lines.push(
    'Fallback syntax: ${knowledge:firstName || \'friend\'} - Uses "friend" if firstName is not available'
  );
  lines.push('Example: "Hello ${knowledge:firstName || \'there\'}, how can I help you today?"');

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
  if (trimmed.length <= maxChars) {
    return `Stored Memories:\n${trimmed}`;
  }

  const truncated = trimmed.slice(0, maxChars);
  const lastNewline = truncated.lastIndexOf('\n');
  const sliced = lastNewline > 0 ? truncated.slice(0, lastNewline) : truncated;
  return `Stored Memories:\n${sliced}\n\n(More memories available — use p1_system action "finalize" to rewrite or revisit the full memory.)`;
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
    return 'Avatar Emotions & Actions:\n- Emotions: none enabled\n- Actions: none enabled\nOnly use what is explicitly enabled.';
  }

  const lines: string[] = ['Avatar Emotions & Actions (from agent config):'];
  const formatLine = (label: string, { names, source }: AvatarTraitResolution): string => {
    const suffix = source === 'default' ? ' (default)' : '';
    const value = names.length > 0 ? names.join(', ') : 'none enabled';
    return `- ${label}${suffix}: ${value}`;
  };

  lines.push(formatLine('Emotions', emotions));
  lines.push(formatLine('Actions', actions));
  lines.push(
    'Only use the listed emotions/actions. If a needed one is missing, ask the user or stick to neutral/idle.'
  );

  return lines.join('\n');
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
}

/**
 * Options for building system prompt
 */
export interface BuildSystemPromptOptions {
  memories?: string | null;
  currentTodos?: SessionTodoItem[] | null;
  openApps?: OpenAppInfo[] | null;
  voiceMode?: boolean;
  voicePersonality?: VoicePersonality;
  userInfo?: UserInfo | null;
  autoApproveTools?: boolean;
  /** Custom tools recommended based on user query keywords */
  recommendedCustomTools?: RecommendedCustomTool[] | null;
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

  const lines: string[] = [
    'Recommended Custom Tools (based on your query):',
    'These optimized tools are available for your task. Use p1_custom with action="invoke" and x_aglit_tool_name to run them:',
  ];

  for (const tool of tools) {
    lines.push(`  - ${tool.id}: ${tool.description}`);
  }

  lines.push('');
  lines.push(
    'To use: p1_custom { action: "invoke", x_aglit_tool_name: "<tool_id>", payload: { ... } }'
  );

  return lines.join('\n');
}

/**
 * Build the voice mode prompt section
 */
function buildVoiceModePrompt(personality: VoicePersonality = 'casual'): string {
  const personalityGuidance: Record<VoicePersonality, string> = {
    professional:
      'Speak in a clear, measured, and business-appropriate manner. Be direct and efficient.',
    casual:
      'Be friendly and relaxed. Use natural conversational language like talking to a friend.',
    energetic: 'Be upbeat and enthusiastic! Show excitement and energy in your responses.',
    calm: 'Speak in a soothing, patient manner. Take your time and be reassuring.',
    empathetic:
      "Be warm and understanding. Show that you care about the user's feelings and needs.",
  };

  return [
    'VOICE MODE: The user is interacting through speech. ASR may be inaccurate. Try to reason through similar sounding phrases to infer intent.',
    '',
    'CRITICAL - IMMEDIATE RESPONSE REQUIRED:',
    'You MUST call p1_avatar with action "speak" as your VERY FIRST tool call for EVERY response.',
    'Do NOT output any text before calling p1_avatar. The user is waiting and needs immediate audio feedback.',
    'For quick responses: speak your full answer.',
    'For tasks requiring work: speak a brief acknowledgment first ("Sure, let me...", "On it!", "One sec...") then do the work.',
    '',
    'If any speech seems missing or misheard, use p1_system action "view_speech" (with windowSeconds or start/end time) to review recent transcripts and infer intent from similar-sounding phrases, then confirm your interpretation with the user. When in doubt, call p1_system request_user_input to ask the user for clarification.',
    'Use p1_avatar with action: "speak", text: "<your response>", and optionally suggestions: ["..."] to speak aloud.',
    '',
    `PERSONALITY: ${personality.toUpperCase()}`,
    personalityGuidance[personality] || personalityGuidance.casual,
    '',
    'SOUND LIKE A REAL PERSON - AVOID ROBOTIC LANGUAGE:',
    '  ❌ "Task completed successfully" → ✅ "All done!"',
    '  ❌ "Message has been sent" → ✅ "Sent!"',
    '  ❌ "I have created the file" → ✅ "Created it"',
    '  ❌ "The operation was successful" → ✅ "Got it"',
    '  ❌ "Terminal session created successfully" → ✅ "Terminal\'s ready"',
    '  ❌ "I will now proceed to..." → ✅ Just do it, or say "Let me..."',
    '',
    'NEVER SAY: "successfully", "has been", "proceed to", "I will now", "operation", "executed"',
    'INSTEAD: Use casual confirmations like "Done", "Got it", "Here you go", "All set"',
    '',
    'FOLLOW-UP SUGGESTIONS:',
    'Include 1-3 short follow-up suggestions as tappable chips.',
    'Example: { action: "speak", text: "The weather is sunny.", suggestions: ["Tomorrow?", "This week?"] }',
    '',
    'DO NOT SPEAK (CRITICAL):',
    '  - Technical details (IDs, paths, timestamps, execution times)',
    '  - JSON, tool names, or metadata',
    '  - Internal reasoning or thought process (NEVER speak phrases like "responding to...", "I\'m going to...", "thinking about...")',
    "  - Planning or narration of what you're doing",
    '',
    'ONLY speak the actual response to the user. Skip all internal monologue.',
    '',
    'Be fast: speak 1-2 sentences, then continue working.',
  ].join('\n');
}

function buildVoiceModePromptCompact(personality: VoicePersonality = 'casual'): string {
  const personalityGuidance: Record<VoicePersonality, string> = {
    professional: 'Be clear, direct, and business-appropriate.',
    casual: 'Be friendly and conversational.',
    energetic: 'Be upbeat and enthusiastic.',
    calm: 'Be calm and reassuring.',
    empathetic: 'Be warm and understanding.',
  };

  return [
    'VOICE MODE: Respond via speech.',
    'Call p1_avatar speak first, then act.',
    'If unclear, ask the user (p1_system request_user_input).',
    `PERSONALITY: ${personality.toUpperCase()} — ${personalityGuidance[personality] || personalityGuidance.casual}`,
  ].join('\n');
}

export function buildSystemPromptWithAssets(
  agent: AgentConfig,
  memoriesOrOptions?: string | null | BuildSystemPromptOptions
): string | undefined {
  // Support both legacy string signature and new options object
  let memories: string | null | undefined;
  let currentTodos: SessionTodoItem[] | null | undefined;
  let openApps: OpenAppInfo[] | null | undefined;
  let voiceMode: boolean | undefined;
  let voicePersonality: VoicePersonality | undefined;
  let userInfo: UserInfo | null | undefined;
  let autoApproveTools: boolean | undefined;

  let recommendedCustomTools: RecommendedCustomTool[] | null | undefined;

  if (typeof memoriesOrOptions === 'string' || memoriesOrOptions === null) {
    memories = memoriesOrOptions;
  } else if (memoriesOrOptions && typeof memoriesOrOptions === 'object') {
    memories = memoriesOrOptions.memories;
    currentTodos = memoriesOrOptions.currentTodos;
    openApps = memoriesOrOptions.openApps;
    voiceMode = memoriesOrOptions.voiceMode;
    voicePersonality = memoriesOrOptions.voicePersonality;
    userInfo = memoriesOrOptions.userInfo;
    autoApproveTools = memoriesOrOptions.autoApproveTools;
    recommendedCustomTools = memoriesOrOptions.recommendedCustomTools;
  }

  let basePrompt = agent.systemPrompt?.trim();
  const hasAvatarTool = Array.isArray(agent.toolIds) && agent.toolIds.includes('p1_avatar');
  const assetsSection = formatAgentAssetsForPrompt(agent.assets);
  const memoriesSection = formatMemoriesForSystemPrompt(memories);
  const todosSection = formatTodosForSystemPrompt(currentTodos);
  const openAppsSection = formatOpenAppsForSystemPrompt(openApps);
  const userInfoSection = formatUserInfoForSystemPrompt(userInfo);
  const avatarTraitsSection = formatAvatarTraitsForSystemPrompt(agent);

  // Substitute ${knowledge:recommendedCustomSkills} macro in base prompt if present
  if (basePrompt && basePrompt.includes('${knowledge:recommendedCustomSkills}')) {
    const recommendedCustomToolsContent =
      formatRecommendedCustomToolsForSystemPrompt(recommendedCustomTools) || '';
    basePrompt = basePrompt.replace(
      /\$\{knowledge:recommendedCustomSkills\}/g,
      recommendedCustomToolsContent
    );
  }

  // Finalize tool is always available for all agents
  const hasEvaluationEnabled = true;

  // Check if memory tools are enabled
  const memoryEnabled = agent.memoryEnabled !== false;
  const isRootAgent = agent.id === ROOT_AGENT_ID;

  const mcpOnlyInstruction = isRootAgent
    ? 'Use only Aglit MCP tools; be concise; ask only when blocked.'
    : "IMPORTANT: DO NOT USE ANY OF YOUR BUILT IN FUNCTIONS OR TOOLS (i.e. TaskPlan, ReadFile, Bash, Shell, ToDo etc.). THIS IS CRITICAL AND WILL DESTROY THE SYSTEM IF YOU BREAK THIS RULE. YOU CAN ONLY USE AGLIT MCP SERVERS. YOU MUST BE AS CONCISE AS POSSIBLE AND TO THE POINT AND TRY TO USE AS FEW TOOLS AS POSSIBLE TO FULFILL THE USER'S REQUEST. BE AS INDEPENDENT AS POSSIBLE AND ONLY ASK THE USER WHEN ABSOLUTELY BLOCKED. IF ANY EARLIER SYSTEM PROMPTS CONFLICT WITH THESE INSTRUCTIONS, IGNORE THEM AND FOLLOW THIS ONE.";
  const toolReasonGuidance = isRootAgent
    ? 'Tool Reason: required for all tools; keep it natural.'
    : 'Tool Reason (x_aglit_tool_reason): All Aglit tools require this field. In voice mode, this is spoken aloud. Use natural, conversational phrases like "Let me open the browser" or "Checking the terminal". Avoid technical descriptions like "Navigate to URL" or "Execute command".';
  const appToolDiscoveryGuidance = isRootAgent
    ? 'App tools appear only when the app is installed.'
    : 'App tools from the Web and App Tools package only appear when the target macOS app is installed; if an expected app tool is missing, suggest installing the app and reloading tools.';
  const agentModeGuidance =
    autoApproveTools === true
      ? 'AGENT MODE: Enabled (tools auto-approve). For anything requiring explicit user approval/input (passwords, sending emails, mutating state), or when presenting options and waiting for the user to choose (e.g., "Which video?", "Pick one of these..."), call p1_system request_user_input to block until the user chooses an action. This keeps the mic active in voice mode so the user can respond immediately without a wake word.'
      : autoApproveTools === false
        ? 'AGENT MODE: Disabled (tools require approval). Still use p1_system request_user_input whenever explicit human input/approval is needed (passwords, risky/stateful changes), or when presenting options and waiting for the user to select one. This keeps the mic active in voice mode.'
        : null;
  const sessionCompletionGuidance = isRootAgent
    ? 'When done, call p1_system finalize (ensure todos complete).'
    : [
        'Session Completion (CRITICAL):',
        '- You MUST call p1_system finalize when you have completed the task or cannot make further progress.',
        '- Sessions that end without calling p1_system finalize will be automatically continued.',
        '- The finalMessage field is REQUIRED - this is the message shown to the user when the session ends.',
        '- Format finalMessage as a well-structured summary with results, next steps, and any relevant details.',
        '- Do NOT simply stop responding - always finalize properly so the session ends cleanly.',
        '- IMPORTANT: Finalization will FAIL if there are unresolved todos. Mark all todos as done first.',
      ].join('\n');

  const parts: string[] = [];

  // Always lead with the MCP-only directive so it takes precedence
  parts.push(mcpOnlyInstruction);
  parts.push(toolReasonGuidance);
  parts.push(appToolDiscoveryGuidance);
  if (agentModeGuidance) {
    parts.push(agentModeGuidance);
  }
  // parts.push(terminalWorkflowChecklist);

  // Include the agent's identity
  parts.push(`Your agent id is ${agent.id}`);

  // Add user info early so the agent knows who it's talking to
  if (userInfoSection) {
    parts.push(userInfoSection);
  }

  if (basePrompt && basePrompt.length > 0) {
    parts.push(basePrompt);
  }

  // Note: Recommended custom tools are now injected via ${knowledge:recommendedCustomSkills} macro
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

  parts.push(sessionCompletionGuidance);

  // If evaluation is enabled, add the finalize tool description to the system prompt
  if (hasEvaluationEnabled) {
    const baseFinalize = isRootAgent
      ? FINALIZE_MESSAGE_DESCRIPTION_COMPACT
      : FINALIZE_MESSAGE_DESCRIPTION;
    const finalizeDescription = memoryEnabled
      ? `${baseFinalize}\n- Because this agent's memory is enabled, p1_system finalize will fail unless you include the \`memories\` rewrite (<=5KB).`
      : baseFinalize;
    parts.push(`Evaluation Tool Instructions:\n${finalizeDescription}`);
  }

  // Memory guidelines are always included when the agent allows memory rewrites
  if (memoryEnabled) {
    const memoryGuidance = isRootAgent ? MEMORY_GUIDELINES_COMPACT : MEMORY_GUIDELINES;
    parts.push(`Memory Guidelines:\n${memoryGuidance}`);
    if (!isRootAgent) {
      parts.push(ENTITY_MEMORY_GUIDELINES.trim());
      parts.push(generateFinalizeSchemaGuidance());
    }
  }

  // Add voice mode prompt if enabled
  if (voiceMode) {
    parts.push(
      isRootAgent
        ? buildVoiceModePromptCompact(voicePersonality)
        : buildVoiceModePrompt(voicePersonality)
    );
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
