/**
 * E2E tests for custom_web_datadog (via p1_custom).
 *
 * Run with:
 *   npx tsx packages/web-tools/src/tools/custom_web_datadog/custom_web_datadog.e2e.test.ts
 */

import { TestHarness } from '@aglit-ai/testing';

const harness = new TestHarness();
const TEST_AGENT_ID = 'root-agent';
const SESSION_ID = `datadog-e2e-${Date.now().toString(36)}-${Math.random().toString(16).slice(2, 8)}`;
const TOOL_TIMEOUT_MS = 180_000;

const RUN_MUTATING_ACTIONS = process.env.RUN_DATADOG_MUTATING_ACTIONS === '1';
const RUN_QUERY_METRICS = process.env.RUN_DATADOG_QUERY_METRICS === '1';

function stripExecutionIdSuffix(text: string): string {
  return text.replace(/\n+\[Tool Execution ID: [^\]]+\]\s*$/, '');
}

function parseToolResultJson(result: { rawResult?: any; response: string }): any {
  const rawContent = result.rawResult?.content?.[0];
  let textToParse = '';
  if (rawContent?.type === 'text' && rawContent.text) {
    textToParse = rawContent.text;
  } else {
    textToParse = result.response;
  }
  return JSON.parse(stripExecutionIdSuffix(textToParse));
}

function normalizeParsedResult(parsed: any): any {
  if (typeof parsed !== 'string') {
    return parsed;
  }

  const direct = stripExecutionIdSuffix(parsed);
  try {
    return JSON.parse(direct);
  } catch {
    const withoutTruncationNotice = direct.replace(
      /\n\.\.\. \[Output truncated[^\n]*\]\n\n📁 Full output:[^\n]*\s*$/,
      ''
    );
    if (withoutTruncationNotice !== direct) {
      try {
        return JSON.parse(withoutTruncationNotice);
      } catch {
        return withoutTruncationNotice;
      }
    }
    return direct;
  }
}

function unwrapNestedResult(parsed: any): any {
  const value = parsed && typeof parsed === 'object' ? ((parsed as any).result ?? parsed) : parsed;
  const normalized = normalizeParsedResult(typeof value === 'string' ? stripExecutionIdSuffix(value) : value);
  return normalized;
}

function coerceResultFromText(parsed: any): any {
  if (parsed && typeof parsed === 'object') return parsed;
  if (typeof parsed !== 'string') return parsed;

  const direct = parseFirstJsonObject(parsed);
  if (direct) return direct;
  return parsed;
}

