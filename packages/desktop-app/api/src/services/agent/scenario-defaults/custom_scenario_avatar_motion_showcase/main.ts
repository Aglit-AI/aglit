#!/usr/bin/env -S npx ts-node
import { executeTool as execTool } from '@aglit-ai/sdk';

type DemoEmotion = 'neutral' | 'happy' | 'surprised' | 'thinking';
type DemoSpeakAction = 'wave' | 'dance' | 'celebrate' | 'greeting' | 'nod' | 'jump';

type DemoStep = {
  text: string;
  requestedAction: DemoSpeakAction;
  emotion: DemoEmotion;
  reason: string;
};

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

// Scenario scripts are executed from userData tool directories where XPC can stall.
// Force the SDK to use socket fallback unless explicitly overridden.
process.env.AGLIT_SDK_BYPASS_XPC = process.env.AGLIT_SDK_BYPASS_XPC || '1';
process.env.AGLIT_SDK_ALLOW_SOCKET_FALLBACK = process.env.AGLIT_SDK_ALLOW_SOCKET_FALLBACK || '1';

const serverPort =
  process.env.SERVER_PORT ||
  process.env.PORT ||
  process.env.AGLIT_SERVER_PORT ||
  process.env.AGLIT_DESKTOP_SERVER_PORT ||
  '49217';
const baseHost = process.env.AGLIT_HOST || '[::1]';
const candidateBaseUrls = [
  process.env.AGLIT_DESKTOP_BASE_URL,
  process.env.AGLIT_BASE_URL,
  process.env.AGLIT_API_URL,
  `http://${baseHost}:${serverPort}`,
  serverPort !== '49117' ? `http://${baseHost}:49117` : null,
].filter((value): value is string => !!value && typeof value === 'string');

const agentId = process.env.AGENT_ID || 'root-agent';
const apiKey =
  process.env.PUBLIC_CHAT_API_KEY ||
  process.env.AGLIT_CHAT_API_KEY ||
  process.env.AGLIT_API_KEY ||
  '';

const parsedContext = (() => {
  try {
    return process.env.CONTEXT ? JSON.parse(process.env.CONTEXT) : {};
  } catch {
    return {};
  }
})();

const scenarioSessionId = (() => {
  const fromEnv = process.env.SESSION_ID || process.env.SESSION;
  if (typeof fromEnv === 'string' && fromEnv.trim()) return fromEnv.trim();
  const fromContext =
    parsedContext && typeof parsedContext.sessionId === 'string' ? parsedContext.sessionId : null;
  if (fromContext && fromContext.trim()) return fromContext.trim();
  return 'scenario-avatar-motion-showcase';
})();

const pauseMs = (() => {
  const raw = process.env.PAUSE_MS || parsedContext.pauseMs;
  const parsed = raw ? Number.parseInt(String(raw), 10) : NaN;
  if (Number.isFinite(parsed) && parsed >= 250 && parsed <= 5000) return parsed;
  return 1100;
})();

const includeJumpExample = (() => {
  const raw = process.env.INCLUDE_JUMP_EXAMPLE ?? parsedContext.includeJumpExample;
  if (raw === undefined || raw === null) return true;
  if (typeof raw === 'boolean') return raw;
  return String(raw).toLowerCase() !== 'false';
})();

async function runTool(name: string, args: Record<string, unknown>, reason: string): Promise<any> {
  const requestId = `scenario-${Date.now().toString(36)}-${Math.random().toString(16).slice(2, 8)}`;
  const request: any = {
    jsonrpc: '2.0',
    id: requestId,
    params: {
      name,
      arguments: {
        reason,
        ...args,
        x_aglit_ai_tool_reason: reason,
      },
    },
    context: { agentId, sessionId: scenarioSessionId, userHidden: false },
    _meta: {
      sessionId: scenarioSessionId,
      conversationSessionId: scenarioSessionId,
      stream: false,
      source: 'scenario',
      hiddenFromConversation: false,
    },
  };

  let lastError: any;
  for (const baseUrl of candidateBaseUrls) {
    try {
      return await execTool({
        baseUrl,
        agentId,
        headers: apiKey ? { 'x-api-key': apiKey } : undefined,
        request,
        timeoutMs: 45000,
      });
    } catch (error) {
      lastError = error;
      console.warn(
        `Failed to run tool ${name} via ${baseUrl}:`,
        (error as Error)?.message || error
      );
    }
  }

  throw lastError || new Error(`No baseUrl succeeded for tool ${name}`);
}

async function speakStep(step: DemoStep): Promise<void> {
  await runTool(
    'p1_avatar',
    {
      action: 'speak',
      text: step.text,
      motion_engine: 'dip',
      dip_action: step.requestedAction,
      dip_emotion: step.emotion,
      use_cached: true,
    },
    step.reason
  );
}

async function run(): Promise<void> {
  console.log('\nAvatar motion showcase scenario starting...');
  console.log(`Session ID: ${scenarioSessionId}`);
  console.log(`Pause: ${pauseMs}ms`);

  const steps: DemoStep[] = [
    {
      text: 'Hello. I am feeling happy today.',
      requestedAction: 'wave',
      emotion: 'happy',
      reason: 'Avatar motion showcase: happy wave',
    },
    {
      text: 'Now I will do a quick dance.',
      requestedAction: 'dance',
      emotion: 'happy',
      reason: 'Avatar motion showcase: dance',
    },
    {
      text: 'I can also celebrate with surprise.',
      requestedAction: 'celebrate',
      emotion: 'surprised',
      reason: 'Avatar motion showcase: celebrate',
    },
  ];

  if (includeJumpExample) {
    steps.push({
      text: 'Please do a jump for the demo.',
      requestedAction: 'jump',
      emotion: 'happy',
      reason: 'Avatar motion showcase: jump',
    });
  }

  for (const step of steps) {
    await speakStep(step);
    await sleep(pauseMs);
  }

  await runTool(
    'p1_system',
    {
      action: 'respond_to_user',
      finalMessage:
        'Avatar motion showcase complete: tested motion_engine=dip with dip_action + dip_emotion using wave, dance, celebrate, and jump.',
      followUpSuggestions: ['Run it again', 'Skip jump example', 'Try different emotions'],
    },
    'Summarizing avatar motion showcase results'
  );

  console.log('Avatar motion showcase scenario complete.');
}

const keepAlive = setInterval(() => {}, 1000);
void run()
  .catch(error => {
    console.error('Avatar motion showcase failed:', (error as Error)?.message || error);
    process.exitCode = 1;
  })
  .finally(() => {
    clearInterval(keepAlive);
  });
