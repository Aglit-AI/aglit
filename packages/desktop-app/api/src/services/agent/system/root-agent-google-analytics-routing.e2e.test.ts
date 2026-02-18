/**
 * Root-agent E2E routing check for Google Analytics custom tool.
 *
 * Verifies that a natural GA-style query routes to:
 *   p1_custom -> invoke -> custom_web_google_analytics (payload.action="ask")
 *
 * Run with:
 *   npx tsx packages/desktop-app/api/src/services/agent/system/root-agent-google-analytics-routing.e2e.test.ts
 *
 * Optional env:
 *   AGLIT_E2E_GA_QUERY="How many users did we have yesterday?"
 *   AGLIT_E2E_GA_TIMEOUT_MS=90000
 */

import { TestHarness } from '@aglit-ai/testing';

const harness = new TestHarness();
const ROOT_AGENT_ID = 'root-agent';
const QUERY = (process.env.AGLIT_E2E_GA_QUERY || 'How many users did we have yesterday?').trim();
const TIMEOUT_MS = Math.max(30_000, Number(process.env.AGLIT_E2E_GA_TIMEOUT_MS || 90_000));

type StreamEvent = {
  type: string;
  data?: {
    toolName?: string;
    arguments?: Record<string, unknown>;
    id?: string;
    [key: string]: unknown;
  };
  [key: string]: unknown;
};

const parsePayloadAction = (args: Record<string, unknown> | undefined): string | null => {
  const payload = args?.payload;
  if (!payload) return null;
  if (typeof payload === 'object' && !Array.isArray(payload)) {
    const action = (payload as Record<string, unknown>).action;
    return typeof action === 'string' ? action : null;
  }
  if (typeof payload === 'string') {
    try {
      const parsed = JSON.parse(payload);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const action = (parsed as Record<string, unknown>).action;
        return typeof action === 'string' ? action : null;
      }
    } catch {
      return null;
    }
  }
  return null;
};

const isGoogleAnalyticsInvoke = (event: StreamEvent): boolean => {
  if (event.type !== 'tool_start') return false;
  const toolName = event.data?.toolName;
  const args = event.data?.arguments;
  if (toolName !== 'p1_custom') return false;
  if (args?.action !== 'invoke') return false;
  if (args?.x_aglit_tool_name !== 'custom_web_google_analytics') return false;
  const payloadAction = parsePayloadAction(args);
  return payloadAction === null || payloadAction === 'ask';
};

const summarizeRecentToolStarts = (events: StreamEvent[]): string[] =>
  events
    .filter(event => event.type === 'tool_start' && event.data?.toolName)
    .slice(-12)
    .map(event => {
      const args = event.data?.arguments || {};
      const action = typeof args.action === 'string' ? `action=${args.action}` : '';
      const tool =
        typeof args.x_aglit_tool_name === 'string' ? `tool=${args.x_aglit_tool_name}` : '';
      const payloadAction = parsePayloadAction(args);
      const payload = payloadAction ? `payload.action=${payloadAction}` : '';
      return [event.data?.toolName || 'unknown', action, tool, payload].filter(Boolean).join(' ');
    });

async function main(): Promise<void> {
  const sessionId = `ga-routing-${Date.now()}`;
  const events: StreamEvent[] = [];

  try {
    const available = await harness.ensureServerAvailable({ throwOnFailure: true });
    if (!available) {
      throw new Error('Desktop API server is unavailable');
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);

    const response = await fetch(`${harness.baseUrl}/chats/${ROOT_AGENT_ID}/stream`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      },
      body: JSON.stringify({
        query: QUERY,
        sessionId,
        autoApproveTools: true,
      }),
      signal: controller.signal,
    });

    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new Error(`HTTP ${response.status}: ${text}`);
    }

    const reader = response.body?.getReader();
    if (!reader) {
      throw new Error('Stream response has no body.');
    }

    const decoder = new TextDecoder();
    let buffer = '';
    let matched = false;

    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';

      for (const line of lines) {
        if (!line.startsWith('data: ')) continue;
        const jsonStr = line.slice(6).trim();
        if (!jsonStr || jsonStr === '[DONE]') continue;

        try {
          const event = JSON.parse(jsonStr) as StreamEvent;
          events.push(event);

          if (isGoogleAnalyticsInvoke(event)) {
            matched = true;
            break;
          }
        } catch {
          // Ignore malformed non-JSON chunks.
        }
      }

      if (matched) {
        try {
          await reader.cancel();
        } catch {
          // Ignore reader cancellation errors.
        }
        break;
      }
    }

    clearTimeout(timeout);

    if (!matched) {
      const recent = summarizeRecentToolStarts(events);
      throw new Error(
        [
          `Timed out after ${TIMEOUT_MS}ms waiting for custom_web_google_analytics invoke.`,
          `sessionId=${sessionId}`,
          `query=${JSON.stringify(QUERY)}`,
          `recentToolStarts=${recent.length > 0 ? recent.join(' | ') : '(none)'}`,
        ].join(' ')
      );
    }

    console.log(
      JSON.stringify(
        {
          success: true,
          sessionId,
          query: QUERY,
          matchedTool: 'custom_web_google_analytics',
          matchedAction: 'ask',
        },
        null,
        2
      )
    );
  } finally {
    await harness.cleanup();
  }
}

main().catch(error => {
  console.error(
    JSON.stringify(
      {
        success: false,
        error: error instanceof Error ? error.message : String(error),
      },
      null,
      2
    )
  );
  process.exit(1);
});
