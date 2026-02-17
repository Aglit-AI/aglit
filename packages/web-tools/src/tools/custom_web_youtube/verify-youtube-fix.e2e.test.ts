import { TestHarness } from '@aglit-ai/testing';

const harness = new TestHarness();

function stripExecutionIdSuffix(text: string): string {
  return text.replace(/\n\n\[Tool Execution ID: [^\]]+\]$/, '');
}

function parseToolResponse(result: { response?: string }): any {
  const responseText = result.response ?? '';
  const cleaned = stripExecutionIdSuffix(responseText);
  const parsed = JSON.parse(cleaned);
  if (typeof parsed === 'string') {
    const trimmed = stripExecutionIdSuffix(parsed);
    try {
      return JSON.parse(trimmed);
    } catch {
      return trimmed;
    }
  }
  return parsed;
}

describe('custom_web_youtube transcription fix', () => {
  let serverAvailable = false;

  beforeAll(async () => {
    serverAvailable = await harness.ensureServerAvailable();
  }, 60000);

  it('extracts a transcription via video ID', async () => {
    if (!serverAvailable) {
      console.warn('Server not available. Start with "pnpm run dev" to run E2E tests.');
      return;
    }

    const toolResult = await harness.executeCustomTool(
      'custom_web_youtube',
      {
        action: 'get_transcription',
        videoId: 'pHJIhxZEoxg',
        waitMs: 2000,
      },
      'root-agent',
      { timeout: 120000 }
    );

    expect(toolResult?.success).toBe(true);

    const parsed = parseToolResponse(toolResult);
    expect(parsed?.success).toBe(true);
    expect(Array.isArray(parsed?.data?.transcription)).toBe(true);
    expect(parsed?.data?.transcription?.length ?? 0).toBeGreaterThan(0);
  }, 120000);
});
