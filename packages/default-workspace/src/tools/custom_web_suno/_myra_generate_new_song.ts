import fs from 'node:fs';
import path from 'node:path';
import { TestHarness } from '@aglit-ai/testing';

const harness = new TestHarness();
const AGENT_ID = 'myra-personalization';
const TOOL_ID = 'custom_web_suno';
const KNOWN_OLD_ID = 'fa9e67e3-0300-4b22-903c-2ae82dfc0f10';

const stripExecutionIdSuffix = (text: string): string =>
  text.replace(/\n+\[Tool Execution ID: [^\]]+\]\s*$/, '');

const parseResult = (raw: any, fallbackResponse?: string): any => {
  const text =
    raw?.content?.find?.((entry: any) => entry?.type === 'text')?.text ?? fallbackResponse ?? '';
  const cleaned = stripExecutionIdSuffix(String(text || '')).trim();
  if (!cleaned) return raw ?? {};
  try {
    const parsed = JSON.parse(cleaned);
    if (
      parsed &&
      typeof parsed === 'object' &&
      parsed.result &&
      typeof parsed.result === 'object'
    ) {
      return parsed.result;
    }
    return parsed;
  } catch {
    return { response: cleaned };
  }
};

const invokeSuno = async (
  args: Record<string, unknown>,
  sessionId: string,
  timeout = 180_000
): Promise<any> => {
  console.log(`[myra-suno] invoke action=${String(args.action || '')} timeout=${timeout}`);
  const result = await harness.executeCustomTool(TOOL_ID as any, args as any, AGENT_ID, {
    timeout,
    sessionId,
  });
  if (!result.success) {
    throw new Error(result.error || `Tool failed: ${TOOL_ID}`);
  }
  return parseResult(result.rawResult, result.response);
};

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

const asAttachments = (value: any): string[] =>
  Array.isArray(value?.attachments)
    ? value.attachments.filter((entry: unknown): entry is string => typeof entry === 'string')
    : [];

const pickFreshAttachment = (attachments: string[]): string | undefined => {
  for (const file of attachments) {
    const name = path.basename(file);
    if (!name.includes(KNOWN_OLD_ID) && fs.existsSync(file)) return file;
  }
  return undefined;
};

async function main(): Promise<void> {
  const sessionId = `suno-myra-${Date.now().toString(36)}`;
  const title = `Myra Fresh ${Date.now().toString(36)}`;
  const lyrics = [
    'Neon heartbeats over quiet streets,',
    'Rain on windows keeps perfect beats,',
    'Hold this spark until the dawn,',
    'Sing it bright and carry on.',
  ].join('\n');
  const style = 'synth-pop with female vocal, 118 bpm, bright chorus, crisp modern mix';

  console.log(`[myra-suno] session=${sessionId} title=${title}`);
  const login = await invokeSuno(
    { action: 'login_with_google', loginTimeoutMs: 120000 },
    sessionId
  );
  const tabId = String(login?.tabId || '');
  if (!tabId) throw new Error(`login missing tabId: ${JSON.stringify(login)}`);
  console.log(`[myra-suno] login tabId=${tabId}`);

  const first = await invokeSuno(
    {
      action: 'send_message',
      prompt: 'Create one complete song with vocals.',
      lyrics,
      style,
      title,
      instrumental: false,
      generationTimeoutMs: 30000,
      downloadResultTimeoutMs: 10000,
      tabId,
    },
    sessionId
  );

  let found = pickFreshAttachment(asAttachments(first));
  let last = first;
  if (found) console.log(`[myra-suno] fresh attachment from first call: ${found}`);

  for (let i = 0; !found && i < 10; i += 1) {
    console.log(`[myra-suno] poll attempt=${i + 1}`);
    await sleep(15000);
    const poll = await invokeSuno(
      {
        action: 'send_message',
        waitForResultOnly: true,
        title,
        tabId,
        generationTimeoutMs: 15000,
        downloadResultTimeoutMs: 8000,
      },
      sessionId,
      120_000
    );
    last = poll;
    found = pickFreshAttachment(asAttachments(poll));
    if (found) console.log(`[myra-suno] fresh attachment from poll ${i + 1}: ${found}`);
  }

  console.log(
    JSON.stringify(
      {
        agentId: AGENT_ID,
        sessionId,
        tabId,
        title,
        first,
        last,
        downloadedPath: found || '',
      },
      null,
      2
    )
  );

  if (!found) {
    throw new Error('No fresh downloadable attachment yet (or only old asset id available).');
  }
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
