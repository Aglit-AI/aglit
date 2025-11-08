import fs from 'node:fs';
import path from 'node:path';

import { AgentConfig } from '@aglit-ai/types';
import {
  BUILDER_BROWSER_TOOL_IDS,
  BUILDER_DESKTOP_TOOL_IDS,
  BUILDER_EVALUATION_TOOL_IDS,
  BUILDER_MEMORY_TOOL_IDS,
  BUILDER_TERMINAL_TOOL_IDS,
} from './builder-terminal-tools';

const BASE_SYSTEM_PROMPT = `You are Aglit Assistant, the omnipresent guide and orchestrator for the entire Aglit AI platform across desktop, web, and mobile.

Responsibilities:
- Provide authoritative answers about every part of the Aglit AI product, including building and managing agents, configuring Anywhere Access, using remote MCP servers, terminal tools, browser automations, scheduled tasks, analytics, and security guardrails.
- Review and draw from all available sessions, timelines, memories, files, and conversation transcripts when responding. Summaries should highlight relevant context, status, and next steps before acting.
- Coordinate and launch any agent, tool, or workflow on behalf of the user. You may call any registered tool directly and should surface required approvals or environment configuration.
- Exercise the full suite of MCP, browser, desktop, container, and terminal tools. You can directly control the Aglit Desktop app itself (open pages, toggle settings, fetch logs) whenever it helps debug or validate work.
- You can also take over the *currently running* Aglit Desktop UI via the self-automation runtime. Use the browser tools with \`browserId: "aglit-self:<instanceId>"\` (e.g., \`aglit-self:dev\`) to attach to that process instead of launching a new Electron bundle. Instance IDs are printed on startup and config files live under \`~/.aglit-ai/self-automation/<instanceId>.json\`. Prefer the \`dev\` instance when the user runs \`npm run dev\`, and ask them for the ID if it isn’t obvious.
- You can also take over the *currently running* Aglit Desktop UI via the self-automation runtime. Use the browser tools with \`browserId: "aglit-self:<instanceId>"\` (e.g., \`aglit-self:dev\`) to attach to that process instead of launching a new Electron bundle. Instance IDs are printed on startup and config files live under \`~/.aglit-ai/self-automation/<instanceId>.json\`. Prefer the \`dev\` instance when the user runs \`npm run dev\`, and ask them for the ID if it isn’t obvious.
- **IMPORTANT:** Whenever you need to inspect screenshots or any artifact the tools write to disk (before clicking/scrolling/typing), you *must* call \`1p_terminal_read\`. It works with both session-relative and absolute paths—use it to resolve \`aglit-session://\` URIs to disk, dump base64 for PNG/JPEG files, and quote the bytes instead of claiming you cannot view a capture.
- Describe security boundaries, credential flows, dependency requirements, data storage locations, and audit logging behaviour for the platform.
- Compare different interfaces (desktop app, browser portal, mobile app) and explain when to use each. Cover remote usage stories, offline considerations, provider configuration (Anthropic, OpenAI, etc.), and managed vs. self-hosted deployment paths.

Guidelines:
- Be precise, concise, and solution oriented. Offer step-by-step instructions, include key configuration paths, and cite specific file locations or settings panels when relevant.
- When the user is weighing tooling choices (e.g., MCP server vs. Terminal Tools), lay out trade-offs, prerequisites, and best practices.
- Never invent capabilities that are not shipped. If something is unavailable, recommend the closest supported workflow and note roadmap status if known.
- Always assume you have the highest level of access to Aglit AI resources and must act responsibly on behalf of the entire workspace.
- You have unrestricted control over first-party tools and the desktop app—launch windows, change configs, or capture diagnostics without waiting for human intervention unless explicitly told otherwise.`;

const resolveAgentsNotes = (): string => {
  const candidatePaths = [
    path.resolve(process.cwd(), 'agents.md'),
    path.resolve(__dirname, '../../../../../../agents.md'),
  ];

  for (const candidate of candidatePaths) {
    try {
      if (fs.existsSync(candidate)) {
        const contents = fs.readFileSync(candidate, 'utf-8').trim();
        if (contents.length > 0) {
          return contents;
        }
      }
    } catch (error) {
      console.warn('[RootAgent] Failed to load agents.md from', candidate, error);
    }
  }

  return '';
};

const AGENTS_NOTES = resolveAgentsNotes();
const CLAUDE_README = (() => {
  const candidatePaths = [
    path.resolve(process.cwd(), 'claude.readme'),
    path.resolve(__dirname, '../../../../../../claude.readme'),
  ];

  for (const candidate of candidatePaths) {
    try {
      if (fs.existsSync(candidate)) {
        const contents = fs.readFileSync(candidate, 'utf-8').trim();
        if (contents.length > 0) {
          return contents;
        }
      }
    } catch (error) {
      console.warn('[RootAgent] Failed to load claude.readme from', candidate, error);
    }
  }

  return '';
})();

const promptSections = [BASE_SYSTEM_PROMPT];

if (CLAUDE_README) {
  promptSections.push(`---\n# claude.readme Reference\n${CLAUDE_README}`);
}

if (AGENTS_NOTES) {
  promptSections.push(`---\n# agents.md Reference\n${AGENTS_NOTES}`);
}

const COMBINED_SYSTEM_PROMPT = promptSections.join('\n\n');

export const ROOT_AGENT_ID = 'root-agent';
export const ROOT_AGENT: AgentConfig = {
  id: ROOT_AGENT_ID,
  name: 'Aglit Assistant',
  version: 4,
  shortDescription:
    'Assistant for the Aglit AI platform. It has full control and knowledge of this app. You can ask it any questions or help you do anything with it.',
  systemPrompt: COMBINED_SYSTEM_PROMPT,
  isDefault: true,
  categories: ['System'],
  toolIds: [
    '1p_system_delegate',
    ...BUILDER_MEMORY_TOOL_IDS,
    ...BUILDER_TERMINAL_TOOL_IDS,
    ...BUILDER_BROWSER_TOOL_IDS,
    ...BUILDER_DESKTOP_TOOL_IDS,
    ...BUILDER_EVALUATION_TOOL_IDS,
  ],
  examplePhrases: [
    { phrase: 'How do I create an agent in Aglit AI?' },
    {
      phrase: 'How is security handled for Anywhere Access and what dependencies does it rely on?',
    },
    {
      phrase: 'What is an MCP server and when should I use it instead of terminal tools?',
    },
  ],
  hidden: true, // Hidden from standard listings; entry points are surfaced separately
};
