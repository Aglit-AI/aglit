#!/usr/bin/env node

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function getDefaultUserDataPath() {
  const override = process.env.AGLIT_USER_DATA_PATH && process.env.AGLIT_USER_DATA_PATH.trim();
  if (override) return override;
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'Aglit AI (Dev)');
  }
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    return path.join(appData, 'Aglit AI (Dev)');
  }
  return path.join(os.homedir(), '.config', 'Aglit AI (Dev)');
}

function parseArgs(argv) {
  const args = {
    agent: 'root-agent',
    session: null,
    recent: 10,
    all: false,
    userDataPath: null,
    watch: false,
    intervalSec: 20,
    meshyGoal: false,
    requirePr: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--agent' && argv[i + 1]) {
      args.agent = argv[i + 1];
      i += 1;
    } else if (token === '--session' && argv[i + 1]) {
      args.session = argv[i + 1];
      i += 1;
    } else if (token === '--recent' && argv[i + 1]) {
      const value = Number(argv[i + 1]);
      args.recent = Number.isFinite(value) && value > 0 ? Math.floor(value) : 10;
      i += 1;
    } else if (token === '--all') {
      args.all = true;
    } else if (token === '--userDataPath' && argv[i + 1]) {
      args.userDataPath = argv[i + 1];
      i += 1;
    } else if (token === '--watch') {
      args.watch = true;
    } else if (token === '--interval' && argv[i + 1]) {
      const value = Number(argv[i + 1]);
      args.intervalSec = Number.isFinite(value) && value > 0 ? Math.floor(value) : 20;
      i += 1;
    } else if (token === '--meshy-goal') {
      args.meshyGoal = true;
    } else if (token === '--require-pr') {
      args.requirePr = true;
    }
  }
  return args;
}

function safeReadDir(targetPath) {
  try {
    return fs.readdirSync(targetPath, { withFileTypes: true });
  } catch {
    return [];
  }
}

function safeReadFile(targetPath) {
  try {
    return fs.readFileSync(targetPath, 'utf8');
  } catch {
    return null;
  }
}

function parseJsonLines(filePath) {
  const raw = safeReadFile(filePath);
  if (!raw) return [];
  const lines = raw.split('\n').filter(Boolean);
  const parsed = [];
  for (const line of lines) {
    try {
      parsed.push(JSON.parse(line));
    } catch {
      // ignore malformed lines
    }
  }
  return parsed;
}

