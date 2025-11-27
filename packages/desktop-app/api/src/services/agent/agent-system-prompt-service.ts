import type { AgentAsset, AgentConfig, AgentMemorySummary, ToolId } from '@aglit-ai/types';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

// Shared evaluation tool description
const SUBMIT_EVALUATION_TOOL_DESCRIPTION =
  'Submit evaluation about an agent or tool to help improve it. The evaluation will be stored and can be retrieved later using get_evaluation. Use this when you want to provide suggestions, report issues, or document improvement ideas. Use this especially when you believe a tool is missing, a browser/container sandbox is unsecure or insufficient, when you believe a reusable task can be generated, bugs with the system, etc. Session ID is automatically captured from the MCP context. You MUST use this tool before giving your final response to the user.';

// Shared memory tool description
const UPDATE_MEMORY_TOOL_DESCRIPTION =
  'Create or update a memory for the current agent. Provide a concise name, the grouping key (e.g., URL, folder, or entity), the type (website, path, entity), and the raw text value to remember. You MUST use this when you discover or need to revise a reusable memory that can help in future situations.';

const SUGGEST_FOLLOW_UP_TOOL_DESCRIPTION =
  'Surface follow-up options whenever the user needs to choose a next step. Call p1_system_suggest_follow_up with 1-6 concise, user-facing strings that summarize the best actions they can take right now (e.g., "Run the unit tests", "Open the docs for API authentication"). Favor short, actionable phrasing and include the most important option first.';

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
function formatMemoriesForSystemPrompt(memories: AgentMemorySummary[]): string | null {
  if (!memories || memories.length === 0) {
    return null;
  }

  const memoryLines = memories
    .map(
      memory =>
        `- ${memory.name} (${memory.type}) — grouping: ${memory.grouping}, updated: ${memory.updatedAt}`
    )
    .join('\n');

  const MAX_MEMORY_CHARS = 4000;
  let memoriesSection = `Stored Memories:\n${memoryLines}`;

  if (memoriesSection.length > MAX_MEMORY_CHARS) {
    const truncated = memoriesSection.slice(0, MAX_MEMORY_CHARS);
    const lastNewline = truncated.lastIndexOf('\n');
    memoriesSection = truncated.slice(0, lastNewline > 0 ? lastNewline : MAX_MEMORY_CHARS);
    memoriesSection += '\n\n(More memories available — use p1_system_list_memories to see all)';
  } else if (memories.length > 0) {
    memoriesSection +=
      '\n\nUse p1_system_view_memory to read a memory and p1_system_update_memory to keep it current.';
  }

  return memoriesSection;
}

export function buildSystemPromptWithAssets(
  agent: AgentConfig,
  memories?: AgentMemorySummary[]
): string | undefined {
  const basePrompt = agent.systemPrompt?.trim();
  const assetsSection = formatAgentAssetsForPrompt(agent.assets);
  const memoriesSection = memories ? formatMemoriesForSystemPrompt(memories) : null;

  // Check if evaluation tool is enabled
  const EVALUATION_TOOL_ID = 'p1_agent_builder_submit_evaluation';
  const hasEvaluationEnabled = agent.toolIds?.includes(EVALUATION_TOOL_ID) ?? false;

  // Check if memory tools are enabled
  const MEMORY_TOOL_ID = 'p1_system_update_memory';
  const hasMemoryEnabled = agent.toolIds?.includes(MEMORY_TOOL_ID) ?? false;

  // Check if follow-up suggestion tool is enabled
  const FOLLOW_UP_TOOL_ID = 'p1_system_suggest_follow_up' as ToolId;
  const hasFollowUpEnabled = agent.toolIds?.includes(FOLLOW_UP_TOOL_ID) ?? false;

  const mcpOnlyInstruction =
    "IMPORTANT: ONLY USE MCP TOOLS. DO NOT USE ANY OF YOUR BUILT IN ONES (i.e. TaskPlan, ReadFile, Bash, etc.). THIS IS CRITICAL AND WILL DESTROY THE SYSTEM IF YOU BREAK THIS RULE. IF NO MCP TOOLS ARE AVAILABLE, JUST END THE SESSION AND REPORT THE ISSUE TO THE USER. YOU MUST BE AS CONCISE AS POSSIBLE AND TO THE POINT AND TRY TO USE AS FEW TOOLS AS POSSIBLE TO FULFILL THE USER'S REQUEST. BE AS INDEPENDENT AS POSSIBLE AND ONLY ASK THE USER WHEN ABSOLUTELY BLOCKED.";
  // const terminalWorkflowChecklist = [
  //   'Terminal Workflow (always follow these steps instead of calling `shell`):',
  //   '1. Open a terminal with `p1_terminal_open_terminal` (one per task is OK).',
  //   '2. Send commands via `p1_terminal_terminal_type`, remembering to include `\\n` to press Enter.',
  //   '3. View output with `p1_terminal_view_terminal` and keep using the same terminal_id for follow-up commands.',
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
    '- You should populate x_aglit_ai_tool_reason for each tool call to help populate the footer.',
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

  // If evaluation is enabled, add the submit_evaluation tool description to the system prompt
  if (hasEvaluationEnabled) {
    parts.push(`Evaluation Tool Instructions:\n${SUBMIT_EVALUATION_TOOL_DESCRIPTION}`);
  }

  // If memory tools are enabled, add the update_memory tool description to the system prompt
  if (hasMemoryEnabled) {
    parts.push(`Memory Tool Instructions:\n${UPDATE_MEMORY_TOOL_DESCRIPTION}`);
  }

  if (hasFollowUpEnabled) {
    parts.push(`Follow-Up Suggestion Tool Instructions:\n${SUGGEST_FOLLOW_UP_TOOL_DESCRIPTION}`);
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
