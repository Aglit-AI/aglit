import { PathManager } from '@aglit-ai/types';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import type { ProviderIdentifier } from '../provider-invocation-service';
import type {
  CommandSpec,
  ConfigParams,
  EnvironmentContext,
  HostConfigParams,
  ProviderAdapter,
  SanitizedArgs,
  StreamEventContext,
  StreamEventResult,
} from './base-adapter';

function ensureFileWithContent(target: string, content: string) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content, 'utf8');
}

export class ClaudeAdapter implements ProviderAdapter {
  readonly provider: ProviderIdentifier = 'claude';
  private readonly cliPath = PathManager.getClaudeCliPath();
  private readonly streamSessions = new Map<
    string,
    {
      messageId: string | null;
      text: string;
      logged: boolean;
    }
  >();

  generateServerName(agentId: string): string {
    return `aglit-${agentId.replace(/[^a-zA-Z0-9_-]/g, '-')}`;
  }

  sanitizeArgs(providerArgs: string[], prompt?: string): SanitizedArgs {
    const sanitizedProviderArgs: string[] = [];
    const sessionArgumentPrefixes = ['--session', '--session-id'];
    for (let i = 0; i < providerArgs.length; i++) {
      const current = providerArgs[i];
      const matchedPrefix = sessionArgumentPrefixes.find(
        prefix => current === prefix || current.startsWith(`${prefix}=`)
      );
      if (matchedPrefix) {
        if (!current.includes('=')) {
          i += 1;
        }
        continue;
      }
      sanitizedProviderArgs.push(current);
    }

    const strippedArgs = providerArgs.filter(arg =>
      sessionArgumentPrefixes.some(prefix => arg === prefix || arg.startsWith(`${prefix}=`))
    );
    if (strippedArgs.length > 0) {
      console.warn(
        '[ClaudeAdapter] Stripping session arguments from Claude provider args:',
        strippedArgs
      );
    }

    const cliArgs = [...sanitizedProviderArgs];
    if (prompt !== undefined) {
      const normalizedPrompt = prompt.endsWith('\n') ? prompt : `${prompt}\n`;

      if (!cliArgs.includes('--print')) {
        cliArgs.push('--print');
      }

      if (!cliArgs.some(arg => arg.startsWith('--output-format'))) {
        cliArgs.push('--output-format', 'stream-json');
      }

      if (!cliArgs.includes('--include-partial-messages')) {
        cliArgs.push('--include-partial-messages');
      }

      if (!cliArgs.includes('--verbose')) {
        cliArgs.push('--verbose');
      }

      if (!cliArgs.some(arg => arg === '--permission-mode' || arg.startsWith('--permission-mode='))) {
        cliArgs.push('--permission-mode', 'bypassPermissions');
      }

      cliArgs.push(normalizedPrompt);
    }

    return {
      cliArgs,
      isInteractive: typeof prompt === 'undefined',
      interactivePreferred: true,
    };
  }

  getCommandSpec(nodeExecutable: string, sanitized: SanitizedArgs): CommandSpec {
    return {
      commandExecutable: nodeExecutable,
      commandArgs: [this.cliPath, ...sanitized.cliArgs],
    };
  }

  private resolveConfigDir(explicitDir: string | undefined, sessionId?: string): string {
    if (explicitDir && explicitDir.trim().length > 0) {
      return explicitDir;
    }
    const baseDir = path.join(os.tmpdir(), 'aglit-claude');
    return sessionId ? path.join(baseDir, sessionId) : baseDir;
  }

  buildConfig(params: ConfigParams): object {
    const serverName = this.generateServerName(params.agentId);
    const configDir = this.resolveConfigDir(params.env?.CLAUDE_CONFIG_DIR, params.sessionId);
    const existingConfig = this.readExistingConfig(configDir);
    const projects = existingConfig.projects ?? {};

    const projectEntry = projects[params.projectPath] ?? {
      mcpServers: {},
      hasTrustDialogAccepted: true,
      bypassPermissionsModeAccepted: true,
      enabledMcpServers: [],
      enabledMcpjsonServers: [],
      disabledMcpServers: [],
      disabledMcpjsonServers: [],
    };

    const env: Record<string, string> = {
      AGLIT_SESSION_PATH: params.projectPath,
    };

    if (params.env) {
      for (const [key, value] of Object.entries(params.env)) {
        if (value !== undefined && value !== null && value !== '') {
          env[key] = value;
        }
      }
    }

    projectEntry.mcpServers = projectEntry.mcpServers ?? {};
    projectEntry.mcpServers[serverName] = {
      type: 'stdio',
      command: 'node',
      args: [params.commandPath, '--agent-id', params.agentId, '--session-id', params.sessionId],
      env,
    };

    if (params.env?.AGLIT_TERMINAL_PROFILE_SUMMARY) {
      projectEntry.description = params.env.AGLIT_TERMINAL_PROFILE_SUMMARY;
    }

    const ensureArray = (key: string): string[] => {
      const current = projectEntry[key];
      if (Array.isArray(current)) {
        return current;
      }
      projectEntry[key] = [];
      return projectEntry[key] as string[];
    };

    const enable = (key: string) => {
      const list = ensureArray(key);
      if (!list.includes(serverName)) {
        list.push(serverName);
      }
    };

    const disable = (key: string) => {
      const list = ensureArray(key);
      const next = list.filter(value => value !== serverName);
      projectEntry[key] = next;
    };

    enable('enabledMcpServers');
    enable('enabledMcpjsonServers');
    disable('disabledMcpServers');
    disable('disabledMcpjsonServers');

    projects[params.projectPath] = projectEntry;

    return {
      ...existingConfig,
      projects,
    };
  }