function parseJsonFile(filePath) {
  const raw = safeReadFile(filePath);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function listSessionIds(sessionsRoot, args) {
  const entries = safeReadDir(sessionsRoot)
    .filter(entry => entry.isDirectory())
    .map(entry => {
      const fullPath = path.join(sessionsRoot, entry.name);
      let mtimeMs = 0;
      try {
        mtimeMs = fs.statSync(fullPath).mtimeMs;
      } catch {
        mtimeMs = 0;
      }
      return { id: entry.name, mtimeMs };
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs);

  if (args.session) {
    return entries.filter(entry => entry.id === args.session).map(entry => entry.id);
  }

  const filtered = args.all
    ? entries
    : entries.filter(entry => entry.id.startsWith('delegated-') || entry.id.startsWith('create-chat-canary-'));
  return filtered.slice(0, args.recent).map(entry => entry.id);
}

function summarizeConversation(messages) {
  let respondToUserCount = 0;
  let providerErrorCount = 0;
  let pendingTodoGuardCount = 0;
  let finalAssistant = '';
  let finalAssistantHasVideoPath = false;
  for (const msg of messages) {
    if (msg && msg.role === 'assistant' && typeof msg.content === 'string') {
      finalAssistant = msg.content;
      if (/\.(mp4|mov|webm|gif)\b/i.test(msg.content)) {
        finalAssistantHasVideoPath = true;
      }
      if (msg.metadata && msg.metadata.providerEventType === 'provider_error') {
        providerErrorCount += 1;
      }
    }
    if (msg && msg.role === 'tool' && msg.tool_name === 'p1_system' && msg.arguments) {
      if (msg.arguments.action === 'respond_to_user') {
        respondToUserCount += 1;
      }
    }
    if (msg && msg.role === 'tool' && msg.tool_name === 'p1_system' && msg.is_error === true) {
      const text = typeof msg.content === 'string' ? msg.content.toLowerCase() : '';
      if (text.includes('todos must be completed') || text.includes('todo')) {
        pendingTodoGuardCount += 1;
      }
    }
  }
  return {
    respondToUserCount,
    providerErrorCount,
    pendingTodoGuardCount,
    finalAssistant,
    finalAssistantHasVideoPath,
  };
}

function summarizeToolUse(toolUseDir) {
  const entries = safeReadDir(toolUseDir)
    .filter(entry => entry.isFile() && entry.name.endsWith('.json'))
    .map(entry => entry.name)
    .sort();

  const summary = {
    toolCallCount: 0,
    errorCount: 0,
    p1CodeLaunchCount: 0,
    p1CodeProviders: new Set(),
    hasBuildCommand: false,
    hasTestCommand: false,
    hasValidationRun: false,
    meshyCreateInvokeCount: 0,
    meshyTextureInvokeCount: 0,
    meshyCreateSuccessCount: 0,
    meshyTextureSuccessCount: 0,
    recordingStartCount: 0,
    recordingStopCount: 0,
    recordingStopSuccessCount: 0,
    hasPrCreateCommand: false,
    hasGitPushCommand: false,
  };

  for (const fileName of entries) {
    const parsed = parseJsonFile(path.join(toolUseDir, fileName));
    if (!parsed || typeof parsed !== 'object') continue;
    summary.toolCallCount += 1;
    const isError = parsed.isError === true || parsed.response?.isError === true;
    if (isError) summary.errorCount += 1;

    const toolName = parsed.request?.toolName;
    const args = parsed.request?.arguments || {};
    const provider = parsed.metadata?.provider;
    const action = args.action;

    if (toolName === 'p1_code' && action === 'launch') {
      summary.p1CodeLaunchCount += 1;
      if (typeof args.provider === 'string') {
        summary.p1CodeProviders.add(args.provider);
      } else if (typeof provider === 'string') {
        summary.p1CodeProviders.add(provider);
      }
    }

    if (toolName === 'p1_terminal') {
      const command = typeof args.command === 'string' ? args.command.toLowerCase() : '';
      if (command) {
        if (
          /(^|\s)(pnpm|npm|yarn|bun)\b/.test(command) &&
          /\b(build|type-check|tsc|compile)\b/.test(command)
        ) {
          summary.hasBuildCommand = true;
        }
        if (/\b(jest|vitest|playwright|cypress)\b/.test(command) || /\btest\b/.test(command)) {
          summary.hasTestCommand = true;
        }
        if (/\bgh\s+pr\s+create\b/.test(command)) {
          summary.hasPrCreateCommand = true;
        }
        if (/\bgit\s+push\b/.test(command)) {
          summary.hasGitPushCommand = true;
        }
      }
    }

    if (toolName === 'p1_custom') {
      const customAction = typeof args.action === 'string' ? args.action.toLowerCase() : '';
      if (customAction === 'invoke') {
        summary.hasValidationRun = true;
        const customToolName = String(args.x_aglit_tool_name || '').trim();
        const payloadAction = String(args.payload?.action || '').trim();
        if (customToolName === 'custom_web_meshy_ai') {
          if (payloadAction === 'create_3d_from_image') summary.meshyCreateInvokeCount += 1;
          if (payloadAction === 'texture_with_images') summary.meshyTextureInvokeCount += 1;
        }
      }

      const text = typeof parsed.response?.content?.[0]?.text === 'string'
        ? parsed.response.content[0].text
        : typeof parsed.response?.content === 'string'
          ? parsed.response.content
          : typeof parsed.response?.result === 'string'
            ? parsed.response.result
            : typeof parsed.response?.result === 'object'
              ? JSON.stringify(parsed.response.result)
              : '';
      if (text) {
        if (text.includes('"action":"create_3d_from_image"') && text.includes('"success":true')) {
          summary.meshyCreateSuccessCount += 1;
        }
        if (text.includes('"action":"texture_with_images"') && text.includes('"success":true')) {
          summary.meshyTextureSuccessCount += 1;
        }
      }
    }

    if (toolName === 'p1_desktop' && action === 'start_recording') {
      summary.recordingStartCount += 1;
    }
    if (toolName === 'p1_desktop' && action === 'stop_recording') {
      summary.recordingStopCount += 1;
      if (!isError) {
        summary.recordingStopSuccessCount += 1;
      }
    }
  }

  return summary;
}

function evaluateSession(conversationSummary, toolSummary, args) {
  const gaps = [];
  if (toolSummary.p1CodeLaunchCount === 0) gaps.push('no p1_code launch');
  if (!toolSummary.hasBuildCommand) gaps.push('no build/typecheck command detected');
  if (!toolSummary.hasTestCommand) gaps.push('no test command detected');
  if (!toolSummary.hasValidationRun) gaps.push('no p1_custom validation run detected');
  if (conversationSummary.respondToUserCount === 0) gaps.push('no respond_to_user');
  if (toolSummary.recordingStartCount === 0 || toolSummary.recordingStopSuccessCount === 0) {
    gaps.push('no successful recording proof');
  }
  if (args.meshyGoal) {
    if (toolSummary.meshyCreateSuccessCount === 0) {
      gaps.push('meshy goal missing: create_3d_from_image success');
    }
    if (toolSummary.meshyTextureSuccessCount === 0) {
      gaps.push('meshy goal missing: texture_with_images success');
    }
  }
  if (args.requirePr) {
    if (!toolSummary.hasGitPushCommand) gaps.push('no git push command detected');
    if (!toolSummary.hasPrCreateCommand) gaps.push('no gh pr create command detected');
    if (!conversationSummary.finalAssistantHasVideoPath) {
      gaps.push('no video path mentioned in final assistant summary');
    }
  }

  let verdict = 'PASS';
  if (gaps.length > 0) verdict = 'WARN';
  if (conversationSummary.providerErrorCount > 0 || toolSummary.errorCount > 0) verdict = 'WARN';
  if (conversationSummary.respondToUserCount === 0 && toolSummary.errorCount > 0) verdict = 'FAIL';

  return { verdict, gaps };
}

function truncate(text, max = 220) {
  if (!text) return '';
  const compact = text.replace(/\s+/g, ' ').trim();
  return compact.length <= max ? compact : `${compact.slice(0, max - 3)}...`;
}

function runOnce(args) {
  const userDataPath = args.userDataPath || getDefaultUserDataPath();
  const sessionsRoot = path.join(userDataPath, 'agents', args.agent, 'sessions');

  if (!fs.existsSync(sessionsRoot)) {
    console.error(`sessions path not found: ${sessionsRoot}`);
    throw new Error(`sessions path not found: ${sessionsRoot}`);
  }

  const sessionIds = listSessionIds(sessionsRoot, args);
  if (sessionIds.length === 0) {
    console.log('no sessions matched filter');
    return false;
  }

  console.log(`monitoring ${sessionIds.length} session(s) under ${sessionsRoot}`);
  console.log('');

  for (const sessionId of sessionIds) {
    const sessionDir = path.join(sessionsRoot, sessionId);
    const conversationPath = path.join(sessionDir, 'conversation.jsonl');
    const toolUseDir = path.join(sessionDir, 'tool-use');
    const messages = parseJsonLines(conversationPath);
    const conversationSummary = summarizeConversation(messages);
    const toolSummary = summarizeToolUse(toolUseDir);
    const evaluation = evaluateSession(conversationSummary, toolSummary, args);

    const providers = Array.from(toolSummary.p1CodeProviders).join(', ') || '-';
    console.log(`[${evaluation.verdict}] ${sessionId}`);
    console.log(
      `  p1_code_launches=${toolSummary.p1CodeLaunchCount} providers=${providers} tool_calls=${toolSummary.toolCallCount} tool_errors=${toolSummary.errorCount}`
    );
    console.log(
      `  build=${toolSummary.hasBuildCommand ? 'yes' : 'no'} tests=${toolSummary.hasTestCommand ? 'yes' : 'no'} validation=${toolSummary.hasValidationRun ? 'yes' : 'no'} respond_to_user=${conversationSummary.respondToUserCount}`
    );
    console.log(
      `  meshy=create invoke:${toolSummary.meshyCreateInvokeCount} success:${toolSummary.meshyCreateSuccessCount} texture invoke:${toolSummary.meshyTextureInvokeCount} success:${toolSummary.meshyTextureSuccessCount}`
    );
    console.log(
      `  recording=start:${toolSummary.recordingStartCount} stop:${toolSummary.recordingStopCount} stop_ok:${toolSummary.recordingStopSuccessCount} provider_errors=${conversationSummary.providerErrorCount}`
    );
    console.log(
      `  pr=git_push:${toolSummary.hasGitPushCommand ? 'yes' : 'no'} gh_pr_create:${toolSummary.hasPrCreateCommand ? 'yes' : 'no'} final_video_path:${conversationSummary.finalAssistantHasVideoPath ? 'yes' : 'no'}`
    );
    if (evaluation.gaps.length > 0) {
      console.log(`  gaps: ${evaluation.gaps.join('; ')}`);
    }
    if (conversationSummary.finalAssistant) {
      console.log(`  final_assistant: ${truncate(conversationSummary.finalAssistant)}`);
    }
    console.log('');
  }

  return true;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.watch) {
    runOnce(args);
    return;
  }

  while (true) {
    const timestamp = new Date().toISOString();
    console.log(`\n=== delegated monitor @ ${timestamp} ===`);
    try {
      runOnce(args);
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
    }
    await new Promise(resolve => setTimeout(resolve, args.intervalSec * 1000));
  }
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
