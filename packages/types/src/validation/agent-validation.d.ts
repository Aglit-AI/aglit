/**
 * Agent Validation Module
 *
 * Shared validation and sanitization for agent metadata.
 * Used by both public-api and desktop-app to ensure consistent security.
 */
import type {
  AgentAssetDef as AgentAsset,
  P1AgentExamplePhrase as AgentExamplePhrase,
  AgentConfigDef as AgentConfigReference,
} from '../generated/tool-schemas';
export interface AgentValidationError {
  field: string;
  message: string;
  code: 'INVALID_CHARS' | 'TOO_LONG' | 'REQUIRED' | 'INVALID_FORMAT' | 'XSS_DETECTED';
}
export interface AgentValidationResult {
  valid: boolean;
  errors: AgentValidationError[];
  sanitized?: PublishableAgentInfo;
}
/** Publishable asset - omits URI for security, keeps metadata only */
export type PublishableAsset = Omit<AgentAsset, 'uri'>;
/** Profile summary for display on the web page */
export interface PublishableProfileSummary {
  name: string;
  description?: string;
  allowedOrigins?: string[];
  allowedAppIds?: string[];
  allowedCommands?: string[];
  allowedReadDirectories?: string[];
  allowedWriteDirectories?: string[];
}
/**
 * Publishable agent information for display on the web.
 * This is the JSON metadata stored separately from the ZIP archive.
 * Extends core agent config fields and adds publishing-specific metadata.
 */
export interface PublishableAgentInfo extends Pick<
  AgentConfigReference,
  | 'name'
  | 'picture'
  | 'shortDescription'
  | 'systemPrompt'
  | 'categories'
  | 'provider'
  | 'startDirectory'
> {
  /** Agent identifier (maps to AgentConfigReference.id) */
  agentId: string;
  /** Tool IDs the agent can use (optional for publishable info) */
  toolIds?: string[];
  /** Assets without URI for security - only metadata is exposed */
  assets?: PublishableAsset[];
  /** Example phrases for using the agent */
  examplePhrases?: AgentExamplePhrase[];
  /** Introduction phrases for voice mode */
  introductionPhrases?: string[];
  /** Provider and model settings */
  providerSettings?: {
    chatProvider?: string;
    chatModel?: string;
    visionProvider?: string;
    visionModel?: string;
  };
  /** Cross-session memories for the agent (up to 5KB) */
  memories?: string;
  /** Security profile IDs */
  securityConfig?: {
    browserProfileId?: string;
    terminalProfileId?: string;
    desktopAppProfileId?: string;
  };
  /** Browser profile summary for display */
  browserProfile?: PublishableProfileSummary;
  /** Terminal profile summary for display */
  terminalProfile?: Omit<PublishableProfileSummary, 'allowedOrigins'>;
  /** Desktop app profile summary for display */
  desktopAppProfile?: Omit<PublishableProfileSummary, 'allowedOrigins'>;
  /** Upload metadata */
  uploadedAt: string;
  /** Owner user ID */
  ownerId: string;
  /** Platform/OS where agent was created (darwin, linux, win32) */
  platform?: 'darwin' | 'linux' | 'win32' | string;
}
/**
 * Check if a string contains potential XSS patterns
 */
export declare function containsXSS(value: string): boolean;
/**
 * Sanitize a string by removing or escaping dangerous characters
 */
export declare function sanitizeString(value: string, maxLength: number): string;
/**
 * Sanitize a URL without HTML escaping.
 */
export declare function sanitizeUrl(value: string, maxLength: number): string;
/**
 * Validate an identifier (agentId, toolId, profileId)
 */
export declare function validateIdentifier(
  value: string | undefined,
  fieldName: string,
  maxLength: number,
  required?: boolean
): AgentValidationError | null;
/**
 * Validate a display string (name, description, system prompt)
 */
export declare function validateDisplayString(
  value: string | undefined,
  fieldName: string,
  maxLength: number,
  required?: boolean
): AgentValidationError | null;
/**
 * Validate an array of strings
 */
export declare function validateStringArray(
  values: string[] | undefined,
  fieldName: string,
  maxItemLength: number,
  maxCount: number,
  itemValidator?: (value: string, index: number) => AgentValidationError | null
): AgentValidationError[];
/**
 * Validate a URL/origin string
 */
export declare function validateOrigin(value: string, index: number): AgentValidationError | null;
/**
 * Validate a picture URL (must be http/https).
 */
export declare function validatePictureUrl(value: string | undefined): AgentValidationError | null;
/**
 * Validate publishable agent info
 */
export declare function validateAgentInfo(
  info: Partial<PublishableAgentInfo>
): AgentValidationResult;
/**
 * Extract publishable info from an agent archive's agent config and profiles
 */
export declare function extractPublishableInfo(
  agentConfig: {
    id: string;
    name?: string;
    shortDescription?: string;
    picture?: string;
    systemPrompt?: string;
    toolIds?: string[];
    examplePhrases?: Array<
      | {
          phrase: string;
        }
      | string
    >;
    introductionPhrases?: string[];
    categories?: string[];
    securityConfig?: {
      browserProfileId?: string;
      terminalProfileId?: string;
      desktopAppProfileId?: string;
    };
    version?: number;
    provider?: string;
    model?: string;
    assets?: AgentAsset[];
    startDirectory?: string;
    providerSettings?: {
      chatProvider?: string;
      chatModel?: string;
      visionProvider?: string;
      visionModel?: string;
    };
  },
  profiles: {
    browserProfile?: {
      name: string;
      description?: string;
      settings?: {
        securitySettings?: {
          allowedOrigins?: string[];
        };
      };
    };
    terminalProfile?: {
      name: string;
      description?: string;
      settings?: {
        securitySettings?: {
          allowedCommands?: string[];
          allowedReadDirectories?: string[];
          allowedWriteDirectories?: string[];
        };
      };
    };
    desktopAppProfile?: {
      name: string;
      description?: string;
      settings?: {
        securitySettings?: {
          allowedAppIds?: string[];
        };
      };
    };
  },
  ownerId: string,
  platform?: 'darwin' | 'linux' | 'win32' | string
): Partial<PublishableAgentInfo>;
