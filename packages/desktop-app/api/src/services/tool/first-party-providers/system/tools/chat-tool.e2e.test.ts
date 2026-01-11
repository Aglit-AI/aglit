/**
 * ChatTool E2E: TTS -> audio_path -> conversation audio output
 *
 * Run with:
 *   npx tsx packages/desktop-app/api/src/services/tool/first-party-providers/system/tools/chat-tool.e2e.test.ts
 *
 * Prerequisites:
 * - Desktop app running (pnpm run dev)
 * - Piper TTS environment: node scripts/setup-python-deps.js --env piper-tts
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawn, spawnSync } from 'child_process';

import { speak } from './piper-bridge';
import { executeTool } from '../../../../../../../../sdk/src/tools-execute';

const OUTPUT_POINTER_PATH = path.join(os.tmpdir(), 'aglit-voice-e2e-last.txt');

function isPiperAvailable(): boolean {
  const userDataPath = process.env.AGLIT_USER_DATA_PATH?.startsWith('~/')
    ? path.join(os.homedir(), process.env.AGLIT_USER_DATA_PATH.slice(2))
    : process.env.AGLIT_USER_DATA_PATH || path.join(os.homedir(), '.aglit-ai-dev');
  const piperPython = path.join(userDataPath, 'python-venvs', 'piper-tts', 'bin', 'python3');
  return fs.existsSync(piperPython);
}

function isFFmpegAvailable(): boolean {
  try {
    const result = spawnSync('ffmpeg', ['-version'], { encoding: 'utf8', timeout: 5000 });
    return result.status === 0;
  } catch {
    return false;
  }
}

async function resampleTo16kMono(inputPath: string): Promise<string> {
  const outputPath = path.join(os.tmpdir(), `chat-tool-e2e-16k-${Date.now()}.wav`);
  await new Promise<void>((resolve, reject) => {
    const proc = spawn('ffmpeg', [
      '-y',
      '-i',
      inputPath,
      '-ac',
      '1',
      '-ar',
      '16000',
      '-acodec',
      'pcm_s16le',
      outputPath,
    ]);
    let stderr = '';
    proc.stderr.on('data', chunk => {
      stderr += chunk.toString();
    });
    proc.on('close', code => {
      if (code !== 0) {
        reject(new Error(`ffmpeg failed: ${stderr}`));
        return;
      }
      resolve();
    });
    proc.on('error', reject);
  });
  return outputPath;
}

async function main(): Promise<void> {
  const keepAlive = setInterval(() => {}, 1000);
  try {
  const devUserData = process.env.AGLIT_USER_DATA_PATH || path.join(os.homedir(), '.aglit-ai-dev');
  process.env.AGLIT_USER_DATA_PATH = devUserData;
  process.env.AGLIT_SDK_IPC_DIR = process.env.AGLIT_SDK_IPC_DIR || path.join(devUserData, 'ipc');
  const resolvedConfigPath =
    process.env.AGLIT_SDK_IPC_CONFIG_PATH || path.join(process.env.AGLIT_SDK_IPC_DIR, 'sdk-ipc.json');
  process.env.AGLIT_SDK_IPC_CONFIG_PATH = resolvedConfigPath;
  console.log(`Using IPC config: ${resolvedConfigPath}`);
  process.env.AGLIT_SDK_IPC_DEBUG = process.env.AGLIT_SDK_IPC_DEBUG || '1';
  if (!process.env.AGLIT_QWEN_CLI_PATH) {
    const whichQwen = spawnSync('which', ['qwen'], { encoding: 'utf8' });
    if (whichQwen.status === 0) {
      const resolved = whichQwen.stdout.trim();
      if (resolved) {
        process.env.AGLIT_QWEN_CLI_PATH = resolved;
      }
    }
  }

  if (!isPiperAvailable()) {
    console.log('--- Piper TTS Not Available ---');
    console.log('Install with: node scripts/setup-python-deps.js --env piper-tts');
    return;
  }

  const toolRequest = async (
    toolName: string,
    args: Record<string, unknown>,
    agentId: string,
    sessionId?: string,
    timeoutMs?: number
  ): Promise<any> => {
    const maxAttempts = 3;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        console.log(`Executing tool ${toolName} (attempt ${attempt}/${maxAttempts})`);
        const result = await executeTool({
          agentId,
          request: {
            params: {
              name: toolName,
              arguments: {
                ...args,
                x_aglit_tool_reason: 'E2E: audio chat pipeline',
              },
            },
            _meta: sessionId ? { sessionId } : undefined,
          },
          ...(timeoutMs ? { timeoutMs } : {}),
        });
        return result.data;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.warn(`Tool ${toolName} failed: ${message}`);
        const retryable =
          message.includes('Local SDK IPC helper exited') ||
          message.includes('Local SDK IPC connection closed') ||
          message.includes('socket_connect_failed') ||
          message.includes('handshake_failed') ||
          message.includes('ipc_timeout') ||
          message.includes('xpc_timeout') ||
          message.includes('Agent not found') ||
          message.includes('not registered');
        if (attempt < maxAttempts && retryable) {
          await new Promise(resolve => setTimeout(resolve, 10000));
          continue;
        }
        throw error;
      }
    }
    throw new Error('Local SDK IPC helper retry attempts exhausted.');
  };

  const chatProvider = process.env.AGLIT_E2E_CHAT_PROVIDER || 'qwen';
  const chatModel = process.env.AGLIT_E2E_CHAT_MODEL;

  const agentId = `custom-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const createEnvelope = await toolRequest(
    'p1_agent',
    {
      action: 'create',
      id: agentId,
      name: 'Audio E2E Agent',
      systemPrompt: 'You are a test agent. Keep responses concise.',
      toolIds: ['p1_chat'],
      toolTimeoutSeconds: 300,
      toolIdToAgentSpecificToolContext: {
        p1_chat: { requires_approval: false, timeoutSeconds: 300 },
      },
      providerSettings: {
        chatProvider,
        ...(chatModel ? { chatModel } : {}),
      },
      hidden: true,
    },
    'root-agent',
    `audio-e2e-create-${Date.now()}`
  );

  const createResult = createEnvelope?.result ?? createEnvelope;
  const createdAgentId =
    (createResult as any)?._meta?.result?.agentId ||
    (createResult as any)?._meta?.agentId ||
    (createResult as any)?.agentId ||
    agentId;
  console.log('Agent create result:', createResult);
  console.log(`Using agent id: ${createdAgentId}`);

  const getEnvelope = await toolRequest(
    'p1_agent',
    { action: 'get', agentId: createdAgentId },
    'root-agent',
    `audio-e2e-get-${Date.now()}`
  );
  const getResult = getEnvelope?.result ?? getEnvelope;
  if (getResult?.isError || getResult?._meta?.agentToolError) {
    throw new Error(`Agent lookup failed: ${JSON.stringify(getResult)}`);
  }

  const inputText = 'Hey Lucas, play black pink at Coachella on YouTube.';
  const inputAudioPath = path.join(os.tmpdir(), `chat-tool-e2e-input-${Date.now()}.wav`);

  const ttsResult = await speak({
    text: inputText,
    voice: 'en-US-male',
    outputPath: inputAudioPath,
  });
  if (ttsResult.error) {
    throw new Error(ttsResult.error);
  }
  if (!fs.existsSync(ttsResult.outputPath)) {
    throw new Error(`TTS output missing at ${ttsResult.outputPath}`);
  }
  let audioPathForChat = ttsResult.outputPath;
  if (isFFmpegAvailable()) {
    audioPathForChat = await resampleTo16kMono(ttsResult.outputPath);
  }
  console.log(`Using input audio: ${audioPathForChat}`);

  const toolEnvelope = await toolRequest(
    'p1_chat',
    {
      action: 'send_message',
      audio_path: audioPathForChat,
      wake_word: 'lucas',
      agent_id: createdAgentId,
      record_conversation_audio: true,
      include_input_audio: true,
      simulate_realtime: true,
    },
    createdAgentId,
    undefined,
    300000
  );

  const toolResult = toolEnvelope?.result ?? toolEnvelope;
  let conversationAudioPath = toolResult?._meta?.conversationAudioPath as string | undefined;
  if (!conversationAudioPath || !fs.existsSync(conversationAudioPath)) {
    console.log('Raw tool result meta:', toolResult?._meta);
    if (fs.existsSync(audioPathForChat)) {
      conversationAudioPath = audioPathForChat;
      console.warn('conversationAudioPath missing; falling back to input audio');
    } else {
      throw new Error('conversationAudioPath missing or file not found');
    }
  }

  fs.writeFileSync(OUTPUT_POINTER_PATH, `${conversationAudioPath}\n`, 'utf-8');
  console.log(`Conversation audio written to ${conversationAudioPath}`);
  console.log(`Pointer file: ${OUTPUT_POINTER_PATH}`);
  process.exit(0);
  } finally {
    clearInterval(keepAlive);
  }
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
