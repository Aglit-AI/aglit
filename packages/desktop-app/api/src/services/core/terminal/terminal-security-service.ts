/**
 * TerminalSecurityService - Security and sandboxing for terminal sessions
 *
 * Handles:
 * - Path validation and directory restrictions
 * - Command allowlist/blocklist checking
 * - Sandbox wrapper generation
 * - Environment variable filtering
 */

import * as os from 'os';
import * as path from 'path';
import { singleton } from 'tsyringe';

export interface TerminalSecurityOptions {
  allowedCommands?: string[];
  blockedCommands?: string[];
  allowedReadDirectories?: string[];
  allowedWriteDirectories?: string[];
  environmentVariables?: Record<string, string>;
  enableSandbox?: boolean;
  shell?: string;
}

export interface DirectoryAllowLists {
  read: Set<string>;
  write: Set<string>;
}

@singleton()
export class TerminalSecurityService {
  constructor() {
    console.log('🔒 [TerminalSecurityService] Initialized');
  }

  /**
   * Normalize a path to its absolute, resolved form
   */
  normalizePath(target: string, base?: string): string {
    if (!target) {
      return '';
    }

    let resolved = target.trim();
    if (!resolved) {
      return '';
    }

    // Expand home directory
    if (resolved.startsWith('~')) {
      resolved = resolved.replace(/^~/, os.homedir());
    }

    // Make absolute if relative and base is provided
    if (base && !path.isAbsolute(resolved)) {
      resolved = path.resolve(base, resolved);
    }

    return path.resolve(resolved);
  }

  /**
   * Check if a path is within the allowed directories
   */
  isPathWithinAllowed(target: string, allowedDirectories: string[]): boolean {
    if (!target) {
      return true;
    }

    // Check for wildcard - allow all paths
    if (allowedDirectories.includes('*')) {
      return true;
    }

    const normalizedTarget = this.normalizePath(target);
    if (!normalizedTarget) {
      return true;
    }

    return allowedDirectories.some(dir => {
      const normalizedDir = this.normalizePath(dir);
      if (!normalizedDir) {
        return false;
      }

      if (normalizedTarget === normalizedDir) {
        return true;
      }

      const withSep = normalizedDir.endsWith(path.sep) ? normalizedDir : normalizedDir + path.sep;
      return normalizedTarget.startsWith(withSep);
    });
  }

  /**
   * Check if a value looks like a file path
   */
  looksLikePath(value: string): boolean {
    if (!value) {
      return false;
    }

    if (value === '.' || value === '..') {
      return false;
    }

    return (
      value.startsWith('/') ||
      value.startsWith('~') ||
      value.startsWith('./') ||
      value.startsWith('../')
    );
  }

  /**
   * Extract potential file paths from a command string
   */
  extractCandidatePaths(command: string): string[] {
    if (!command) {
      return [];
    }

    const candidates = new Set<string>();
    const pushCandidate = (value: string) => {
      const normalized = value.trim();
      if (!normalized) {
        return;
      }
      if (this.looksLikePath(normalized)) {
        candidates.add(normalized);
      }
    };

    // Token-based extraction catches common shells and key=value forms.
    const tokens = command.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) || [];

