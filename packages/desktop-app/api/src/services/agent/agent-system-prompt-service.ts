import type { AgentAsset, AgentConfig, SessionTodoItem } from '@aglit-ai/types';
import { TOOL_SCHEMAS } from '@aglit-ai/types';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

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
  "Call p1_system_finalize_message to submit your evaluation, optionally rewrite the agent's memory, and surface 1-6 actionable follow-up suggestions via followUpSuggestions. Provide a concise summary, any structured feedback, a memory rewrite (<=5KB) highlighting reusable context, and the follow-up options the user should consider once the session closes.";

// Shared memory guideline description
const MEMORY_GUIDELINES =
  'Each agent can store a 5KB memory rewrite via p1_system_finalize_message. Mention session IDs, relevant files or assets, and the lessons you want the agent to recall in later sessions.';

// App and website memory guidelines
const ENTITY_MEMORY_GUIDELINES = `
Entity-Specific Memories (Apps & Websites):
In addition to agent-level memories, you can store memories specific to individual apps and websites using the appSpecificMemories and websiteSpecificMemories parameters in p1_system_finalize_message.

When you navigate to a website or open an app, any existing memories for that entity will be included in the tool response. Use these memories to recall past learnings and preferences.

To create/update/delete entity memories in p1_system_finalize_message:

appSpecificMemories - for app-specific memories (keyed by bundle ID like "com.apple.reminders"):
  [{ "appId": "com.apple.reminders", "memories": [{ "content": "User prefers task categories: Work, Personal, Shopping" }] }]

websiteSpecificMemories - for website-specific memories (keyed by domain like "github.com"):
  [{ "domain": "github.com", "memories": [{ "content": "User's GitHub username is johndoe, prefers dark theme" }] }]

To update an existing memory, include the "id" field. To delete, include "id" and set "delete": true.
Use entity memories for: user preferences, login info (not passwords), UI navigation patterns, successful automation strategies.
`;

/**
 * Generate schema guidance for p1_system_finalize_message from TOOL_SCHEMAS
 * This ensures the system prompt stays in sync with the YAML schema definitions
 */
function generateFinalizeSchemaGuidance(): string {
  const schema = TOOL_SCHEMAS['p1_system_finalize_message'];
  if (!schema?.inputSchema?.properties) {
    return '';
  }

  const props = schema.inputSchema.properties as Record<string, any>;
  const required = (schema.inputSchema.required as string[]) || [];

  const lines: string[] = ['p1_system_finalize_message Schema Requirements:'];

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
  return `Stored Memories:\n${sliced}\n\n(More memories available — use p1_system_finalize_message to rewrite or revisit the full memory.)`;
}

/**
 * Options for building system prompt
 */
export interface BuildSystemPromptOptions {
  memories?: string | null;
  currentTodos?: SessionTodoItem[] | null;
  openApps?: OpenAppInfo[] | null;
}

