import { CallToolResult, ExtendedJSONSchema } from '@aglit-ai/types';

/**
 * Apple Script execution context
 */
export interface AppleScriptContext {
  script: string;
  timeout?: number;
  returnType?: 'string' | 'json' | 'boolean' | 'number';
  appBundleId?: string; // Bundle ID of the app to ensure is running before execution
}

/**
 * Apple Script execution result
 */
export interface AppleScriptResult {
  success: boolean;
  output?: string;
  error?: string;
  exitCode?: number;
  executionTime?: number;
}

/**
 * Message sending options
 */
export interface MessageOptions {
  recipient: string; // Phone number or contact name
  message: string;
  service?: 'iMessage' | 'SMS'; // Default: auto-detect
}

/**
 * Call options
 */
export interface CallOptions {
  recipient: string; // Phone number or contact name
  type?: 'phone' | 'facetime-audio' | 'facetime-video'; // Default: phone
}

/**
 * Contact lookup result
 */
export interface ContactInfo {
  name?: string;
  phoneNumbers: string[];
  emails: string[];
}

/**
 * Apple Script tool execution context
 */
export interface AppleToolContext {
  userId: string;
  sessionId?: string;
  agentId?: string;
}

/**
 * Base interface for Apple tools
 */
export interface AppleTool {
  readonly id: string;
  readonly name: string;
  readonly displayName: string;
  readonly description: string;
  readonly categories: string[];
  readonly inputSchema: {
    type: 'object';
    properties: Record<string, any>;
    required?: string[];
  };
  readonly outputSchema?: ExtendedJSONSchema;
  readonly requiredAppleBundleId: string | undefined; // macOS app bundle ID to auto-open and for desktop streaming (e.g., "com.apple.Mail"), or undefined if none
  readonly desktopAppleBundleId: string | undefined; // macOS app bundle ID for desktop streaming (e.g., "com.apple.Mail"), or undefined if not a desktop tool
  readonly autoExecute: boolean; // Whether to auto-execute without user approval (true for read, false for write)

  execute(args: any): Promise<CallToolResult>;
  validateArgs?(args: any): void;
  ensureAppIsRunning?(appName: string): Promise<void>;
}
