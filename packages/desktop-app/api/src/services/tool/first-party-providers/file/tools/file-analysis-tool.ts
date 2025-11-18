import { AgentConfig, CallToolResult } from '@aglit-ai/types';
import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { container } from 'tsyringe';

import { PathManager } from '../../../../../utils/path-manager';
import { AgentManagementService } from '../../../../agent/agent-management-service';
import { TerminalService } from '../../../../core/terminal-service';
import {
  ProviderInvocationHandle,
  SessionOrchestratorService,
} from '../../../../session/session-orchestrator-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { augmentResultWithTerminalHistory } from '../../terminal/terminal-history-utils';
import {
  ensureTerminalSessionForFileOps,
  formatFileSize,
  inferMimeTypeFromPath,
  inferTextFormatFromPath,
  isBinaryFilePath,
  normalizeInputPath,
  resolveAbsoluteFilePath,
} from './file-tool-utils';

const MAX_EMBED_BYTES = 100 * 1024; // 100 KB hard cap per earlier guidance

interface ReadArgs {
  file_path: string;
  query: string;
  terminal_id?: string;
}

export class FileAnalysisTool {
  get name(): string {
    return '1p_file_analyze';
  }

  get id(): string {
    return '1p_file_analyze';
  }

  get description(): string {
    return `Ask the active agent a question about a file by embedding its full contents (≤100KB) directly into a temporary provider invocation. Pass the file path plus a query describing what you need. Avoid this tool unless absolutely necessary—prefer DOM/JS parsing, accessibility-tree helpers, or native viewers before embedding raw files (especially when they’re ≲1KB).`;
  }

  get shortDescription(): string {
    return 'Ask a question about a file (≤100KB)';
  }

  get categories(): string[] {
    return ['Terminal', 'File System', 'Read'];
  }