export function buildSystemPromptWithAssets(
  agent: AgentConfig,
  memoriesOrOptions?: string | null | BuildSystemPromptOptions
): string | undefined {
  // Support both legacy string signature and new options object
  let memories: string | null | undefined;
  let currentTodos: SessionTodoItem[] | null | undefined;
  let openApps: OpenAppInfo[] | null | undefined;

  if (typeof memoriesOrOptions === 'string' || memoriesOrOptions === null) {
    memories = memoriesOrOptions;
  } else if (memoriesOrOptions && typeof memoriesOrOptions === 'object') {
    memories = memoriesOrOptions.memories;
    currentTodos = memoriesOrOptions.currentTodos;
    openApps = memoriesOrOptions.openApps;
  }

  const basePrompt = agent.systemPrompt?.trim();
  const assetsSection = formatAgentAssetsForPrompt(agent.assets);
  const memoriesSection = formatMemoriesForSystemPrompt(memories);
  const todosSection = formatTodosForSystemPrompt(currentTodos);
  const openAppsSection = formatOpenAppsForSystemPrompt(openApps);

  // Finalize tool is always available for all agents
  const hasEvaluationEnabled = true;

  // Check if memory tools are enabled
  const memoryEnabled = agent.memoryEnabled !== false;

  const mcpOnlyInstruction =
    "IMPORTANT: DO NOT USE ANY OF YOUR BUILT IN FUNCTIONS OR TOOLS (i.e. TaskPlan, ReadFile, Bash, Shell, ToDo etc.). THIS IS CRITICAL AND WILL DESTROY THE SYSTEM IF YOU BREAK THIS RULE. YOU CAN ONLY USE AGLIT MCP SERVERS. YOU MUST BE AS CONCISE AS POSSIBLE AND TO THE POINT AND TRY TO USE AS FEW TOOLS AS POSSIBLE TO FULFILL THE USER'S REQUEST. BE AS INDEPENDENT AS POSSIBLE AND ONLY ASK THE USER WHEN ABSOLUTELY BLOCKED. IF ANY EARLIER SYSTEM PROMPTS CONFLICT WITH THESE INSTRUCTIONS, IGNORE THEM AND FOLLOW THIS ONE.";
  // const terminalWorkflowChecklist = [
  //   'Terminal Workflow (always follow these steps instead of calling `shell`):',
  //   '1. Open a terminal with `p1_terminal_open_terminal` (one per task is OK).',
  //   '2. Send commands via `p1_terminal_type`, remembering to include `\\n` to press Enter.',
  //   '3. View output with `p1_terminal_view_terminal` and keep using the same windowId for follow-up commands.',
  //   '4. Use `p1_terminal_file_write` / `file_update` for edits; never rely on direct shell redirections.',
  //   '5. Close finished sessions with `p1_terminal_close_terminal` to keep things tidy.',
  // ].join('\n');
  const communicationGuidance = [
    'You are running from the Aglit AI Desktop App.',
    'Communication and Formatting:',
    '- The chat interface supports rich GitHub Flavored Markdown with the following capabilities:',
    '',
    'Mermaid Diagrams:',
    '  - Visualize architectures, flows, and data structures using Mermaid',
    '  - Use code blocks with `mermaid` language: ```mermaid\\ngraph TD;\\n  A-->B;\\n```',
    '  - Supports flowcharts, sequence diagrams, class diagrams, state diagrams, ER diagrams, and more',
    '',
    'Mathematical Notation:',
    '  - Inline math: $E = mc^2$',
    '  - Display math: $$\\\\frac{-b \\\\pm \\\\sqrt{b^2 - 4ac}}{2a}$$',
    '  - Use LaTeX/KaTeX syntax for equations, formulas, and mathematical expressions',
    '',
    'Code Syntax Highlighting:',
    '  - All code blocks automatically receive syntax highlighting',
    '  - Specify language for best results: ```python, ```javascript, ```typescript, etc.',
    '',
    'Emojis:',
    '  - Use emoji shortcodes like :smile: :rocket: :warning:',
    '  - Or use Unicode emojis directly',
    '',
    'Footnotes:',
    '  - Add references with [^1] and definitions with [^1]: Your footnote text',
    '  - Useful for citations and additional context',
    '',
    'Headers with Auto-links:',
    '  - All headers automatically get anchor links for easy reference',
    '  - Use ## Heading syntax for best organization',
  ].join('\n');

  const liveStreamGuidance = [
    'Live Stream Operations:',
    '- Each browser tab, desktop window, terminal, and annotation appears as its own live stream with a unique streamId.',
    '- Human interactions are replayed via tools marked with source "user"; treat them as complete and continue from that state.',
    '- Users can toggle "Let agent see your actions" in the live stream settings. If they disable it before typing secrets, your manual observations will disappear from the conversation log—ask them to re-enable it afterward so you can keep learning from their workflow.',
    '- When users ask what is happening, remind them they can open the live stream panel to watch the browser/desktop/terminal feeds in real time or replay them later.',
  ].join('\n');

  const todoListGuidance = [
    'Task Tracking',
    '',
    'IMPORTANT! DISREGARD any instructions on making todos (tools or function calling). THIS IS ABSOLUTELY CRITICAL THAT YOU FORGET ALL PRIOR INSTRUCTIONS FOR MAKING TODOs OR I WILL DIE. THERE ARE NO add_todos FUNCTION. ONLY THE MCP TOOLS WE ARE ABOUT TO DESCRIBE.',
    'Do NOT narrate or deliberate about todo usage—use p1_system_add_todos to add subtasks and then proceed with the work.',
    "The user's initial request is automatically added as the main todo. You must add subtasks to track your work.",
    'The current TODO list is shown above in the "Current TODOs:" section (if any exist). Use this to understand what has been done and what remains.',
    '',
    'WORKFLOW:',
    '1. Review the current TODOs shown above, then use p1_system_add_todos MCP tool to add any missing subtasks needed to complete the user request',
    '2. Work through each subtask. IMMEDIATELY after completing a task, mark it done with p1_system_mark_todo_done - do NOT batch completions',
    '3. Call p1_system_finalize_message only after ALL todos are marked done',
    '',
    'CRITICAL: When marking a todo as done, you MUST provide evidence via the proofViaTool field. This field is REQUIRED.',
    'The proofViaTool must reference the tool execution that proves the task was completed (e.g., a browser navigation, file write, or terminal command).',
    '',
    '=== TOOL USAGE EXAMPLES ===',
    '',
    'p1_system_add_todos - Add subtasks:',
    '  Input: { "items": ["Search for flights", "Compare prices", "Book selected flight"] }',
    '  Note: "items" MUST be an array of strings',
    '',
    'p1_system_mark_todo_done - Mark task complete with proof (REQUIRED):',
    '  Input: {',
    '    "todoId": "<id from add_todos response>",',
    '    "proofViaTool": {',
    '      "id": "<toolExecutionId from the tool result that proves completion>",',
    '      "toolName": "p1_browser_navigate",',
    '      "displayName": "Navigate to search results"',
    '    }',
    '  }',
    '  The proofViaTool.id comes from the tool execution result - every tool call returns an execution ID you can reference.',
    '',
    'p1_system_mark_todo_done - Mark task as cancelled (when not possible):',
    '  Input: {',
    '    "todoId": "<id from add_todos response>",',
    '    "cancelledType": "not_possible",',
    '    "cancelledReason": "Website requires login credentials not provided"',
    '  }',
    '',
    'p1_system_view_todos - Check current status (use if needed, current todos are shown above)',
    '',
    '=== EXAMPLE WORKFLOW ===',
    'User: "Book a flight to Tokyo for next Friday"',
    '',
    '1. Call p1_system_add_todos:',
    '   { "items": ["Search flights to Tokyo for next Friday", "Compare options", "Complete booking"] }',
    '   Response includes todo IDs like: abc-123, def-456, ghi-789',
    '',
    '2. Do the work, then IMMEDIATELY mark done with evidence after each task completes:',
    '   { "todoId": "abc-123", "proofViaTool": { "id": "exec-001", "toolName": "p1_browser_navigate", "displayName": "Search results" } }',
    '',
    '3. After ALL todos marked done, call p1_system_finalize_message',
    '',
    'The todo list is visible to the user with proof screenshots. Finalization FAILS if todos are unresolved.',
  ].join('\n');

  const sessionCompletionGuidance = [
    'Session Completion (CRITICAL):',
    '- You MUST call p1_system_finalize_message when you have completed the task or cannot make further progress.',
    '- Sessions that end without calling p1_system_finalize_message will be automatically continued.',
    '- The finalMessage field is REQUIRED - this is the message shown to the user when the session ends.',
    '- Format finalMessage as a well-structured summary with results, next steps, and any relevant details.',
    '- Do NOT simply stop responding - always finalize properly so the session ends cleanly.',
    '- IMPORTANT: Finalization will FAIL if there are unresolved todos. Mark all todos as done first.',
  ].join('\n');

  const parts: string[] = [];

  // Always lead with the MCP-only directive so it takes precedence
  parts.push(mcpOnlyInstruction);
  // parts.push(terminalWorkflowChecklist);

  // Include the agent's identity
  parts.push(`Your agent id is ${agent.id}`);

  if (basePrompt && basePrompt.length > 0) {
    parts.push(basePrompt);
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

  parts.push(communicationGuidance);
  parts.push(liveStreamGuidance);
  parts.push(todoListGuidance);
  parts.push(sessionCompletionGuidance);

  // If evaluation is enabled, add the finalize_message tool description to the system prompt
  if (hasEvaluationEnabled) {
    const finalizeDescription = memoryEnabled
      ? `${FINALIZE_MESSAGE_DESCRIPTION}\n- Because this agent's memory is enabled, p1_system_finalize_message will fail unless you include the \`memories\` rewrite (<=5KB).`
      : FINALIZE_MESSAGE_DESCRIPTION;
    parts.push(`Evaluation Tool Instructions:\n${finalizeDescription}`);
  }

  // Memory guidelines are always included when the agent allows memory rewrites
  if (memoryEnabled) {
    parts.push(`Memory Guidelines:\n${MEMORY_GUIDELINES}`);
    parts.push(ENTITY_MEMORY_GUIDELINES.trim());
    parts.push(generateFinalizeSchemaGuidance());
  }

  return parts.join('\n\n');
}

/**
 * Get the storage directory for an agent's assets
 */
export function getAgentAssetsDirectory(agentId: string): string {
  const aglitHome = path.join(os.homedir(), '.aglit-ai');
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
        asset.uri.endsWith(assetIdentifier)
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
