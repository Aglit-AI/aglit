/**
 * E2E tests for custom_web_datadog (via p1_custom).
 *
 * Run with:
 *   npx tsx packages/web-tools/src/tools/custom_web_datadog/custom_web_datadog.e2e.test.ts
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TestHarness } from '@aglit-ai/testing';

const harness = new TestHarness();
const SESSION_ID = `datadog-e2e-${Date.now().toString(36)}-${Math.random()
  .toString(16)
  .slice(2, 8)}`;
const DEFAULT_TOOL_TIMEOUT_MS = 120_000;
const DEFERRED_WAIT_SECONDS = 8;
const DEFERRED_WAIT_MAX_ATTEMPTS = 12;

const RUN_MUTATING_ACTIONS = process.env.RUN_DATADOG_MUTATING_ACTIONS === '1';
const RUN_QUERY_METRICS = process.env.RUN_DATADOG_QUERY_METRICS === '1';
const RUN_KEYS_ONLY = process.env.RUN_DATADOG_KEYS_ONLY === '1';
const RUN_SINGLE_ACTION = process.env.RUN_DATADOG_SINGLE_ACTION?.trim() || '';
const PRESET_DATADOG_KEYS = process.env.DATADOG_E2E_PRESET_KEYS === '1';
const PRESET_API_KEY =
  process.env.DATADOG_E2E_PRESET_API_KEY || 'aglit-e2e-preset-api-key-abcdefghijklmnopqrstuvwxyz';
const PRESET_APP_KEY =
  process.env.DATADOG_E2E_PRESET_APP_KEY || 'aglit-e2e-preset-app-key-abcdefghijklmnopqrstuvwxyz';

let testDatadogHome: string | undefined;
let testDatadogHomeManaged = false;

function setupDatadogKeyExportHome(): string {
  const existing = process.env.DATADOG_KEY_EXPORT_HOME?.trim();
  if (existing) {
    return existing;
  }

  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-datadog-e2e-'));
  testDatadogHomeManaged = true;
  process.env.DATADOG_KEY_EXPORT_HOME = home;
  return home;
}

function prepareDatadogEnvFile(home: string): void {
  if (!PRESET_DATADOG_KEYS) {
    return;
  }
  const envPath = path.join(home, '.env');
  const existing = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf8').trimEnd() : '';
  const appended = `${existing}\nDATADOG_API_KEY=${PRESET_API_KEY}\nDATADOG_APP_KEY=${PRESET_APP_KEY}\n`;
  fs.writeFileSync(envPath, `${appended}`, 'utf8');
}

function removeDirIfExists(dirPath: string) {
  if (!fs.existsSync(dirPath)) return;
  fs.rmSync(dirPath, { force: true, recursive: true });
}

let testAgentId = 'root-agent';

function stripExecutionIdSuffix(text: string): string {
  return text.replace(/\n+\[Tool Execution ID: [^\]]+\]\s*$/, '');
}

function parseFirstJsonObject(value: string): any {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  try {
    return JSON.parse(trimmed);
  } catch {
    const first = trimmed.indexOf('{');
    const last = trimmed.lastIndexOf('}');
    if (first < 0 || last <= first) return undefined;
    try {
      return JSON.parse(trimmed.slice(first, last + 1));
    } catch {
      return undefined;
    }
  }
}

function parseToolResultJson(result: { rawResult?: any; response: string }): any {
  const rawContent = result.rawResult?.content?.[0];
  const responseText =
    rawContent?.type === 'text' && typeof rawContent.text === 'string'
      ? rawContent.text
      : result.response;
  const sanitized = stripExecutionIdSuffix(responseText);
  const parsed = parseFirstJsonObject(sanitized);

  if (parsed !== undefined) {
    return parsed;
  }

  return parseFirstJsonObject(responseText);
}

function normalizeParsedResult(parsed: any): any {
  if (typeof parsed !== 'string') {
    return parsed;
  }

  const direct = stripExecutionIdSuffix(parsed);
  const firstParse = parseFirstJsonObject(direct);
  if (firstParse !== undefined) {
    return firstParse;
  }

  const withoutTruncationNotice = direct.replace(
    /\n\.\.\. \[Output truncated[^\n]*\]\n\n📁 Full output:[^\n]*\s*$/,
    ''
  );
  if (withoutTruncationNotice !== direct) {
    const truncatedParse = parseFirstJsonObject(withoutTruncationNotice);
    if (truncatedParse !== undefined) {
      return truncatedParse;
    }
  }
  return direct;
}

function unwrapNestedResult(parsed: any): any {
  const value = parsed && typeof parsed === 'object' ? ((parsed as any).result ?? parsed) : parsed;
  return normalizeParsedResult(typeof value === 'string' ? stripExecutionIdSuffix(value) : value);
}

function coerceResultFromText(parsed: any): any {
  if (parsed && typeof parsed === 'object') return parsed;
  if (typeof parsed !== 'string') return parsed;
  const direct = parseFirstJsonObject(parsed);
  return direct ?? parsed;
}

function extractToolExecutionId(text: string): string | undefined {
  const directMatch = text.match(/Tool execution ID:\s*([0-9a-f-]{36})/i);
  if (directMatch?.[1]) return directMatch[1];
  const inlineMatch = text.match(/tool_execution_id:\s*([0-9a-f-]{36})/i);
  return inlineMatch?.[1];
}

function extractToolUseFilePath(waitResult: {
  rawResult?: any;
  response?: string;
}): string | undefined {
  const metaPath = waitResult.rawResult?._meta?.result?.toolUseFilePath;
  if (typeof metaPath === 'string' && metaPath.trim()) return metaPath.trim();
  const responseText = typeof waitResult.response === 'string' ? waitResult.response : '';
  const textPathMatch = responseText.match(/toolUseFile:\s*(.+)/i);
  return textPathMatch?.[1]?.trim();
}

async function waitForDeferredToolResult(toolExecutionId: string): Promise<any> {
  let waitResult:
    | { success: boolean; error?: string; response: string; rawResult?: any }
    | undefined;

  for (let attempt = 1; attempt <= DEFERRED_WAIT_MAX_ATTEMPTS; attempt += 1) {
    waitResult = await harness.executeTool(
      'p1_system',
      {
        action: 'wait',
        seconds: DEFERRED_WAIT_SECONDS,
        tool_execution_id: toolExecutionId,
        poll_interval_ms: 1000,
      } as any,
      testAgentId,
      {
        timeout: DEFAULT_TOOL_TIMEOUT_MS,
        sessionId: SESSION_ID,
        reason: `Wait for deferred Datadog tool execution ${toolExecutionId} (attempt ${attempt}/${DEFERRED_WAIT_MAX_ATTEMPTS})`,
      }
    );

    if (waitResult.success) {
      break;
    }

    const waitError = waitResult.error || waitResult.response || 'wait failed';
    const retryable =
      /deferred tool execution exceeded recovery timeout/i.test(waitError) ||
      /still running in the background/i.test(waitError);
    if (!retryable || attempt >= DEFERRED_WAIT_MAX_ATTEMPTS) {
      throw new Error(waitError);
    }
    await new Promise(resolve => setTimeout(resolve, 1000));
  }

  if (!waitResult?.success) {
    throw new Error(waitResult?.error || waitResult?.response || 'wait failed');
  }

  const toolUseFilePath = extractToolUseFilePath(waitResult);
  if (!toolUseFilePath || !fs.existsSync(toolUseFilePath)) {
    throw new Error(`Unable to find deferred tool output file for ${toolExecutionId}`);
  }

  const rawFile = fs.readFileSync(toolUseFilePath, 'utf-8');
  const record = JSON.parse(rawFile) as any;
  const responseText = record?.response?.content?.[0]?.text;
  if (typeof responseText !== 'string') {
    throw new Error(`Deferred tool output missing text content for ${toolExecutionId}`);
  }

  return coerceResultFromText(unwrapNestedResult(JSON.parse(stripExecutionIdSuffix(responseText))));
}

function ensureNumericTabId(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.trunc(value);
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number.parseInt(value, 10);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

function collectDatadogSecretFields(value: unknown, out: string[]) {
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const entry of value) {
      collectDatadogSecretFields(entry, out);
    }
    return;
  }

  const obj = value as Record<string, unknown>;
  for (const [key, fieldValue] of Object.entries(obj)) {
    if (key === 'api_key' || key === 'application_key' || key === 'key') {
      if (typeof fieldValue === 'string') {
        out.push(fieldValue);
      }
      continue;
    }
    if (fieldValue && typeof fieldValue === 'object') {
      collectDatadogSecretFields(fieldValue, out);
    }
  }
}

function assertDatadogSecretsRedacted(result: DatadogResult, action: string) {
  const data = getActionData(result);
  const secretValues: string[] = [];

  if (data?.keyCreate) {
    collectDatadogSecretFields(data.keyCreate, secretValues);
  }
  if (data?.keyMetadata) {
    collectDatadogSecretFields(data.keyMetadata, secretValues);
  }

  const likelyRaw = secretValues.find(
    value => typeof value === 'string' && value.length > 20 && !value.includes('...')
  );
  if (likelyRaw) {
    throw new Error(`${action}: expected key fields to be redacted, found likely raw value.`);
  }

  const keyMetadata = data?.keyMetadata as Record<string, unknown> | undefined;
  const keyPreview = keyMetadata?.keyPreview;
  if (typeof keyPreview === 'string' && !keyPreview.includes('...')) {
    throw new Error(`${action}: expected keyPreview to be redacted.`);
  }
}

async function closeToolTabs(rawWindowId: unknown, rawTabId: unknown) {
  const windowId = typeof rawWindowId === 'string' ? rawWindowId.trim() : undefined;
  const tabId = ensureNumericTabId(rawTabId);
  if (!windowId || tabId === undefined) return;

  try {
    await harness.executeTool(
      'p1_browser',
      { action: 'close_tab', windowId, tabId } as any,
      testAgentId,
      {
        timeout: 8_000,
        sessionId: SESSION_ID,
        reason: `Close datadog tab ${tabId}`,
      }
    );
  } catch {
    // best-effort cleanup
  }
}

async function invokeTool(payload: Record<string, unknown>) {
  const result = await harness.executeCustomTool(
    'p1_custom',
    { action: 'invoke', x_aglit_tool_name: 'custom_web_datadog', payload },
    testAgentId,
    { timeout: DEFAULT_TOOL_TIMEOUT_MS, sessionId: SESSION_ID }
  );

  if (!result.success) {
    const errorText = result.error || result.response || 'Invoke failed';
    const deferredExecutionId = extractToolExecutionId(errorText);
    if (deferredExecutionId) {
      return await waitForDeferredToolResult(deferredExecutionId);
    }
    throw new Error(errorText);
  }

  const parsed = normalizeParsedResult(parseToolResultJson(result));
  const parsedResult = coerceResultFromText(unwrapNestedResult(parsed));
  const resultObj = parsedResult as Record<string, unknown>;
  if ((resultObj as Record<string, unknown>)?.success === false) {
    const errorText = typeof resultObj?.error === 'string' ? resultObj.error : 'Unknown error';
    const errorTextString =
      typeof errorText === 'string'
        ? errorText
        : typeof errorText === 'object' && errorText !== null
          ? JSON.stringify(errorText)
          : String(errorText);
    const deferredExecutionId = extractToolExecutionId(errorTextString);
    if (deferredExecutionId) {
      return await waitForDeferredToolResult(deferredExecutionId);
    }
    throw new Error(errorTextString);
  }

  await closeToolTabs(
    resultObj?.windowId,
    resultObj?.tabId ??
      (typeof resultObj?.data === 'object' &&
      resultObj.data !== null &&
      !Array.isArray(resultObj.data)
        ? (resultObj.data as Record<string, unknown>)?.tabId
        : undefined)
  );
  return resultObj;
}

type DatadogResult = {
  action?: string;
  url?: string;
  needsUserAction?: boolean;
  data?: Record<string, unknown>;
  view?: { indexPath?: string; indexUri?: string; windowId?: string };
  [key: string]: unknown;
};

function expectResultShape(name: string, result: DatadogResult, action: string) {
  if (!result || typeof result !== 'object') {
    throw new Error(`${name}: malformed result`);
  }
  if (result.action !== action) {
    throw new Error(`${name}: expected action ${action}, got ${result.action}`);
  }
  if (typeof result.url !== 'string' || !result.url.startsWith('http')) {
    throw new Error(`${name}: missing URL`);
  }
  const tabId =
    (typeof (result as Record<string, unknown>).tabId === 'string'
      ? ((result as Record<string, unknown>).tabId as string)
      : undefined) ??
    (typeof result.data?.tabId === 'string' ? result.data.tabId : undefined);
  if (!tabId || tabId.trim().length === 0) {
    throw new Error(`${name}: missing tabId`);
  }
}

function getActionData(result: DatadogResult): Record<string, unknown> | undefined {
  return (result.data as Record<string, unknown> | undefined) ?? undefined;
}

function expectKeysData(action: string, result: DatadogResult) {
  expectResultShape(action, result, action);
  const data = getActionData(result);
  const keyList = data?.keyList;
  if (!result.needsUserAction && (!keyList || !Array.isArray((keyList as any).keys))) {
    throw new Error(`${action}: expected keyList.keys when authenticated`);
  }
}

function expectListOrCreateData(action: string, result: DatadogResult) {
  expectResultShape(action, result, action);
  if (result.needsUserAction) {
    return;
  }
  const data = getActionData(result);
  if (!data) {
    throw new Error(`${action}: expected action data`);
  }
}

async function main() {
  console.log('🧪 custom_web_datadog E2E Tests');
  console.log('='.repeat(40));
  if (RUN_KEYS_ONLY) {
    console.log('Mode: RUN_DATADOG_KEYS_ONLY');
  }

  const available = await harness.ensureServerAvailable({
    throwOnFailure: false,
    attempts: 8,
    delayMs: 1000,
    timeoutMs: 4_000,
  });
  if (!available) {
    console.error('❌ Server not available. Start with "pnpm run dev".');
    await harness.cleanup();
    process.exit(1);
  }

  const agent = await harness.createTestAgent({
    name: 'custom_web_datadog_e2e',
    toolIds: ['p1_custom', 'p1_browser', 'p1_desktop', 'p1_system'],
    hidden: true,
  });
  testAgentId = agent.id;

  if (RUN_MUTATING_ACTIONS) {
    testDatadogHome = setupDatadogKeyExportHome();
    prepareDatadogEnvFile(testDatadogHome);
    console.log(`Datadog export home: ${testDatadogHome}`);
  }

  const tests: {
    name: string;
    payload: Record<string, unknown>;
    requiredData?: (result: DatadogResult) => void;
    mutating: boolean;
  }[] = [
    {
      name: 'view_slos',
      payload: { action: 'view_slos', waitMs: 0 },
      requiredData: r => expectResultShape('view_slos', r, 'view_slos'),
      mutating: false,
    },
    {
      name: 'view_alarms',
      payload: { action: 'view_alarms', waitMs: 0 },
      requiredData: r => expectResultShape('view_alarms', r, 'view_alarms'),
      mutating: false,
    },
    {
      name: 'search_logs',
      payload: { action: 'search_logs', query: 'status:error', waitMs: 0 },
      requiredData: r => {
        expectResultShape('search_logs', r, 'search_logs');
        const data = getActionData(r);
        const logsUrl = data?.logsUrl;
        const logQuery = data?.logQuery;
        if (!r.needsUserAction && (typeof logsUrl !== 'string' || typeof logQuery !== 'string')) {
          throw new Error('search_logs: expected logsUrl/logQuery in tool data when authenticated');
        }
      },
      mutating: false,
    },
    {
      name: 'open_api_keys',
      payload: { action: 'open_api_keys', waitMs: 0 },
      requiredData: r => expectResultShape('open_api_keys', r, 'open_api_keys'),
      mutating: false,
    },
    {
      name: 'open_application_keys',
      payload: { action: 'open_application_keys', waitMs: 0 },
      requiredData: r => expectResultShape('open_application_keys', r, 'open_application_keys'),
      mutating: false,
    },
    {
      name: 'list_api_keys',
      payload: { action: 'list_api_keys', waitMs: 0 },
      requiredData: r => expectKeysData('list_api_keys', r),
      mutating: false,
    },
    {
      name: 'list_application_keys',
      payload: { action: 'list_application_keys', waitMs: 0 },
      requiredData: r => expectKeysData('list_application_keys', r),
      mutating: false,
    },
    {
      name: 'view_monitors',
      payload: { action: 'view_monitors', waitMs: 0 },
      requiredData: r => expectResultShape('view_monitors', r, 'view_monitors'),
      mutating: false,
    },
    {
      name: 'view_dashboards',
      payload: { action: 'view_dashboards', waitMs: 0 },
      requiredData: r => expectResultShape('view_dashboards', r, 'view_dashboards'),
      mutating: false,
    },
  ];

  if (RUN_KEYS_ONLY) {
    tests.length = 0;
    tests.push(
      {
        name: 'open_api_keys',
        payload: { action: 'open_api_keys', waitMs: 0 },
        requiredData: r => expectResultShape('open_api_keys', r, 'open_api_keys'),
        mutating: false,
      },
      {
        name: 'list_api_keys',
        payload: { action: 'list_api_keys', waitMs: 0 },
        requiredData: r => expectKeysData('list_api_keys', r),
        mutating: false,
      },
      {
        name: 'open_application_keys',
        payload: { action: 'open_application_keys', waitMs: 0 },
        requiredData: r => expectResultShape('open_application_keys', r, 'open_application_keys'),
        mutating: false,
      },
      {
        name: 'list_application_keys',
        payload: { action: 'list_application_keys', waitMs: 0 },
        requiredData: r => expectKeysData('list_application_keys', r),
        mutating: false,
      },
      {
        name: 'search_logs',
        payload: { action: 'search_logs', query: 'status:error', waitMs: 0 },
        requiredData: r => {
          expectResultShape('search_logs', r, 'search_logs');
          const data = getActionData(r);
          if (!r.needsUserAction && (!data || typeof data.logsUrl !== 'string')) {
            throw new Error('search_logs: expected logsUrl in tool data when authenticated');
          }
        },
        mutating: false,
      }
    );
  }

  if (RUN_QUERY_METRICS) {
    tests.push({
      name: 'query_metrics_api',
      payload: {
        action: 'query_metrics_api',
        metricQuery:
          '100 * (sum:aglit.public_api.request.error{*}.as_count() / sum:aglit.public_api.request.count{*}.as_count())',
        waitMs: 0,
      },
      requiredData: r => {
        expectResultShape('query_metrics_api', r, 'query_metrics_api');
        if (!r.needsUserAction && !getActionData(r)?.metricsApi) {
          throw new Error('query_metrics_api: expected metricsApi payload when authenticated');
        }
      },
      mutating: false,
    });
  }

  if (RUN_MUTATING_ACTIONS) {
    tests.push(
      {
        name: 'create_api_key',
        payload: { action: 'create_api_key', apiKeyName: `aglit-e2e-${Date.now()}` },
        requiredData: r => {
          expectListOrCreateData('create_api_key', r);
          if (!r.needsUserAction && !getActionData(r)?.keyCreate) {
            throw new Error('create_api_key: expected keyCreate payload');
          }
          assertDatadogSecretsRedacted(r, 'create_api_key');
          if (!r.needsUserAction) {
            const keyPersistence = (getActionData(r)?.keyMetadata as Record<string, any>)
              ?.keyPersistence;
            if (!keyPersistence || typeof keyPersistence !== 'object') {
              throw new Error('create_api_key: expected keyPersistence metadata');
            }
            if (PRESET_DATADOG_KEYS && !keyPersistence.skipped) {
              throw new Error(
                'create_api_key: expected persistence to be skipped when .env is pre-populated.'
              );
            }
          }
        },
        mutating: true,
      },
      {
        name: 'create_application_key',
        payload: {
          action: 'create_application_key',
          applicationKeyName: `aglit-e2e-${Date.now()}`,
          keyScopes: ['dashboards_read'],
        },
        requiredData: r => {
          expectListOrCreateData('create_application_key', r);
          if (!r.needsUserAction && !getActionData(r)?.keyCreate) {
            throw new Error('create_application_key: expected keyCreate payload');
          }
          assertDatadogSecretsRedacted(r, 'create_application_key');
          if (!r.needsUserAction) {
            const keyPersistence = (getActionData(r)?.keyMetadata as Record<string, any>)
              ?.keyPersistence;
            if (!keyPersistence || typeof keyPersistence !== 'object') {
              throw new Error('create_application_key: expected keyPersistence metadata');
            }
            if (PRESET_DATADOG_KEYS && !keyPersistence.skipped) {
              throw new Error(
                'create_application_key: expected persistence to be skipped when .env is pre-populated.'
              );
            }
          }
        },
        mutating: true,
      },
      {
        name: 'create_error_rate_dashboard_api',
        payload: { action: 'create_error_rate_dashboard_api', title: `aglit-e2e-${Date.now()}` },
        requiredData: r => {
          expectResultShape(
            'create_error_rate_dashboard_api',
            r,
            'create_error_rate_dashboard_api'
          );
          if (!r.needsUserAction && !r.url) {
            throw new Error('create_error_rate_dashboard_api: expected created dashboard URL');
          }
          if (!r.needsUserAction) {
            const data = getActionData(r);
            const dashboardValidation = data?.dashboardDataValidation as
              | Record<string, unknown>
              | undefined;
            const providerErrorRateQuery = dashboardValidation?.providerErrorRateQuery as
              | Record<string, unknown>
              | undefined;
            const totalPoints = Number(providerErrorRateQuery?.totalPoints);
            if (!providerErrorRateQuery || Number.isNaN(totalPoints)) {
              throw new Error(
                'create_error_rate_dashboard_api: expected dashboardDataValidation.providerErrorRateQuery'
              );
            }
            if (!providerErrorRateQuery.ok && providerErrorRateQuery.ok !== true) {
              throw new Error(
                'create_error_rate_dashboard_api: expected dashboard provider error query validation to be ok'
              );
            }
            if (totalPoints <= 0) {
              throw new Error(
                'create_error_rate_dashboard_api: expected provider-error query to return data points'
              );
            }
            if (providerErrorRateQuery?.hasAnyPoints !== true) {
              throw new Error(
                'create_error_rate_dashboard_api: expected dashboard validation to indicate hasAnyPoints'
              );
            }
          }
        },
        mutating: true,
      },
      {
        name: 'create_monitor',
        payload: {
          action: 'create_monitor',
          title: `Aglit E2E Monitor ${Date.now()}`,
          query: 'avg(last_5m):sum:aglit.public_api.request.count{*}.as_count() > 0',
        },
        requiredData: r => {
          expectResultShape('create_monitor', r, 'create_monitor');
          if (!r.needsUserAction && !r.url) {
            throw new Error('create_monitor: expected created monitor URL');
          }
        },
        mutating: true,
      }
    );
  }

  if (RUN_SINGLE_ACTION) {
    const filtered = tests.filter(test => test.name === RUN_SINGLE_ACTION);
    if (filtered.length === 0) {
      throw new Error(`Unknown RUN_DATADOG_SINGLE_ACTION: ${RUN_SINGLE_ACTION}`);
    }
    tests.length = 0;
    tests.push(...filtered);
  }

  const results: { name: string; passed: boolean; skipped: boolean }[] = [];

  for (const test of tests) {
    if (test.mutating && !RUN_MUTATING_ACTIONS) {
      results.push({ name: test.name, passed: true, skipped: true });
      continue;
    }

    try {
      const result = await invokeTool(test.payload);
      if (test.requiredData) {
        test.requiredData(result as DatadogResult);
      }
      results.push({ name: test.name, passed: true, skipped: false });
      console.log(`✅ ${test.name}`);
    } catch (error) {
      console.error(`❌ ${test.name} threw:`, error);
      results.push({ name: test.name, passed: false, skipped: false });
    }
  }

  const executed = results.filter(item => !item.skipped);
  const passed = executed.filter(item => item.passed).length;
  const total = executed.length;

  console.log('='.repeat(40));
  for (const item of results) {
    if (item.skipped) {
      console.log(`⏭ ${item.name}`);
    } else {
      console.log(`${item.passed ? '✅' : '❌'} ${item.name}`);
    }
  }
  console.log(`\n${passed}/${total} tests passed`);

  if (testDatadogHome && testDatadogHomeManaged) {
    removeDirIfExists(testDatadogHome);
  }

  await harness.cleanup();
  process.exit(passed === total ? 0 : 1);
}

main().catch(async error => {
  console.error('Fatal error:', error);
  if (testDatadogHome && testDatadogHomeManaged) {
    removeDirIfExists(testDatadogHome);
  }
  await harness.cleanup();
  process.exit(1);
});
