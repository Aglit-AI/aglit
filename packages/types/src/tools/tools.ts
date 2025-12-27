import { CallToolResult } from '../api';
import { UserConnection } from './auth';
import type { PrimaryLanguageCode } from '../i18n/language-codes';

/**
 * Localized string map - stores translations keyed by language code.
 * English is the default/fallback and should be in the `name`/`description` field.
 *
 * @example
 * {
 *   ko: '브라우저 세션',
 *   ja: 'ブラウザセッション',
 *   zh: '浏览器会话',
 * }
 */
export type LocalizedString = Partial<Record<PrimaryLanguageCode, string>>;

/**
 * Interface for entities that support localized name and description.
 */
export interface Localizable {
  /** Default name (English) */
  name: string;
  /** Default description (English) */
  description: string;
  /** Localized names by language code (optional) */
  localizedName?: LocalizedString;
  /** Localized descriptions by language code (optional) */
  localizedDescription?: LocalizedString;
}

/**
 * Get localized name for an entity.
 * Falls back to default name if translation not available.
 */
export function getLocalizedName(entity: Localizable, lang: PrimaryLanguageCode): string {
  return entity.localizedName?.[lang] ?? entity.name;
}

/**
 * Get localized description for an entity.
 * Falls back to default description if translation not available.
 */
export function getLocalizedDescription(entity: Localizable, lang: PrimaryLanguageCode): string {
  return entity.localizedDescription?.[lang] ?? entity.description;
}

export interface ExtendedTool extends Localizable {
  id: string;
  categories: string[];
  providerId: string;
  requiresAuth: boolean;
  inputSchema?: ToolInputSchema;
  outputSchema?: ToolOutputSchema;
  /** Localized category names (optional) */
  localizedCategories?: LocalizedString[];
}

export interface ToolInputSchema {
  type: 'object';
  properties: Record<string, ToolProperty>;
  required?: string[];
}

export interface ToolProperty {
  type: 'string' | 'number' | 'boolean' | 'array' | 'object';
  description?: string;
  enum?: any[];
  items?: ToolProperty;
  properties?: Record<string, ToolProperty>;
}

export interface ToolOutputSchema {
  type: 'object';
  properties: Record<string, ToolProperty>;
}

export abstract class ToolProvider {
  abstract name: string;
  abstract requiresAuth: boolean;
  authProviderId?: string;
  abstract getTools(): ExtendedTool[];
  abstract executeTool(
    toolName: string,
    args: Record<string, any>,
    userConnection?: UserConnection,
    context?: Record<string, any>
  ): Promise<CallToolResult>;
  initialize?(): Promise<void>;
}

export interface ToolExecution {
  id: string;
  toolName: string;
  userId: string;
  arguments: Record<string, any>;
  status: 'running' | 'completed' | 'failed';
  startedAt: Date;
  completedAt?: Date;
  result?: any;
  error?: string;
  metadata: Record<string, any>;
}
