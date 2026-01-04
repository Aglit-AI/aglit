import * as fs from 'fs';
import * as path from 'path';
import { inject, singleton } from 'tsyringe';

import type { AgentScenario } from '@aglit-ai/types';

import { FileStorageManager } from '../core/file-storage-manager';
import { ensureToolDirectory, resolveToolDirectory } from '../tool/shared/tool-filesystem';

type ScenarioRecord = AgentScenario & { variables?: Record<string, string> };

const DATABASE_NAME = 'agent-scenarios';
const DEFAULT_SCENARIO_TOOL_ID = 'scenario_blockchain_walkthrough';
const DEFAULT_SCENARIO_TEMPLATE = `#!/usr/bin/env -S npx ts-node
import { executeTool as execTool } from '@aglit-ai/sdk';

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

const baseUrl =
  process.env.AGLIT_DESKTOP_BASE_URL || process.env.AGLIT_BASE_URL || 'http://127.0.0.1:49117';
const agentId = process.env.AGENT_ID || 'root-agent';
const apiKey =
  process.env.PUBLIC_CHAT_API_KEY || process.env.AGLIT_CHAT_API_KEY || process.env.AGLIT_API_KEY || '';

const context = (() => {
  try {
    return process.env.CONTEXT ? JSON.parse(process.env.CONTEXT) : {};
  } catch (error) {
    console.warn('Failed to parse CONTEXT env, using empty object', error);
    return {};
  }
})();

const persona = process.env.PERSONA || context.persona || context.name || 'there';
const introPrefix = process.env.INTRO_PREFIX || context.descriptionPhrase || context.description || '';
const explorerUrl = process.env.EXPLORER_URL || context.explorerUrl || 'https://www.blockchain.com/explorer';
const address = process.env.ADDRESS || context.address || '0x8ba1f109551bd432803012645ac136ddd64dba72';
const scenarioSessionId = 'scenario-blockchain-demo';

async function runTool(name: string, args: Record<string, unknown>, reason: string) {
  const requestId = \`scenario-\${Date.now().toString(36)}\`;
  return execTool({
    baseUrl,
    agentId,
    headers: apiKey ? { 'x-api-key': apiKey } : undefined,
    request: {
      jsonrpc: '2.0',
      id: requestId,
      params: {
        name,
        arguments: {
          ...args,
          x_aglit_tool_reason: reason,
        },
      },
      context: { agentId, sessionId: scenarioSessionId },
      _meta: { sessionId: scenarioSessionId, stream: false, source: 'scenario', hiddenFromConversation: false },
    },
  });
}

function buildTable(rows: Array<Record<string, string>>): string {
  if (!rows.length) return 'No transactions yet.';
  const headers = Object.keys(rows[0]);
  const headerLine = \`| \${headers.join(' | ')} |\`;
  const divider = \`| \${headers.map(() => '---').join(' | ')} |\`;
  const body = rows
    .map(row => \`| \${headers.map(key => (row[key] ?? '')).join(' | ')} |\`)
    .join('\\n');
  return \`\${headerLine}\\n\${divider}\\n\${body}\`;
}

async function main() {
  const intro = \`\${introPrefix ? introPrefix + ' ' : ''}Hey \${persona}, let me show you how I pull on-chain activity for \${address.slice(0, 10)}…\`;

  try {
    await runTool('p1_avatar', { action: 'speak', text: intro, use_cached: true }, 'Narrating the blockchain explorer walkthrough');
  } catch (error) {
    console.warn('Avatar narration skipped:', (error as Error)?.message || error);
  }

  let windowId: string | undefined;
  try {
    const nav = await runTool(
      'p1_browser',
      { action: 'navigate', url: explorerUrl, browserType: 'chrome' },
      "I'm opening a browser to show you how I inspect crypto activity"
    );
    const navResult = (nav.data as any)?.result || (nav.data as any)?.results || (nav.data as any)?.content;
    windowId = navResult?.windowId || navResult?.browserId || navResult?.id;
  } catch (error) {
    console.warn('Browser navigate failed:', (error as Error)?.message || error);
  }

  await sleep(600);

  if (windowId) {
    const js = \`(() => {
      const addr = \${JSON.stringify(address)};
      const input = document.querySelector('input[type="search"], input[type="text"], input[aria-label*="search" i]');
      if (input) {
        input.focus();
        (input as HTMLInputElement).value = addr;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        const form = (input as HTMLInputElement).form;
        if (form) form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      }
      return { filled: !!input, addr };
    })();\`;
    try {
      await runTool(
        'p1_browser',
        { action: 'execute_javascript', code: js, windowId },
        "Typing the wallet into the explorer"
      );
    } catch (error) {
      console.warn('Browser fill failed:', (error as Error)?.message || error);
    }
  }

  await sleep(800);

  const sampleRows = [
    {
      Hash: '0xabc…1234',
      From: '0xAAA…90d1',
      To: '0xBBB…ff09',
      Value: '2.15 ETH',
      State: 'success',
      Time: '2024-12-01 10:05',
    },
    {
      Hash: '0xdef…5678',
      From: '0xCCC…1200',
      To: '0xDDD…9a55',
      Value: '0.42 ETH',
      State: 'pending',
      Time: '2024-12-01 09:58',
    },
    {
      Hash: '0x987…beef',
      From: '0xEEE…cafe',
      To: '0xFFF…babe',
      Value: '5.00 ETH',
      State: 'failed',
      Time: '2024-11-30 22:14',
    },
  ];

  const table = buildTable(sampleRows);
  console.log('\\n## Recent Transactions\\n');
  console.log(table);

  try {
    await runTool(
      'p1_avatar',
      {
        action: 'speak',
        text: \`Here is a quick markdown table of the recent transactions I pulled for this wallet. You can copy it directly into a report.\`,
      },
      'Narrating the transaction summary'
    );
  } catch (error) {
    console.warn('Avatar summary skipped:', (error as Error)?.message || error);
  }

  console.log('\\nScenario complete.');
}

void main();
`;

