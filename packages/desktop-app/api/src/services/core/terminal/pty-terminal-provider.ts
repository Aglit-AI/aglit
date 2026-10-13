/**
 * PtyTerminalProvider - PTY-based terminal implementation
 *
 * This provider implements ITerminalProvider using Codex native PTY for headless
 * terminal sessions. It wraps the existing TerminalService for backwards
 * compatibility while conforming to the provider interface.
 *
 * Features:
 * - Headless PTY sessions via Codex native PTY
 * - Container support (Docker, etc.)
 * - Command history and backlog management
 * - Security sandboxing
 *
 * This is the default provider for programmatic terminal access.
 */

import { container, singleton } from 'tsyringe';
import { randomUUID } from 'crypto';
import {
  ITerminalProvider,
  TerminalProviderCapabilities,
  TerminalSessionInfo,
  TerminalCreateOptions,
  TerminalTypeResult,
  TerminalTypeOptions,
  TerminalReadResult,
  TerminalReadOptions,
  TerminalScreenshotResult,
  TerminalScreenshotOptions,
} from './terminal-provider-interface';
import { TerminalService, TerminalSession
} from './terminal-automation-service';

/**
 * Adapter that wraps TerminalService and implements ITerminalProvider
 */
@singleton()
export class PtyTerminalProvider implements ITerminalProvider {
  private terminalService: TerminalService;

  constructor() {
    // Resolve TerminalService from container
    this.terminalService = container.resolve<TerminalService>('TerminalService');
    console.log('🖥️ [PtyTerminalProvider] Initialized');
  }

  getCapabilities(): TerminalProviderCapabilities {
    return {
      textExtraction: true,
      visualCapture: false, // PTY is headless
      liveStreaming: true, // Via backlog streaming
      programmaticExecution: true,
      keystrokeInjection: true,
      headless: true,
      providerType: 'pty',
    };
  }

  async createSession(options?: TerminalCreateOptions): Promise<TerminalSessionInfo> {
    const sessionId = options?.sessionId || `pty-session-${randomUUID().slice(0, 8)}`;
    const agentId = options?.agentId;

    // Use TerminalService to create the session
    const session = await this.terminalService.getOrCreateSession(
      sessionId,
      {
        workingDirectory: options?.workingDirectory,
        profileId: options?.profileId,
        environmentVariables: options?.environmentVariables,
        shell: options?.shell,
      },
      agentId
    );

    return this.sessionToInfo(session);
  }

  async type(
    sessionId: string,
    text: string,
    options?: TerminalTypeOptions
  ): Promise<TerminalTypeResult> {
    try {
      // Find the session
      const session = this.findSessionById(sessionId);
      if (!session) {
        return { success: false, error: `Session ${sessionId} not found` };
      }

      // Write to terminal
      await this.terminalService.writeToTerminal(session.windowId, text);

      return { success: true, typedText: text };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async readContent(
    sessionId: string,
    options?: TerminalReadOptions
  ): Promise<TerminalReadResult> {
    try {
      const session = this.findSessionById(sessionId);
      if (!session) {
        return { success: false, error: `Session ${sessionId} not found` };
      }

      // Get backlog from terminal service
      let content = this.terminalService.getTerminalBacklog(session.windowId) || '';

      // Apply line limit if specified
      if (options?.maxLines && options.maxLines > 0) {
        const lines = content.split('\n');
        if (lines.length > options.maxLines) {
          content = lines.slice(-options.maxLines).join('\n');
        }
      }

      return {
        success: true,
        content,
        lineCount: content.split('\n').length,
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async screenshot(
    _sessionId: string,
    _savePath: string,
    _options?: TerminalScreenshotOptions
  ): Promise<TerminalScreenshotResult> {
    // PTY terminals are headless - no visual capture
    return {
      success: false,
      error: 'PTY terminals are headless and do not support screenshots. Use readContent() instead.',
    };
  }

  hasSession(sessionId: string): boolean {
    return !!this.findSessionById(sessionId);
  }

  getSessionInfo(sessionId: string): TerminalSessionInfo | null {
    const session = this.findSessionById(sessionId);
    if (!session) {
      return null;
    }
    return this.sessionToInfo(session);
  }

  listSessions(): TerminalSessionInfo[] {
    const sessions = this.terminalService.listSessions();
    return sessions.map(s => this.sessionToInfo(s));
  }

  async closeSession(sessionId: string): Promise<void> {
    const session = this.findSessionById(sessionId);
    if (session) {
      await this.terminalService.closeSession(session.sessionId);
    }
  }

  async closeAllSessions(): Promise<void> {
    const sessions = this.terminalService.listSessions();
    for (const session of sessions) {
      try {
        await this.terminalService.closeSession(session.sessionId);
      } catch (error) {
        console.warn(`⚠️ [PtyTerminalProvider] Error closing session ${session.sessionId}:`, error);
      }
    }
  }

  // Helper methods

  /**
   * Find a session by sessionId or windowId
   */
  private findSessionById(id: string): TerminalSession | null {
    const direct = this.terminalService.getSession(id);
    if (direct) {
      return direct;
    }
    const fallback = this.terminalService.listSessions().find(s => s.sessionId === id);
    return fallback ?? null;
  }

  private sessionToInfo(session: TerminalSession): TerminalSessionInfo {
    return {
      sessionId: session.sessionId,
      windowId: session.windowId,
      isActive: session.isActive,
      workingDirectory: session.workingDirectory,
      shell: session.shell,
      title: session.windowId, // PTY doesn't have window titles
      createdAt: session.createdAt,
      lastActivity: session.lastActivity,
      providerType: 'pty',
    };
  }

  // Extended PTY-specific methods (not part of ITerminalProvider)

  /**
   * Execute a command and wait for completion
   * This is PTY-specific - OSA terminals can only type, not execute programmatically
   */
  async executeCommand(
    sessionId: string,
    command: string,
    options?: { timeoutMs?: number }
  ): Promise<{ success: boolean; output?: string; exitCode?: number; error?: string }> {
    try {
      const session = this.findSessionById(sessionId);
      if (!session) {
        return { success: false, error: `Session ${sessionId} not found` };
      }

      const result = await this.terminalService.executeCommandInTerminal(
        session.windowId,
        command,
        undefined,
        session.sessionId
      );

      return {
        success: result.success ?? result.exitCode === 0,
        output: result.output,
        exitCode: result.exitCode,
        error: result.error,
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  /**
   * Get command history for a session
   */
  getCommandHistory(sessionId: string): Array<{ command: string; output?: string; timestamp: Date }> {
    const session = this.findSessionById(sessionId);
    if (!session) {
      return [];
    }

    try {
      const history = this.terminalService.getSessionHistory(session.windowId);
      return history.map(entry => {
        const timestamp: Date = new Date(entry.timestamp);
        return {
          command: entry.command,
          output: entry.output,
          timestamp,
        };
      });
    } catch {
      return [];
    }
  }

  /**
   * Get the underlying TerminalService for advanced operations
   * Use sparingly - prefer interface methods
   */
  getTerminalService(): TerminalService {
    return this.terminalService;
  }
}
