import { execSync, ExecSyncOptionsWithStringEncoding } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

export interface InstallationInfo {
  appInstallationPath: string;
  mcpStandalonePath: string;
  mcpStandaloneRelativePath: string;
  nodeExecutablePath: string;
}

export interface HandlerOptions {
  installationInfo: InstallationInfo;
  verbose?: boolean;
  dryRun?: boolean;
  additionalArgs?: string[];
  autoStart?: boolean;
  oneShot?: boolean | string;
  initial?: string;
}

export abstract class BaseCommandHandler {
  protected installationInfo: InstallationInfo;
  protected verbose: boolean;
  protected dryRun: boolean;
  protected additionalArgs: string[];
  protected autoStart: boolean;
  protected oneShot: boolean | string;
  protected initial: string | undefined;
  private commandEnv: NodeJS.ProcessEnv | undefined;

  constructor(options: HandlerOptions) {
    this.installationInfo = options.installationInfo;
    this.verbose = options.verbose || false;
    this.dryRun = options.dryRun || false;
    this.additionalArgs = options.additionalArgs || [];
    this.autoStart = options.autoStart !== false; // Default to true unless explicitly false
    this.oneShot = options.oneShot || false;
    this.initial = options.initial;
  }

  abstract execute(agentId: string): Promise<void>;
  abstract executeDirectly(): Promise<void>;

  protected async runCommand(command: string, description?: string, options?: { ignoreDryRun?: boolean }): Promise<string> {
    if (this.verbose && description) {
      console.log(`📝 [Command] ${description}`);
    }

    if (this.verbose) {
      console.log(`🔧 [Execute] ${command}`);
    }

    const ignoreDryRun = Boolean(options?.ignoreDryRun);

    if (this.dryRun && !ignoreDryRun) {
      console.log(`🔍 [Dry Run] Would execute: ${command}`);
      return '';
    }

    // In one-shot mode, always use 'pipe' to avoid interactive prompts
    // In verbose mode, use 'inherit' unless one-shot is enabled
    const isOneShotMode = Boolean(this.oneShot);
    const stdio: 'pipe' | 'inherit' = isOneShotMode ? 'pipe' : (this.verbose ? 'inherit' : 'pipe');

    const execOptions: ExecSyncOptionsWithStringEncoding = {
      encoding: 'utf8',
      stdio,
      cwd: this.installationInfo.appInstallationPath,
      env: this.commandEnv || process.env
    };

    try {
      const result = execSync(command, execOptions);
      return Buffer.isBuffer(result) ? result.toString('utf8').trim() : (result ?? '').toString().trim();
    } catch (error: any) {
      const retryResult = this.retryWithFallbackHome(command, execOptions, error);
      if (retryResult !== null) {
        return retryResult;
      }

      throw this.buildCommandError(command, error);
    }
  }

  protected generateServerName(agentId: string): string {
    return `aglit-${agentId.replace(/[^a-zA-Z0-9_-]/g, '-')}`;
  }

  protected appendAdditionalArgs(baseCommand: string): string {
    if (this.additionalArgs.length === 0) {
      return baseCommand;
    }
    return `${baseCommand} ${this.additionalArgs.join(' ')}`;
  }

  protected log(message: string): void {
    if (this.verbose) {
      console.log(`ℹ️  [${this.constructor.name}] ${message}`);
    }
  }

  protected warn(message: string): void {
    console.warn(`⚠️  [${this.constructor.name}] ${message}`);
  }

  protected error(message: string): void {
    console.error(`❌ [${this.constructor.name}] ${message}`);
  }

  private retryWithFallbackHome(command: string, execOptions: ExecSyncOptionsWithStringEncoding, originalError: any): string | null {
    if (this.commandEnv) {
      return null; // Already using fallback environment; nothing else to try
    }

    const shouldRetry = this.isHomePermissionError(originalError);
    if (!shouldRetry) {
      return null;
    }

    const fallbackEnv = this.createFallbackHomeEnv(execOptions.env || process.env);

    if (this.verbose) {
      console.log('ℹ️  [BaseCommandHandler] Retrying command with fallback HOME directory:', fallbackEnv.HOME);
    }

    const result = execSync(command, {
      ...execOptions,
      env: fallbackEnv
    });
    this.commandEnv = fallbackEnv;
    return Buffer.isBuffer(result) ? result.toString('utf8').trim() : (result ?? '').toString().trim();
  }

  private createFallbackHomeEnv(baseEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
    const fallbackHome = path.join(this.installationInfo.appInstallationPath, '.aglit-cli-home');
    const fallbackConfig = path.join(fallbackHome, '.config');

    try {
      fs.mkdirSync(fallbackConfig, { recursive: true });
    } catch (error) {
      if (this.verbose) {
        console.warn('⚠️  [BaseCommandHandler] Failed to ensure fallback home directories:', error);
      }
    }

    return {
      ...baseEnv,
      HOME: fallbackHome,
      USERPROFILE: fallbackHome,
      XDG_CONFIG_HOME: fallbackConfig,
    };
  }

  private isHomePermissionError(error: any): boolean {
    const stderr = error?.stderr?.toString?.() || '';
    const stdout = error?.stdout?.toString?.() || '';
    const message = error?.message || '';
    const stack = error?.stack || '';

    const combined = `${stderr}\n${stdout}\n${message}\n${stack}`;
    if (this.verbose) {
      console.log('ℹ️  [BaseCommandHandler] Command error output:', combined);
    }
    return (
      /(EPERM|EACCES|permission denied)/i.test(combined) &&
      /(\.claude\.json|\.anthropic|\.config\/claude)/i.test(combined)
    );
  }

  private buildCommandError(command: string, error: any): Error {
    const stderr = error?.stderr?.toString?.().trim();
    const stdout = error?.stdout?.toString?.().trim();
    let details = error?.message || 'Unknown error';

    if (stderr) {
      details += `\nSTDERR: ${stderr}`;
    }
    if (stdout) {
      details += `\nSTDOUT: ${stdout}`;
    }

    return new Error(`Command failed: ${command}\n${details}`);
  }
}
