/// <reference types="jest" />
/**
 * custom_smarttv_crunchyroll.e2e.test.ts
 *
 * E2E tests for the SmartTV Crunchyroll tool via p1_custom.
 *
 * Requires: pnpm run dev (desktop app + API running).
 */

import { TestHarness } from '@aglit-ai/types/testing/tool-test-harness';

const harness = new TestHarness();

const DEVICE_NAME = process.env.SMARTTV_DEVICE_NAME || 'SmartTV 4k';
const DEVICE_IP = process.env.SMARTTV_DEVICE_IP || '';
const QUERY = process.env.SMARTTV_QUERY || "JoJo's Bizarre Adventure";

/**
 * Strip the [Tool Execution ID: ...] suffix that agent-management-service appends
 */
function stripExecutionIdSuffix(text: string): string {
  return text.replace(/\n\n\[Tool Execution ID: [^\]]+\]$/, '');
}

/**
 * Parse JSON from tool result, handling the execution ID suffix
 */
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

async function getCustomToolsList(): Promise<any[] | null> {
  const result = await harness.executeCustomTool('p1_custom', { action: 'describe' }, 'root-agent');

  if (!result.success) {
    console.error('Describe action failed:', result.error);
    return null;
  }

  try {
    const parsed = parseToolResultJson(result);
    return Array.isArray(parsed.tools) ? parsed.tools : [];
  } catch (e) {
    console.error('Failed to parse response as JSON:', (e as Error).message);
    return null;
  }
}

describe('custom_smarttv_crunchyroll (E2E)', () => {
  beforeAll(async () => {
    const available = await harness.ensureServerAvailable();
    if (!available) {
      throw new Error('Server not available. Start with "pnpm run dev".');
    }
  });

  test('tool is discoverable', async () => {
    const tools = await getCustomToolsList();
    expect(tools).not.toBeNull();
    const ids = (tools || []).map(tool => tool.id);
    expect(ids).toContain('custom_smarttv_crunchyroll');
  });

  test(
    'play JoJo on SmartTV 4k via Roku ECP',
    async () => {
      const payload: Record<string, unknown> = {
        action: 'play',
        deviceName: DEVICE_NAME,
        query: QUERY,
      };

      if (DEVICE_IP) {
        payload.deviceIp = DEVICE_IP;
      }

      const result = await harness.executeCustomTool(
        'p1_custom',
        { action: 'invoke', x_aglit_tool_name: 'custom_smarttv_crunchyroll', payload },
        'root-agent'
      );

      expect(result.success).toBe(true);

      const parsed = parseToolResultJson(result);
      if (!parsed.success) {
        throw new Error(parsed.error || 'SmartTV tool returned success=false');
      }

      expect(parsed.action).toBe('play');
      expect(parsed.deviceIp).toBeTruthy();
      expect(parsed.query).toBe(QUERY);
    },
    120000
  );
});
