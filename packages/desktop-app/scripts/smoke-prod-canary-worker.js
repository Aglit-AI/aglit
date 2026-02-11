#!/usr/bin/env node

/**
 * Worker for smoke-prod-canary.js.
 *
 * Runs canary checks in a separate Node process against an already-running packaged app.
 * Required env:
 * - AGLIT_SDK_IPC_CONFIG_PATH
 * - AGLIT_SMOKE_USER_DATA_PATH (or AGLIT_USER_DATA_PATH)
 */

const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { spawn } = require('child_process');
const { createLocalClient, executeTool, closeLocalSdkIpcConnections } = require('@aglit-ai/sdk');

function fail(message) {
  console.error(`\n[smoke-prod-canary-worker] FAIL: ${message}`);
  try {
    closeLocalSdkIpcConnections();
  } catch {}
  process.exit(1);
}

function ok(message) {
  console.log(`[smoke-prod-canary-worker] OK: ${message}`);
}

function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

function fileExists(p) {
  try {
    return fs.existsSync(p);
  } catch {
    return false;
  }
}

function extractJsonText(result) {
  const content = result && Array.isArray(result.content) ? result.content : [];
  return content
    .filter(c => c && c.type === 'text' && typeof c.text === 'string')
    .map(c => c.text)
    .join('\n');
}