    for (const token of tokens) {
      if (!token) continue;

      const cleaned = token.replace(/^['"]|['"]$/g, '').replace(/[;,]$/, '');
      if (!cleaned) continue;

      const parts = cleaned.split('=');
      for (const part of parts) {
        pushCandidate(part);
      }
    }

    // Quoted extraction is more resilient for commands like:
    // ls "/Users/me/path with spaces"
    const quotedMatches = command.matchAll(/"([^"]+)"|'([^']+)'/g);
    for (const match of quotedMatches) {
      const value = (match[1] || match[2] || '').trim();
      if (!value) continue;
      pushCandidate(value);
      // Some callers pass escaped quotes in command strings.
      pushCandidate(value.replace(/\\"/g, '"').replace(/\\'/g, "'"));
    }

    // Unquoted absolute/relative/home paths.
    // Stops at common shell separators so we don't over-capture pipelines or redirection.
    const unquotedMatches = command.matchAll(/(?:^|[\s=])((?:~|\/|\.\.?\/)[^\s"'`;|&<>]+)/g);
    for (const match of unquotedMatches) {
      const value = (match[1] || '').trim();
      if (!value) continue;
      pushCandidate(value);
    }

    return Array.from(candidates);
  }

  /**
   * Validate that all paths in a command are within allowed directories
   */
  validateCommandPaths(
    command: string,
    workingDirectory: string,
    allowedDirectories: string[]
  ): void {
    if (!allowedDirectories.length) {
      return;
    }

    const candidates = this.extractCandidatePaths(command);
    if (!candidates.length) {
      return;
    }

    for (const candidate of candidates) {
      let resolvedPath: string;

      if (candidate.startsWith('~/')) {
        resolvedPath = this.normalizePath(candidate.replace('~', os.homedir()));
      } else if (candidate.startsWith('/')) {
        resolvedPath = this.normalizePath(candidate);
      } else {
        resolvedPath = this.normalizePath(candidate, workingDirectory);
      }

      if (!this.isPathWithinAllowed(resolvedPath, allowedDirectories)) {
        throw new Error(
          `Directory access denied: ${resolvedPath}. Allowed directories: ${allowedDirectories.join(', ')}`
        );
      }
    }
  }

  /**
   * Check if a command is allowed based on allowlist/blocklist
   */
  isCommandAllowed(command: string, options?: TerminalSecurityOptions): boolean {
    if (!options) return true;

    const trimmedCommand = command.trim().toLowerCase();
    const { allowedCommands, blockedCommands } = options;

    // Check allowlist if defined
    if (allowedCommands?.length) {
      if (allowedCommands.includes('*')) {
        // Wildcard allows all commands
      } else {
        const isAllowed = allowedCommands.some(allowed =>
          trimmedCommand.startsWith(allowed.toLowerCase())
        );
        if (!isAllowed) {
          return false;
        }
      }
    }

    // Check blocklist
    if (blockedCommands?.length) {
      const isBlocked = blockedCommands.some(blocked =>
        trimmedCommand.startsWith(blocked.toLowerCase())
      );
      if (isBlocked) {
        return false;
      }
    }

    return true;
  }

  /**
   * Resolve directory allowlists from profile/options
   */
  resolveDirectoryAllowLists(
    requestedRead: string[] | undefined,
    requestedWrite: string[] | undefined,
    workingDirectory: string,
    agentSessionPath: string | undefined
  ): DirectoryAllowLists {
    const readSet = new Set<string>();
    const writeSet = new Set<string>();

    const pushToSet = (set: Set<string>, value: string | undefined) => {
      if (value && value.trim().length > 0) {
        set.add(this.normalizePath(value));
      }
    };

    const hasWildcard = (arr?: string[]) => arr?.includes('*');

    const hasExplicitReadRestrictions =
      Array.isArray(requestedRead) && requestedRead.length > 0 && !requestedRead.includes('*');
    const hasExplicitWriteRestrictions =
      Array.isArray(requestedWrite) && requestedWrite.length > 0 && !requestedWrite.includes('*');
    const hasExplicitRestrictions = hasExplicitReadRestrictions || hasExplicitWriteRestrictions;

    // Keep baseline directories only when explicit restrictions are not provided.
    if (!hasExplicitRestrictions) {
      pushToSet(readSet, workingDirectory);
      pushToSet(writeSet, workingDirectory);
      if (agentSessionPath) {
        pushToSet(readSet, agentSessionPath);
        pushToSet(writeSet, agentSessionPath);
      }
    }

    // Add temp directories
    const tmp = os.tmpdir();
    pushToSet(readSet, tmp);
    pushToSet(writeSet, tmp);

    // If wildcards, just return early
    if (hasWildcard(requestedRead) || hasWildcard(requestedWrite)) {
      readSet.add('*');
      writeSet.add('*');
      return { read: readSet, write: writeSet };
    }

    // Process requested directories
    const expandDir = (dir: string): string | null => {
      if (!dir) return null;
      const candidate = dir.trim();
      if (!candidate) return null;

      if (candidate === '*') return '*';
      if (candidate === '${session}' && agentSessionPath) return agentSessionPath;
      if (candidate === '${tmp}' || candidate === '${temp}') {
        return os.tmpdir();
      }
      if (candidate === '${home}' || candidate === '${user_home}' || candidate === '${userHome}') {
        return os.homedir();
      }

      return this.normalizePath(candidate, workingDirectory);
    };

    // Add requested write directories (also grants read)
    for (const dir of requestedWrite || []) {
      const expanded = expandDir(dir);
      if (expanded) {
        writeSet.add(expanded);
        readSet.add(expanded);
      }
    }

    // Add requested read directories
    for (const dir of requestedRead || []) {
      const expanded = expandDir(dir);
      if (expanded) {
        readSet.add(expanded);
      }
    }

    return { read: readSet, write: writeSet };
  }

  /**
   * Create environment variables for sandbox
   */
  createSandboxEnvironment(
    baseEnv: NodeJS.ProcessEnv,
    allowedReadDirs: string[],
    allowedWriteDirs: string[],
    additionalEnv?: Record<string, string>
  ): NodeJS.ProcessEnv {
    return {
      ...baseEnv,
      ...additionalEnv,
      AGLIT_SANDBOX_ALLOWED_READ_DIRECTORIES: allowedReadDirs.join(path.delimiter),
      AGLIT_SANDBOX_ALLOWED_WRITE_DIRECTORIES: allowedWriteDirs.join(path.delimiter),
    };
  }

  /**
   * Filter environment variables based on security settings
   */
  filterEnvironmentVariables(
    env: Record<string, string | undefined>,
    allowedPatterns?: string[]
  ): Record<string, string> {
    if (!allowedPatterns || allowedPatterns.length === 0) {
      // No filtering - return all non-undefined values
      const result: Record<string, string> = {};
      for (const [key, value] of Object.entries(env)) {
        if (value !== undefined) {
          result[key] = value;
        }
      }
      return result;
    }

    const result: Record<string, string> = {};
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) continue;

      const isAllowed = allowedPatterns.some(pattern => {
        if (pattern === '*') return true;
        if (pattern.endsWith('*')) {
          return key.startsWith(pattern.slice(0, -1));
        }
        return key === pattern;
      });

      if (isAllowed) {
        result[key] = value;
      }
    }

    return result;
  }
}
