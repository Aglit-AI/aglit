import { IPty } from 'node-pty';

// Minimal session management types
export interface TerminalSession {
  sessionId: string;
  pty: IPty;
  terminalProfile?: string;
  workingDirectory: string;
  shell: string;
  terminalApp: string;
  createdAt: Date;
  lastUsed: Date;
  isActive: boolean;
  agentId?: string;
  historyFilePath: string; // Path to raw history file for LLM consumption
}

// Internal execution result for session manager
export interface TerminalExecutionResult {
  output: string;
  exitCode?: number;
  duration: number;
  error?: string;
}