function parseFirstJsonObject(value: string): any {
  const direct = value.trim();
  if (!direct) return undefined;
  try {
    return JSON.parse(direct);
  } catch {
    const first = direct.indexOf('{');
    const last = direct.lastIndexOf('}');
    if (first < 0 || last <= first) return undefined;
    try {
      return JSON.parse(direct.slice(first, last + 1));
    } catch {
      return undefined;
    }
  }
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

async function closeToolTabs(rawWindowId: unknown, rawTabId: unknown, sessionId: string) {
  const windowId = typeof rawWindowId === 'string' ? rawWindowId.trim() : undefined;
  const tabId = ensureNumericTabId(rawTabId);
  if (!windowId || tabId === undefined) return;

  try {
    await harness.executeTool(
      'p1_browser',
      { action: 'close_tab', windowId, tabId },
      TEST_AGENT_ID,
      {
        timeout: 8_000,
        sessionId,
        reason: `Close datadog tab ${tabId}`,
      }
    );
  } catch {
    // Best-effort cleanup.
  }
}

async function invokeTool(payload: Record<string, unknown>) {
  const result = await harness.executeCustomTool(
    'p1_custom',
    { action: 'invoke', x_aglit_tool_name: 'custom_web_datadog', payload },
    TEST_AGENT_ID,
    { timeout: TOOL_TIMEOUT_MS, sessionId: SESSION_ID }
  );

  if (!result.success) {
    throw new Error(result.error || result.response || 'Invoke failed');
  }

  const parsed = normalizeParsedResult(parseToolResultJson(result));
  const parsedResult = coerceResultFromText(unwrapNestedResult(parsed));

  if (parsedResult?.success === false) {
    const errorText = typeof parsedResult?.error === 'string' ? parsedResult.error : 'Unknown error';
    throw new Error(errorText);
  }

  await closeToolTabs(parsedResult?.windowId, parsedResult?.tabId ?? parsedResult?.data?.tabId, SESSION_ID);
  return parsedResult;
}

type DatadogResult = {
  action?: string;
  url?: string;
  needsUserAction?: boolean;
  data?: Record<string, unknown>;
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
}

function getActionData(result: DatadogResult): Record<string, unknown> | undefined {
  return (result.data as Record<string, unknown> | undefined) ?? undefined;
}

async function main() {
  console.log('🧪 custom_web_datadog E2E Tests');
  console.log('='.repeat(40));

  const available = await harness.ensureServerAvailable();
  if (!available) {
    console.error('❌ Server not available. Start with "pnpm run dev".');
    await harness.cleanup();
    process.exit(1);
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
      requiredData: r => expectResultShape('search_logs', r, 'search_logs'),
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
      requiredData: r => {
        expectResultShape('list_api_keys', r, 'list_api_keys');
        const data = getActionData(r);
        const keyList = data?.keyList;
        if (!r.needsUserAction && (!keyList || !('keys' in (keyList as Record<string, unknown>)))) {
          throw new Error('list_api_keys: expected key list data when auto-authenticated');
        }
      },
      mutating: false,
    },
    {
      name: 'list_application_keys',
      payload: { action: 'list_application_keys', waitMs: 0 },
      requiredData: r => {
        expectResultShape('list_application_keys', r, 'list_application_keys');
        const data = getActionData(r);
        const keyList = data?.keyList;
        if (!r.needsUserAction && (!keyList || !('keys' in (keyList as Record<string, unknown>)))) {
          throw new Error('list_application_keys: expected key list data when auto-authenticated');
        }
      },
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
        if (!r.needsUserAction && !(getActionData(r)?.metricsApi)) {
          throw new Error('query_metrics_api: expected metricsApi data when auth is available');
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
          expectResultShape('create_api_key', r, 'create_api_key');
          if (!r.needsUserAction && !(getActionData(r)?.keyCreate)) {
            throw new Error('create_api_key: expected keyCreate payload');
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
          expectResultShape('create_application_key', r, 'create_application_key');
          if (!r.needsUserAction && !(getActionData(r)?.keyCreate)) {
            throw new Error('create_application_key: expected keyCreate payload');
          }
        },
        mutating: true,
      },
      {
        name: 'create_error_rate_dashboard_api',
        payload: { action: 'create_error_rate_dashboard_api', title: `aglit-e2e-${Date.now()}` },
        requiredData: r => expectResultShape('create_error_rate_dashboard_api', r, 'create_error_rate_dashboard_api'),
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
          if (!r.needsUserAction && !(getActionData(r)?.monitorCreate)) {
            throw new Error('create_monitor: expected monitorCreate payload');
          }
        },
        mutating: true,
      }
    );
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
      if (!RUN_MUTATING_ACTIONS && test.mutating) {
        results.push({ name: `${test.name} (skipped)`, passed: true, skipped: true });
      }
    }
  }

  const executed = results.filter(r => !r.skipped);
  const passed = executed.filter(r => r.passed).length;
  const total = executed.length;

  console.log('='.repeat(40));
  for (const r of results) {
    if (r.skipped) {
      console.log('⏭ ' + r.name);
    } else {
      console.log('   ' + (r.passed ? '✅' : '❌') + ' ' + r.name);
    }
  }
  console.log('\n   ' + passed + '/' + total + ' tests passed');

  await harness.cleanup();
  process.exit(passed === total ? 0 : 1);
}

main().catch(async error => {
  console.error('Fatal error:', error);
  await harness.cleanup();
  process.exit(1);
});
