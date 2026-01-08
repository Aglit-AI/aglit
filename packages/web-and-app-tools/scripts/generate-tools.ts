#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { WEBSITE_DEFINITIONS } from '../src/definitions/websites.ts';
import { APP_DEFINITIONS } from '../src/definitions/apps.ts';
import {
  WEBSITE_TOOL_INPUT_SCHEMA,
  WEBSITE_TOOL_OUTPUT_SCHEMA,
  APP_TOOL_INPUT_SCHEMA,
  APP_TOOL_OUTPUT_SCHEMA,
} from '../src/shared/schemas.ts';
import type { CustomToolRecord } from '../src/types.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');
const toolsRoot = path.join(projectRoot, 'src', 'tools');
const sharedRoot = path.join(projectRoot, 'src', 'shared');

const TOOL_SESSION = 'web-and-app-tools';
const NOW = new Date().toISOString();

const ensureDir = (dir: string) => {
  fs.mkdirSync(dir, { recursive: true });
};

const copyDir = (source: string, target: string) => {
  if (!fs.existsSync(source)) return;
  const stats = fs.statSync(source);
  if (!stats.isDirectory()) return;

  fs.mkdirSync(target, { recursive: true });
  const entries = fs.readdirSync(source, { withFileTypes: true });
  for (const entry of entries) {
    const sourcePath = path.join(source, entry.name);
    const targetPath = path.join(target, entry.name);
    if (entry.isDirectory()) {
      copyDir(sourcePath, targetPath);
    } else {
      fs.copyFileSync(sourcePath, targetPath);
    }
  }
};

const writeJson = (filePath: string, data: unknown) => {
  fs.writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf-8');
};

const buildWebsiteToolId = (id: string) => `custom_view_${id}`;
const buildAppToolId = (id: string) => `custom_view_${id}`;

const buildMainTs = (toolId: string, siteName: string, website: string, baseUrl: string) => `#!/usr/bin/env -S npx ts-node
import { runWebsiteTool } from './shared/website-tool';

const config = {
  toolId: '${toolId}',
  siteName: '${siteName}',
  website: '${website}',
  baseUrl: '${baseUrl}',
};

runWebsiteTool(config).catch(error => {
  console.error('[${toolId}] Failed:', error);
  process.exitCode = 1;
});
`;

const buildAppMainTs = (toolId: string, appName: string, appId?: string) => {
  const appIdLine = appId ? `  appId: '${appId}',\n` : '';
  return `#!/usr/bin/env -S npx ts-node
import { runAppTool } from './shared/app-tool';

const config = {
  toolId: '${toolId}',
  appName: '${appName}',
${appIdLine}};

runAppTool(config).catch(error => {
  console.error('[${toolId}] Failed:', error);
  process.exitCode = 1;
});
`;
};

const buildToolMetadata = (params: {
  toolId: string;
  name: string;
  description: string;
  categories: string[];
  inputSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown>;
  website?: string;
  appId?: string;
}) => ({
  name: params.name,
  description: params.description,
  categories: params.categories,
  type: 'script',
  sessionId: TOOL_SESSION,
  storagePath: `${TOOL_SESSION}/${params.toolId}`,
  inputSchema: params.inputSchema,
  outputSchema: params.outputSchema,
  entryPoint: 'main.ts',
  language: 'typescript',
  ...(params.website ? { website: params.website } : {}),
  ...(params.appId ? { appId: params.appId } : {}),
});

const buildToolRecord = (params: {
  id: string;
  name: string;
  description: string;
  categories: string[];
  inputSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown>;
  website?: string;
  appId?: string;
}): CustomToolRecord => ({
  id: params.id,
  tool: {
    id: params.id,
    name: params.name,
    normalizedName: params.id,
    description: params.description,
    categories: params.categories,
    inputSchema: params.inputSchema,
    outputSchema: params.outputSchema,
    type: 'script',
    ...(params.website ? { website: params.website } : {}),
    ...(params.appId ? { appId: params.appId } : {}),
  },
  createdAt: NOW,
  updatedAt: NOW,
  testCases: [],
  version: 0,
  isLatest: true,
  storage: {
    sessionId: TOOL_SESSION,
    toolPath: `${TOOL_SESSION}/${params.id}`,
  },
});

