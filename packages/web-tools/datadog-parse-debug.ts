import { TestHarness } from '@aglit-ai/testing';

const normalizeParsedResult = (parsed: any): any => {
  if (typeof parsed !== 'string') return parsed;
  const direct = (() => {
    const trimmed = parsed.trim();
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
  })();
  if (direct !== undefined) {
    return direct;
  }
  const withoutTruncationNotice = trimmed.replace(
    /\n\.\.\. \[Output truncated[^\n]*\]\n\n📁 Full output:[^\n]*\s*$/,
    ''
  );
  if (withoutTruncationNotice !== trimmed) {
    try {
      return JSON.parse(withoutTruncationNotice);
    } catch {
      return direct;
    }
  }
  return parsed;
};

const parseFirstJsonObject = (value: string): any => {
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
};

const stripExecutionIdSuffix = (text: string): string => {
  return text.replace(/\n\.?\.\.\. \[Output truncated[\s\S]*$/, '');
};

const unwrapNestedResult = (parsed: any): any => {
  const value = parsed && typeof parsed === 'object' ? ((parsed as any).result ?? parsed) : parsed;
  return normalizeParsedResult(typeof value === 'string' ? stripExecutionIdSuffix(value) : value);
};

(async () => {
  const harness = new TestHarness();
  const agent = await harness.createTestAgent({
    name: 'dd-parse-debug',
    toolIds: ['p1_custom', 'p1_browser', 'p1_desktop', 'p1_system'],
    hidden: true,
  });
  const result = await harness.executeCustomTool(
    'p1_custom',
    {
      action: 'invoke',
      x_aglit_tool_name: 'custom_web_datadog',
      payload: { action: 'create_api_key', apiKeyName: 'debug-key' },
    },
    agent.id,
    { timeout: 120000, sessionId: `parse-${Date.now()}` }
  );
  const rawContent = result.rawResult?.content?.[0];
  const responseText =
    rawContent?.type === 'text' && typeof rawContent.text === 'string'
      ? rawContent.text
      : result.response;
  const first = parseFirstJsonObject(stripExecutionIdSuffix(responseText));
  const parsed = normalizeParsedResult(
    stripExecutionIdSuffix(first === undefined ? responseText : JSON.stringify(first))
  );
  const nested = unwrapNestedResult(parsed);
  console.log('action', (nested as any)?.action);
  console.log('hasUrl', typeof (nested as any)?.url);
  console.log('needsUserAction', (nested as any)?.needsUserAction);
  console.log('keyCreateType', typeof (nested as any)?.data?.keyCreate);
  console.log('parsedType', parsed ? typeof parsed : 'no parsed');
  await harness.cleanup();
})();
