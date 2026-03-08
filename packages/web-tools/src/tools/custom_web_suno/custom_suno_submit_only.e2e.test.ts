/**
 * Focused E2E smoke for custom_web_suno submit behavior.
 *
 * Goal: verify the tool actually populates the create form and presses
 * Suno's real submit button instead of a workspace-management button.
 *
 * Run with:
 *   npx tsx packages/web-tools/src/tools/custom_web_suno/custom_suno_submit_only.e2e.test.ts
 *
 * Optional:
 *   SUNO_WINDOW_ID=<existing logged-in Suno window id>
 */

import { TestHarness } from '@aglit-ai/testing';

const harness = new TestHarness();
const TOOL_TIMEOUT_MS = 90_000;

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
  const parsed = JSON.parse(stripExecutionIdSuffix(textToParse));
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

function normalizeParsedResult(parsed: any): any {
  if (typeof parsed !== 'string') {
    return parsed;
  }
  const direct = stripExecutionIdSuffix(parsed);
  try {
    return JSON.parse(direct);
  } catch {
    const withoutTruncationNotice = direct.replace(
      /\n\.\.\. \[Output truncated[^\n]*\]\n\n.*Full output:[^\n]*\s*$/,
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
  return normalizeParsedResult(typeof value === 'string' ? stripExecutionIdSuffix(value) : value);
}

async function invokeTool(agentId: string, payload: Record<string, unknown>) {
  const result = await harness.executeCustomTool(
    'p1_custom',
    { action: 'invoke', x_aglit_tool_name: 'custom_web_suno', payload },
    agentId,
    { timeout: TOOL_TIMEOUT_MS }
  );

  if (!result.success) {
    throw new Error(result.error || 'Invoke failed');
  }

  const parsed = normalizeParsedResult(parseToolResultJson(result));
  const parsedResult = unwrapNestedResult(parsed);
  if (parsedResult?.success === false) {
    const errorText =
      typeof parsedResult?.error === 'string' ? parsedResult.error : 'Unknown error';
    throw new Error(errorText);
  }
  return parsedResult;
}

function readSubmitPayload(result: any): Record<string, unknown> {
  const data = result?.data;
  if (data && typeof data === 'object') {
    if (typeof (data as any).submitResult === 'string') {
      try {
        const parsed = JSON.parse((data as any).submitResult);
        if (parsed && typeof parsed === 'object') {
          return parsed as Record<string, unknown>;
        }
      } catch {
        // fall through
      }
    }
    if ((data as any).submitResult && typeof (data as any).submitResult === 'object') {
      return (data as any).submitResult as Record<string, unknown>;
    }
    return data as Record<string, unknown>;
  }
  return {};
}

async function main() {
  console.log('custom_web_suno submit-only E2E');
  console.log('='.repeat(44));

  const available = await harness.ensureServerAvailable({ attempts: 10, delayMs: 1000 });
  if (!available) {
    console.error('Server not available. Start with "pnpm run dev".');
    await harness.cleanup();
    process.exit(1);
  }

  const agent = await harness.createTestAgent({
    name: 'custom_suno_submit_e2e',
    toolIds: ['p1_custom', 'p1_browser', 'p1_desktop', 'p1_file', 'p1_system'],
    hidden: true,
  });

  try {
    const windowId = process.env.SUNO_WINDOW_ID?.trim();

    const payload: Record<string, unknown> = {
      action: 'generate_song',
      title: `Submit Check ${Date.now()}`,
      style: 'intimate acoustic folk, fingerpicked guitar, warm close vocals',
      prompt: `Submit regression check ${Date.now()}: turn this article-grounded concept into a gentle acoustic folk song`,
      lyrics:
        'Verse 1\nHold the noise outside tonight\nLet the room stay small and kind\n\nChorus\nWe can set the anger down\nWe can breathe before the dawn',
      waitMs: 800,
    };
    if (windowId) {
      payload.windowId = windowId;
    }

    const result = await invokeTool(agent.id, payload);

    const submit = readSubmitPayload(result);
    const submitted = submit.submitted === true;
    const promptSet = submit.promptSet === true;
    const lyricsSet = submit.lyricsSet === true;
    const styleSet = submit.styleSet === true;
    const titleSet = submit.titleSet === true;
    const badSubmitLabel =
      typeof submit.submitButtonText === 'string'
        ? /workspace/i.test(String(submit.submitButtonText))
        : false;

    if (!submitted) {
      console.log('submit payload:', JSON.stringify(submit, null, 2));
      throw new Error('Submit button was not clicked (submitted !== true).');
    }
    if (!promptSet || !lyricsSet || !styleSet || !titleSet) {
      console.log('submit payload:', JSON.stringify(submit, null, 2));
      throw new Error(
        `Expected prompt/lyrics/style/title to all be set but got prompt=${String(promptSet)} lyrics=${String(lyricsSet)} style=${String(styleSet)} title=${String(titleSet)}.`
      );
    }
    if (badSubmitLabel) {
      console.log('submit payload:', JSON.stringify(submit, null, 2));
      throw new Error(`Submit hit the wrong button: ${String(submit.submitButtonText)}`);
    }

    console.log(`submitted: ${String(submitted)}`);
    console.log(`promptSet: ${String(promptSet)}`);
    console.log(`lyricsSet: ${String(lyricsSet)}`);
    console.log(`styleSet: ${String(styleSet)}`);
    console.log(`titleSet: ${String(titleSet)}`);
    console.log(`submitButtonText: ${String(submit.submitButtonText || '')}`);
    console.log('submit-only regression check passed');

    await harness.cleanup();
    process.exit(0);
  } catch (error) {
    const errorText = error instanceof Error ? error.message : String(error);
    if (
      errorText.includes('not_logged_in_or_blocked') ||
      errorText.toLowerCase().includes('suno login required') ||
      errorText.toLowerCase().includes('login_button_visible')
    ) {
      console.log('skipped: Suno login is required in the current browser profile');
      await harness.cleanup();
      process.exit(0);
    }
    console.error('FAIL:', errorText);
    await harness.cleanup();
    process.exit(1);
  }
}

main().catch(async error => {
  console.error('Fatal:', error instanceof Error ? error.message : String(error));
  await harness.cleanup();
  process.exit(1);
});
