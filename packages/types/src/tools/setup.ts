/**
 * Standardized Tool Setup System Types
 * Defines interfaces for unified setup across all tool providers
 */

export type SetupType = 'oauth' | 'cli' | 'apikey' | 'manual';

export interface BaseSetupConfig {
  type: SetupType;
  name: string;
  description: string;
  guide: string; // LLM-guided setup instructions with prerequisites embedded
  troubleshootingSteps?: string[];
}

export interface OAuthSetupConfig extends BaseSetupConfig {
  type: 'oauth';
  clientId?: string;
  clientSecret?: string;
  scopes: string[];
  authUrl: string;
  tokenUrl: string;
  redirectUri?: string;
  autoRefresh: boolean;
}

export interface CLISetupConfig extends BaseSetupConfig {
  type: 'cli';
  cliName: string;
  installCommands: {
    macos?: string[];
    windows?: string[];
    linux?: string[];
  };
  authCommands: string[];
  verificationCommand: string;
  environmentVariables?: Record<string, string>;
}

export interface APIKeySetupConfig extends BaseSetupConfig {
  type: 'apikey';
  keyName: string;
  obtainUrl: string;
  environmentVariable: string;
  keyFormat?: RegExp;
  testEndpoint?: string;
}

export interface ManualSetupConfig extends BaseSetupConfig {
  type: 'manual';
  steps: Array<{
    title: string;
    description: string;
    optional?: boolean;
  }>;
  verificationSteps?: string[];
}

export type SetupConfig = OAuthSetupConfig | CLISetupConfig | APIKeySetupConfig | ManualSetupConfig;

export interface SetupStatus {
  isConfigured: boolean;
  isAuthenticated: boolean;
  lastChecked: Date;
  errors?: string[];
  version?: string;
  capabilities?: string[];
  connectionInfo?: Record<string, any>;
  details?: Record<string, any>;
}

export interface SetupResult {
  success: boolean;
  message: string;
  errors?: string[];
  nextSteps?: string[];
  status: SetupStatus;
}

export interface SetupWizardStep {
  id: string;
  title: string;
  description: string;
  type: 'input' | 'action' | 'verification' | 'information';
  inputType?: 'text' | 'password' | 'url' | 'file';
  required?: boolean;
  validation?: {
    pattern?: string;
    minLength?: number;
    maxLength?: number;
    customValidator?: string; // Function name for custom validation
  };
  actionCommand?: string; // For CLI commands or system actions
  expectedOutput?: string; // For verification steps
}

export interface SetupContext {
  userId: string;
  providerId: string;
  operatingSystem: 'macos' | 'windows' | 'linux';
  userPreferences?: Record<string, any>;
  existingConnections?: Record<string, any>;
}

export interface SetupValidationResult {
  valid: boolean;
  feedback: string;
  suggestions?: string[];
}