async function tryGenerateKokoroAudio({ resourcesRoot, modelDir, outputPath, text }) {
  if (process.platform !== 'darwin') {
    return false;
  }
  const helperPath = path.join(
    resourcesRoot,
    'app.asar.unpacked',
    'dist-electron',
    'desktop-app',
    'bin',
    'kokoro-tts-helper'
  );
  const metalDir = path.join(
    resourcesRoot,
    'app.asar.unpacked',
    'dist-electron',
    'desktop-app',
    'bin',
    'mlx-swift_Cmlx.bundle',
    'Contents',
    'Resources'
  );
  const modelPath = path.join(modelDir, 'kokoro-v1_0.safetensors');
  const voicesPath = path.join(modelDir, 'voices.npz');

  if (!fileExists(helperPath) || !fileExists(modelPath) || !fileExists(voicesPath)) {
    return false;
  }

  return await new Promise(resolve => {
    const child = spawn(helperPath, [], {
      cwd: fileExists(metalDir) ? metalDir : undefined,
      env: {
        ...process.env,
        KOKORO_MODEL_PATH: modelDir,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let settled = false;
    const done = ok => {
      if (settled) return;
      settled = true;
      try {
        child.kill('SIGTERM');
      } catch {}
      resolve(ok);
    };

    const timer = setTimeout(() => done(false), 120_000);
    const rl = readline.createInterface({ input: child.stdout });
    rl.on('line', line => {
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        return;
      }
      if (message && message.ready) {
        try {
          child.stdin.write(
            `${JSON.stringify({
              id: 'smoke-synth',
              text,
              output_path: outputPath,
              voice: 'am_adam:0.5+af_nicole:0.5',
              speed: 1.2,
              lang: 'en-us',
            })}\n`
          );
        } catch {
          clearTimeout(timer);
          done(false);
        }
        return;
      }
      if (message && message.id === 'smoke-synth') {
        clearTimeout(timer);
        if (!message.error && fileExists(outputPath)) {
          done(true);
        } else {
          done(false);
        }
        return;
      }
      if (message && message.error && message.id === 'init') {
        clearTimeout(timer);
        done(false);
      }
    });

    child.on('error', () => {
      clearTimeout(timer);
      done(false);
    });
    child.on('exit', () => {
      if (!settled) {
        clearTimeout(timer);
        done(fileExists(outputPath));
      }
    });
  });
}

async function main() {
  process.env.AGLIT_SDK_PERSISTENT_HELPER = process.env.AGLIT_SDK_PERSISTENT_HELPER || '0';
  const ipcConfigPath = (process.env.AGLIT_SDK_IPC_CONFIG_PATH || '').trim();
  if (!ipcConfigPath) {
    fail('AGLIT_SDK_IPC_CONFIG_PATH is required');
  }
  if (!fileExists(ipcConfigPath)) {
    fail(`IPC config path not found: ${ipcConfigPath}`);
  }

  const smokeUserData = (
    process.env.AGLIT_SMOKE_USER_DATA_PATH ||
    process.env.AGLIT_USER_DATA_PATH ||
    ''
  ).trim();
  if (!smokeUserData) {
    fail('AGLIT_SMOKE_USER_DATA_PATH or AGLIT_USER_DATA_PATH is required');
  }

  // Ensure SDK client uses the same IPC socket config produced by the packaged app.
  process.env.AGLIT_SDK_IPC_CONFIG_PATH = ipcConfigPath;
  process.env.AGLIT_SDK_XPC_ONLY = process.env.AGLIT_SDK_XPC_ONLY || '0';
  process.env.AGLIT_SDK_BYPASS_XPC = process.env.AGLIT_SDK_BYPASS_XPC || '1';

  const local = createLocalClient({ configPath: ipcConfigPath, timeoutMs: 120_000 });

  // Health check over IPC (verifies request routing without relying on loopback ports).
  await local.GET('/system/health');
  ok('IPC GET /system/health ok');

  const sessionId = `smoke-prod-canary-${Date.now()}`;
  const agentId = 'root-agent';

  // 1) Generate speech audio for STT validation.
  const speakText = `hello from smoke test ${Date.now()}`;
  const ttsOutDir = path.join(smokeUserData, 'smoke-artifacts');
  ensureDir(ttsOutDir);
  const ttsOutPath = path.join(ttsOutDir, `tts-${Date.now()}.wav`);
  const resourcesRoot = (process.env.AGLIT_SMOKE_APP_RESOURCES_ROOT || '').trim();
  let generatedByHelper = false;
  if (resourcesRoot) {
    ok(`starting Kokoro helper synthesis -> ${ttsOutPath}`);
    generatedByHelper = await tryGenerateKokoroAudio({
      resourcesRoot,
      modelDir: path.join(smokeUserData, 'models', 'kokoro'),
      outputPath: ttsOutPath,
      text: speakText,
    });
  }

  if (!generatedByHelper) {
    ok(`kokoro helper synthesis unavailable; falling back to p1_avatar speak -> ${ttsOutPath}`);
    const speak = await executeTool({
      agentId,
      timeoutMs: 600_000,
      request: {
        jsonrpc: '2.0',
        id: `smoke-avatar-speak-${Date.now()}`,
        params: {
          name: 'p1_avatar',
          arguments: {
            action: 'speak',
            text: speakText,
            force_file: true,
            output_path: ttsOutPath,
            x_aglit_ai_tool_reason: 'Smoke: validate TTS via p1_avatar speak (force_file)',
          },
        },
        context: { agentId, sessionId },
      },
    });
    const speakResult = speak.data && speak.data.result ? speak.data.result : null;
    if (!speakResult || speakResult.isError) {
      const text = speakResult ? extractJsonText(speakResult) : '';
      fail(`p1_avatar speak failed${text ? `: ${text.slice(0, 400)}` : ''}`);
    }
    ok('p1_avatar speak succeeded');
  } else {
    ok('kokoro helper synthesis succeeded');
  }

  if (!fileExists(ttsOutPath)) {
    const preview = extractJsonText(speakResult).slice(0, 400);
    fail(
      `p1_avatar speak did not produce expected output file at ${ttsOutPath}. output=${preview}`
    );
  }
  ok(`TTS audio file exists: ${ttsOutPath}`);

  // 2) STT via packaged app (Whisper) by transcribing the generated TTS audio.
  ok(`starting STT (p1_office transcribe) <- ${ttsOutPath}`);
  const transcribe = await executeTool({
    agentId,
    timeoutMs: 600_000,
    request: {
      jsonrpc: '2.0',
      id: `smoke-transcribe-${Date.now()}`,
      params: {
        name: 'p1_office',
        arguments: {
          tool: 'transcribe',
          action: 'file',
          args: {
            audio_path: ttsOutPath,
            model: process.env.AGLIT_STT_MODEL || 'turbo',
            diarize: false,
            live_stream: false,
            write_to_file: false,
            open_file: false,
            include_timestamps: false,
          },
          x_aglit_ai_tool_reason: 'Smoke: validate STT via p1_office transcribe (file mode)',
        },
      },
      context: { agentId, sessionId },
    },
  });
  const trResult = transcribe.data && transcribe.data.result ? transcribe.data.result : null;
  if (!trResult || trResult.isError) {
    const text = trResult ? extractJsonText(trResult) : '';
    fail(`p1_office transcribe failed${text ? `: ${text.slice(0, 400)}` : ''}`);
  }
  const trMeta =
    trResult && trResult._meta && typeof trResult._meta === 'object' ? trResult._meta : {};
  const trJson =
    trMeta && typeof trMeta.result === 'object' && trMeta.result ? trMeta.result : null;
  const transcriptText = trJson && typeof trJson.text === 'string' ? trJson.text : '';
  if (!transcriptText) {
    const preview = extractJsonText(trResult).slice(0, 400);
    fail(`transcription returned empty text. output=${preview}`);
  }
  if (!transcriptText.toLowerCase().includes('hello')) {
    fail(`transcription did not contain expected phrase. got="${transcriptText.slice(0, 120)}..."`);
  }
  ok('STT transcription returned text (contains "hello")');

  // 3) Custom tools: create a JS custom tool and execute it.
  ok('starting JS custom tool canary (create -> write files -> execute)');
  const nonce = `${Date.now()}_${Math.random().toString(16).slice(2)}`
    .replace(/[^a-z0-9_]/gi, '')
    .toLowerCase();
  const toolId = `custom_prod_canary_js_${nonce}`;

  await local.POST('/user/tools', {
    body: {
      tool: {
        id: toolId,
        name: `Prod Canary JS ${new Date().toISOString()}`,
        description:
          'Smoke canary tool (JS) - validates prod custom tool runner + nested SDK tool calls.',
        categories: ['Shell'],
        type: 'script',
        providerId: 'custom',
        body: {
          kind: 'code',
          filePath: 'main.js',
          language: 'javascript',
          documentation: 'Created by smoke-prod-canary-worker.js',
        },
        inputSchema: { type: 'object', properties: {} },
        outputSchema: { type: 'object', properties: {} },
      },
      testCases: [],
    },
  });
  ok(`created custom tool: ${toolId}`);

  const toolMetadata = {
    entryPoint: 'main.js',
    language: 'javascript',
  };
  const toolScript = `const { createLocalClient } = require('@aglit-ai/sdk');

(async () => {
  process.env.AGLIT_SDK_BYPASS_XPC = '1';
  process.env.AGLIT_SDK_PERSISTENT_HELPER = '0';
  const local = createLocalClient({ timeoutMs: 20_000 });
  await local.GET('/system/health');
  const nestedOk = true;
  console.log('CANARY_CUSTOM_TOOL_OK');
  console.log(JSON.stringify({ nestedOk }, null, 2));
  if (!nestedOk) process.exit(2);
  process.exit(0);
})().catch(err => {
  console.error('CANARY_CUSTOM_TOOL_FAIL');
  console.error(err && err.stack ? err.stack : String(err));
  process.exit(1);
});`;

  await local.POST('/system/write-tool-file', {
    body: {
      toolId,
      filePath: 'metadata.json',
      content: JSON.stringify(toolMetadata, null, 2),
      makeExecutable: false,
    },
  });
  await local.POST('/system/write-tool-file', {
    body: {
      toolId,
      filePath: 'main.js',
      content: toolScript,
      makeExecutable: true,
    },
  });
  ok('wrote JS custom tool files');

  const execToolRes = await executeTool({
    agentId,
    timeoutMs: 300_000,
    request: {
      jsonrpc: '2.0',
      id: `smoke-exec-custom-${Date.now()}`,
      params: {
        name: toolId,
        arguments: {
          x_aglit_ai_tool_reason: 'Smoke: execute JS custom tool (prod canary)',
        },
      },
      context: { agentId, sessionId },
    },
  });
  const execResult = execToolRes.data && execToolRes.data.result ? execToolRes.data.result : null;
  if (!execResult || execResult.isError) {
    const text = execResult ? extractJsonText(execResult) : '';
    fail(`custom tool execution failed${text ? `: ${text.slice(0, 400)}` : ''}`);
  }
  const execText = extractJsonText(execResult);
  if (!execText.includes('CANARY_CUSTOM_TOOL_OK')) {
    fail(`custom tool output missing sentinel. output="${execText.slice(0, 400)}"`);
  }
  ok('JS custom tool executed and nested SDK tool call succeeded');

  // Cleanup custom tool (best-effort).
  try {
    await local.DELETE('/user/tools/{toolId}', { params: { path: { toolId } } });
    ok(`deleted custom tool: ${toolId}`);
  } catch (error) {
    console.warn(
      `[smoke-prod-canary-worker] WARN: failed to delete tool ${toolId}: ${error?.message || error}`
    );
  }

  ok('PASS');
  try {
    closeLocalSdkIpcConnections();
  } catch {}
  process.exit(0);
}

main().catch(err => fail(err && err.stack ? err.stack : String(err)));