  get providerId(): string {
    return 'system';
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        file_path: {
          type: 'string',
          description: 'Absolute or relative path to the file to read.',
        },
        query: {
          type: 'string',
          description: 'Question or instructions for the agent when analyzing this file.',
        },
        terminal_id: {
          type: 'string',
          description:
            'Target a specific terminal session for working directory resolution. If omitted, uses the most recently opened terminal.',
        },
      },
      required: ['file_path', 'query'],
    };
  }

  private validateArgs(args: any): asserts args is ReadArgs {
    if (!args || typeof args !== 'object') {
      throw new Error('Arguments must be an object.');
    }
    if (typeof args.file_path !== 'string' || !args.file_path.trim()) {
      throw new Error('file_path is required and must be a non-empty string.');
    }
    if (typeof args.query !== 'string' || !args.query.trim()) {
      throw new Error('query is required and must be a non-empty string.');
    }
  }

  async execute(
    terminalService: TerminalService,
    args: any,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const executionId = `read-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`;
    console.log(`📖 [ReadTool:${executionId}] Starting read for file: ${args.file_path}`);

    let sessionId: string | undefined;
    let resolvedTerminalId: string | undefined;

    let lastResolvedPath: string | null = null;
    let lastDisplayPath: string | null = null;

    try {
      this.validateArgs(args);

      const rawArgs = args as ReadArgs & Record<string, unknown>;
      const requestedTerminalId =
        typeof rawArgs.terminal_id === 'string' && rawArgs.terminal_id.trim().length > 0
          ? rawArgs.terminal_id.trim()
          : undefined;

      const { sessionId: ensuredSessionId, terminalId } = await ensureTerminalSessionForFileOps(
        terminalService,
        context,
        requestedTerminalId
      );

      sessionId = ensuredSessionId;
      resolvedTerminalId = terminalId;

      const agentId = context?.agentId?.trim();
      if (!agentId) {
        throw new Error('Agent context is required to analyze files.');
      }
      const normalizedInputPath = normalizeInputPath(args.file_path);
      if (!normalizedInputPath) {
        throw new Error('file_path cannot be empty after normalization.');
      }

      const resolvedFilePath = resolveAbsoluteFilePath(
        normalizedInputPath,
        terminalService,
        terminalId
      );
      const displayPath = this.toDisplayPath(resolvedFilePath);
      lastResolvedPath = resolvedFilePath;
      lastDisplayPath = displayPath;

      const filePath = resolvedFilePath;

      if (!fs.existsSync(filePath)) {
        return {
          content: [
            {
              type: 'text',
              text: `read: ${displayPath}: No such file or directory`,
            },
          ],
          isError: true,
          _meta: {
            sessionId,
            terminalId: resolvedTerminalId,
            filePath: displayPath,
            hostFilePath: filePath,
            command: `read ${displayPath}`,
          },
        };
      }

      // Get file stats
      const stats = fs.statSync(filePath);

      if (stats.isDirectory()) {
        return {
          content: [
            {
              type: 'text',
              text: `read: ${displayPath}: Is a directory`,
            },
          ],
          isError: true,
          _meta: {
            sessionId,
            terminalId: resolvedTerminalId,
            filePath: displayPath,
            hostFilePath: filePath,
            command: `read ${displayPath}`,
          },
        };
      }

      if (stats.size > MAX_EMBED_BYTES) {
        throw new Error(
          `${displayPath} is ${formatFileSize(stats.size)}. Split the file or ask for a smaller excerpt (≤${formatFileSize(MAX_EMBED_BYTES)}).`
        );
      }

      const agentConfig = await this.getAgentManagementService().getAgent(agentId);
      if (!agentConfig) {
        throw new Error(`Agent '${agentId}' is not registered.`);
      }

      const provider = this.resolveProvider(agentConfig.provider);
      const sessionPath = this.ensureSessionPath(agentId, sessionId);

      const isBinary = isBinaryFilePath(filePath);
      const buffer = fs.readFileSync(filePath);
      const textContent = !isBinary ? buffer.toString('utf-8') : undefined;
      const base64Content = isBinary ? buffer.toString('base64') : undefined;
      const prompt = this.buildPrompt({
        query: args.query.trim(),
        displayPath,
        filePath,
        mimeType: inferMimeTypeFromPath(filePath),
        formatHint: inferTextFormatFromPath(filePath),
        isBinary,
        sizeLabel: formatFileSize(stats.size),
        sizeBytes: stats.size,
        textContent,
        base64Content,
      });

      const answer = await this.invokeProvider({
        provider,
        agentId,
        sessionId,
        sessionPath,
        prompt,
        agentConfig,
      });

      console.log(`✅ [ReadTool:${executionId}] Successfully analyzed file: ${filePath}`);

      const baseResult: CallToolResult = {
        content: [
          {
            type: 'text',
            text: answer,
          },
        ],
        isError: false,
        _meta: {
          sessionId,
          terminalId: resolvedTerminalId,
          filePath: displayPath,
          hostFilePath: filePath,
          command: `read ${displayPath}`,
          answer,
        },
      };

      return augmentResultWithTerminalHistory(
        baseResult,
        sessionId || 'default',
        resolvedTerminalId || 'default',
        context?.agentId,
        { includeInstructions: false, metadataMode: 'minimal' }
      );
    } catch (error: any) {
      console.error(`❌ [ReadTool:${executionId}] Error reading file:`, error);
      const fallbackPath =
        lastDisplayPath ??
        (typeof args.file_path === 'string' ? args.file_path : String(args.file_path ?? ''));

      return {
        content: [
          {
            type: 'text',
            text: `read: ${fallbackPath}: ${error?.message ?? error}`,
          },
        ],
        isError: true,
        _meta: {
          sessionId,
          terminalId: resolvedTerminalId,
          filePath: fallbackPath,
          hostFilePath: lastResolvedPath ?? undefined,
          error: error?.message ?? String(error),
        },
      };
    }
  }

  private toDisplayPath(filePath: string): string {
    if (!filePath) {
      return filePath;
    }
    const home = os.homedir();
    if (filePath.startsWith(home)) {
      const suffix = filePath.slice(home.length);
      return suffix ? `~${suffix}` : '~';
    }
    return filePath;
  }

  private getAgentManagementService(): AgentManagementService {
    if (!this.agentService) {
      this.agentService = container.resolve('AgentManagementService') as AgentManagementService;
    }
    return this.agentService;
  }

  private getSessionOrchestratorService(): SessionOrchestratorService {
    if (!this.orchestratorService) {
      this.orchestratorService = container.resolve(SessionOrchestratorService);
    }
    return this.orchestratorService;
  }

  private ensureSessionPath(agentId: string, sessionId: string): string {
    const sessionPath = path.join(
      PathManager.getUserDataPath(),
      'agents',
      agentId,
      'sessions',
      sessionId
    );
    fs.mkdirSync(sessionPath, { recursive: true });
    return sessionPath;
  }

  private resolveProvider(candidate?: string | null): 'claude' | 'codex' {
    const normalized = typeof candidate === 'string' ? candidate.trim().toLowerCase() : '';
    return normalized === 'codex' ? 'codex' : 'claude';
  }

  private buildPrompt(params: {
    query: string;
    displayPath: string;
    filePath: string;
    mimeType?: string;
    formatHint?: string;
    isBinary: boolean;
    sizeLabel: string;
    sizeBytes: number;
    textContent?: string;
    base64Content?: string;
  }): string {
    const sections: string[] = [];
    sections.push(
      'You are being invoked via `1p_terminal_read`. Use the embedded file contents below to answer the user query. ' +
        'If the information is insufficient, explicitly say so.'
    );
    sections.push(`User query:\n${params.query}`);
    sections.push(
      [
        'File info:',
        `• Path: ${params.displayPath}`,
        `• Size: ${params.sizeLabel} (${params.sizeBytes} bytes)`,
        params.mimeType ? `• MIME: ${params.mimeType}` : null,
      ]
        .filter(Boolean)
        .join('\n')
    );

    if (params.isBinary) {
      sections.push('Binary file provided as base64 (do not ignore – decode mentally as needed):');
      sections.push(params.base64Content ?? '(no data)');
    } else {
      const fence = params.formatHint || 'text';
      sections.push(
        `File contents:\n\n\u0060\u0060\u0060${fence}\n${params.textContent ?? ''}\n\u0060\u0060\u0060`
      );
    }

    sections.push('Respond directly to the user query using only this file.');
    return sections.join('\n\n');
  }

  private async invokeProvider(options: {
    provider: 'claude' | 'codex';
    agentId: string;
    sessionId: string;
    sessionPath: string;
    prompt: string;
    agentConfig: AgentConfig;
  }): Promise<string> {
    const orchestrator = this.getSessionOrchestratorService();
    const handle = await orchestrator.startInvocation({
      provider: options.provider,
      agentId: options.agentId,
      sessionId: options.sessionId,
      sessionPath: options.sessionPath,
      prompt: options.prompt,
      workingDirectory: options.sessionPath,
      agentConfig: options.agentConfig,
    });

    try {
      return await this.captureAssistantResponse(handle);
    } finally {
      try {
        await handle.cleanup();
      } catch (error) {
        console.warn('⚠️ [ReadTool] Failed to cleanup provider invocation:', error);
      }
    }
  }

  private captureAssistantResponse(handle: ProviderInvocationHandle): Promise<string> {
    return new Promise((resolve, reject) => {
      let stdoutBuffer = '';
      let lastAssistantMessage = '';

      const processChunk = (chunk: string | Buffer) => {
        stdoutBuffer += chunk.toString();
        let newlineIndex = stdoutBuffer.indexOf('\n');
        while (newlineIndex !== -1) {
          const line = stdoutBuffer.slice(0, newlineIndex);
          stdoutBuffer = stdoutBuffer.slice(newlineIndex + 1);
          const latest = this.extractAssistantLine(line);
          if (latest) {
            lastAssistantMessage = latest;
          }
          newlineIndex = stdoutBuffer.indexOf('\n');
        }
      };

      const handleStdout = (chunk: string | Buffer) => processChunk(chunk);
      const handleStderr = (chunk: string | Buffer) => {
        const message = chunk.toString();
        if (message.trim().length > 0) {
          console.warn('[ReadTool] provider stderr:', message.trim());
        }
      };

      const detachListeners = () => {
        (handle.stdout as EventEmitter | undefined)?.removeListener('data', handleStdout);
        (handle.stderr as EventEmitter | undefined)?.removeListener('data', handleStderr);
      };

      (handle.stdout as EventEmitter | undefined)?.on('data', handleStdout);
      (handle.stderr as EventEmitter | undefined)?.on('data', handleStderr);

      handle.onError(error => {
        detachListeners();
        reject(error);
      });

      handle.onExit((code, signal) => {
        if (stdoutBuffer.trim().length > 0) {
          const latest = this.extractAssistantLine(stdoutBuffer);
          if (latest) {
            lastAssistantMessage = latest;
          }
          stdoutBuffer = '';
        }
        detachListeners();

        if (code !== 0) {
          reject(
            new Error(
              `Provider exited with code ${code ?? 'unknown'}${signal ? ` (${signal})` : ''}`
            )
          );
          return;
        }

        if (!lastAssistantMessage) {
          reject(new Error('Provider finished without returning any assistant response.'));
          return;
        }

        resolve(lastAssistantMessage.trim());
      });
    });
  }

  private extractAssistantLine(line: string): string | null {
    const trimmed = line.trim();
    if (!trimmed) {
      return null;
    }

    try {
      const parsed = JSON.parse(trimmed);
      const segments: string[] = [];

      const push = (value?: unknown) => {
        if (typeof value === 'string' && value.trim().length > 0) {
          segments.push(value.trim());
        }
      };

      push(parsed.text);
      push(parsed.completion);
      push(parsed.response);
      push(parsed.answer);
      push(parsed.delta);

      if (Array.isArray(parsed.output)) {
        parsed.output.forEach((item: any) => {
          if (typeof item === 'string') {
            push(item);
          } else if (item && typeof item.text === 'string') {
            push(item.text);
          }
        });
      }

      if (Array.isArray(parsed.content)) {
        parsed.content.forEach((entry: any) => {
          if (typeof entry === 'string') {
            push(entry);
          } else if (entry && typeof entry.text === 'string') {
            push(entry.text);
          }
        });
      }

      if (segments.length > 0) {
        return segments.join('\n');
      }
    } catch {
      // ignore non-JSON lines
    }

    return null;
  }

  private agentService?: AgentManagementService;
  private orchestratorService?: SessionOrchestratorService;
}