  private readExistingConfig(configDir: string): any {
    try {
      const configPath = path.join(configDir, '.claude.json');
      if (fs.existsSync(configPath)) {
        const raw = fs.readFileSync(configPath, 'utf8');
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          return parsed;
        }
      }
    } catch (error) {
      console.warn(`⚠️ [ClaudeAdapter] Failed to read existing host Claude config:`, error);
    }
    return {};
  }

  writeConfigToHost(params: HostConfigParams): void {
    try {
      const mergedConfig = this.buildConfig({
        agentId: params.agentId,
        sessionId: params.sessionId,
        commandPath: params.mcpStandalonePath,
        projectPath: params.sessionPath,
        env: params.env,
      });

      const configDir = this.resolveConfigDir(params.env?.CLAUDE_CONFIG_DIR, params.sessionId);
      fs.mkdirSync(configDir, { recursive: true, mode: 0o700 });
      const configPath = path.join(configDir, '.claude.json');
      ensureFileWithContent(configPath, JSON.stringify(mergedConfig, null, 2));
      console.log(
        `[ClaudeAdapter] Updated Claude config at ${configPath} for session ${params.sessionId}`
      );
    } catch (error) {
      console.warn(`⚠️ [ClaudeAdapter] Failed to write host Claude config:`, error);
    }
  }

  buildEnvironment(context: EnvironmentContext): Record<string, string> {
    const configDir = this.resolveConfigDir(undefined, context.sessionId);
    const debugDir = path.join(configDir, 'debug');
    const debugLogPath = path.join(debugDir, `${context.sessionId}.log`);
    const env: Record<string, string> = {
      CLAUDE_SESSION_PATH: context.sessionPath,
      CLAUDE_SESSION_ID: context.sessionId,
      CLAUDE_CONFIG_DIR: configDir,
      CLAUDE_CODE_DEBUG_LOGS_DIR: debugLogPath,
    };

    if (context.terminalProfileSummary) {
      env.AGLIT_TERMINAL_PROFILE_SUMMARY = context.terminalProfileSummary;
    }

    return env;
  }

  prepareSession(
    agentId: string,
    sessionId: string,
    sessionPath: string,
    workingDirectory: string
  ): void {
    console.log(
      `[ClaudeAdapter] Preparing session for agent ${agentId} (${sessionId}) at ${workingDirectory}`
    );
    console.log(`[ClaudeAdapter] Session files located at ${sessionPath}`);

    const configDir = this.resolveConfigDir(undefined, sessionId);
    const debugDir = path.join(configDir, 'debug');
    try {
      fs.mkdirSync(configDir, { recursive: true, mode: 0o700 });
    } catch (error) {
      console.warn(
        `[ClaudeAdapter] Failed to ensure Claude config directory ${configDir}:`,
        error
      );
    }
    try {
      fs.mkdirSync(debugDir, { recursive: true, mode: 0o700 });
    } catch (error) {
      console.warn(
        `[ClaudeAdapter] Failed to ensure Claude debug directory ${debugDir}:`,
        error
      );
    }
    const debugLogFile = path.join(debugDir, `${sessionId}.log`);
    try {
      const fd = fs.openSync(debugLogFile, 'a');
      fs.closeSync(fd);
      fs.chmodSync(debugLogFile, 0o600);
    } catch (error) {
      console.warn(
        `[ClaudeAdapter] Failed to ensure Claude debug log file ${debugLogFile}:`,
        error
      );
    }
  }

  handleStreamEvent(event: any, context: StreamEventContext): StreamEventResult | null {
    if (!event || typeof event !== 'object') {
      return null;
    }

    const { sessionId, safeWrite, logAssistantMessage, appendAssistantOutput } = context;

    const ensureState = () => {
      let state = this.streamSessions.get(sessionId);
      if (!state) {
        state = { messageId: null, text: '', logged: false };
        this.streamSessions.set(sessionId, state);
      }
      return state;
    };

    const finalizeState = (state: { text: string; logged: boolean }) => {
      const trimmed = state.text.trim();
      if (!trimmed) {
        state.logged = false;
        state.text = '';
        return;
      }

      logAssistantMessage(trimmed);
      appendAssistantOutput(trimmed.endsWith('\n') ? trimmed : `${trimmed}\n`);
      safeWrite({
        type: 'message_added',
        message: {
          role: 'assistant',
          content: trimmed,
          id: `claude-${Date.now()}`,
          createdAt: new Date().toISOString(),
        },
      });

      state.logged = true;
      state.text = '';
    };

    if (event.type === 'message_start') {
      const state = ensureState();
      state.messageId = event.message?.id ?? null;
      state.text = '';
      state.logged = false;
      return { handled: true };
    }

    if (event.type === 'message_delta' && event.delta?.text) {
      const state = ensureState();
      state.text += event.delta.text;
      appendAssistantOutput(event.delta.text);
      return { handled: true, suppressDefault: true };
    }

    if (event.type === 'message_stop') {
      const state = ensureState();
      finalizeState(state);
      this.streamSessions.delete(sessionId);
      return { handled: true };
    }

    if (event.type === 'error' && event.error) {
      const state = ensureState();
      const message = typeof event.error === 'string' ? event.error : JSON.stringify(event.error);
      appendAssistantOutput(`\n⚠️ Claude reported an error: ${message}\n`);
      finalizeState(state);
      this.streamSessions.delete(sessionId);
      return { handled: true };
    }

    return null;
  }
}
