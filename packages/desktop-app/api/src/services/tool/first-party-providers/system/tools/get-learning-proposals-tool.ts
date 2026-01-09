import fs from 'fs';
import os from 'os';
import path from 'path';

import { CallToolResult } from '@aglit-ai/types';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseAgentBuilderTool } from '../base-agent-builder-tool';

type LearningProposals = {
  agents: Record<string, any>[];
  tools: Record<string, any>[];
  updatedAt?: string;
};

export class GetLearningProposalsTool extends BaseAgentBuilderTool {
  get id(): string {
    return 'p1_system_get_learning_proposals';
  }

  get name(): string {
    return 'p1_system_get_learning_proposals';
  }

  get displayName(): string {
    return 'Get Learning Proposals';
  }

  get description(): string {
    return 'Fetch pending learning proposals for agents and tools.';
  }

  get shortDescription(): string {
    return 'Fetch pending learning proposals';
  }

  get categories(): string[] {
    return ['System'];
  }

  get providerId(): string {
    return 'agent-builder';
  }

  get autoExecute(): boolean {
    return true;
  }

  async execute(_args: Record<string, any>, _context?: ToolExecutionContext): Promise<CallToolResult> {
    try {
      const proposals = readProposalsFile();
      return {
        success: true,
        proposals,
      } as CallToolResult;
    } catch (error: any) {
      return {
        success: false,
        proposals: { agents: [], tools: [] },
        error: error?.message || String(error),
      } as CallToolResult;
    }
  }
}

function readProposalsFile(): LearningProposals {
  const proposalsPath = getProposalsPath();
  if (!fs.existsSync(proposalsPath)) {
    const empty = { agents: [], tools: [], updatedAt: new Date().toISOString() };
    writeProposalsFile(empty);
    return empty;
  }

  const raw = fs.readFileSync(proposalsPath, 'utf8');
  try {
    const parsed = JSON.parse(raw) as LearningProposals;
    return {
      agents: Array.isArray(parsed.agents) ? parsed.agents : [],
      tools: Array.isArray(parsed.tools) ? parsed.tools : [],
      updatedAt: parsed.updatedAt,
    };
  } catch {
    const fallback = { agents: [], tools: [], updatedAt: new Date().toISOString() };
    writeProposalsFile(fallback);
    return fallback;
  }
}

function writeProposalsFile(data: LearningProposals): void {
  const proposalsPath = getProposalsPath();
  fs.mkdirSync(path.dirname(proposalsPath), { recursive: true });
  fs.writeFileSync(proposalsPath, JSON.stringify(data, null, 2), 'utf8');
}

function getProposalsPath(): string {
  const baseDir = resolveUserDataPath();
  return path.join(baseDir, 'learning', 'proposals.json');
}

function resolveUserDataPath(): string {
  if (process.env.AGLIT_USER_DATA_PATH) {
    return expandHomeDir(process.env.AGLIT_USER_DATA_PATH);
  }
  const isDev = process.env.NODE_ENV !== 'production' && process.env.AGLIT_IS_PACKAGED !== '1';
  const dirName = isDev ? '.aglit-ai-dev' : '.aglit-ai';
  return path.join(os.homedir(), dirName);
}

function expandHomeDir(inputPath: string): string {
  if (inputPath.startsWith('~/')) {
    return path.join(os.homedir(), inputPath.slice(2));
  }
  return inputPath;
}