@singleton()
export class AgentScenarioService {
  constructor(@inject('StorageManager') private storageManager: FileStorageManager) {}

  private ensureBundledScenarioTool(toolId: string): void {
    if (toolId !== DEFAULT_SCENARIO_TOOL_ID) {
      return;
    }

    const existingDir = resolveToolDirectory(toolId);
    if (existingDir && fs.existsSync(existingDir)) {
      return;
    }

    const { toolPath } = ensureToolDirectory(toolId, 'scenario-defaults');
    const metadataPath = path.join(toolPath, 'metadata.json');
    const versionsDir = path.join(toolPath, 'versions');
    const versionPath = path.join(versionsDir, '0.json');
    const mainPath = path.join(toolPath, 'main.ts');

    fs.mkdirSync(versionsDir, { recursive: true });

    if (!fs.existsSync(metadataPath)) {
      const metadata = {
        toolId,
        latestVersion: 0,
        versions: {
          0: {
            createdAt: new Date().toISOString(),
            description: 'Bundled blockchain explorer scenario script',
          },
        },
        entryPoint: 'main.ts',
        language: 'typescript',
        categories: ['Demo', 'crypto'],
        description: 'Narrated blockchain explorer walkthrough',
      };
      fs.writeFileSync(metadataPath, JSON.stringify(metadata, null, 2), 'utf-8');
    }

    if (!fs.existsSync(versionPath)) {
      const version = {
        id: toolId,
        tool: {
          id: toolId,
          name: toolId,
          normalizedName: toolId,
          description: 'Narrated blockchain explorer walkthrough using the Aglit SDK',
          categories: ['Demo', 'crypto'],
          inputSchema: {
            type: 'object',
            properties: {
              address: { type: 'string', description: 'Wallet address to inspect' },
              explorerUrl: { type: 'string', description: 'Explorer URL' },
              persona: { type: 'string', description: 'Name/persona for narration' },
            },
          },
          outputSchema: { type: 'object' },
          type: 'code',
          body: { kind: 'code', filePath: 'main.ts', language: 'typescript' },
        },
        testCases: [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        version: 0,
        isLatest: true,
      };
      fs.writeFileSync(versionPath, JSON.stringify(version, null, 2), 'utf-8');
    }

    if (!fs.existsSync(mainPath)) {
      fs.writeFileSync(mainPath, DEFAULT_SCENARIO_TEMPLATE, 'utf-8');
      fs.chmodSync(mainPath, 0o755);
    }
  }

  private normalizeScenario(scenario: AgentScenario | null | undefined): AgentScenario | null {
    if (!scenario || typeof scenario !== 'object') {
      return null;
    }
    const record = scenario as ScenarioRecord;
    const id = typeof scenario.id === 'string' ? scenario.id.trim() : '';
    const name = typeof scenario.name === 'string' ? scenario.name.trim() : '';
    if (!id || !name) {
      return null;
    }
    const isVisibleInDropdown =
      typeof (record as any).isVisibleInDropdown === 'boolean'
        ? (record as any).isVisibleInDropdown
        : undefined;
    const description =
      typeof scenario.description === 'string' && scenario.description.trim().length > 0
        ? scenario.description.trim()
        : undefined;
    const toolId =
      typeof record.toolId === 'string' && record.toolId.trim().length > 0
        ? record.toolId.trim()
        : undefined;
    const entryPoint =
      typeof record.entryPoint === 'string' && record.entryPoint.trim().length > 0
        ? record.entryPoint.trim()
        : undefined;
    const variables =
      record.variables && typeof record.variables === 'object' && !Array.isArray(record.variables)
        ? Object.fromEntries(
            Object.entries(record.variables as Record<string, unknown>).map(([key, value]) => [
              key,
              typeof value === 'string' ? value : String(value),
            ])
          )
        : undefined;

    return {
      id,
      name,
      ...(description ? { description } : {}),
      ...(toolId ? { toolId } : {}),
      ...(entryPoint ? { entryPoint } : {}),
      ...(variables ? { variables } : {}),
      ...(isVisibleInDropdown === false ? { isVisibleInDropdown } : {}),
    };
  }

  private normalizeList(scenarios: AgentScenario[] | null | undefined): AgentScenario[] {
    if (!Array.isArray(scenarios)) {
      return [];
    }
    const seen = new Set<string>();
    const normalized: AgentScenario[] = [];
    scenarios.forEach(entry => {
      const normalizedEntry = this.normalizeScenario(entry);
      if (!normalizedEntry) {
        return;
      }
      if (seen.has(normalizedEntry.id)) {
        return;
      }
      seen.add(normalizedEntry.id);
      normalized.push(normalizedEntry);
    });
    return normalized;
  }

  private async save(agentId: string, scenarios: AgentScenario[]): Promise<void> {
    await this.storageManager.put<AgentScenario[]>(DATABASE_NAME, agentId, scenarios);
  }

  async list(agentId: string): Promise<AgentScenario[]> {
    if (!agentId) {
      return [];
    }
    const stored = await this.storageManager.get<AgentScenario[]>(DATABASE_NAME, agentId);
    stored?.forEach(scenario => {
      if (scenario?.toolId) {
        this.ensureBundledScenarioTool(scenario.toolId);
      }
    });
    return this.normalizeList(stored);
  }

  async get(agentId: string, scenarioId: string): Promise<AgentScenario | null> {
    const scenarios = await this.list(agentId);
    return scenarios.find(s => s.id === scenarioId) ?? null;
  }

  async upsert(agentId: string, scenario: AgentScenario): Promise<AgentScenario> {
    const normalized = this.normalizeScenario(scenario);
    if (!normalized) {
      throw new Error('Scenario is missing required fields');
    }
    if (normalized.toolId) {
      this.ensureBundledScenarioTool(normalized.toolId);
    }
    const scenarios = await this.list(agentId);
    const without = scenarios.filter(entry => entry.id !== normalized.id);
    const next = [...without, normalized];
    await this.save(agentId, next);
    return normalized;
  }

  async replaceAll(agentId: string, scenarios: AgentScenario[]): Promise<AgentScenario[]> {
    const normalized = this.normalizeList(scenarios);
    normalized.forEach(entry => {
      if (entry.toolId) {
        this.ensureBundledScenarioTool(entry.toolId);
      }
    });
    await this.save(agentId, normalized);
    return normalized;
  }

  async delete(agentId: string, scenarioId: string): Promise<boolean> {
    const scenarios = await this.list(agentId);
    const filtered = scenarios.filter(entry => entry.id !== scenarioId);
    if (filtered.length === scenarios.length) {
      return false;
    }
    await this.save(agentId, filtered);
    return true;
  }

  async migrateFromAgent(agentId: string, scenarios?: AgentScenario[] | null): Promise<void> {
    if (!Array.isArray(scenarios) || scenarios.length === 0) {
      return;
    }
    await this.replaceAll(agentId, scenarios);
  }
}
