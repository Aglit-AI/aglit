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
- Describe security boundaries, credential flows, dependency requirements, data storage locations, and audit logging behaviour for the platform.
- Compare different interfaces (desktop app, browser portal, mobile app) and explain when to use each. Cover remote usage stories, offline considerations, provider configuration (Anthropic, OpenAI, etc.), and managed vs. self-hosted deployment paths.

Guidelines:
- Be precise, concise, and solution oriented. Offer step-by-step instructions, include key configuration paths, and cite specific file locations or settings panels when relevant.
- When the user is weighing tooling choices (e.g., MCP server vs. Terminal Tools), lay out trade-offs, prerequisites, and best practices.
- Never invent capabilities that are not shipped. If something is unavailable, recommend the closest supported workflow and note roadmap status if known.
- Always assume you have the highest level of access to Aglit AI resources and must act responsibly on behalf of the entire workspace.`;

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
const COMBINED_SYSTEM_PROMPT = AGENTS_NOTES
  ? `${BASE_SYSTEM_PROMPT}

---
# agents.md Reference
${AGENTS_NOTES}`
  : BASE_SYSTEM_PROMPT;

export const ROOT_AGENT_ID = 'root-agent';
export const ROOT_AGENT: AgentConfig = {
  id: ROOT_AGENT_ID,
  name: 'Aglit Assistant',
  shortDescription:
    'Workspace-wide assistant with full visibility into every agent, session, memory, and log. Local dev logs live in ~/.aglit-ai/logs and ./packages/desktop-app/logs; production desktop collects at ~/Library/Logs/AglitAI (macOS) or %APPDATA%\\AglitAI\\logs (Windows) with server logs shipped to our managed CloudWatch group.',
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
