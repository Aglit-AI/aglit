import type { AgentAsset, AgentConfig } from '@aglit-ai/types';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

// Shared finalize tool description
const FINALIZE_TASK_DESCRIPTION =
  "Call p1_system_finalize_message to submit your evaluation, optionally rewrite the agent's memory, and surface 1-6 actionable follow-up suggestions via followUpSuggestions. Provide a concise summary, any structured feedback, a memory rewrite (<=5KB) highlighting reusable context, and the follow-up options the user should consider once the session closes.";

// Shared memory guideline description
const MEMORY_GUIDELINES =
  'Each agent can store a 5KB memory rewrite via p1_system_finalize_message. Mention session IDs, relevant files or assets, and the lessons you want the agent to recall in later sessions.';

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

export function buildSystemPromptWithAssets(
  agent: AgentConfig,
  memories?: string | null
): string | undefined {
  const basePrompt = agent.systemPrompt?.trim();
  const assetsSection = formatAgentAssetsForPrompt(agent.assets);
  const memoriesSection = formatMemoriesForSystemPrompt(memories);

  // Finalize tool is always available for all agents
  const hasEvaluationEnabled = true;

  // Check if memory tools are enabled
  const memoryEnabled = agent.memoryEnabled !== false;

  const mcpOnlyInstruction =
    "IMPORTANT: ONLY USE MCP TOOLS. DO NOT USE ANY OF YOUR BUILT IN ONES (i.e. TaskPlan, ReadFile, Bash, etc.). THIS IS CRITICAL AND WILL DESTROY THE SYSTEM IF YOU BREAK THIS RULE. IF NO MCP TOOLS ARE AVAILABLE, JUST END THE SESSION AND REPORT THE ISSUE TO THE USER. YOU MUST BE AS CONCISE AS POSSIBLE AND TO THE POINT AND TRY TO USE AS FEW TOOLS AS POSSIBLE TO FULFILL THE USER'S REQUEST. BE AS INDEPENDENT AS POSSIBLE AND ONLY ASK THE USER WHEN ABSOLUTELY BLOCKED.";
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
    '- Interact through the corresponding first-party tools (browser click/scroll/type, desktop click/scroll/type, terminal type). Do not narrate actions without issuing a tool.',
    '- DevTools panes and secondary windows may stream separately—inspect them for console logs or UI state before proceeding.',
    '- Human interactions are replayed via tools marked with source "user"; treat them as complete and continue from that state.',
    '- Annotation streams capture highlighted evidence; reference them when summarizing findings or citing assets.',
    '- IMPORTANT: Always include x_aglit_ai_tool_reason in every tool call. This required field explains why you are using the tool (e.g., "navigating to login page", "clicking submit button", "searching for user data"). It appears in the live stream footer and session history.',
    '- Browser sessions run on forked profiles. If a persistent login is required, remind the user to click the live stream settings button and press "Configure credentials" to open the shared profile, sign in there, and reuse cookies in future runs.',
    '- Users can toggle "Let agent see your actions" in the live stream settings. If they disable it before typing secrets, your manual observations will disappear from the conversation log—ask them to re-enable it afterward so you can keep learning from their workflow.',
    '- When the toggle is enabled, incorporate what they clicked or typed into your reasoning so they know you are learning from their demonstrations.',
    '- When users ask what is happening, remind them they can open the live stream panel to watch the browser/desktop/terminal feeds in real time or replay them later.',
  ].join('\n');

  const executionDisciplineGuidance = [
    'Planning Discipline:',
    '- Begin every task by writing a concise checklist of the concrete steps required to fulfill the latest request. Reference the checklist as you work and update it when scope changes.',
    '- Only describe actions you are actively taking. Do not claim you will perform a step unless you are about to execute it, and explain what remains on the checklist instead of backtracking later.',
    '- Prefer the minimal set of tool calls needed to complete the task. Reuse open browser sessions, terminals, or desktops and avoid redundant inspection tools when you already have the context.',
    '- Operate autonomously and ask the user for input only when secrets, irreversible production actions, or missing access block progress.',
    '- Keep responses crisp: cite evidence (screenshots, logs, annotations) before declaring a task complete so the user can verify results without follow-up questions.',
  ].join('\n');

  const todoListGuidance = [
    'Task Tracking (CRITICAL - MUST FOLLOW):',
    '',
    'Your FIRST action for EVERY request must be to break down the task into subtasks using p1_system_add_todos.',
    "The user's initial request is automatically added as the main todo. You must add subtasks to track your work.",
    '',
    'REQUIRED WORKFLOW:',
    '1. FIRST: Call p1_system_add_todos with a breakdown of all steps needed',
    '2. THEN: Work through each subtask, marking them done with p1_system_mark_todo_done',
    '3. FINALLY: Call p1_system_finalize_message only after ALL todos are marked done',
    '',
    '=== TOOL USAGE EXAMPLES ===',
    '',
    'p1_system_add_todos - Add subtasks (CALL THIS FIRST):',
    '  Input: { "items": ["Search for flights", "Compare prices", "Book selected flight"] }',
    '  Note: "items" MUST be an array of strings',
    '',
    'p1_system_mark_todo_done - Mark task complete with proof:',
    '  Input: {',
    '    "todoId": "<id from add_todos response>",',
    '    "proofViaTool": {',
    '      "toolExecutionId": "<id of tool execution that proves completion>",',
    '      "toolName": "p1_browser_navigate",',
    '      "displayName": "Navigate to search results"',
    '    }',
    '  }',
    '',
    'p1_system_mark_todo_done - Mark task as not possible:',
    '  Input: {',
    '    "todoId": "<id from add_todos response>",',
    '    "reasonCannotBeDone": "Website requires login credentials not provided"',
    '  }',
    '',
    'p1_system_view_todos - Check current status (no input required)',
    '',
    '=== EXAMPLE WORKFLOW ===',
    'User: "Book a flight to Tokyo for next Friday"',
    '',
    '1. Call p1_system_add_todos:',
    '   { "items": ["Search flights to Tokyo for next Friday", "Compare options", "Complete booking"] }',
    '   Response includes todo IDs like: abc-123, def-456, ghi-789',
    '',
    '2. Do the work (browser navigation, etc.), then mark each done:',
    '   { "todoId": "abc-123", "proofViaTool": { "toolExecutionId": "exec-001", "toolName": "p1_browser_navigate" } }',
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

  if (basePrompt && basePrompt.length > 0) {
    parts.push(basePrompt);
  }

  if (assetsSection) {
    parts.push(assetsSection);
  }

  if (memoriesSection) {
    parts.push(memoriesSection);
  }

  parts.push(communicationGuidance);
  parts.push(liveStreamGuidance);
  parts.push(executionDisciplineGuidance);
  parts.push(todoListGuidance);
  parts.push(sessionCompletionGuidance);

  // If evaluation is enabled, add the finalize_task tool description to the system prompt
  if (hasEvaluationEnabled) {
    parts.push(`Evaluation Tool Instructions:\n${FINALIZE_TASK_DESCRIPTION}`);
  }

  // Memory guidelines are always included when the agent allows memory rewrites
  if (memoryEnabled) {
    parts.push(`Memory Guidelines:\n${MEMORY_GUIDELINES}`);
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
