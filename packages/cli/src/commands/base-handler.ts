import { execSync } from 'child_process';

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
}

export abstract class BaseCommandHandler {
  protected installationInfo: InstallationInfo;
  protected verbose: boolean;
  protected dryRun: boolean;
  protected additionalArgs: string[];
  protected autoStart: boolean;

  constructor(options: HandlerOptions) {
    this.installationInfo = options.installationInfo;
    this.verbose = options.verbose || false;
    this.dryRun = options.dryRun || false;
    this.additionalArgs = options.additionalArgs || [];
    this.autoStart = options.autoStart !== false; // Default to true unless explicitly false
  }

  abstract execute(agentId: string): Promise<void>;

  protected async runCommand(command: string, description?: string): Promise<string> {
    if (this.verbose && description) {
      console.log(`📝 [Command] ${description}`);
    }

    if (this.verbose) {
      console.log(`🔧 [Execute] ${command}`);
    }

    if (this.dryRun) {
      console.log(`🔍 [Dry Run] Would execute: ${command}`);
      return '';
    }

    try {
      const result = execSync(command, {
        encoding: 'utf8',
        stdio: this.verbose ? 'inherit' : 'pipe',
        cwd: this.installationInfo.appInstallationPath
      });
      return result.toString().trim();
    } catch (error: any) {
      throw new Error(`Command failed: ${command}\nError: ${error.message}`);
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
}