const writeToolRecords = (records: CustomToolRecord[]) => {
  const outputPath = path.join(projectRoot, 'src', 'tool-records.ts');
  const toRecordSource = (record: CustomToolRecord) => {
    const categorySource = JSON.stringify(record.tool.categories);
    const websiteLine = record.tool.website
      ? `      website: ${JSON.stringify(record.tool.website)},\n`
      : '';
    const appIdLine = record.tool.appId ? `      appId: ${JSON.stringify(record.tool.appId)},\n` : '';
    const inputSchemaRef = record.tool.website ? 'WEBSITE_TOOL_INPUT_SCHEMA' : 'APP_TOOL_INPUT_SCHEMA';
    const outputSchemaRef = record.tool.website ? 'WEBSITE_TOOL_OUTPUT_SCHEMA' : 'APP_TOOL_OUTPUT_SCHEMA';

    return `  {\n    id: ${JSON.stringify(record.id)},\n    tool: {\n      id: ${JSON.stringify(record.tool.id)},\n      name: ${JSON.stringify(record.tool.name)},\n      normalizedName: ${JSON.stringify(record.tool.normalizedName)},\n      description: ${JSON.stringify(record.tool.description)},\n      categories: ${categorySource},\n      inputSchema: ${inputSchemaRef},\n      outputSchema: ${outputSchemaRef},\n      type: 'script',\n${websiteLine}${appIdLine}    },\n    createdAt: ${JSON.stringify(record.createdAt)},\n    updatedAt: ${JSON.stringify(record.updatedAt)},\n    testCases: [],\n    version: ${record.version},\n    isLatest: ${record.isLatest ? 'true' : 'false'},\n    storage: {\n      sessionId: ${JSON.stringify(record.storage?.sessionId || '')},\n      toolPath: ${JSON.stringify(record.storage?.toolPath || '')},\n    },\n  }`;
  };

  const content = `// Auto-generated by scripts/generate-tools.ts. Do not edit manually.\nimport type { CustomToolRecord } from './types';\nimport {\n  WEBSITE_TOOL_INPUT_SCHEMA,\n  WEBSITE_TOOL_OUTPUT_SCHEMA,\n  APP_TOOL_INPUT_SCHEMA,\n  APP_TOOL_OUTPUT_SCHEMA,\n} from './shared/schemas';\n\nexport const WEB_AND_APP_CUSTOM_TOOLS: CustomToolRecord[] = [\n${records
    .map(toRecordSource)
    .join(',\n')}\n];\n\nexport const WEB_AND_APP_TOOL_IDS = WEB_AND_APP_CUSTOM_TOOLS.map(tool => tool.id);\n`;

  fs.writeFileSync(outputPath, content, 'utf-8');
};

const generateWebsiteTools = (): CustomToolRecord[] => {
  ensureDir(toolsRoot);

  const records: CustomToolRecord[] = [];

  for (const def of WEBSITE_DEFINITIONS) {
    const toolId = buildWebsiteToolId(def.id);
    const toolDir = path.join(toolsRoot, toolId);

    if (fs.existsSync(toolDir)) {
      fs.rmSync(toolDir, { recursive: true, force: true });
    }
    ensureDir(toolDir);

    const sharedTarget = path.join(toolDir, 'shared');
    copyDir(sharedRoot, sharedTarget);

    const mainTs = buildMainTs(toolId, def.name, def.website, def.baseUrl || `https://${def.website}`);
    fs.writeFileSync(path.join(toolDir, 'main.ts'), mainTs, 'utf-8');

    const description = `Open ${def.name} in the browser and return a lightweight page snapshot.`;
    const categories = ['Web', def.category];

    const metadata = buildToolMetadata({
      toolId,
      name: `View ${def.name}`,
      description,
      categories,
      inputSchema: WEBSITE_TOOL_INPUT_SCHEMA,
      outputSchema: WEBSITE_TOOL_OUTPUT_SCHEMA,
      website: def.website,
    });
    writeJson(path.join(toolDir, 'metadata.json'), metadata);

    records.push(
      buildToolRecord({
        id: toolId,
        name: `View ${def.name}`,
        description,
        categories,
        inputSchema: WEBSITE_TOOL_INPUT_SCHEMA,
        outputSchema: WEBSITE_TOOL_OUTPUT_SCHEMA,
        website: def.website,
      })
    );
  }

  return records;
};

const generateAppTools = (): CustomToolRecord[] => {
  const records: CustomToolRecord[] = [];

  for (const def of APP_DEFINITIONS) {
    const toolId = buildAppToolId(def.id);
    const toolDir = path.join(toolsRoot, toolId);

    if (fs.existsSync(toolDir)) {
      fs.rmSync(toolDir, { recursive: true, force: true });
    }
    ensureDir(toolDir);

    const sharedTarget = path.join(toolDir, 'shared');
    copyDir(sharedRoot, sharedTarget);

    const mainTs = buildAppMainTs(toolId, def.name, def.appId);
    fs.writeFileSync(path.join(toolDir, 'main.ts'), mainTs, 'utf-8');

    const description =
      def.appId && def.appId.trim().length > 0
        ? `Open ${def.name} and capture a desktop view with index.json for automation.`
        : 'Open a desktop app and capture a view with index.json for automation.';
    const categories = ['App', def.category];

    const metadata = buildToolMetadata({
      toolId,
      name: `View ${def.name}`,
      description,
      categories,
      inputSchema: APP_TOOL_INPUT_SCHEMA,
      outputSchema: APP_TOOL_OUTPUT_SCHEMA,
      ...(def.appId ? { appId: def.appId } : {}),
    });
    writeJson(path.join(toolDir, 'metadata.json'), metadata);

    records.push(
      buildToolRecord({
        id: toolId,
        name: `View ${def.name}`,
        description,
        categories,
        inputSchema: APP_TOOL_INPUT_SCHEMA,
        outputSchema: APP_TOOL_OUTPUT_SCHEMA,
        ...(def.appId ? { appId: def.appId } : {}),
      })
    );
  }

  return records;
};

const run = () => {
  const websiteRecords = generateWebsiteTools();
  const appRecords = generateAppTools();
  writeToolRecords([...websiteRecords, ...appRecords]);

  console.log(
    `Generated ${websiteRecords.length} website tools and ${appRecords.length} app tools in ${toolsRoot}`
  );
};

run();
