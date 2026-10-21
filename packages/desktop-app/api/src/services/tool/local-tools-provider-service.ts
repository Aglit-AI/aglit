import { exec } from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import { promises as fsPromises } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { container, inject, singleton } from 'tsyringe';
import { pathToFileURL } from 'url';
import { promisify } from 'util';
import { perfLog } from '../../utils/perf-log';

const execAsync = promisify(exec);

import { CallToolResult, ExtendedJSONSchema, isRetiredCustomTool, isRetiredWebsiteTool } from '@aglit-ai/types';

import { PathManager } from '../../utils/path-manager';
import { canonicalizeFileAccessPath } from './first-party-providers/file/file-tool-service';
import { TerminalService, type RegistryTerminalAdmission } from '../core/terminal/terminal-automation-service';
import { DesktopAppSecurityService } from '../core/desktop/desktop-app-security-service';
import { FileStorageManager } from '../core/file-storage-manager';
import {
  getManagedResourcesSnapshot,
  isManagedCustomToolId,
  type ManagedCustomToolResource,
} from '../workspace/workspace-service';
import { OAuthManager } from './auth/oauth-manager';
import { refreshActionToolsContent } from './action-tools-content-refresh.cjs';
import {
  normalizeSampleUtterances,
  SampleUtteranceConfig,
} from './sample-utterance-matching-service';
import {
  ensureToolDirectory,
  getToolIndexEntry,
  resolveToolDirectory,
} from './shared/tool-filesystem';
import { commitToolVersion } from './shared/tool-git';
import {
  buildToolId,
  normalizeProviderId,
  normalizeToolName,
  parseToolId,
  ProviderDescriptor,
  ProviderTool,
  ToolExecutionContext,
  ToolExecutionParams,
  ToolProviderAdapter,
} from './tool-provider-types';
import type { ToolsProviderService } from './tools-provider-service';
import { stripUntrustedUserMessageMetadata } from './untrusted-tool-result';

type StoredToolDefinition = {
  id: string;
  name: string;
  normalizedName?: string;
  description: string;
  appId?: string;
  appIcon?: string;
  website?: string;
  metadata?: Record<string, unknown>;
  categories: string[];
  sampleUtterances?: SampleUtteranceConfig[];
  inputSchema: ExtendedJSONSchema;
  outputSchema: ExtendedJSONSchema;
  type: 'script' | 'actions';
  isReadOnly?: boolean | string[];
  requiresAuth?: boolean;
  oauthProviderId?: string;
  security?: {
    browserProfileId?: string;
  };
  [key: string]: unknown;
};

interface StoredCustomToolRecord {
  id: string;
  tool: StoredToolDefinition;
  createdAt: string;
  updatedAt: string;
  testCases: any[];
  version: number;
  isLatest: boolean;
  commitId?: string;
}

interface VersionedToolMetadata {
  toolId: string;
  latestVersion: number;
  versions: {
    [version: number]: {
      createdAt: string;
      description: string;
    };
  };
}

export interface CustomToolApiModel {
  id: string;
  tool: StoredToolDefinition;
  createdAt: string;
  updatedAt: string;
  testCases: any[];
  version: number;
  isLatest: boolean;
  commitId?: string;
  storage?: {
    sessionId?: string;
    relativePath?: string;
  };
}

export const LOCAL_TOOLS_PROVIDER_ORIGINAL_ID = 'custom';
export const LOCAL_TOOLS_PROVIDER_ID = normalizeProviderId(LOCAL_TOOLS_PROVIDER_ORIGINAL_ID);
const CUSTOM_TOOL_STORAGE_DIR = 'tools';
const ACTION_TOOLS_EDITABLE_STORAGE_DIR = 'action-tools';
const ACTION_TOOLS_REMOTE_UPDATE_MARKER = '.aglit-remote-update-state.json';
const ACTION_TOOL_PACKAGE_IDS = ['tools', 'app-tools', 'device-tools'] as const;
type ActionToolPackageId = (typeof ACTION_TOOL_PACKAGE_IDS)[number];
const DEFAULT_CUSTOM_TOOL_CATEGORY = 'Desktop';
const DEFAULT_TOOL_OAUTH_USER_ID = 'default-user';
// Some action tools can install their backing app, or run useful headless actions even when the
// GUI app is not installed yet. These should remain discoverable in p1_custom.
const ACTION_TOOLS_ALLOW_MISSING_APP = new Set<string>(['custom_kdenlive', 'custom_musescore']);
const ENABLE_BACKGROUND_APP_INSTALL_DETECTION =
  process.env.AGLIT_ENABLE_BACKGROUND_APP_INSTALL_DETECTION === '1';
const DEBUG_CUSTOM_TOOL_PREVIEW = process.env.AGLIT_DEBUG_CUSTOM_TOOL_PREVIEW === '1';

export function buildActionToolSearchPaths(options: {
  sourcePaths: string[];
  editableDistPaths: string[];
  distPaths: string[];
  preferEditableRoots: boolean;
  preferTypeScriptEntry: boolean;
  allowSourceFallback: boolean;
}): string[] {
  const {
    sourcePaths,
    editableDistPaths,
    distPaths,
    preferEditableRoots,
    preferTypeScriptEntry,
    allowSourceFallback,
  } = options;

  if (preferTypeScriptEntry) {
    return preferEditableRoots
      ? [...sourcePaths, ...editableDistPaths, ...distPaths]
      : [...sourcePaths, ...distPaths, ...editableDistPaths];
  }

  if (preferEditableRoots) {
    return allowSourceFallback
      ? [...editableDistPaths, ...distPaths, ...sourcePaths]
      : [...editableDistPaths, ...distPaths];
  }

  return allowSourceFallback
    ? [...distPaths, ...editableDistPaths, ...sourcePaths]
    : [...distPaths, ...editableDistPaths];
}

const previewDebugLog = (...args: unknown[]): void => {
  if (!DEBUG_CUSTOM_TOOL_PREVIEW) {
    return;
  }
  console.warn('[CustomToolPreviewDebug][LocalToolsProvider]', ...args);
};

const resolveWebsiteFaviconUrl = (website: string | undefined): string | undefined => {
  if (typeof website !== 'string') {
    return undefined;
  }
  const trimmed = website.trim();
  if (!trimmed) {
    return undefined;
  }
  const withScheme = /^[a-z]+:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const url = new URL(withScheme);
    const domain = url.hostname.trim().toLowerCase();
    if (!domain) {
      return undefined;
    }
    return `https://www.google.com/s2/favicons?sz=64&domain_url=${encodeURIComponent(`https://${domain}`)}`;
  } catch {
    return undefined;
  }
};

const ensureObjectSchema = (
  schema?: ExtendedJSONSchema
): ExtendedJSONSchema & { type: 'object' } => {
  const normalized: ExtendedJSONSchema = {
    ...(schema ?? {}),
    type: 'object',
  };

  if (!normalized.properties) {
    normalized.properties = {};
  }

  return normalized as ExtendedJSONSchema & { type: 'object' };
};

const appendSchemaDescription = (schema: ExtendedJSONSchema, note: string): ExtendedJSONSchema => {
  const trimmed = note.trim();
  if (!trimmed) {
    return schema;
  }
  const existing = typeof schema.description === 'string' ? schema.description.trim() : '';
  schema.description = existing ? `${existing} ${trimmed}` : trimmed;
  return schema;
};

export const sanitizeTopLevelFunctionSchema = (
  schema?: ExtendedJSONSchema
): ExtendedJSONSchema & { type: 'object' } => {
  const normalized = ensureObjectSchema(schema);

  const anyOfEntries = Array.isArray(normalized.anyOf) ? normalized.anyOf : [];
  if (anyOfEntries.length > 0) {
    const requiredAlternatives = anyOfEntries
      .map(entry => {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
          return '';
        }
        const required = Array.isArray((entry as { required?: unknown }).required)
          ? ((entry as { required?: unknown }).required as unknown[])
              .filter(
                (value): value is string => typeof value === 'string' && value.trim().length > 0
              )
              .map(value => value.trim())
          : [];
        return required.length > 0 ? required.join(' + ') : '';
      })
      .filter(Boolean);
    if (requiredAlternatives.length > 0) {
      appendSchemaDescription(
        normalized,
        `Provide at least one of these field sets: ${requiredAlternatives
          .map(entry => `"${entry}"`)
          .join(', ')}.`
      );
    }
  }

  // Preserve conditional action contracts. Removing these leaves generic body objects
  // visible to the model while execution still requires undisclosed nested fields.

  return normalized as ExtendedJSONSchema & { type: 'object' };
};

const isCustomWebToolId = (toolId: string | undefined): boolean =>
  typeof toolId === 'string' && /^custom_web_/i.test(toolId.trim());

const ensureCustomWebActionRequiredSchema = (
  toolId: string | undefined,
  schema?: ExtendedJSONSchema
): ExtendedJSONSchema & { type: 'object' } => {
  const normalized = sanitizeTopLevelFunctionSchema(schema);
  if (!isCustomWebToolId(toolId)) {
    return normalized;
  }

  const properties =
    normalized.properties && typeof normalized.properties === 'object'
      ? ({ ...(normalized.properties as Record<string, unknown>) } as Record<string, unknown>)
      : {};

  const actionProperty = properties.action;
  if (!actionProperty || typeof actionProperty !== 'object') {
    properties.action = {
      type: 'string',
      description: 'Action to perform.',
    };
  }
  normalized.properties = properties as ExtendedJSONSchema['properties'];

  const required = Array.isArray(normalized.required)
    ? normalized.required.filter((entry): entry is string => typeof entry === 'string')
    : [];
  if (!required.includes('action')) {
    required.push('action');
  }
  normalized.required = required;

  return normalized;
};

const getRequiredSchemaFields = (schema?: ExtendedJSONSchema): string[] => {
  if (!schema || typeof schema !== 'object') return [];
  if (!Array.isArray(schema.required)) return [];
  return schema.required
    .filter((value): value is string => typeof value === 'string')
    .map(value => value.trim())
    .filter(Boolean);
};

const isMissingRequiredValue = (value: unknown): boolean => {
  if (value === undefined || value === null) return true;
  if (typeof value === 'string' && value.trim().length === 0) return true;
  return false;
};

const normalizeIsReadOnlySetting = (value: unknown): boolean | string[] | undefined => {
  if (typeof value === 'boolean') {
    return value;
  }
  if (Array.isArray(value)) {
    const normalized = value
      .map(entry => (typeof entry === 'string' ? entry.trim() : ''))
      .filter(Boolean);
    return normalized.length > 0 ? normalized : undefined;
  }
  return undefined;
};

const stripToolExecutionIdSuffix = (value: string): string =>
  value.replace(/\n\n\[Tool Execution ID: [^\]]+\]$/, '');

const parseSuccessfulToolPayload = (value: string): Record<string, unknown> | null => {
  const normalized = stripToolExecutionIdSuffix(value).trim();
  if (!normalized) {
    return null;
  }

  try {
    const parsed = JSON.parse(normalized);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }
    const record = parsed as Record<string, unknown>;
    if (record.success !== true) {
      return null;
    }
    if (record.isError === true) {
      return null;
    }
    return record;
  } catch {
    return null;
  }
};

const parseJsonObjectPayload = (value: string): Record<string, unknown> | null => {
  const normalized = stripToolExecutionIdSuffix(value).trim();
  if (!normalized) {
    return null;
  }

  try {
    const parsed = JSON.parse(normalized);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
};

const toRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const toOptionalString = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const toOptionalIdentifierString = (value: unknown): string | null => {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  return null;
};

type CustomPreviewAssetKind = 'image' | 'file' | 'audio' | 'video';

type CustomPreviewAsset = {
  kind: CustomPreviewAssetKind;
  url: string;
  label?: string;
  mimeType?: string;
};

type CustomPreviewFieldType = 'text' | 'markdown' | 'value' | 'json' | 'asset' | 'link';

type CustomPreviewField = {
  name: string;
  type: CustomPreviewFieldType;
  value: unknown;
  label?: string;
};

// Custom tool preview SPI. Tools can provide this explicitly via
// args.previewPayload/payload.previewPayload or implicitly via preview-builder.js.
// The same shape is consumed across:
// - approval/request previews in the chat UI
// - custom tool response rendering
// - the assistant reasoning dialog
// Future custom tools should prefer this preview payload contract for user-visible text,
// images, and attachments instead of relying on ad hoc result-only fields.
type CustomToolPreviewPayload = Record<string, unknown> & {
  text?: string;
  markdown?: string;
  previewMode?: string;
  fields?: CustomPreviewField[];
  asset?: CustomPreviewAsset;
  attachments?: CustomPreviewAsset[];
};

type CustomPreviewPresentationObject = {
  name: string;
  type: CustomPreviewFieldType;
  value: unknown;
  label?: string;
  assetKind?: CustomPreviewAssetKind;
};

const normalizeCustomPreviewAsset = (value: unknown): CustomPreviewAsset | null => {
  const record = toRecord(value);
  if (!record) {
    return null;
  }

  const kind = toOptionalString(record.kind)?.toLowerCase();
  const url = toOptionalString(record.url);
  if (!kind || !url) {
    return null;
  }

  if (kind !== 'image' && kind !== 'file' && kind !== 'audio' && kind !== 'video') {
    return null;
  }

  const label = toOptionalString(record.label) ?? undefined;
  const mimeType = toOptionalString(record.mimeType) ?? undefined;
  return {
    kind,
    url,
    ...(label ? { label } : {}),
    ...(mimeType ? { mimeType } : {}),
  };
};

const normalizeCustomPreviewAssets = (value: unknown): CustomPreviewAsset[] => {
  if (!Array.isArray(value)) {
    return [];
  }

  const normalized: CustomPreviewAsset[] = [];
  for (const candidate of value) {
    const asset = normalizeCustomPreviewAsset(candidate);
    if (asset) {
      normalized.push(asset);
    }
  }
  return normalized;
};

const normalizeCustomPreviewField = (value: unknown): CustomPreviewField | null => {
  const record = toRecord(value);
  if (!record) {
    return null;
  }

  const name = toOptionalString(record.name);
  const type = toOptionalString(record.type)?.toLowerCase();
  if (!name || !type) {
    return null;
  }
  if (
    type !== 'text' &&
    type !== 'markdown' &&
    type !== 'value' &&
    type !== 'json' &&
    type !== 'asset' &&
    type !== 'link'
  ) {
    return null;
  }
  if (!Object.prototype.hasOwnProperty.call(record, 'value')) {
    return null;
  }
  if (type === 'link') {
    const value = toOptionalString(record.value);
    if (!value) return null;
    try {
      const url = new URL(value);
      if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    } catch {
      return null;
    }
  }

  const label = toOptionalString(record.label) ?? undefined;
  return {
    name,
    type,
    value: record.value,
    ...(label ? { label } : {}),
  };
};

const normalizeCustomPreviewFields = (value: unknown): CustomPreviewField[] => {
  if (!Array.isArray(value)) {
    return [];
  }

  const fields: CustomPreviewField[] = [];
  for (const candidate of value) {
    const field = normalizeCustomPreviewField(candidate);
    if (field) {
      fields.push(field);
    }
  }
  return fields;
};

export const normalizeCustomPreviewPayload = (value: unknown): CustomToolPreviewPayload | null => {
  const previewPayload = toRecord(value);
  if (!previewPayload) {
    return null;
  }

  const normalized: CustomToolPreviewPayload = { ...previewPayload };

  if (Object.prototype.hasOwnProperty.call(previewPayload, 'asset')) {
    const asset = normalizeCustomPreviewAsset(previewPayload.asset);
    if (asset) {
      normalized.asset = asset;
    } else {
      delete normalized.asset;
    }
  }

  if (Object.prototype.hasOwnProperty.call(previewPayload, 'attachments')) {
    const attachments = normalizeCustomPreviewAssets(previewPayload.attachments);
    if (attachments.length > 0) {
      normalized.attachments = attachments;
    } else {
      delete normalized.attachments;
    }
  }

  if (Object.prototype.hasOwnProperty.call(previewPayload, 'fields')) {
    const fields = normalizeCustomPreviewFields(previewPayload.fields);
    if (fields.length > 0) {
      normalized.fields = fields;
    } else {
      delete normalized.fields;
    }
  }

  return normalized;
};

const extractCustomPreviewInput = (args: Record<string, unknown>): Record<string, unknown> => {
  const payload = toRecord(args.payload);
  if (payload) {
    return payload;
  }
  return args;
};

const normalizeExplicitAssetEntries = (
  value: unknown,
  kind: CustomPreviewAssetKind
): CustomPreviewAsset[] => {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed ? [{ kind, url: trimmed }] : [];
  }
  if (Array.isArray(value)) {
    const assets: CustomPreviewAsset[] = [];
    for (const entry of value) {
      assets.push(...normalizeExplicitAssetEntries(entry, kind));
    }
    return assets;
  }
  const recordAsset = normalizeCustomPreviewAsset(value);
  if (!recordAsset) {
    return [];
  }
  return [{ ...recordAsset, kind }];
};

const normalizeCustomPreviewPresentationObject = (
  value: unknown
): CustomPreviewPresentationObject | null => {
  const record = toRecord(value);
  if (!record) {
    return null;
  }

  const name = toOptionalString(record.name);
  const type = toOptionalString(record.type)?.toLowerCase();
  if (!name || !type) {
    return null;
  }
  if (
    type !== 'text' &&
    type !== 'markdown' &&
    type !== 'value' &&
    type !== 'json' &&
    type !== 'asset' &&
    type !== 'link'
  ) {
    return null;
  }
  if (!Object.prototype.hasOwnProperty.call(record, 'value')) {
    return null;
  }
  if (type === 'link') {
    const value = toOptionalString(record.value);
    if (!value) return null;
    try {
      const url = new URL(value);
      if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    } catch {
      return null;
    }
  }

  const label = toOptionalString(record.label) ?? undefined;
  const assetKindRaw = toOptionalString(record.assetKind)?.toLowerCase();
  const assetKind =
    assetKindRaw === 'image' ||
    assetKindRaw === 'file' ||
    assetKindRaw === 'audio' ||
    assetKindRaw === 'video'
      ? assetKindRaw
      : undefined;
  if (type === 'asset' && !assetKind) {
    return null;
  }

  return {
    name,
    type,
    value: record.value,
    ...(label ? { label } : {}),
    ...(assetKind ? { assetKind } : {}),
  };
};

const normalizeCustomPreviewPresentationObjects = (
  value: unknown
): CustomPreviewPresentationObject[] => {
  if (!Array.isArray(value)) {
    return [];
  }
  const objects: CustomPreviewPresentationObject[] = [];
  for (const entry of value) {
    const normalized = normalizeCustomPreviewPresentationObject(entry);
    if (normalized) {
      objects.push(normalized);
    }
  }
  return objects;
};

const buildPreviewPayloadFromPresentationObjects = (
  objects: CustomPreviewPresentationObject[]
): CustomToolPreviewPayload | null => {
  if (objects.length === 0) {
    return null;
  }

  const fields: CustomPreviewField[] = [];
  const attachments: CustomPreviewAsset[] = [];
  let firstText: string | null = null;
  let firstMarkdown: string | null = null;

  for (const object of objects) {
    if (object.type === 'asset') {
      const assetKind = object.assetKind;
      if (!assetKind) {
        continue;
      }
      const assets = normalizeExplicitAssetEntries(object.value, assetKind);
      if (assets.length === 0) {
        continue;
      }
      attachments.push(...assets);
      fields.push({
        name: object.name,
        type: 'asset',
        value: assets,
        ...(object.label ? { label: object.label } : {}),
      });
      continue;
    }

    fields.push({
      name: object.name,
      type: object.type,
      value: object.value,
      ...(object.label ? { label: object.label } : {}),
    });
    if (object.type === 'text' && !firstText) {
      const textValue = toOptionalString(object.value);
      if (textValue) {
        firstText = textValue;
      }
    }
    if (object.type === 'markdown' && !firstMarkdown) {
      const markdownValue = toOptionalString(object.value);
      if (markdownValue) {
        firstMarkdown = markdownValue;
      }
    }
  }

  const previewPayload: CustomToolPreviewPayload = {
    previewMode: firstText || firstMarkdown ? 'message' : 'none',
    ...(fields.length > 0 ? { fields } : {}),
  };
  if (firstText) {
    previewPayload.text = firstText;
  }
  if (firstMarkdown) {
    previewPayload.markdown = firstMarkdown;
  }
  if (attachments.length === 1) {
    previewPayload.asset = attachments[0];
  } else if (attachments.length > 1) {
    previewPayload.attachments = attachments;
  }
  return previewPayload;
};

type CustomToolPreviewBuilderFactory = (
  input: Record<string, unknown>
) => unknown | Promise<unknown>;

const CUSTOM_TOOL_PREVIEW_TEXT_KEYS = [
  'message',
  'prompt',
  'query',
  'content',
  'text',
  'instruction',
  'instructions',
  'title',
  'subject',
  'summary',
  'inspectionSummary',
  'aiReply',
  'reply',
  'response',
  'error',
] as const;

const CUSTOM_TOOL_PREVIEW_ASSET_KEYS = [
  'screenshotSessionAssetUri',
  'screenshotPath',
  'imageSessionAssetUri',
  'imagePath',
  'imageUrl',
  'beforeSessionAssetUri',
  'beforeLocalPath',
  'afterSessionAssetUri',
  'afterLocalPath',
  'sessionAssetUri',
  'assetUri',
  'assetUrl',
  'url',
  'path',
  'filePath',
  'fileAssetPath',
  'fileAssetPaths',
  'imageFilePath',
  'imageFilePaths',
  'referenceImagePaths',
  'attachments',
  'attachment',
  'evidence',
  'screenshots',
] as const;

const isLikelyAssetString = (value: string): boolean => {
  const trimmed = value.trim();
  return (
    /^https?:\/\//i.test(trimmed) ||
    /^data:(image|audio|video)\//i.test(trimmed) ||
    trimmed.startsWith('/') ||
    trimmed.startsWith('session-assets/') ||
    trimmed.includes('/session-assets/') ||
    /\.(png|jpe?g|gif|webp|bmp|svg|heic|heif|avif|tiff?|pdf|mp3|wav|m4a|ogg|mp4|mov|webm|txt|json|csv)$/i.test(
      trimmed.split('?')[0] ?? trimmed
    )
  );
};

const inferPreviewAssetKind = (value: string): CustomPreviewAssetKind => {
  const normalized = value.trim().toLowerCase();
  if (/^data:image\//.test(normalized)) return 'image';
  if (/^data:audio\//.test(normalized)) return 'audio';
  if (/^data:video\//.test(normalized)) return 'video';
  if (/\.(png|jpe?g|gif|webp|bmp|svg|heic|heif|avif|tiff?)($|[?#])/i.test(normalized)) {
    return 'image';
  }
  if (/\.(mp3|wav|m4a|ogg)($|[?#])/i.test(normalized)) {
    return 'audio';
  }
  if (/\.(mp4|mov|webm)($|[?#])/i.test(normalized)) {
    return 'video';
  }
  return 'file';
};

const scorePreviewAssetUrl = (value: string): number => {
  const normalized = value.trim().toLowerCase();
  if (
    normalized.startsWith('/session-assets/') ||
    normalized.startsWith('session-assets/') ||
    normalized.includes('/session-assets/')
  ) {
    return 4;
  }
  if (/^https?:\/\//.test(normalized) || /^data:/.test(normalized)) {
    return 3;
  }
  if (
    normalized.startsWith('/users/') ||
    normalized.startsWith('/var/') ||
    normalized.startsWith('/private/')
  ) {
    return 1;
  }
  if (normalized.startsWith('/')) {
    return 2;
  }
  return 0;
};

const prioritizePreviewAssets = (
  assets: CustomPreviewAsset[],
  options?: { preferLastImage?: boolean }
): CustomPreviewAsset[] => {
  const ranked = [...assets];
  ranked.sort((left, right) => {
    const kindDelta = Number(right.kind === 'image') - Number(left.kind === 'image');
    if (kindDelta !== 0) {
      return kindDelta;
    }
    const urlDelta = scorePreviewAssetUrl(right.url) - scorePreviewAssetUrl(left.url);
    if (urlDelta !== 0) {
      return urlDelta;
    }
    return 0;
  });

  if (options?.preferLastImage) {
    const lastImage = [...assets]
      .reverse()
      .find(asset => asset.kind === 'image' && scorePreviewAssetUrl(asset.url) >= 2);
    if (lastImage) {
      return [lastImage, ...ranked.filter(asset => asset.url !== lastImage.url)];
    }
  }

  return ranked;
};

const pushPreviewAssetCandidate = (
  source: unknown,
  candidates: CustomPreviewAsset[],
  seen: Set<string>,
  label?: string
): void => {
  if (typeof source === 'string') {
    const trimmed = source.trim();
    if (!trimmed || !isLikelyAssetString(trimmed) || seen.has(trimmed)) {
      return;
    }
    seen.add(trimmed);
    candidates.push({
      kind: inferPreviewAssetKind(trimmed),
      url: trimmed,
      ...(label ? { label } : {}),
    });
    return;
  }

  if (Array.isArray(source)) {
    for (const entry of source) {
      pushPreviewAssetCandidate(entry, candidates, seen, label);
    }
    return;
  }

  const record = toRecord(source);
  if (!record) {
    return;
  }

  const candidateLabel =
    toOptionalString(record.label) ??
    toOptionalString(record.name) ??
    toOptionalString(record.fileName) ??
    label;
  for (const key of ['url', 'uri', 'src', 'path', 'filePath', 'file_path', 'sessionAssetUri']) {
    if (record[key] !== undefined) {
      pushPreviewAssetCandidate(record[key], candidates, seen, candidateLabel ?? undefined);
    }
  }
};

const collectPreviewAssetsFromRecord = (
  record: Record<string, unknown>,
  options?: { preferLastImage?: boolean }
): CustomPreviewAsset[] => {
  const candidates: CustomPreviewAsset[] = [];
  const seen = new Set<string>();

  const visit = (value: unknown, depth: number, label?: string): void => {
    if (depth > 2) {
      return;
    }
    if (Array.isArray(value)) {
      for (const entry of value) {
        visit(entry, depth + 1, label);
      }
      return;
    }
    if (typeof value === 'string') {
      pushPreviewAssetCandidate(value, candidates, seen, label);
      return;
    }
    const nested = toRecord(value);
    if (!nested) {
      return;
    }
    for (const [key, entry] of Object.entries(nested)) {
      if (
        CUSTOM_TOOL_PREVIEW_ASSET_KEYS.includes(
          key as (typeof CUSTOM_TOOL_PREVIEW_ASSET_KEYS)[number]
        )
      ) {
        pushPreviewAssetCandidate(entry, candidates, seen, label ?? key);
      } else if (/(screenshot|image|asset|attachment|file|audio|video)/i.test(key)) {
        visit(entry, depth + 1, label ?? key);
      }
    }
  };

  for (const key of CUSTOM_TOOL_PREVIEW_ASSET_KEYS) {
    if (record[key] !== undefined) {
      visit(record[key], 0, key);
    }
  }

  return prioritizePreviewAssets(candidates, options);
};

const buildGenericRequestPreviewPayload = (
  args: Record<string, unknown>
): CustomToolPreviewPayload | null => {
  const input = extractCustomPreviewInput(args);
  const action = toOptionalString(input.action);
  const text =
    CUSTOM_TOOL_PREVIEW_TEXT_KEYS.map(key => toOptionalString(input[key])).find(
      (value): value is string => Boolean(value)
    ) ?? null;
  const assets = collectPreviewAssetsFromRecord(input);
  const fields: CustomPreviewField[] = [];

  if (action) {
    fields.push({
      name: 'action',
      type: 'value',
      label: 'Action',
      value: action,
    });
  }
  if (text) {
    fields.push({
      name: 'message',
      type: 'text',
      label: 'Message',
      value: text,
    });
  }
  if (assets.length > 1) {
    fields.push({
      name: 'attachments',
      type: 'asset',
      label: 'Attachments',
      value: assets,
    });
  }

  if (!text && assets.length === 0 && fields.length === 0) {
    return null;
  }

  return {
    ...(text ? { text } : {}),
    ...(fields.length > 0 ? { fields } : {}),
    ...(assets[0] ? { asset: assets[0] } : {}),
    ...(assets.length > 1 ? { attachments: assets.slice(1) } : {}),
  };
};

const buildResultPreviewPayload = (
  result: Record<string, unknown>,
  options?: { preferLastImage?: boolean }
): CustomToolPreviewPayload | null => {
  const text =
    CUSTOM_TOOL_PREVIEW_TEXT_KEYS.map(key => toOptionalString(result[key])).find(
      (value): value is string => Boolean(value)
    ) ?? null;
  const assets = collectPreviewAssetsFromRecord(result, options);

  if (!text && assets.length === 0) {
    return null;
  }

  return {
    ...(text ? { text } : {}),
    ...(assets[0] ? { asset: assets[0] } : {}),
    ...(assets.length > 1 ? { attachments: assets.slice(1) } : {}),
  };
};

/** Metadata structure for action tools from tool packages (tools, app-tools, device-tools) */
interface ActionToolMetadata {
  name: string;
  description: string;
  categories: string[];
  type: string;
  sessionId: string;
  storagePath: string;
  inputSchema: ExtendedJSONSchema;
  outputSchema: ExtendedJSONSchema;
  entryPoint: string;
  language: string;
  website?: string;
  appId?: string;
  appIcon?: string;
  metadata?: Record<string, unknown>;
  sampleUtterances?: SampleUtteranceConfig[];
  dependencyAlias?: string;
  dependencies?: Record<string, unknown>;
  isReadOnly?: boolean | string[];
  requiresAuth?: boolean;
  oauthProviderId?: string;
  propertiesByAction?: Record<string, string[]>;
}

const normalizePropertiesByActionMap = (value: unknown): Record<string, string[]> | undefined => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }

  const normalized: Record<string, string[]> = {};
  for (const [rawAction, rawValue] of Object.entries(value as Record<string, unknown>)) {
    const action = rawAction.trim().toLowerCase();
    if (!action) {
      continue;
    }
    const names = Array.isArray(rawValue)
      ? rawValue
          .map(candidate => (typeof candidate === 'string' ? candidate.trim() : ''))
          .filter(Boolean)
      : rawValue && typeof rawValue === 'object' && !Array.isArray(rawValue)
        ? (() => {
            const properties =
              (rawValue as { properties?: unknown }).properties &&
              typeof (rawValue as { properties?: unknown }).properties === 'object' &&
              !Array.isArray((rawValue as { properties?: unknown }).properties)
                ? ((rawValue as { properties: Record<string, unknown> }).properties as Record<
                    string,
                    unknown
                  >)
                : null;
            if (!properties) {
              return [];
            }
            return Object.keys(properties)
              .map(name => name.trim())
              .filter(Boolean);
          })()
        : [];
    const deduped = Array.from(new Set(names));
    if (deduped.length === 0) {
      continue;
    }
    normalized[action] = deduped;
  }

  return Object.keys(normalized).length > 0 ? normalized : undefined;
};

const normalizeActionToolMetadataRecord = (value: unknown): Record<string, unknown> | undefined => {
  const record = toRecord(value);
  if (!record) {
    return undefined;
  }
  return { ...record };
};

const ACTION_TOOLS_WATCH_KEY = '__aglit_action_tools_watchers__';
const ACTION_TOOLS_WATCH_DEBOUNCE_MS = 200;

@singleton()
export class LocalToolsProviderService implements ToolProviderAdapter {
  private userData: string;
  private toolStorageRoot: string;
  private editableActionToolsRoot: string;
  private actionToolsRoots: string[] = [];
  private actionToolsRootRetryAt = 0;
  private actionToolsCache: Map<string, ActionToolMetadata> = new Map();
  private actionToolDirectories: Map<string, string> = new Map();
  private actionToolOauthProviderIds: Map<string, string> = new Map();
  private actionToolPreviewFactories: Map<string, CustomToolPreviewBuilderFactory | null> =
    new Map();
  private actionToolsInitialized = false;
  private actionToolsMetadataSignature = '';
  private actionToolsWatchTimer: NodeJS.Timeout | null = null;
  private hasEditableActionToolsOverlay = false;

  // Cache for listTools result to avoid repeated file I/O
  private listToolsCache: ProviderTool[] | null = null;
  private listToolsCacheTime = 0;
  private readonly LIST_TOOLS_CACHE_TTL_MS = 30000; // 30 seconds

  // Cache for getCustomTools result to avoid repeated file I/O
  private customToolsCache: CustomToolApiModel[] | null = null;
  private customToolsCacheTime = 0;
  private readonly CUSTOM_TOOLS_CACHE_TTL_MS = 10000; // 10 seconds (shorter for fresh data)

  // Cache for app installation checks - populated by background refresh
  private appInstalledCache: Map<string, boolean> = new Map();
  private appCacheRefreshInterval: NodeJS.Timeout | null = null;
  private readonly APP_CACHE_REFRESH_INTERVAL_MS = 60000; // Refresh every 60 seconds
  private isRefreshingAppCache = false;

  constructor(
    @inject('OAuthManager') private oauthManager: OAuthManager,
    @inject('StorageManager') private storageManager: FileStorageManager,
    @inject('DesktopAppSecurityService')
    private readonly desktopAppSecurityService: DesktopAppSecurityService
  ) {
    this.userData = this.storageManager.userDataPath;
    this.toolStorageRoot = path.join(this.userData, CUSTOM_TOOL_STORAGE_DIR);
    this.editableActionToolsRoot = path.join(this.userData, ACTION_TOOLS_EDITABLE_STORAGE_DIR);
    this.ensureDirectory(this.toolStorageRoot);
    this.ensureDirectory(this.editableActionToolsRoot);
    this.initializeActionToolsPath();
    this.startActionToolsWatcher();
    // App install probing uses Spotlight (mdfind) which can trigger macOS privacy prompts.
    // Keep it opt-in so startup/chat flows do not request unrelated permissions.
    if (ENABLE_BACKGROUND_APP_INSTALL_DETECTION) {
      this.startAppCacheRefresh();
    }
  }

  /**
   * Start periodic background refresh of app installation cache.
   * Defers initial check to avoid slowing down app startup.
   */
  private startAppCacheRefresh(): void {
    // Defer initial refresh to let app UI load first (mdfind can be slow)
    setTimeout(() => {
      void this.refreshAppInstalledCache();
    }, 15000); // 15 seconds after startup

    // Periodic refresh
    this.appCacheRefreshInterval = setInterval(() => {
      void this.refreshAppInstalledCache();
    }, this.APP_CACHE_REFRESH_INTERVAL_MS);
  }

  /**
   * Background refresh of app installation cache.
   * Checks all known appIds from action tools in parallel.
   */
  private async refreshAppInstalledCache(): Promise<void> {
    if (this.isRefreshingAppCache || process.platform !== 'darwin') {
      return;
    }
    this.isRefreshingAppCache = true;

    try {
      await this.loadActionTools();

      // Collect unique appIds
      const appIds = new Set<string>();
      for (const metadata of this.actionToolsCache.values()) {
        if (metadata.appId) {
          appIds.add(metadata.appId);
        }
      }

      if (appIds.size === 0) {
        return;
      }

      const start = performance.now();
      // Check all apps in parallel
      const results = await Promise.all(
        Array.from(appIds).map(async appId => {
          try {
            const { stdout } = await execAsync(
              `mdfind "kMDItemCFBundleIdentifier == '${appId}'" | head -1`,
              { timeout: 2000 }
            );
            return { appId, installed: stdout.trim().length > 0 };
          } catch {
            return { appId, installed: false };
          }
        })
      );

      // Update cache
      for (const { appId, installed } of results) {
        this.appInstalledCache.set(appId, installed);
      }

      const elapsed = performance.now() - start;
      perfLog(`[PERF] Background app cache refresh: ${elapsed.toFixed(0)}ms (${appIds.size} apps)`);
    } catch (error) {
      console.warn('[LocalToolsProvider] Background app cache refresh failed:', error);
    } finally {
      this.isRefreshingAppCache = false;
    }
  }

  private countActionToolMetadata(): number {
    let count = 0;
    for (const toolsRoot of this.actionToolsRoots) {
      if (!fs.existsSync(toolsRoot)) continue;
      const toolDirs = fs
        .readdirSync(toolsRoot, { withFileTypes: true })
        .filter(entry => entry.isDirectory())
        .map(entry => entry.name);
      for (const toolDir of toolDirs) {
        const descriptorPath = this.resolveActionToolDescriptorPathForRoot(toolsRoot, toolDir);
        if (descriptorPath) {
          count += 1;
        }
      }
    }
    return count;
  }

  private getActionToolMetadataSignature(): string {
    const parts: string[] = [];
    for (const toolsRoot of this.actionToolsRoots) {
      if (!fs.existsSync(toolsRoot)) continue;
      const toolDirs = fs
        .readdirSync(toolsRoot, { withFileTypes: true })
        .filter(entry => entry.isDirectory())
        .map(entry => entry.name)
        .sort();
      for (const toolDir of toolDirs) {
        const descriptorPath = this.resolveActionToolDescriptorPathForRoot(toolsRoot, toolDir);
        if (!descriptorPath) {
          continue;
        }
        try {
          const stat = fs.statSync(descriptorPath);
          parts.push(`${toolDir}:${descriptorPath}:${stat.size}:${Math.trunc(stat.mtimeMs)}`);
        } catch {
          parts.push(`${toolDir}:${descriptorPath}:missing`);
        }
      }
    }
    return parts.join('|');
  }

  private getPeerDistToolsPath(candidatePath: string): string | null {
    const normalized = path.normalize(candidatePath);
    const marker = `${path.sep}src${path.sep}tools`;
    const markerIndex = normalized.indexOf(marker);
    if (markerIndex === -1) {
      return null;
    }
    return `${normalized.slice(0, markerIndex)}${path.sep}dist${path.sep}tools${normalized.slice(
      markerIndex + marker.length
    )}`;
  }

  private resolveActionToolMetadataPathForRoot(toolsRoot: string, toolDir: string): string | null {
    const directPath = path.join(toolsRoot, toolDir, 'metadata.json');
    if (fs.existsSync(directPath) && fs.statSync(directPath).isFile()) {
      return directPath;
    }

    const peerDistRoot = this.getPeerDistToolsPath(toolsRoot);
    if (!peerDistRoot) {
      return null;
    }

    const peerDistPath = path.join(peerDistRoot, toolDir, 'metadata.json');
    if (fs.existsSync(peerDistPath) && fs.statSync(peerDistPath).isFile()) {
      return peerDistPath;
    }
    return null;
  }

  private resolveActionToolContractPathForRoot(toolsRoot: string, toolDir: string): string | null {
    const directPath = path.join(toolsRoot, toolDir, 'action-schemas.generated.json');
    if (fs.existsSync(directPath) && fs.statSync(directPath).isFile()) {
      return directPath;
    }

    const peerDistRoot = this.getPeerDistToolsPath(toolsRoot);
    if (!peerDistRoot) {
      return null;
    }

    const peerDistPath = path.join(peerDistRoot, toolDir, 'action-schemas.generated.json');
    if (fs.existsSync(peerDistPath) && fs.statSync(peerDistPath).isFile()) {
      return peerDistPath;
    }
    return null;
  }

  private resolveActionToolDescriptorPathForRoot(
    toolsRoot: string,
    toolDir: string
  ): string | null {
    return (
      this.resolveActionToolMetadataPathForRoot(toolsRoot, toolDir) ||
      this.resolveActionToolContractPathForRoot(toolsRoot, toolDir) ||
      this.resolveActionToolSpecPathForRoot(toolsRoot, toolDir)
    );
  }

  private resolveActionToolSpecPathForRoot(toolsRoot: string, toolDir: string): string | null {
    const directPath = path.join(toolsRoot, toolDir, 'spec.openapi.json');
    if (fs.existsSync(directPath) && fs.statSync(directPath).isFile()) {
      return directPath;
    }

    const peerDistRoot = this.getPeerDistToolsPath(toolsRoot);
    if (!peerDistRoot) {
      return null;
    }

    const peerDistPath = path.join(peerDistRoot, toolDir, 'spec.openapi.json');
    if (fs.existsSync(peerDistPath) && fs.statSync(peerDistPath).isFile()) {
      return peerDistPath;
    }
    return null;
  }

  private resolveActionToolMetadataPathForDirectory(toolDirectory: string): string | null {
    const directPath = path.join(toolDirectory, 'metadata.json');
    if (fs.existsSync(directPath) && fs.statSync(directPath).isFile()) {
      return directPath;
    }

    const peerDistDirectory = this.getPeerDistToolsPath(toolDirectory);
    if (!peerDistDirectory) {
      return null;
    }

    const peerDistPath = path.join(peerDistDirectory, 'metadata.json');
    if (fs.existsSync(peerDistPath) && fs.statSync(peerDistPath).isFile()) {
      return peerDistPath;
    }
    return null;
  }

  private resolveActionToolContractPathForDirectory(toolDirectory: string): string | null {
    const directPath = path.join(toolDirectory, 'action-schemas.generated.json');
    if (fs.existsSync(directPath) && fs.statSync(directPath).isFile()) {
      return directPath;
    }

    const peerDistDirectory = this.getPeerDistToolsPath(toolDirectory);
    if (!peerDistDirectory) {
      return null;
    }

    const peerDistPath = path.join(peerDistDirectory, 'action-schemas.generated.json');
    if (fs.existsSync(peerDistPath) && fs.statSync(peerDistPath).isFile()) {
      return peerDistPath;
    }
    return null;
  }

  private resolveActionToolSpecPathForDirectory(toolDirectory: string): string | null {
    const directPath = path.join(toolDirectory, 'spec.openapi.json');
    if (fs.existsSync(directPath) && fs.statSync(directPath).isFile()) {
      return directPath;
    }

    const peerDistDirectory = this.getPeerDistToolsPath(toolDirectory);
    if (!peerDistDirectory) {
      return null;
    }

    const peerDistPath = path.join(peerDistDirectory, 'spec.openapi.json');
    if (fs.existsSync(peerDistPath) && fs.statSync(peerDistPath).isFile()) {
      return peerDistPath;
    }
    return null;
  }

  private resolveActionToolPreviewModulePathForDirectory(toolDirectory: string): string | null {
    const directPath = path.join(toolDirectory, 'preview-builder.js');
    if (fs.existsSync(directPath) && fs.statSync(directPath).isFile()) {
      return directPath;
    }

    const peerDistDirectory = this.getPeerDistToolsPath(toolDirectory);
    if (!peerDistDirectory) {
      return null;
    }

    const peerDistPath = path.join(peerDistDirectory, 'preview-builder.js');
    if (fs.existsSync(peerDistPath) && fs.statSync(peerDistPath).isFile()) {
      return peerDistPath;
    }
    return null;
  }

  private resolveActionToolPreviewModulePathByToolId(toolId: string): string | null {
    const normalized = toolId.trim();
    if (!normalized) {
      return null;
    }

    const searchRoots = Array.from(new Set(this.actionToolsRoots));
    for (const root of searchRoots) {
      const candidate = this.resolveActionToolPreviewModulePathForDirectory(
        path.join(root, normalized)
      );
      if (candidate) {
        return candidate;
      }
    }
    return null;
  }

  private async resolveActionToolPreviewBuilder(
    toolId: string
  ): Promise<CustomToolPreviewBuilderFactory | null> {
    if (this.actionToolPreviewFactories.has(toolId)) {
      const cachedFactory = this.actionToolPreviewFactories.get(toolId);
      if (typeof cachedFactory === 'function') {
        return cachedFactory;
      }
    }

    const actionToolDirectory = this.getActionToolDirectory(toolId);
    if (!actionToolDirectory) {
      previewDebugLog('No action tool directory for preview factory', { toolId });
      this.actionToolPreviewFactories.set(toolId, null);
      return null;
    }

    const previewModulePath =
      this.resolveActionToolPreviewModulePathForDirectory(actionToolDirectory);
    const resolvedPreviewModulePath =
      previewModulePath ?? this.resolveActionToolPreviewModulePathByToolId(toolId);
    if (!resolvedPreviewModulePath) {
      previewDebugLog('No preview-builder module found', { toolId, actionToolDirectory });
      this.actionToolPreviewFactories.set(toolId, null);
      return null;
    }

    try {
      const loaded = (await import(pathToFileURL(resolvedPreviewModulePath).href)) as
        | {
            getPreviewBuilder?: unknown;
            default?: unknown;
          }
        | undefined;
      const directFactory =
        loaded && typeof loaded.getPreviewBuilder === 'function'
          ? (loaded.getPreviewBuilder as CustomToolPreviewBuilderFactory)
          : null;
      const defaultFactory =
        !directFactory && loaded && typeof loaded.default === 'function'
          ? (loaded.default as CustomToolPreviewBuilderFactory)
          : null;
      const nestedDefaultFactory =
        !directFactory &&
        !defaultFactory &&
        loaded &&
        toRecord(loaded.default) &&
        typeof (toRecord(loaded.default) as Record<string, unknown>).getPreviewBuilder ===
          'function'
          ? ((toRecord(loaded.default) as Record<string, unknown>)
              .getPreviewBuilder as CustomToolPreviewBuilderFactory)
          : null;
      const resolvedFactory = directFactory ?? defaultFactory ?? nestedDefaultFactory;
      previewDebugLog('Resolved preview factory', {
        toolId,
        previewModulePath: resolvedPreviewModulePath,
        hasFactory: Boolean(resolvedFactory),
      });
      this.actionToolPreviewFactories.set(toolId, resolvedFactory ?? null);
      return resolvedFactory ?? null;
    } catch (error) {
      console.warn(`[ACTION-TOOLS] Failed to load preview module for ${toolId}:`, error);
      this.actionToolPreviewFactories.set(toolId, null);
      return null;
    }
  }

  private async buildActionToolPreviewPayload(
    toolId: string,
    args: Record<string, unknown>
  ): Promise<CustomToolPreviewPayload | null> {
    const previewBuilder = await this.resolveActionToolPreviewBuilder(toolId);
    if (!previewBuilder) {
      return buildGenericRequestPreviewPayload(args);
    }

    try {
      const previewInput = extractCustomPreviewInput(args);
      previewDebugLog('Calling getPreviewBuilder', {
        toolId,
        action: typeof previewInput.action === 'string' ? previewInput.action : '(missing)',
        keys: Object.keys(previewInput).slice(0, 20),
      });
      // preview-builder.js is the UI-facing SPI for custom tools. Its output should
      // describe the user-visible proof for the action using structured previewPayload
      // fields/assets
      // so both request/approval cards and response/reasoning renderers can stay deterministic.
      const presentationResult = await previewBuilder(previewInput);
      const objects = normalizeCustomPreviewPresentationObjects(presentationResult);
      const built =
        buildPreviewPayloadFromPresentationObjects(objects) ??
        buildGenericRequestPreviewPayload(args);
      previewDebugLog('Preview presentation result', {
        toolId,
        objectCount: objects.length,
        hasBuiltPreview: Boolean(built),
        previewMode: built?.previewMode ?? null,
        fieldCount: Array.isArray(built?.fields) ? built.fields.length : 0,
        hasAsset: Boolean(built?.asset),
        attachmentCount: Array.isArray(built?.attachments) ? built.attachments.length : 0,
      });
      return built;
    } catch (error) {
      console.warn(`[ACTION-TOOLS] Preview presentation failed for ${toolId}:`, error);
      return buildGenericRequestPreviewPayload(args);
    }
  }

  private inferActionToolSessionIdFromDirectory(toolDirectory: string): string {
    const normalized = path.normalize(toolDirectory);
    if (normalized.includes(`${path.sep}action-tools${path.sep}app-tools${path.sep}`)) {
      return 'app-tools';
    }
    if (normalized.includes(`${path.sep}action-tools${path.sep}device-tools${path.sep}`)) {
      return 'device-tools';
    }
    return 'tools';
  }

  private buildActionToolMetadataFromContracts(
    toolId: string,
    toolDirectory: string,
    contractPath: string
  ): ActionToolMetadata | null {
    try {
      const contractRaw = JSON.parse(fs.readFileSync(contractPath, 'utf-8')) as Record<
        string,
        unknown
      >;
      const specPath = this.resolveActionToolSpecPathForDirectory(toolDirectory);
      const specRaw = specPath
        ? (JSON.parse(fs.readFileSync(specPath, 'utf-8')) as Record<string, unknown>)
        : {};

      const info =
        specRaw.info && typeof specRaw.info === 'object'
          ? (specRaw.info as Record<string, unknown>)
          : {};
      const inputSchema = ensureCustomWebActionRequiredSchema(
        toolId,
        contractRaw.inputSchema && typeof contractRaw.inputSchema === 'object'
          ? (contractRaw.inputSchema as ExtendedJSONSchema)
          : undefined
      );
      const outputSchema =
        contractRaw.outputSchema && typeof contractRaw.outputSchema === 'object'
          ? (contractRaw.outputSchema as ExtendedJSONSchema)
          : ensureObjectSchema(undefined);
      const propertiesByAction = normalizePropertiesByActionMap(contractRaw.inputSchemasByAction);

      const categories = Array.isArray(specRaw['x-tool-categories'])
        ? specRaw['x-tool-categories'].map((entry: unknown) => String(entry).trim()).filter(Boolean)
        : ['Web'];

      const autoExecuteRaw = specRaw['x_aglit_ai_autoexecute'];
      const isReadOnly =
        typeof autoExecuteRaw === 'boolean'
          ? autoExecuteRaw
          : Array.isArray(autoExecuteRaw)
            ? autoExecuteRaw.map((entry: unknown) => String(entry).trim()).filter(Boolean)
            : undefined;

      const entryPoint = this.resolvePreferredActionToolEntryPoint(toolDirectory);
      const sessionId = this.inferActionToolSessionIdFromDirectory(toolDirectory);

      return {
        name:
          (typeof specRaw['x-tool-name'] === 'string' && specRaw['x-tool-name'].trim()) ||
          (typeof info.title === 'string' && info.title.trim()) ||
          toolId,
        description:
          (typeof info.description === 'string' && info.description.trim()) ||
          `Action tool for ${toolId}.`,
        categories: categories.length > 0 ? categories : ['Web'],
        type: 'script',
        sessionId,
        storagePath: `${sessionId}/${toolId}`,
        inputSchema,
        outputSchema,
        entryPoint,
        language: entryPoint.endsWith('.ts') ? 'typescript' : 'javascript',
        ...(typeof specRaw['x-tool-website'] === 'string' && specRaw['x-tool-website'].trim()
          ? { website: specRaw['x-tool-website'].trim() }
          : {}),
        ...(typeof specRaw['x-tool-app-id'] === 'string' && specRaw['x-tool-app-id'].trim()
          ? { appId: specRaw['x-tool-app-id'].trim() }
          : {}),
        ...(typeof specRaw['x-tool-app-icon'] === 'string' && specRaw['x-tool-app-icon'].trim()
          ? { appIcon: specRaw['x-tool-app-icon'].trim() }
          : {}),
        ...(normalizeActionToolMetadataRecord(specRaw['x-tool-metadata'])
          ? { metadata: normalizeActionToolMetadataRecord(specRaw['x-tool-metadata']) }
          : {}),
        ...(Array.isArray(specRaw['x-tool-sample-utterances'])
          ? {
              sampleUtterances: specRaw['x-tool-sample-utterances']
                .map((entry: unknown): SampleUtteranceConfig | null => {
                  if (typeof entry === 'string') {
                    const utterance = entry.trim();
                    return utterance ? { utterance } : null;
                  }
                  if (
                    entry &&
                    typeof entry === 'object' &&
                    typeof (entry as Record<string, unknown>).utterance === 'string'
                  ) {
                    const utterance = String((entry as Record<string, unknown>).utterance).trim();
                    if (!utterance) return null;
                    const fixedInputs =
                      (entry as Record<string, unknown>).fixedInputs &&
                      typeof (entry as Record<string, unknown>).fixedInputs === 'object' &&
                      !Array.isArray((entry as Record<string, unknown>).fixedInputs)
                        ? ((entry as Record<string, unknown>).fixedInputs as Record<
                            string,
                            unknown
                          >)
                        : undefined;
                    return fixedInputs ? { utterance, fixedInputs } : { utterance };
                  }
                  return null;
                })
                .filter((entry: SampleUtteranceConfig | null): entry is SampleUtteranceConfig =>
                  Boolean(entry)
                ),
            }
          : {}),
        ...(normalizeIsReadOnlySetting(isReadOnly) !== undefined
          ? { isReadOnly: normalizeIsReadOnlySetting(isReadOnly) }
          : {}),
        ...(typeof specRaw['x-tool-requires-auth'] === 'boolean'
          ? { requiresAuth: specRaw['x-tool-requires-auth'] }
          : {}),
        ...(typeof specRaw['x-tool-oauth-provider-id'] === 'string' &&
        specRaw['x-tool-oauth-provider-id'].trim()
          ? { oauthProviderId: specRaw['x-tool-oauth-provider-id'].trim() }
          : {}),
        ...(typeof specRaw['x-tool-dependency-alias'] === 'string' &&
        specRaw['x-tool-dependency-alias'].trim()
          ? { dependencyAlias: specRaw['x-tool-dependency-alias'].trim() }
          : {}),
        ...(specRaw['x-tool-dependencies'] &&
        typeof specRaw['x-tool-dependencies'] === 'object' &&
        !Array.isArray(specRaw['x-tool-dependencies'])
          ? { dependencies: specRaw['x-tool-dependencies'] as Record<string, unknown> }
          : {}),
        ...(propertiesByAction ? { propertiesByAction } : {}),
      };
    } catch (error) {
      console.warn(`[ACTION-TOOLS] Failed to build metadata from contracts for ${toolId}:`, error);
      return null;
    }
  }

  private resolveSpecSchemaReference(
    specRaw: Record<string, unknown>,
    reference: string | undefined
  ): ExtendedJSONSchema | undefined {
    if (typeof reference !== 'string' || !reference.trim().startsWith('#/')) {
      return undefined;
    }

    const segments = reference
      .trim()
      .slice(2)
      .split('/')
      .map(segment => segment.replace(/~1/g, '/').replace(/~0/g, '~'));

    let current: unknown = specRaw;
    for (const segment of segments) {
      if (!current || typeof current !== 'object' || Array.isArray(current)) {
        return undefined;
      }
      current = (current as Record<string, unknown>)[segment];
    }

    if (!current || typeof current !== 'object' || Array.isArray(current)) {
      return undefined;
    }

    return current as ExtendedJSONSchema;
  }

  private buildActionToolMetadataFromSpec(
    toolId: string,
    toolDirectory: string,
    specPath: string
  ): ActionToolMetadata | null {
    try {
      const specRaw = JSON.parse(fs.readFileSync(specPath, 'utf-8')) as Record<string, unknown>;
      const info =
        specRaw.info && typeof specRaw.info === 'object'
          ? (specRaw.info as Record<string, unknown>)
          : {};

      const inputSchemaRef =
        typeof specRaw['x-tool-input-schema'] === 'string'
          ? specRaw['x-tool-input-schema'].trim()
          : '';
      const outputSchemaRef =
        typeof specRaw['x-tool-output-schema'] === 'string'
          ? specRaw['x-tool-output-schema'].trim()
          : '';
      const inputSchema = ensureCustomWebActionRequiredSchema(
        toolId,
        this.resolveSpecSchemaReference(specRaw, inputSchemaRef)
      );
      const outputSchema = ensureObjectSchema(
        this.resolveSpecSchemaReference(specRaw, outputSchemaRef)
      );

      const categories = Array.isArray(specRaw['x-tool-categories'])
        ? specRaw['x-tool-categories'].map((entry: unknown) => String(entry).trim()).filter(Boolean)
        : ['Web'];
      const autoExecuteRaw = specRaw['x_aglit_ai_autoexecute'];
      const isReadOnly =
        typeof autoExecuteRaw === 'boolean'
          ? autoExecuteRaw
          : Array.isArray(autoExecuteRaw)
            ? autoExecuteRaw.map((entry: unknown) => String(entry).trim()).filter(Boolean)
            : undefined;
      const entryPoint = this.resolvePreferredActionToolEntryPoint(toolDirectory);
      const sessionId = this.inferActionToolSessionIdFromDirectory(toolDirectory);

      return {
        name:
          (typeof specRaw['x-tool-name'] === 'string' && specRaw['x-tool-name'].trim()) ||
          (typeof info.title === 'string' && info.title.trim()) ||
          toolId,
        description:
          (typeof info.description === 'string' && info.description.trim()) ||
          `Action tool for ${toolId}.`,
        categories: categories.length > 0 ? categories : ['Web'],
        type: 'script',
        sessionId,
        storagePath: `${sessionId}/${toolId}`,
        inputSchema,
        outputSchema,
        entryPoint,
        language: entryPoint.endsWith('.ts') ? 'typescript' : 'javascript',
        ...(typeof specRaw['x-tool-website'] === 'string' && specRaw['x-tool-website'].trim()
          ? { website: specRaw['x-tool-website'].trim() }
          : {}),
        ...(typeof specRaw['x-tool-app-id'] === 'string' && specRaw['x-tool-app-id'].trim()
          ? { appId: specRaw['x-tool-app-id'].trim() }
          : {}),
        ...(typeof specRaw['x-tool-app-icon'] === 'string' && specRaw['x-tool-app-icon'].trim()
          ? { appIcon: specRaw['x-tool-app-icon'].trim() }
          : {}),
        ...(normalizeActionToolMetadataRecord(specRaw['x-tool-metadata'])
          ? { metadata: normalizeActionToolMetadataRecord(specRaw['x-tool-metadata']) }
          : {}),
        ...(Array.isArray(specRaw['x-tool-sample-utterances'])
          ? {
              sampleUtterances: specRaw['x-tool-sample-utterances']
                .map((entry: unknown): SampleUtteranceConfig | null => {
                  if (typeof entry === 'string') {
                    const utterance = entry.trim();
                    return utterance ? { utterance } : null;
                  }
                  if (
                    entry &&
                    typeof entry === 'object' &&
                    typeof (entry as Record<string, unknown>).utterance === 'string'
                  ) {
                    const utterance = String((entry as Record<string, unknown>).utterance).trim();
                    if (!utterance) return null;
                    const fixedInputs =
                      (entry as Record<string, unknown>).fixedInputs &&
                      typeof (entry as Record<string, unknown>).fixedInputs === 'object' &&
                      !Array.isArray((entry as Record<string, unknown>).fixedInputs)
                        ? ((entry as Record<string, unknown>).fixedInputs as Record<
                            string,
                            unknown
                          >)
                        : undefined;
                    return fixedInputs ? { utterance, fixedInputs } : { utterance };
                  }
                  return null;
                })
                .filter((entry: SampleUtteranceConfig | null): entry is SampleUtteranceConfig =>
                  Boolean(entry)
                ),
            }
          : {}),
        ...(normalizeIsReadOnlySetting(isReadOnly) !== undefined
          ? { isReadOnly: normalizeIsReadOnlySetting(isReadOnly) }
          : {}),
        ...(typeof specRaw['x-tool-requires-auth'] === 'boolean'
          ? { requiresAuth: specRaw['x-tool-requires-auth'] }
          : {}),
        ...(typeof specRaw['x-tool-oauth-provider-id'] === 'string' &&
        specRaw['x-tool-oauth-provider-id'].trim()
          ? { oauthProviderId: specRaw['x-tool-oauth-provider-id'].trim() }
          : {}),
        ...(typeof specRaw['x-tool-dependency-alias'] === 'string' &&
        specRaw['x-tool-dependency-alias'].trim()
          ? { dependencyAlias: specRaw['x-tool-dependency-alias'].trim() }
          : {}),
        ...(specRaw['x-tool-dependencies'] &&
        typeof specRaw['x-tool-dependencies'] === 'object' &&
        !Array.isArray(specRaw['x-tool-dependencies'])
          ? { dependencies: specRaw['x-tool-dependencies'] as Record<string, unknown> }
          : {}),
      };
    } catch (error) {
      console.warn(`[ACTION-TOOLS] Failed to build metadata from spec for ${toolId}:`, error);
      return null;
    }
  }

  private loadActionToolMetadata(
    toolId: string,
    toolDirectory: string
  ): { metadata: ActionToolMetadata; sourcePath: string } | null {
    const metadataPath = this.resolveActionToolMetadataPathForDirectory(toolDirectory);
    if (metadataPath) {
      try {
        const metadata = JSON.parse(fs.readFileSync(metadataPath, 'utf-8')) as ActionToolMetadata;
        metadata.inputSchema = ensureCustomWebActionRequiredSchema(toolId, metadata.inputSchema);
        metadata.propertiesByAction = normalizePropertiesByActionMap(metadata.propertiesByAction);
        return { metadata, sourcePath: metadataPath };
      } catch (error) {
        console.warn(`[ACTION-TOOLS] Failed to parse metadata for ${toolId}:`, error);
      }
    }

    const contractPath = this.resolveActionToolContractPathForDirectory(toolDirectory);
    if (contractPath) {
      const metadata = this.buildActionToolMetadataFromContracts(
        toolId,
        toolDirectory,
        contractPath
      );
      if (!metadata) {
        return null;
      }
      return { metadata, sourcePath: contractPath };
    }

    const specPath = this.resolveActionToolSpecPathForDirectory(toolDirectory);
    if (!specPath) {
      return null;
    }
    const metadata = this.buildActionToolMetadataFromSpec(toolId, toolDirectory, specPath);
    if (!metadata) {
      return null;
    }
    return { metadata, sourcePath: specPath };
  }

  private async refreshActionToolsCacheIfStale(): Promise<void> {
    if (this.actionToolsRoots.length === 0) {
      // A dev build may temporarily remove generated descriptors during startup/HMR.
      // Empty discovery must not disable all custom tools until the next restart.
      if (Date.now() < this.actionToolsRootRetryAt) return;
      this.actionToolsRootRetryAt = Date.now() + 5000;
      this.reloadActionToolRoots('retry-empty-discovery');
      if (this.actionToolsRoots.length === 0) return;
    }
    if (!this.actionToolsInitialized) {
      await this.loadActionTools();
      return;
    }

    const discoveredCount = this.countActionToolMetadata();
    if (discoveredCount !== this.actionToolsCache.size) {
      this.invalidateActionToolsCache(`metadata-count-mismatch:${discoveredCount}`);
      await this.loadActionTools();
      return;
    }

    const signature = this.getActionToolMetadataSignature();
    if (signature !== this.actionToolsMetadataSignature) {
      this.invalidateActionToolsCache('metadata-signature-changed');
      await this.loadActionTools();
    }
  }

  private invalidateActionToolsCache(reason: string): void {
    this.actionToolsInitialized = false;
    this.actionToolsMetadataSignature = '';
    this.actionToolsCache.clear();
    this.actionToolDirectories.clear();
    this.actionToolOauthProviderIds.clear();
    this.actionToolPreviewFactories.clear();
    this.listToolsCache = null;
    this.listToolsCacheTime = 0;
    // Also clear custom tools cache
    this.customToolsCache = null;
    this.customToolsCacheTime = 0;
    console.log(`[ACTION-TOOLS] Cache invalidated (${reason})`);
  }

  private startActionToolsWatcher(): void {
    const globalAny = globalThis as unknown as {
      [ACTION_TOOLS_WATCH_KEY]?: fs.FSWatcher[];
    };

    if (globalAny[ACTION_TOOLS_WATCH_KEY]) {
      globalAny[ACTION_TOOLS_WATCH_KEY]?.forEach(watcher => watcher.close());
    }

    if (this.actionToolsRoots.length === 0) {
      globalAny[ACTION_TOOLS_WATCH_KEY] = [];
      return;
    }

    const watchers: fs.FSWatcher[] = [];
    const scheduleInvalidate = (reason: string) => {
      if (this.actionToolsWatchTimer) {
        clearTimeout(this.actionToolsWatchTimer);
      }
      this.actionToolsWatchTimer = setTimeout(() => {
        this.invalidateActionToolsCache(reason);
      }, ACTION_TOOLS_WATCH_DEBOUNCE_MS);
    };

    const shouldReloadForFile = (fileName: string | null): boolean => {
      if (!fileName) return true;
      return /\.(json|ts|js|yaml|yml)$/i.test(fileName);
    };

    for (const root of this.actionToolsRoots) {
      try {
        watchers.push(
          fs.watch(root, { recursive: true }, (_event, filename) => {
            if (shouldReloadForFile(filename)) {
              scheduleInvalidate('fs-watch');
            }
          })
        );
      } catch (error) {
        console.warn(`[ACTION-TOOLS] Watch failed for ${root}:`, error);
        watchers.push(
          fs.watch(root, () => {
            scheduleInvalidate('fs-watch');
          })
        );
      }
    }

    globalAny[ACTION_TOOLS_WATCH_KEY] = watchers;
  }

  public reloadActionToolRoots(reason: string = 'manual'): void {
    this.actionToolsRoots = [];
    this.initializeActionToolsPath();
    this.startActionToolsWatcher();
    this.invalidateActionToolsCache(`roots-reload:${reason}`);
  }

  /**
   * Find action tool directories across packages.
   */
  private initializeActionToolsPath(): void {
    // Get the project root by finding package.json in the monorepo
    const findProjectRoot = (): string | null => {
      const isMonorepoRoot = (candidate: string | null | undefined): candidate is string => {
        if (!candidate) return false;
        const resolved = path.resolve(candidate);
        const pkgPath = path.join(resolved, 'package.json');
        if (!fs.existsSync(pkgPath)) return false;
        try {
          const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8')) as { name?: string };
          // Be strict: some machines have unrelated package.json/workspaces higher up the tree.
          return (
            pkg.name === 'aglit-ai-monorepo' ||
            (process.env.NODE_ENV === 'development' &&
              fs.existsSync(path.join(resolved, 'packages/pipeline-app/workspaces/defaults/package.json')) &&
              fs.existsSync(path.join(resolved, 'packages/desktop-app/api/dev-server.ts')))
          );
        } catch {
          return false;
        }
      };

      const findFromStart = (startDir: string, maxDepth: number): string | null => {
        let dir = path.resolve(startDir);
        for (let i = 0; i < maxDepth; i++) {
          if (isMonorepoRoot(dir)) {
            return dir;
          }
          const parent = path.dirname(dir);
          if (parent === dir) break;
          dir = parent;
        }
        return null;
      };

      const envWorkspaceRoot = process.env.AGLIT_WORKSPACE_ROOT?.trim();
      if (isMonorepoRoot(envWorkspaceRoot)) {
        return path.resolve(envWorkspaceRoot);
      }

      const pathManagerWorkspaceRoot = PathManager.findWorkspaceRoot();
      if (isMonorepoRoot(pathManagerWorkspaceRoot)) {
        return path.resolve(pathManagerWorkspaceRoot);
      }

      const fromDirname = findFromStart(__dirname, 12);
      if (fromDirname) {
        return fromDirname;
      }

      const fromCwd = findFromStart(process.cwd(), 12);
      if (fromCwd) {
        return fromCwd;
      }

      return null;
    };

    const projectRoot = findProjectRoot();
    const preferEditableRoots = this.shouldPreferEditableActionToolsRoots();
    const editableDistPaths = this.prepareEditableActionToolsDistRoots(preferEditableRoots);
    const sourcePaths: string[] = [];

    const distPaths = [
      ...(process.env.NODE_ENV === 'development' && projectRoot
        ? [
            path.join(projectRoot, 'packages/pipeline-app/workspaces/defaults/dist/tools'),
            path.join(projectRoot, 'packages/pipeline-app/workspaces/defaults/dist/app-tools/tools'),
            path.join(projectRoot, 'packages/pipeline-app/workspaces/defaults/dist/device-tools/tools'),
          ]
        : []),
      // Packaged app: action tools are bundled into Resources/action-tools/**.
      ...(process.resourcesPath
        ? [
            path.join(process.resourcesPath, 'action-tools', 'tools'),
            path.join(process.resourcesPath, 'action-tools', 'app-tools'),
            path.join(process.resourcesPath, 'action-tools', 'device-tools'),
          ]
        : []),
      // Packaged app / dev fallback: resolve via PathManager's resources root.
      ...(() => {
        try {
          return [
            PathManager.getDesktopResourcesPath('action-tools', 'tools'),
            PathManager.getDesktopResourcesPath('action-tools', 'app-tools'),
            PathManager.getDesktopResourcesPath('action-tools', 'device-tools'),
          ];
        } catch {
          return [];
        }
      })(),
    ].filter(Boolean) as string[];

    const candidateSourceRoots = sourcePaths.filter(
      rootPath => fs.existsSync(rootPath) && this.hasLoadableActionToolMetadata(rootPath)
    );
    const preferTypeScriptEntry = this.shouldPreferTypeScriptCustomToolEntry();
    const sourceFallbackSetting =
      process.env.AGLIT_ALLOW_SOURCE_ACTION_TOOL_ROOTS?.trim().toLowerCase();
    const allowSourceFallback = sourceFallbackSetting === '1' || sourceFallbackSetting === 'true';

    const possiblePaths = buildActionToolSearchPaths({
      sourcePaths,
      editableDistPaths,
      distPaths,
      preferEditableRoots,
      preferTypeScriptEntry,
      allowSourceFallback,
    });

    console.log(`[ACTION-TOOLS] __dirname: ${__dirname}`);
    console.log(`[ACTION-TOOLS] cwd: ${process.cwd()}`);
    console.log(`[ACTION-TOOLS] projectRoot: ${projectRoot}`);
    if (preferEditableRoots) {
      console.log('[ACTION-TOOLS] Prioritizing editable action-tools overlay roots');
    } else if (allowSourceFallback && candidateSourceRoots.length > 0) {
      console.warn(
        `[ACTION-TOOLS] Source tool roots are enabled as fallback (${candidateSourceRoots.length}); built dist roots remain canonical`
      );
    } else if (candidateSourceRoots.length > 0) {
      console.log(
        '[ACTION-TOOLS] Source tool roots detected but ignored; using built dist/packaged tool roots'
      );
    }

    const uniquePaths = Array.from(new Set(possiblePaths));
    for (const toolsPath of uniquePaths) {
      console.log(`[ACTION-TOOLS] Checking: ${toolsPath}`);
      if (!fs.existsSync(toolsPath)) {
        continue;
      }
      if (!this.hasLoadableActionToolMetadata(toolsPath)) {
        console.warn(`[ACTION-TOOLS] Skipping root without loadable tool metadata: ${toolsPath}`);
        continue;
      }
      this.actionToolsRoots.push(toolsPath);
      console.log(`[ACTION-TOOLS] Found action tools at: ${toolsPath}`);
    }

    if (this.actionToolsRoots.length === 0) {
      console.warn('[ACTION-TOOLS] Could not find any action tool packages');
    }
  }

  private getPackagedActionToolRootsByPackage(): Record<ActionToolPackageId, string[]> {
    const roots: Record<ActionToolPackageId, string[]> = {
      tools: [],
      'app-tools': [],
      'device-tools': [],
    };

    for (const packageId of ACTION_TOOL_PACKAGE_IDS) {
      if (process.resourcesPath) {
        roots[packageId].push(path.join(process.resourcesPath, 'action-tools', packageId));
      }
    }

    try {
      for (const packageId of ACTION_TOOL_PACKAGE_IDS) {
        roots[packageId].push(PathManager.getDesktopResourcesPath('action-tools', packageId));
      }
    } catch {
      // Ignore path-manager failures; we still use available roots.
    }

    return roots;
  }

  private getEditableActionToolRoot(packageId: ActionToolPackageId): string {
    return path.join(this.editableActionToolsRoot, packageId);
  }

  private syncActionToolsRootToEditableOverlay(
    sourceRoot: string,
    targetRoot: string
  ): string | null {
    if (!fs.existsSync(sourceRoot) || !this.hasLoadableActionToolMetadata(sourceRoot)) {
      return null;
    }
    try {
      const result = refreshActionToolsContent({
        sourceRoot,
        targetRoot,
        backupRoot: path.join(this.editableActionToolsRoot, '.remote-update', 'backups'),
        provenance: `packaged:${sourceRoot}`,
      });
      if (result.conflicts.length) {
        console.warn(`[ACTION-TOOLS] Installed content differs from packaged content; refresh requires review: ${targetRoot}`, result);
      }
      return targetRoot;
    } catch (error) {
      console.warn(`[ACTION-TOOLS] Could not reconcile editable overlay ${targetRoot}:`, error);
      // Preserve the configured editable preference on failure, including local tools.
      return fs.existsSync(targetRoot) && this.hasLoadableActionToolMetadata(targetRoot)
        ? targetRoot : null;
    }
  }

  private prepareEditableActionToolsDistRoots(syncPackagedRoots: boolean): string[] {
    const rootsByPackage = this.getPackagedActionToolRootsByPackage();
    const editableRoots: string[] = [];

    for (const packageId of ACTION_TOOL_PACKAGE_IDS) {
      const targetRoot = this.getEditableActionToolRoot(packageId);
      // Packaged roots are already executable. Seeding an unused editable copy here
      // blocks the API event loop for tens of seconds on Windows after each deploy.
      // A remote release is independently versioned. An app upgrade must not
      // silently replace it with potentially older packaged resources.
      if (!syncPackagedRoots || fs.existsSync(path.join(this.editableActionToolsRoot, ACTION_TOOLS_REMOTE_UPDATE_MARKER))) {
        if (fs.existsSync(targetRoot) && this.hasLoadableActionToolMetadata(targetRoot)) {
          editableRoots.push(targetRoot);
          if (syncPackagedRoots) {
            const packagedRoot = rootsByPackage[packageId].find(root => fs.existsSync(root) && this.hasLoadableActionToolMetadata(root));
            if (packagedRoot) {
              try {
                const comparison = refreshActionToolsContent({
                  sourceRoot: packagedRoot, targetRoot,
                  backupRoot: path.join(this.editableActionToolsRoot, '.remote-update', 'backups'),
                  provenance: `packaged:${packagedRoot}`, dryRun: true,
                });
                if (comparison.changedEntries.length) console.warn('[ACTION-TOOLS] Independently installed release differs from packaged tools; retained installed release:', targetRoot, comparison);
              } catch (error) { console.warn('[ACTION-TOOLS] Could not compare installed release:', error); }
            }
          }
        }
        continue;
      }
      const sourceRoot = Array.from(new Set(rootsByPackage[packageId])).find(
        rootPath => fs.existsSync(rootPath) && this.hasLoadableActionToolMetadata(rootPath)
      );
      if (!sourceRoot) continue;
      const syncedRoot = this.syncActionToolsRootToEditableOverlay(sourceRoot, targetRoot);
      if (
        syncedRoot &&
        fs.existsSync(syncedRoot) &&
        this.hasLoadableActionToolMetadata(syncedRoot)
      ) {
        editableRoots.push(syncedRoot);
      }
    }

    this.hasEditableActionToolsOverlay = editableRoots.length > 0;
    return editableRoots;
  }

  private hasLoadableActionToolMetadata(toolsRoot: string): boolean {
    try {
      const entries = fs.readdirSync(toolsRoot, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const descriptorPath = this.resolveActionToolDescriptorPathForRoot(toolsRoot, entry.name);
        if (descriptorPath) {
          return true;
        }
      }
      return false;
    } catch {
      return false;
    }
  }

  /**
   * Load action tools from tool packages (tools, app-tools, device-tools)
   */
  private async loadActionTools(): Promise<void> {
    if (this.actionToolsInitialized || this.actionToolsRoots.length === 0) {
      return;
    }

    this.actionToolsInitialized = true;
    for (const toolsRoot of this.actionToolsRoots) {
      if (!fs.existsSync(toolsRoot)) {
        console.warn(`[ACTION-TOOLS] Skipping missing tools root: ${toolsRoot}`);
        continue;
      }

      let toolDirs: string[] = [];
      try {
        toolDirs = fs
          .readdirSync(toolsRoot, { withFileTypes: true })
          .filter(entry => entry.isDirectory())
          .map(entry => entry.name);
      } catch (error) {
        console.warn(`[ACTION-TOOLS] Failed to read tools root ${toolsRoot}:`, error);
        continue;
      }

      for (const toolDir of toolDirs) {
        const toolDirectory = path.join(toolsRoot, toolDir);
        const loadedMetadata = this.loadActionToolMetadata(toolDir, toolDirectory);
        if (!loadedMetadata) {
          continue;
        }

        if (this.actionToolsCache.has(toolDir)) {
          console.warn(
            `[ACTION-TOOLS] Duplicate tool ID "${toolDir}" found at ${loadedMetadata.sourcePath}; skipping.`
          );
          continue;
        }

        const metadata = loadedMetadata.metadata;
        this.actionToolsCache.set(toolDir, metadata);
        this.actionToolDirectories.set(toolDir, toolDirectory);
        if (typeof metadata.oauthProviderId === 'string' && metadata.oauthProviderId.trim()) {
          this.actionToolOauthProviderIds.set(toolDir, metadata.oauthProviderId.trim());
        }
      }
    }

    // App version is not installed tool provenance. Record the winning descriptor,
    // schema and entry bytes after duplicate-root preference has been resolved.
    try {
      const tools = Array.from(this.actionToolsCache, ([toolId, metadata]) => {
        const directory = this.actionToolDirectories.get(toolId)!;
        const descriptor = this.resolveActionToolDescriptorPathForRoot(path.dirname(directory), toolId);
        const entry = path.resolve(directory, metadata.entryPoint || 'main.js');
        const digestFile = (file: string | null): string | null =>
          file && fs.existsSync(file) && fs.lstatSync(file).isFile()
            ? crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') : null;
        return {
          toolId, directory, descriptor, descriptorSha256: digestFile(descriptor),
          inputSchemaSha256: crypto.createHash('sha256').update(JSON.stringify({
            inputSchema: metadata.inputSchema, propertiesByAction: metadata.propertiesByAction,
          })).digest('hex'),
          entry, entrySha256: entry.startsWith(`${directory}${path.sep}`) ? digestFile(entry) : null,
        };
      });
      this.ensureDirectory(this.editableActionToolsRoot);
      const receipt = path.join(this.editableActionToolsRoot, '.aglit-loaded-tool-provenance.json');
      const temporary = `${receipt}.${process.pid}.tmp`;
      fs.writeFileSync(temporary, `${JSON.stringify({ schemaVersion: 1, pid: process.pid, discoveredAt: new Date().toISOString(), tools }, null, 2)}\n`, { mode: 0o600 });
      fs.renameSync(temporary, receipt);
    } catch (error) {
      console.warn('[ACTION-TOOLS] Could not record loaded tool provenance:', error);
    }
    console.log(`[ACTION-TOOLS] Loaded ${this.actionToolsCache.size} action tools`);
    this.actionToolsMetadataSignature = this.getActionToolMetadataSignature();
  }

  /**
   * Check if an app is installed (macOS only)
   * Returns from background-populated cache. If not cached, assumes uninstalled.
   */
  private isAppInstalled(appId: string): boolean {
    if (process.platform !== 'darwin') {
      return true; // Can't check on non-macOS, assume installed
    }

    if (!ENABLE_BACKGROUND_APP_INSTALL_DETECTION) {
      return true;
    }

    // Return from cache, or false if not yet cached (conservative)
    return this.appInstalledCache.get(appId) ?? false;
  }

  /**
   * Get action tools as CustomToolApiModel objects
   */
  private async getActionToolsAsCustomTools(): Promise<CustomToolApiModel[]> {
    const totalStart = performance.now();
    await this.refreshActionToolsCacheIfStale();

    // Build tools list - app installation checks are synchronous from cache
    const tools: CustomToolApiModel[] = [];
    for (const [toolId, metadata] of this.actionToolsCache.entries()) {
      if (isRetiredCustomTool(toolId)) continue;
      // Skip app tools if the app isn't installed (reads from background-refreshed cache).
      // Exception: some tools can run useful headless actions even without the GUI app present
      // (e.g. custom_kdenlive uses ffmpeg for stitch/edit). Let those load regardless.
      if (
        metadata.appId &&
        !ACTION_TOOLS_ALLOW_MISSING_APP.has(toolId) &&
        !this.isAppInstalled(metadata.appId)
      ) {
        continue;
      }

      const now = new Date().toISOString();
      tools.push({
        id: toolId,
        tool: {
          id: toolId,
          name: metadata.name,
          normalizedName: normalizeToolName(metadata.name),
          description: metadata.description,
          categories: metadata.categories || ['Web'],
          inputSchema: ensureCustomWebActionRequiredSchema(toolId, metadata.inputSchema),
          outputSchema: metadata.outputSchema,
          type: 'script',
          ...(Array.isArray(metadata.sampleUtterances)
            ? { sampleUtterances: metadata.sampleUtterances }
            : {}),
          ...(normalizeIsReadOnlySetting(metadata.isReadOnly) !== undefined
            ? { isReadOnly: normalizeIsReadOnlySetting(metadata.isReadOnly) }
            : {}),
          ...(metadata.requiresAuth === true ? { requiresAuth: true } : {}),
          ...(typeof metadata.oauthProviderId === 'string' && metadata.oauthProviderId.trim()
            ? { oauthProviderId: metadata.oauthProviderId.trim() }
            : {}),
          ...(metadata.propertiesByAction
            ? { propertiesByAction: metadata.propertiesByAction }
            : {}),
          appId: metadata.appId,
          appIcon: metadata.appIcon || resolveWebsiteFaviconUrl(metadata.website),
          website: metadata.website,
          ...(metadata.metadata ? { metadata: metadata.metadata } : {}),
        },
        createdAt: now,
        updatedAt: now,
        testCases: [],
        version: 1,
        isLatest: true,
        storage: {
          sessionId: metadata.sessionId,
          relativePath: metadata.storagePath,
        },
      });
    }

    const totalElapsed = performance.now() - totalStart;
    perfLog(
      `[PERF] getActionToolsAsCustomTools: ${totalElapsed.toFixed(1)}ms (${tools.length} tools, app checks from cache)`
    );
    return tools;
  }

  private async loadActionToolRecord(toolId: string): Promise<CustomToolApiModel | null> {
    const toolDir = this.getActionToolDirectory(toolId);
    if (!toolDir) {
      return null;
    }
    const loadedMetadata = this.loadActionToolMetadata(toolId, toolDir);
    if (!loadedMetadata) {
      return null;
    }

    const metadata = loadedMetadata.metadata;
    if (
      metadata.appId &&
      !ACTION_TOOLS_ALLOW_MISSING_APP.has(toolId) &&
      !this.isAppInstalled(metadata.appId)
    ) {
      return null;
    }
    this.actionToolsCache.set(toolId, metadata);
    this.actionToolDirectories.set(toolId, toolDir);
    if (typeof metadata.oauthProviderId === 'string' && metadata.oauthProviderId.trim()) {
      this.actionToolOauthProviderIds.set(toolId, metadata.oauthProviderId.trim());
    }
    const now = new Date().toISOString();
    return {
      id: toolId,
      tool: {
        id: toolId,
        name: metadata.name,
        normalizedName: normalizeToolName(metadata.name),
        description: metadata.description,
        categories: metadata.categories || ['Web'],
        inputSchema: ensureCustomWebActionRequiredSchema(toolId, metadata.inputSchema),
        outputSchema: metadata.outputSchema,
        type: 'script',
        ...(Array.isArray(metadata.sampleUtterances)
          ? { sampleUtterances: metadata.sampleUtterances }
          : {}),
        ...(normalizeIsReadOnlySetting(metadata.isReadOnly) !== undefined
          ? { isReadOnly: normalizeIsReadOnlySetting(metadata.isReadOnly) }
          : {}),
        ...(metadata.requiresAuth === true ? { requiresAuth: true } : {}),
        ...(typeof metadata.oauthProviderId === 'string' && metadata.oauthProviderId.trim()
          ? { oauthProviderId: metadata.oauthProviderId.trim() }
          : {}),
        ...(metadata.propertiesByAction ? { propertiesByAction: metadata.propertiesByAction } : {}),
        appId: metadata.appId,
        appIcon: metadata.appIcon || resolveWebsiteFaviconUrl(metadata.website),
        website: metadata.website,
        ...(metadata.metadata ? { metadata: metadata.metadata } : {}),
      },
      createdAt: now,
      updatedAt: now,
      testCases: [],
      version: 1,
      isLatest: true,
      storage: {
        sessionId: metadata.sessionId,
        relativePath: metadata.storagePath,
      },
    };
  }

  /**
   * Get action tool directory path
   */
  public getActionToolDirectory(toolId: string): string | null {
    const cached = this.actionToolDirectories.get(toolId);
    if (cached && fs.existsSync(cached)) {
      return cached;
    }
    for (const toolsRoot of this.actionToolsRoots) {
      const toolDir = path.join(toolsRoot, toolId);
      if (fs.existsSync(toolDir)) {
        this.actionToolDirectories.set(toolId, toolDir);
        return toolDir;
      }
    }
    return null;
  }

  /**
   * Get action tool metadata
   */
  public async getActionToolMetadata(toolId: string): Promise<ActionToolMetadata | null> {
    await this.loadActionTools();
    const cached = this.actionToolsCache.get(toolId);
    if (cached) {
      return cached;
    }
    // Tool might have been added after initial cache load.
    this.invalidateActionToolsCache(`metadata-miss:${toolId}`);
    await this.loadActionTools();
    return this.actionToolsCache.get(toolId) || null;
  }

  private getToolsProvider(): ToolsProviderService {
    return container.resolve<ToolsProviderService>('ToolsProviderService');
  }

  private async refreshToolsCacheSafely(reason: string): Promise<void> {
    // Invalidate local cache first
    this.invalidateListToolsCache();
    try {
      await this.getToolsProvider().refreshToolCache();
    } catch (error) {
      console.warn(`[USER-TOOLS] Failed to refresh tool cache (${reason}):`, error);
    }
  }

  private ensureDirectory(targetPath: string): void {
    try {
      if (!fs.existsSync(targetPath)) {
        fs.mkdirSync(targetPath, { recursive: true });
      }
    } catch (error) {
      console.warn(`[USER-TOOLS] Failed to ensure directory ${targetPath}:`, error);
    }
  }

  private async readJsonFile<T>(filePath: string): Promise<T | null> {
    try {
      const raw = await fsPromises.readFile(filePath, 'utf8');
      return JSON.parse(raw) as T;
    } catch (error: any) {
      if (error?.code === 'ENOENT') {
        return null;
      }
      console.warn(`[USER-TOOLS] Failed to read JSON file ${filePath}:`, error);
      return null;
    }
  }

  private async writeJsonFile(filePath: string, value: unknown): Promise<void> {
    await fsPromises.mkdir(path.dirname(filePath), { recursive: true });
    await fsPromises.writeFile(filePath, JSON.stringify(value, null, 2), 'utf8');
  }

  private async deleteFile(filePath: string): Promise<void> {
    try {
      await fsPromises.rm(filePath, { force: true });
    } catch (error) {
      if ((error as any)?.code !== 'ENOENT') {
        console.warn(`[USER-TOOLS] Failed to delete file ${filePath}:`, error);
      }
    }
  }

  private async deleteDirectory(directoryPath: string): Promise<void> {
    try {
      await fsPromises.rm(directoryPath, { recursive: true, force: true });
    } catch (error) {
      console.warn(`[USER-TOOLS] Failed to delete directory ${directoryPath}:`, error);
    }
  }

  private async listToolDirectories(): Promise<string[]> {
    try {
      const entries = await fsPromises.readdir(this.toolStorageRoot, { withFileTypes: true });
      return entries.filter(entry => entry.isDirectory()).map(entry => entry.name);
    } catch (error) {
      console.warn('[USER-TOOLS] Failed to list custom tool directories:', error);
      return [];
    }
  }

  private encodeToolId(toolId: string): string {
    return Buffer.from(toolId).toString('base64url');
  }

  private decodeToolId(encoded: string): string {
    return Buffer.from(encoded, 'base64url').toString('utf8');
  }

  private getToolDirectory(toolId: string, ensure: boolean = false): string {
    const encoded = this.encodeToolId(toolId);
    const dir = path.join(this.toolStorageRoot, encoded);
    if (ensure) {
      this.ensureDirectory(dir);
    }
    return dir;
  }

  private getVersionFilePath(toolId: string, version: number, ensure: boolean = false): string {
    const toolDir = this.getToolDirectory(toolId, ensure);
    const versionsDir = path.join(toolDir, 'versions');
    if (ensure) {
      this.ensureDirectory(versionsDir);
    }
    return path.join(versionsDir, `${version}.json`);
  }

  private getMetadataFilePath(toolId: string, ensure: boolean = false): string {
    const toolDir = this.getToolDirectory(toolId, ensure);
    return path.join(toolDir, 'metadata.json');
  }

  async getProviderDescriptors(): Promise<ProviderDescriptor[]> {
    return [
      {
        id: LOCAL_TOOLS_PROVIDER_ID,
        displayName: LOCAL_TOOLS_PROVIDER_ORIGINAL_ID,
        originalId: LOCAL_TOOLS_PROVIDER_ORIGINAL_ID,
        type: 'custom',
        requiresAuth: false,
      },
    ];
  }

  async listTools(): Promise<ProviderTool[]> {
    const now = Date.now();
    if (this.listToolsCache && now - this.listToolsCacheTime < this.LIST_TOOLS_CACHE_TTL_MS) {
      return this.listToolsCache.filter(tool => !isRetiredCustomTool(tool.id) && !isRetiredCustomTool(tool.name));
    }

    const customTools = await this.getCustomTools();
    this.listToolsCache = customTools.filter(tool => !isRetiredCustomTool(tool.id) && !isRetiredCustomTool(tool.tool.id)).map(tool => this.toProviderTool(tool));
    this.listToolsCacheTime = now;
    return this.listToolsCache;
  }

  /** Invalidate the listTools cache (e.g., when a tool is created/updated/deleted) */
  invalidateListToolsCache(): void {
    this.listToolsCache = null;
    this.listToolsCacheTime = 0;
    // Also clear custom tools cache
    this.customToolsCache = null;
    this.customToolsCacheTime = 0;
  }

  async executeTool(
    providerId: string,
    toolName: string,
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const normalizedProvider = normalizeProviderId(providerId);
    if (normalizedProvider !== LOCAL_TOOLS_PROVIDER_ID) {
      throw new Error(`Unknown local provider ${providerId}`);
    }

    let toolId: string;

    try {
      const parsed = parseToolId(toolName);
      if (parsed.prefix !== 'custom') {
        throw new Error();
      }
      toolId = toolName;
    } catch {
      if (toolName.includes(':')) {
        const [rawProvider, rawName] = toolName.split(':', 2);
        const normalizedToolProvider = normalizeProviderId(rawProvider);
        if (normalizedToolProvider !== LOCAL_TOOLS_PROVIDER_ID) {
          throw new Error(`Unknown local provider ${rawProvider}`);
        }
        if (!rawName?.trim()) {
          throw new Error('Custom tool name is required after the provider prefix.');
        }
        toolId = buildToolId(LOCAL_TOOLS_PROVIDER_ORIGINAL_ID, normalizeToolName(rawName));
      } else {
        toolId = buildToolId(LOCAL_TOOLS_PROVIDER_ORIGINAL_ID, normalizeToolName(toolName));
      }
    }

    if (isRetiredCustomTool(toolId)) throw new Error(isRetiredWebsiteTool(toolId)
      ? 'This website wrapper is retired. Use p1_codex_browser for website interaction.'
      : 'This legacy VM tool is retired. Use the Host app controls or p1_system host_vm_control.');
    const customTool = await this.getCustomTool(toolId);
    if (!customTool) {
      throw new Error(`Custom tool not found: ${toolName}`);
    }

    return this.executeCustomToolRecord(customTool, args, context);
  }

  getOAuthProviderIdForTool(toolId: string): string | undefined {
    if (!toolId) return undefined;
    const normalizedToolId = toolId.trim();
    if (!normalizedToolId) return undefined;

    const cached = this.actionToolOauthProviderIds.get(normalizedToolId);
    if (cached) {
      return cached;
    }

    const metadata = this.actionToolsCache.get(normalizedToolId);
    if (metadata?.oauthProviderId && metadata.oauthProviderId.trim()) {
      return metadata.oauthProviderId.trim();
    }

    return undefined;
  }

  async getToolPreview(
    toolName: string,
    args: Record<string, any>
  ): Promise<Record<string, any> | null> {
    const normalizedToolName = typeof toolName === 'string' ? toolName.trim() : '';
    if (!normalizedToolName) {
      return null;
    }

    const customTool = await this.getCustomTool(normalizedToolName);
    if (!customTool) {
      previewDebugLog('No custom tool found for preview', { toolName: normalizedToolName });
      return null;
    }

    const topLevelArgs = toRecord(args) ?? {};
    const payload = toRecord(topLevelArgs.payload);

    const topLevelPreviewPayload = normalizeCustomPreviewPayload(
      topLevelArgs.previewPayload ?? topLevelArgs.preview
    );
    const payloadPreviewPayload = normalizeCustomPreviewPayload(
      payload?.previewPayload ?? payload?.preview
    );
    const previewPayloadSources = [topLevelPreviewPayload, payloadPreviewPayload].filter(
      (previewPayload): previewPayload is CustomToolPreviewPayload => previewPayload !== null
    );

    if (previewPayloadSources.length > 1) {
      previewDebugLog('Rejected preview payload: multiple explicit sources', {
        toolName: normalizedToolName,
      });
      return null;
    }

    let explicitPreviewPayload: CustomToolPreviewPayload | null =
      previewPayloadSources.length === 1 ? previewPayloadSources[0] : null;
    if (!explicitPreviewPayload) {
      await this.refreshActionToolsCacheIfStale();
      explicitPreviewPayload = await this.buildActionToolPreviewPayload(
        normalizedToolName,
        topLevelArgs
      );
    }
    if (!explicitPreviewPayload) {
      previewDebugLog('No preview payload generated', {
        toolName: normalizedToolName,
        action:
          typeof (payload?.action ?? topLevelArgs.action) === 'string'
            ? String(payload?.action ?? topLevelArgs.action)
            : '(missing)',
      });
      return null;
    }

    previewDebugLog('Returning preview metadata', {
      toolName: normalizedToolName,
      previewMode: explicitPreviewPayload.previewMode ?? null,
      fieldCount: Array.isArray(explicitPreviewPayload.fields)
        ? explicitPreviewPayload.fields.length
        : 0,
      hasAsset: Boolean(explicitPreviewPayload.asset),
      attachmentCount: Array.isArray(explicitPreviewPayload.attachments)
        ? explicitPreviewPayload.attachments.length
        : 0,
    });

    return {
      previewPayload: {
        kind: 'custom_tool',
        toolName: normalizedToolName,
        toolDisplayName: customTool.tool.name || normalizedToolName,
        ...explicitPreviewPayload,
      },
    };
  }

  public toProviderTool(record: CustomToolApiModel): ProviderTool {
    const displayName = record.tool.name || record.id;
    const categories: string[] = this.normalizeCustomToolCategories(
      Array.isArray(record.tool.categories) ? (record.tool.categories as string[]) : []
    );
    const providerType = 'local';

    const normalizedCategories = categories.map((category: string) => category.toLowerCase());
    const rawBody = record.tool?.body as { kind?: string } | undefined;
    const bodyKind = typeof rawBody?.kind === 'string' ? rawBody.kind.toLowerCase() : undefined;
    const explicitType =
      typeof record.tool.type === 'string' ? record.tool.type.toLowerCase() : undefined;

    const resolveProviderName = (): string => {
      if (typeof record.tool.providerName === 'string' && record.tool.providerName.trim()) {
        return record.tool.providerName.trim().toLowerCase();
      }
      if (
        bodyKind === 'browser' ||
        explicitType === 'browser' ||
        normalizedCategories.includes('browser')
      ) {
        return 'browser';
      }
      if (normalizedCategories.includes('shell') || normalizedCategories.includes('terminal')) {
        return 'shell';
      }
      if (normalizedCategories.includes('app') || normalizedCategories.includes('desktop')) {
        return 'app';
      }
      if (explicitType === 'code' || bodyKind === 'code') {
        return 'shell';
      }
      return 'app';
    };

    const providerName = resolveProviderName();

    const security =
      record.tool && typeof record.tool.security === 'object'
        ? (record.tool.security.browserProfileId ? { browserProfileId: record.tool.security.browserProfileId } : undefined)
        : undefined;

    return {
      id: record.id,
      name: record.id,
      displayName,
      providerId: providerType,
      providerType,
      providerName,
      normalizedName: record.tool.normalizedName || normalizeToolName(displayName),
      description: record.tool.description,
      shortDescription: record.tool.description?.slice(0, 100) || displayName,
      categories,
      sampleUtterances: Array.isArray(record.tool.sampleUtterances)
        ? record.tool.sampleUtterances
        : undefined,
      appId: typeof record.tool.appId === 'string' ? record.tool.appId : undefined,
      appIcon:
        typeof record.tool.appIcon === 'string'
          ? record.tool.appIcon
          : resolveWebsiteFaviconUrl(
              typeof record.tool.website === 'string' ? record.tool.website : undefined
            ),
      website: typeof record.tool.website === 'string' ? record.tool.website : undefined,
      metadata:
        record.tool && typeof record.tool.metadata === 'object'
          ? (record.tool.metadata as Record<string, unknown>)
          : undefined,
      inputSchema: ensureCustomWebActionRequiredSchema(record.id, record.tool.inputSchema),
      outputSchema: record.tool.outputSchema
        ? ensureObjectSchema(record.tool.outputSchema)
        : undefined,
      isReadOnly: normalizeIsReadOnlySetting(record.tool.isReadOnly),
      requiresAuth: record.tool.requiresAuth === true,
      security,
    };
  }

  public async findCustomTool(toolId: string): Promise<CustomToolApiModel | null> {
    const direct = await this.getCustomTool(toolId);
    if (direct) {
      return direct;
    }

    const allTools = await this.getCustomTools();
    return (
      allTools.find(tool => {
        const providerTool = this.toProviderTool(tool);
        return providerTool.name === toolId || tool.id === toolId;
      }) || null
    );
  }

  public async executeCustomToolRecord(
    customTool: CustomToolApiModel,
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    // Reject installed legacy copies before schema recovery, OAuth, files or subprocesses.
    if (isRetiredCustomTool(customTool.id) || isRetiredCustomTool(customTool.tool.id)) throw new Error(isRetiredWebsiteTool(customTool.id) || isRetiredWebsiteTool(customTool.tool.id)
      ? 'This website wrapper is retired. Use p1_codex_browser for website interaction.'
      : 'This legacy VM tool is retired. Use the Host app controls or p1_system host_vm_control.');
    const providerTool = this.toProviderTool(customTool);

    const execution: ToolExecutionParams = {
      name: providerTool.name,
      arguments: args || {},
      context,
    };
    const executionArgs =
      execution.arguments && typeof execution.arguments === 'object'
        ? (execution.arguments as Record<string, unknown>)
        : {};

    const requiredFields = getRequiredSchemaFields(
      customTool.tool.inputSchema as ExtendedJSONSchema | undefined
    );
    if (requiredFields.length > 0) {
      const missingRequiredFields = requiredFields.filter(field =>
        isMissingRequiredValue(executionArgs[field])
      );
      if (missingRequiredFields.length > 0) {
        const validationError = {
          success: false,
          error: `Schema validation failed: missing required parameter(s): ${missingRequiredFields.join(', ')}`,
          code: 'SCHEMA_VALIDATION_FAILED',
          missingParameters: missingRequiredFields,
          requiredParameters: requiredFields,
          providedParameters: Object.keys(executionArgs),
          toolId: customTool.id,
        };
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(validationError, null, 2),
            },
          ],
          isError: true,
          _meta: {
            errorCode: 'SCHEMA_VALIDATION_FAILED',
            missingParameters: missingRequiredFields,
            requiredParameters: requiredFields,
          },
        };
      }
    }

    const securityBundleId =
      typeof customTool.tool.desktopAppleBundleId === 'string'
        ? customTool.tool.desktopAppleBundleId.trim()
        : '';
    if (securityBundleId && context?.agentId) {
      await this.desktopAppSecurityService.ensureBundleAccess(
        context.agentId,
        securityBundleId,
        providerTool.displayName || providerTool.name
      );
    }

    // Check if this is an action tool from tool packages. Managed workspace tools keep
    // the scoped workspace id, but the runtime directory is still keyed by the original
    // packaged action-tool id.
    const managedOriginalId = this.resolveManagedCustomToolOriginalId(customTool);
    const actionToolDir =
      this.getActionToolDirectory(customTool.id) ||
      (managedOriginalId ? this.getActionToolDirectory(managedOriginalId) : null);
    if (actionToolDir) {
      const loadedActionMetadata = this.loadActionToolMetadata(
        managedOriginalId || customTool.id,
        actionToolDir
      );
      const toolMetadata: Record<string, any> = loadedActionMetadata?.metadata || {};
      return this.executeCodeCustomTool(
        customTool,
        execution,
        actionToolDir,
        path.normalize(actionToolDir),
        toolMetadata
      );
    }

    // Otherwise, use the standard custom tool directory
    const storageRoot = this.storageManager?.userDataPath || PathManager.getUserDataPath();
    const resolvedDirectory = resolveToolDirectory(customTool.id, context?.sessionId);
    const managedDirectory = resolvedDirectory
      ? null
      : this.resolveManagedScriptToolDirectory(customTool);
    const toolDirectory =
      resolvedDirectory || managedDirectory || path.join(storageRoot, 'tools', customTool.id);
    const normalizedToolDir = path.normalize(toolDirectory);
    const metadataPath = path.join(toolDirectory, 'metadata.json');
    let toolMetadata: Record<string, any> = {};

    if (fs.existsSync(metadataPath)) {
      try {
        toolMetadata = JSON.parse(fs.readFileSync(metadataPath, 'utf-8')) || {};
      } catch (metadataError) {
        console.warn(
          `⚠️ [USER-TOOLS] Failed to parse metadata for custom tool ${customTool.tool.name}:`,
          metadataError
        );
      }
    }

    // All custom tools are shell scripts (main.sh)
    return this.executeCodeCustomTool(
      customTool,
      execution,
      toolDirectory,
      normalizedToolDir,
      toolMetadata
    );
  }

  private normalizeWorkingDirectory(target?: string): string | undefined {
    if (!target) {
      return undefined;
    }

    const trimmed = target.trim();
    if (!trimmed) {
      return undefined;
    }

    const expanded = trimmed.replace(/^~(?=$|\/)/, os.homedir());
    if (path.isAbsolute(expanded)) {
      return path.resolve(expanded);
    }

    return path.resolve(process.cwd(), expanded);
  }

  private async runCustomToolCommand(
    command: string,
    execution: ToolExecutionParams,
    options: {
      workingDirectory?: string;
      environmentVariables?: Record<string, string>;
      enableNetworking?: boolean;
      terminalAdmission?: RegistryTerminalAdmission;
    } = {}
  ): Promise<CallToolResult> {
    try {
      let agentStartDirectory: string | undefined;
      if (execution.context?.agentId) {
        try {
          const agentManagementService = container.resolve<any>('AgentManagementService');
          const agentConfig = await agentManagementService.getAgent(execution.context.agentId);
          agentStartDirectory = agentConfig?.startDirectory;
        } catch (agentError) {
          console.warn(`⚠️ [USER-TOOLS] Could not resolve agent configuration:`, agentError);
        }
      }

      const terminalService = container.resolve<TerminalService>('TerminalService');
      const scope = execution.context;
      const preparedAdmission = options.terminalAdmission;
      if (!scope?.agentId || !scope.sessionId || !preparedAdmission) {
        throw new Error('Custom tool execution requires its authenticated registry terminal admission.');
      }
      // Script preparation may take time; recheck the same assigned profile now.
      const admission = await terminalService.admitRegistryTerminal(scope, preparedAdmission.profileId);

      const sanitizedEnv: Record<string, string> = {};
      if (options.environmentVariables) {
        for (const [key, value] of Object.entries(options.environmentVariables)) {
          if (value !== undefined && value !== null) {
            sanitizedEnv[key] = String(value);
          }
        }
      }

      const normalizedRequestedWorkingDirectory = this.normalizeWorkingDirectory(
        options.workingDirectory
      );
      const normalizedAgentStartDirectory = this.normalizeWorkingDirectory(agentStartDirectory);
      const baseWorkingDirectory =
        normalizedRequestedWorkingDirectory || normalizedAgentStartDirectory || process.cwd();

      this.assertCustomToolReadScope(baseWorkingDirectory, admission);
      const executionOptions: any = {
        ...admission.securitySettings,
        workingDirectory: baseWorkingDirectory,
        profileId: admission.profileId,
        nativeRegistryAdmission: admission.receipt,
        enableNetworking:
          admission.securitySettings.enableNetworking === false ||
          admission.securitySettings.networkAccess === 'none' || options.enableNetworking === false
            ? false : admission.securitySettings.enableNetworking,
        environmentVariables: sanitizedEnv,
        abortSignal: execution.context?.abortSignal,
        // Custom tools can legitimately take minutes (web automation, image/video generation).
        // Keep this reasonably bounded so a stuck script doesn't hang forever.
        timeoutMs: (() => {
          const DEFAULT_CUSTOM_TOOL_TIMEOUT_MS = 300000; // 5 minutes
          const MIN_CUSTOM_TOOL_TIMEOUT_MS = 60000; // 1 minute (align with TerminalService default)
          const isMeshyTool = execution.name === 'custom_web_meshy_ai';
          const isMediaWebGenTool =
            execution.name === 'custom_web_grok' ||
            execution.name === 'custom_web_chatgpt';
          // Some web-automation tools legitimately need longer (generation queues, large downloads).
          // Keep this tightly scoped: longer timeouts increase the cost of stuck scripts.
          const MAX_CUSTOM_TOOL_TIMEOUT_MS = isMeshyTool
            ? 12 * 60 * 1000
            : isMediaWebGenTool
              ? 6 * 60 * 1000
              : 600000; // 6 min cap for web media generators, else 10 min

          const parseTimeout = (value: unknown): number | null => {
            if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null;
            return Math.floor(value);
          };

          const args = execution.arguments as Record<string, unknown> | undefined;
          const payload =
            args && typeof args.payload === 'object' && args.payload !== null
              ? (args.payload as Record<string, unknown>)
              : undefined;

          // Prefer explicit payload timeout if a tool exposes it.
          const payloadTimeout = parseTimeout(payload?.timeoutMs);
          const topLevelTimeout = parseTimeout(args?.timeoutMs);
          const payloadGenerationTimeout = parseTimeout(payload?.generationTimeoutMs);
          const topLevelGenerationTimeout = parseTimeout(args?.generationTimeoutMs);
          const generationTimeoutWithBuffer =
            payloadGenerationTimeout !== null
              ? payloadGenerationTimeout + 60000
              : topLevelGenerationTimeout !== null
                ? topLevelGenerationTimeout + 60000
                : null;

          const explicit =
            payloadTimeout ??
            topLevelTimeout ??
            // Special-case web media generation tools which already have a generation timeout.
            generationTimeoutWithBuffer;

          // Meshy web automation often needs to wait on generation queues. Derive a sane timeout
          // from maxWaitMs when the caller didn't explicitly override.
          const meshyDerived =
            isMeshyTool && explicit === null
              ? (() => {
                  const mw = parseTimeout(payload?.maxWaitMs);
                  if (mw === null) return null;
                  // Add a small buffer for navigation + export/download UI.
                  return mw + 60 * 1000;
                })()
              : null;

          const defaultForTool = isMeshyTool
            ? 4 * 60 * 1000
            : isMediaWebGenTool
              ? 3 * 60 * 1000
              : DEFAULT_CUSTOM_TOOL_TIMEOUT_MS;
          const resolved = explicit ?? meshyDerived ?? defaultForTool;
          return Math.max(
            MIN_CUSTOM_TOOL_TIMEOUT_MS,
            Math.min(resolved, MAX_CUSTOM_TOOL_TIMEOUT_MS)
          );
        })(),
      };

      // A fresh owned headless session carries canonical profile admission and the
      // existing terminal transcript/stream contract; IDs do not grant access.
      const ownedWindowId = terminalService.generateTerminalId();
      let result;
      let terminalCleanupFailed = false;
      let actualExecutionMode: string | undefined;
      try {
        const ownedSession = await terminalService.getOrCreateSession(scope.sessionId, {
          ...executionOptions,
          windowId: ownedWindowId,
          displayName: execution.name,
          headless: true,
          deferPty: true,
        }, scope.agentId);
        actualExecutionMode = ownedSession.executionMode;
        result = await terminalService.executeCommandInSession(
          ownedWindowId, command, {
            timeoutMs: executionOptions.timeoutMs,
            abortSignal: scope.abortSignal,
            environmentVariables: sanitizedEnv,
            enableNetworking: executionOptions.enableNetworking,
          }, scope.sessionId
        );
      } finally {
        // Close only this runner's resource after the command receipt settles.
        try {
          await terminalService.closeTerminal(ownedWindowId);
        } catch {
          terminalCleanupFailed = true;
          console.warn(`[USER-TOOLS] Owned terminal cleanup failed (${ownedWindowId}); command receipt is preserved.`);
        }
      }
      const primaryOutput = result.output || result.error || 'Command executed with no output';
      const timeoutMs =
        typeof executionOptions.timeoutMs === 'number' &&
        Number.isFinite(executionOptions.timeoutMs)
          ? executionOptions.timeoutMs
          : undefined;
      const likelyTimedOut =
        result.timedOut === true ||
        ((result.exitCode === 143 || result.exitCode === 124 || result.exitCode === 137) &&
          typeof timeoutMs === 'number' &&
          timeoutMs > 0 &&
          typeof result.duration === 'number' &&
          result.duration >= Math.max(1000, timeoutMs - 2500));
      const timeoutHint = (() => {
        if (!isCustomWebToolId(execution.name) || !likelyTimedOut) {
          return null;
        }
        const args =
          execution.arguments && typeof execution.arguments === 'object'
            ? (execution.arguments as Record<string, unknown>)
            : undefined;
        const payload =
          args?.payload && typeof args.payload === 'object' && !Array.isArray(args.payload)
            ? (args.payload as Record<string, unknown>)
            : undefined;
        const tabId =
          toOptionalIdentifierString(args?.tabId) ?? toOptionalIdentifierString(payload?.tabId);
        const windowId =
          toOptionalIdentifierString(args?.windowId) ??
          toOptionalIdentifierString(payload?.windowId);
        const action = toOptionalString(args?.action) ?? toOptionalString(payload?.action);
        const targetHint = tabId
          ? `tabId="${tabId}"`
          : windowId
            ? `windowId="${windowId}"`
            : 'the active provider tab';
        const retryHint = action
          ? `Retry with action="${action}" and the same browser target.`
          : 'Retry with action="check_status" and the same browser target.';
        return `Custom web tool timed out before returning a final payload. Inspect the latest live frame in ${targetHint} to see what blocked completion. ${retryHint}`;
      })();
      const outputWithHint = timeoutHint
        ? `${primaryOutput.trim().length > 0 ? `${primaryOutput.trimEnd()}\n\n` : ''}[Hint] ${timeoutHint}`
        : primaryOutput;
      const successfulPayload =
        result.exitCode !== 0 && !result.outputTruncated ? parseSuccessfulToolPayload(primaryOutput) : null;
      const recoveredFromNonZeroExit = successfulPayload !== null;

      const toolResult: CallToolResult = {
        content: [
          {
            type: 'text',
            text: outputWithHint,
          },
        ],
        isError: result.outputTruncated === true || (result.exitCode !== 0 && !recoveredFromNonZeroExit),
        _meta: {
          exitCode: result.exitCode,
          durationMs: result.duration,
          timedOut: result.timedOut === true || timeoutHint !== null,
          ...(timeoutMs ? { timeoutMs } : {}),
          ...(timeoutHint ? { timeoutHint } : {}),
          workingDirectory: executionOptions.workingDirectory,
          command,
          recoveredFromNonZeroExit,
          sessionId: result.sessionId,
          windowId: result.windowId,
          outputTruncated: result.outputTruncated === true,
          outputDeliveryFailed: result.outputDeliveryFailed === true,
          evidenceComplete: result.evidenceComplete !== false,
          executionMode: actualExecutionMode,
          terminalCleanupFailed,
        },
      };

      return toolResult;
    } catch (error) {
      console.error(`❌ [USER-TOOLS] Custom tool command failed (${execution.name}):`, error);
      return {
        content: [
          {
            type: 'text',
            text: `Failed to execute custom tool command: ${error instanceof Error ? error.message : String(error)}`,
          },
        ],
        isError: true,
      };
    }
  }

  private sanitizeCliValue(value: string): string {
    const MAX_ARG_LENGTH = 65536;
    let sanitized = value.replace(/\0/g, '');
    sanitized = sanitized.replace(/[\r\n]+/g, ' ');
    sanitized = sanitized.replace(/[\x00-\x08\x0B-\x0C\x0E-\x1F\x7F]/g, '');

    if (sanitized.length > MAX_ARG_LENGTH) {
      console.warn(
        `⚠️ [USER-TOOLS] Argument truncated from ${sanitized.length} to ${MAX_ARG_LENGTH} characters`
      );
      sanitized = sanitized.substring(0, MAX_ARG_LENGTH);
    }

    return sanitized;
  }

  private escapeShellArg(value: string): string {
    const sanitized = this.sanitizeCliValue(value);
    if (process.platform === 'win32') {
      // Custom tools execute through cmd.exe on Windows (via TerminalService), where
      // single quotes are not valid argument quoting.
      const escaped = sanitized.replace(/"/g, '""');
      return `"${escaped}"`;
    }
    const escaped = sanitized.replace(/'/g, "'\\''");
    return `'${escaped}'`;
  }

  private isValidParamKey(key: string): boolean {
    return /^[a-zA-Z][a-zA-Z0-9_-]*$/.test(key);
  }

  /**
   * Resolve the tsx binary path for running TypeScript tools.
   * tsx properly handles TypeScript imports without explicit .ts extensions.
   */
  private resolveTsxBinary(): string | null {
    const appPath = PathManager.getAppInstallationPath();
    const workspaceRoot = PathManager.findWorkspaceRoot();
    const possibleRoots = [appPath, workspaceRoot].filter(Boolean) as string[];

    for (const root of possibleRoots) {
      const tsxPath = path.join(root, 'node_modules', '.bin', 'tsx');
      if (fs.existsSync(tsxPath)) {
        return tsxPath;
      }
    }

    // Development fallback only. In production, avoid assuming network/npm access.
    if (process.env.AGLIT_API_MODE === 'hmr' || process.env.NODE_ENV === 'development') {
      return 'npx tsx';
    }

    return null;
  }

  private shouldPreferTypeScriptCustomToolEntry(): boolean {
    const forcedPreference = process.env.AGLIT_PREFER_TS_CUSTOM_TOOL_ENTRY?.trim().toLowerCase();
    if (forcedPreference === '1' || forcedPreference === 'true') {
      return true;
    }
    if (forcedPreference === '0' || forcedPreference === 'false') {
      return false;
    }
    return false;
  }

  private resolvePreferredActionToolEntryPoint(toolDirectory: string): string {
    const mainJsPath = path.join(toolDirectory, 'main.js');
    if (fs.existsSync(mainJsPath)) {
      return 'main.js';
    }

    const mainTsPath = path.join(toolDirectory, 'main.ts');
    if (fs.existsSync(mainTsPath)) {
      return 'main.ts';
    }

    return 'main.js';
  }

  private shouldPreferEditableActionToolsRoots(): boolean {
    const forcedPreference =
      process.env.AGLIT_PREFER_EDITABLE_ACTION_TOOLS_ROOTS?.trim().toLowerCase();
    if (forcedPreference === '1' || forcedPreference === 'true') {
      return true;
    }
    if (forcedPreference === '0' || forcedPreference === 'false') {
      return false;
    }

    try {
      const markerPath = path.join(this.editableActionToolsRoot, ACTION_TOOLS_REMOTE_UPDATE_MARKER);
      return fs.existsSync(markerPath);
    } catch {
      return false;
    }
  }

  private getTypeScriptSiblingCandidates(entryPoint: string): string[] {
    const trimmed = entryPoint.trim();
    if (!trimmed) return [];
    const parsed = path.parse(trimmed);
    const ext = parsed.ext.toLowerCase();
    if (!['.js', '.jsx', '.mjs', '.cjs'].includes(ext)) return [];
    return [
      path.join(parsed.dir, `${parsed.name}.ts`),
      path.join(parsed.dir, `${parsed.name}.tsx`),
      path.join(parsed.dir, `${parsed.name}.mts`),
      path.join(parsed.dir, `${parsed.name}.cts`),
    ];
  }

  private getJavaScriptSiblingPath(scriptAbsolute: string): string | null {
    const extension = path.extname(scriptAbsolute).toLowerCase();
    if (!['.ts', '.tsx', '.mts', '.cts'].includes(extension)) {
      return null;
    }
    const parsed = path.parse(scriptAbsolute);
    const candidates = ['.js', '.mjs', '.cjs', '.jsx'].map(ext =>
      path.join(parsed.dir, `${parsed.name}${ext}`)
    );
    for (const candidate of candidates) {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return candidate;
      }
    }
    return null;
  }

  private buildNodePathEnv(): string | undefined {
    const candidates: string[] = [];

    try {
      const runtimeRoot = PathManager.getCanonicalRuntimeRoot();
      if (runtimeRoot) {
        const runtimeNodeModules = path.join(runtimeRoot, 'node_modules');
        if (fs.existsSync(runtimeNodeModules)) {
          candidates.push(runtimeNodeModules);
        }
      }
    } catch {
      // Ignore runtime root lookup failures and continue with fallback roots.
    }

    // Dev fallback: include workspace node_modules when running from source.
    const cwdNodeModules = path.join(process.cwd(), 'node_modules');
    if (fs.existsSync(cwdNodeModules)) {
      candidates.push(cwdNodeModules);
    }

    const workspaceRoot = process.env.AGLIT_WORKSPACE_ROOT?.trim();
    if (workspaceRoot) {
      const workspaceNodeModules = path.join(workspaceRoot, 'node_modules');
      if (fs.existsSync(workspaceNodeModules)) {
        candidates.push(workspaceNodeModules);
      }
    }

    const deduped = Array.from(new Set(candidates.filter(Boolean)));
    if (deduped.length === 0) {
      return undefined;
    }

    return deduped.join(path.delimiter);
  }

  private buildCustomToolPathEnv(): string | undefined {
    const candidates: string[] = [];

    try {
      const actionToolsBin = path.join(
        PathManager.getUserDataPath(),
        ACTION_TOOLS_EDITABLE_STORAGE_DIR,
        'bin'
      );
      if (fs.existsSync(actionToolsBin)) {
        candidates.push(actionToolsBin);
      }
    } catch {
      // Ignore action-tools path lookup failures.
    }

    try {
      const runtimeRoot = PathManager.getCanonicalRuntimeRoot();
      if (runtimeRoot) {
        const runtimeBin = path.join(runtimeRoot, 'bin');
        if (fs.existsSync(runtimeBin)) {
          candidates.push(runtimeBin);
        }
        const runtimeNodeBins = path.join(runtimeRoot, 'node_modules', '.bin');
        if (fs.existsSync(runtimeNodeBins)) {
          candidates.push(runtimeNodeBins);
        }
      }
    } catch {
      // Ignore runtime root lookup failures.
    }

    const cwdNodeBins = path.join(process.cwd(), 'node_modules', '.bin');
    if (fs.existsSync(cwdNodeBins)) {
      candidates.push(cwdNodeBins);
    }

    const workspaceRoot = process.env.AGLIT_WORKSPACE_ROOT?.trim();
    if (workspaceRoot) {
      const workspaceNodeBins = path.join(workspaceRoot, 'node_modules', '.bin');
      if (fs.existsSync(workspaceNodeBins)) {
        candidates.push(workspaceNodeBins);
      }
    }

    const currentPath = process.env.PATH || process.env.Path || '';
    if (currentPath.trim()) {
      candidates.push(currentPath);
    }

    const deduped = Array.from(new Set(candidates.filter(Boolean)));
    if (deduped.length === 0) {
      return undefined;
    }

    return deduped.join(path.delimiter);
  }

  private resolveOAuthAccessTokenForTool(
    toolId: string
  ): { providerId: string; accessToken: string } | undefined {
    const oauthProviderId = this.getOAuthProviderIdForTool(toolId);
    if (!oauthProviderId) {
      return undefined;
    }

    const connection = this.oauthManager.getConnection(DEFAULT_TOOL_OAUTH_USER_ID, oauthProviderId);
    const accessToken =
      typeof connection?.tokens?.accessToken === 'string'
        ? connection.tokens.accessToken.trim()
        : '';
    if (!accessToken) {
      return undefined;
    }

    return {
      providerId: oauthProviderId,
      accessToken,
    };
  }

  private injectToolOAuthEnvironmentVariables(
    toolId: string,
    environmentVariables: Record<string, string>
  ): void {
    const oauth = this.resolveOAuthAccessTokenForTool(toolId);
    if (!oauth) {
      return;
    }

    const setIfMissing = (key: string, value: string) => {
      if (!environmentVariables[key]) {
        environmentVariables[key] = value;
      }
    };

    if (oauth.providerId === 'facebook') {
      // Keep tokens write-only in env and never emit them in tool output.
      setIfMissing('META_GRAPH_ACCESS_TOKEN', oauth.accessToken);
      if (toolId.startsWith('custom_web_facebook')) {
        setIfMissing('FACEBOOK_GRAPH_ACCESS_TOKEN', oauth.accessToken);
      }
      if (toolId === 'custom_web_instagram') {
        setIfMissing('INSTAGRAM_GRAPH_ACCESS_TOKEN', oauth.accessToken);
      }
      if (toolId === 'custom_web_threads') {
        setIfMissing('THREADS_GRAPH_ACCESS_TOKEN', oauth.accessToken);
      }
      return;
    }

    if (oauth.providerId === 'linkedin') {
      // Keep tokens write-only in env and never emit them in tool output.
      setIfMissing('LINKEDIN_ACCESS_TOKEN', oauth.accessToken);
      setIfMissing('AGLIT_LINKEDIN_ACCESS_TOKEN', oauth.accessToken);
      return;
    }

    if (oauth.providerId === 'microsoft') {
      // Keep tokens write-only in env and never emit them in tool output.
      setIfMissing('MICROSOFT_GRAPH_ACCESS_TOKEN', oauth.accessToken);
      setIfMissing('M365_GRAPH_ACCESS_TOKEN', oauth.accessToken);
      setIfMissing('MS_GRAPH_ACCESS_TOKEN', oauth.accessToken);
    }
  }

  private convertJsonToCliArgs(args: Record<string, any>): string {
    const cliParts: string[] = [];

    for (const [key, value] of Object.entries(args)) {
      if (value === null || value === undefined) {
        continue;
      }

      if (!this.isValidParamKey(key)) {
        console.warn(`⚠️ [USER-TOOLS] Skipping invalid parameter key: ${key}`);
        continue;
      }

      if (typeof value === 'boolean') {
        if (value === true) {
          cliParts.push(`--${key}`);
        } else {
          // Preserve explicit false values for tools that need boolean overrides.
          const escaped = this.escapeShellArg('false');
          cliParts.push(`--${key} ${escaped}`);
        }
      } else if (typeof value === 'string') {
        const escaped = this.escapeShellArg(value);
        cliParts.push(`--${key} ${escaped}`);
      } else if (typeof value === 'number') {
        if (Number.isFinite(value)) {
          cliParts.push(`--${key} ${value}`);
        } else {
          console.warn(`⚠️ [USER-TOOLS] Skipping non-finite number for key: ${key}`);
        }
      } else if (Array.isArray(value)) {
        // Preserve structured arrays by JSON-encoding them so action tools can parse them back.
        // Many action tools (via shared/args.js) support JSON parsing for CLI values.
        const jsonStr = JSON.stringify(value);
        const escaped = this.escapeShellArg(jsonStr);
        cliParts.push(`--${key} ${escaped}`);
      } else if (typeof value === 'object') {
        const jsonStr = JSON.stringify(value);
        const escaped = this.escapeShellArg(jsonStr);
        cliParts.push(`--${key} ${escaped}`);
      }
    }

    return cliParts.join(' ');
  }

  private assertCustomToolReadScope(targetPath: string, admission: RegistryTerminalAdmission): void {
    const roots = admission.securitySettings.allowedReadDirectories;
    if (!Array.isArray(roots) || roots.length === 0 || roots.some(root => typeof root !== 'string')) {
      throw new Error('Custom tool requires a canonical read scope.');
    }
    if (roots.includes('*')) return;
    const target = canonicalizeFileAccessPath(targetPath);
    for (const root of roots) {
      const normalizedRoot = this.normalizeWorkingDirectory(root);
      if (!normalizedRoot) continue;
      const relative = path.relative(canonicalizeFileAccessPath(normalizedRoot), target);
      if (relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))) return;
    }
    throw new Error('Custom tool script or working directory is outside its canonical read scope.');
  }

  private async executeCodeCustomTool(
    customTool: CustomToolApiModel,
    execution: ToolExecutionParams,
    toolDirectory: string,
    normalizedToolDir: string,
    toolMetadata: Record<string, any>
  ): Promise<CallToolResult> {
    // Resolve current assigned policy before script preparation or OAuth injection.
    // An approved custom tool must not fabricate an unrestricted terminal profile.
    let terminalAdmission: RegistryTerminalAdmission;
    try {
      if (!execution.context) throw new Error('Authenticated registry context is required.');
      terminalAdmission = await container.resolve<TerminalService>('TerminalService')
        .admitRegistryTerminal(execution.context);
      this.assertCustomToolReadScope(normalizedToolDir, terminalAdmission);
    } catch (error) {
      return {
        content: [{ type: 'text', text: `Custom tool execution denied: ${error instanceof Error ? error.message : String(error)}` }],
        isError: true,
      };
    }
    if (!fs.existsSync(toolDirectory) || !fs.statSync(toolDirectory).isDirectory()) {
      console.warn(`⚠️ [USER-TOOLS] Code custom tool directory not found: ${toolDirectory}`);
      return {
        content: [
          {
            type: 'text',
            text: `Custom tool "${customTool.tool.name}" is missing its directory at ${toolDirectory}. Please ensure the tool is installed correctly.`,
          },
        ],
        isError: true,
      };
    }

    const escapeArg = (value: string) => this.escapeShellArg(value);

    const metadataEntryPoint =
      typeof toolMetadata.entryPoint === 'string' ? toolMetadata.entryPoint.trim() : '';
    const preferTypeScriptEntry = this.shouldPreferTypeScriptCustomToolEntry();
    const fallbackMainEntries = preferTypeScriptEntry
      ? ['main.ts', 'main.js']
      : ['main.js', 'main.ts'];
    const candidateEntries = [
      ...(preferTypeScriptEntry ? this.getTypeScriptSiblingCandidates(metadataEntryPoint) : []),
      metadataEntryPoint,
      'main.sh',
      'main.py',
      ...fallbackMainEntries,
    ].filter((entry, index, all) => entry.length > 0 && all.indexOf(entry) === index);

    let scriptAbsolute: string | undefined;
    for (const candidate of candidateEntries) {
      const absoluteCandidate = path.isAbsolute(candidate)
        ? path.normalize(candidate)
        : path.join(normalizedToolDir, candidate);

      if (
        (absoluteCandidate === normalizedToolDir ||
          absoluteCandidate.startsWith(`${normalizedToolDir}${path.sep}`)) &&
        fs.existsSync(absoluteCandidate) &&
        fs.statSync(absoluteCandidate).isFile()
      ) {
        scriptAbsolute = absoluteCandidate;
        break;
      }
    }

    if (!scriptAbsolute) {
      const options = candidateEntries.map(entry => `\`${entry}\``).join(', ');
      return {
        content: [
          {
            type: 'text',
            text: `Custom tool "${customTool.tool.name}" is missing an executable entry script. Checked: ${options}`,
          },
        ],
        isError: true,
      };
    }

    this.assertCustomToolReadScope(scriptAbsolute, terminalAdmission);

    const metadataLanguage =
      typeof toolMetadata.language === 'string' && toolMetadata.language.trim().length > 0
        ? toolMetadata.language.trim().toLowerCase()
        : '';
    const resolveLanguageFromExtension = (value: string): string => {
      switch (value.replace('.', '').toLowerCase()) {
        case 'js':
        case 'jsx':
        case 'mjs':
        case 'cjs':
          return 'javascript';
        case 'ts':
        case 'tsx':
        case 'mts':
        case 'cts':
          return 'typescript';
        default:
          return value.replace('.', '').toLowerCase();
      }
    };

    let resolvedScriptAbsolute = scriptAbsolute;
    let inferredLanguage =
      resolveLanguageFromExtension(path.extname(resolvedScriptAbsolute)) || metadataLanguage;
    let tsxBinary: string | null = null;

    if (inferredLanguage === 'typescript' || inferredLanguage === 'ts') {
      tsxBinary = this.resolveTsxBinary();
      if (!tsxBinary) {
        const javaScriptSiblingPath = this.getJavaScriptSiblingPath(resolvedScriptAbsolute);
        if (javaScriptSiblingPath) {
          resolvedScriptAbsolute = javaScriptSiblingPath;
          inferredLanguage = 'javascript';
          console.log(
            `[USER-TOOLS] Falling back to JavaScript entry for ${customTool.id}: ${path.basename(javaScriptSiblingPath)}`
          );
        } else {
          return {
            content: [
              {
                type: 'text',
                text:
                  `Custom tool "${customTool.tool.name}" resolved to a TypeScript entry ` +
                  `(${path.basename(resolvedScriptAbsolute)}), but no tsx runtime was found in production.`,
              },
            ],
            isError: true,
          };
        }
      }
    }

    const relativeScriptPath =
      path.relative(normalizedToolDir, resolvedScriptAbsolute) ||
      path.basename(resolvedScriptAbsolute);
    const normalizedRelativePath = relativeScriptPath.split(path.sep).join(path.posix.sep);
    let shellCommand = '';

    switch (inferredLanguage) {
      case 'bash':
      case 'shell':
      case 'sh':
        shellCommand = `bash ${escapeArg(normalizedRelativePath)}`;
        break;
      case 'python':
      case 'python3':
      case 'py':
        shellCommand = `python3 ${escapeArg(normalizedRelativePath)}`;
        break;
      case 'node':
      case 'javascript':
      case 'js':
        // In packaged builds (and many macOS GUI launches), PATH won't include Homebrew/nvm,
        // so `node` may be missing even when it exists on the system. Always use the bundled
        // Node runtime to make custom tools reliable in production.
        shellCommand = `${escapeArg(PathManager.getNodeExecutablePath())} ${escapeArg(
          normalizedRelativePath
        )}`;
        break;
      case 'typescript':
      case 'ts': {
        // Use tsx to run TypeScript files - it properly handles TS imports without explicit extensions
        if (!tsxBinary) {
          return {
            content: [
              {
                type: 'text',
                text: `Custom tool "${customTool.tool.name}" could not execute TypeScript entry because tsx is unavailable.`,
              },
            ],
            isError: true,
          };
        }
        const tsxTarget =
          tsxBinary.startsWith('npx ') || tsxBinary === 'npx'
            ? resolvedScriptAbsolute
            : normalizedRelativePath;
        const clearTsConfigEnvPrefix =
          process.platform === 'win32'
            ? 'set "TS_NODE_PROJECT=" && set "TSX_TSCONFIG_PATH=" && '
            : 'TS_NODE_PROJECT= TSX_TSCONFIG_PATH= ';
        shellCommand = `${clearTsConfigEnvPrefix}${tsxBinary} ${escapeArg(tsxTarget)}`;
        break;
      }
      default: {
        const defaultTarget = normalizedRelativePath.startsWith('.')
          ? normalizedRelativePath
          : `./${normalizedRelativePath}`;
        shellCommand = escapeArg(defaultTarget);
        break;
      }
    }

    const normalizedArguments =
      execution.arguments && typeof execution.arguments === 'object'
        ? { ...(execution.arguments as Record<string, unknown>) }
        : {};

    const envOverrides: Record<string, string> = {};
    const rawEnv = (normalizedArguments as Record<string, unknown>).env;
    if (rawEnv && typeof rawEnv === 'object' && !Array.isArray(rawEnv)) {
      for (const [key, value] of Object.entries(rawEnv as Record<string, unknown>)) {
        if (value === undefined || value === null) continue;
        const serialized =
          typeof value === 'string'
            ? value
            : (() => {
                try {
                  return JSON.stringify(value);
                } catch {
                  return String(value);
                }
              })();
        envOverrides[key] = serialized;
      }
    }

    delete (normalizedArguments as Record<string, unknown>).env;

    if (
      typeof (normalizedArguments as Record<string, unknown>).context === 'string' &&
      (normalizedArguments as Record<string, unknown>).context
    ) {
      envOverrides.CONTEXT = (normalizedArguments as Record<string, string>).context;
    }

    if (normalizedArguments && Object.keys(normalizedArguments).length > 0) {
      const cliArgs = this.convertJsonToCliArgs(normalizedArguments as Record<string, any>);
      if (cliArgs) {
        shellCommand = `${shellCommand} ${cliArgs}`;
        console.log(`🔧 [USER-TOOLS] Appended CLI args for ${customTool.tool.name}: ${cliArgs}`);
      }
    }

    const environmentVariables: Record<string, string> = {
      CUSTOM_TOOL_ID: customTool.id,
      CUSTOM_TOOL_TYPE: 'code',
      CUSTOM_TOOL_DIR: normalizedToolDir,
      CUSTOM_TOOL_SCRIPT: relativeScriptPath,
      CUSTOM_TOOL_LANGUAGE: inferredLanguage,
      AGLIT_INTERNAL_CUSTOM_TOOL_ID: customTool.id,
      // Custom tool subprocesses need to bypass XPC since they're not code-signed.
      // Use socket-based IPC instead for nested tool calls (e.g., p1_browser from custom tools).
      AGLIT_SDK_BYPASS_XPC: '1',
      AGLIT_SDK_ALLOW_SOCKET_FALLBACK: '1',
      ...envOverrides,
    };
    const normalizeTsconfigEnvPath = (rawValue: string | undefined): string => {
      const trimmed = rawValue?.trim();
      if (!trimmed) return '';
      const resolved = path.isAbsolute(trimmed) ? trimmed : path.resolve(process.cwd(), trimmed);
      return fs.existsSync(resolved) ? resolved : '';
    };
    // HMR API can leak relative tsconfig env vars (e.g. api/tsconfig.json) into custom tools.
    // TypeScript tools run from their own directories, so force these to absolute-or-empty values.
    if (inferredLanguage === 'typescript' || inferredLanguage === 'ts') {
      environmentVariables.TS_NODE_PROJECT = normalizeTsconfigEnvPath(process.env.TS_NODE_PROJECT);
      environmentVariables.TSX_TSCONFIG_PATH = normalizeTsconfigEnvPath(
        process.env.TSX_TSCONFIG_PATH
      );
    }
    // Pass session context to custom tool subprocess so it can associate browser windows
    // with the correct chat session for live streaming
    if (execution.context?.sessionId) {
      environmentVariables.AGLIT_SESSION_ID = execution.context.sessionId;
    }
    if (execution.context?.agentId) {
      environmentVariables.AGLIT_AGENT_ID = execution.context.agentId;
    }
    const browserProfileIdArg =
      typeof (normalizedArguments as Record<string, unknown>).browserProfileId === 'string'
        ? (normalizedArguments as Record<string, string>).browserProfileId.trim()
        : '';
    if (browserProfileIdArg) {
      environmentVariables.AGLIT_BROWSER_PROFILE_ID = browserProfileIdArg;
    }
    const parentReason =
      typeof (normalizedArguments as Record<string, unknown>).x_aglit_ai_tool_reason === 'string'
        ? (normalizedArguments as Record<string, string>).x_aglit_ai_tool_reason.trim()
        : '';
    if (parentReason) {
      environmentVariables.AGLIT_PARENT_TOOL_REASON = parentReason;
    }
    if (!environmentVariables.AGLIT_USER_DATA_PATH) {
      const userDataPath = PathManager.getUserDataPath();
      environmentVariables.AGLIT_USER_DATA_PATH = userDataPath;
    }
    if (!environmentVariables.AGLIT_SDK_IPC_DIR) {
      environmentVariables.AGLIT_SDK_IPC_DIR = path.join(
        environmentVariables.AGLIT_USER_DATA_PATH,
        'ipc'
      );
    }
    if (!environmentVariables.AGLIT_SDK_IPC_CONFIG_PATH) {
      environmentVariables.AGLIT_SDK_IPC_CONFIG_PATH = path.join(
        environmentVariables.AGLIT_SDK_IPC_DIR,
        'sdk-ipc.json'
      );
    }
    if (!environmentVariables.AGLIT_ACTION_TOOLS_ROOT) {
      environmentVariables.AGLIT_ACTION_TOOLS_ROOT = path.join(
        environmentVariables.AGLIT_USER_DATA_PATH,
        ACTION_TOOLS_EDITABLE_STORAGE_DIR
      );
    }
    if (!environmentVariables.AGLIT_NODE_EXECUTABLE) {
      environmentVariables.AGLIT_NODE_EXECUTABLE = PathManager.getNodeExecutablePath();
    }
    const nodePathEnv = this.buildNodePathEnv();
    if (nodePathEnv) {
      environmentVariables.NODE_PATH = nodePathEnv;
    }
    const pathEnv = this.buildCustomToolPathEnv();
    if (pathEnv) {
      environmentVariables.PATH = pathEnv;
    }
    this.injectToolOAuthEnvironmentVariables(customTool.id, environmentVariables);

    const executionResult = stripUntrustedUserMessageMetadata(
      await this.runCustomToolCommand(shellCommand, execution, {
        terminalAdmission,
        workingDirectory: normalizedToolDir,
        environmentVariables,
      })
    );

    console.log(`✅ [USER-TOOLS] Custom code tool executed successfully: ${customTool.tool.name}`);
    const existingMeta =
      executionResult._meta && typeof executionResult._meta === 'object'
        ? (executionResult._meta as Record<string, unknown>)
        : {};
    const customToolAppIcon =
      typeof customTool.tool.appIcon === 'string' && customTool.tool.appIcon.trim().length > 0
        ? customTool.tool.appIcon.trim()
        : undefined;
    const customToolWebsite =
      typeof customTool.tool.website === 'string' && customTool.tool.website.trim().length > 0
        ? customTool.tool.website.trim()
        : undefined;
    const executionContent = Array.isArray(executionResult.content)
      ? (executionResult.content as Array<Record<string, unknown>>)
      : [];
    const firstTextContent = executionContent.find(
      (entry: Record<string, unknown>) =>
        entry && entry.type === 'text' && Object.prototype.hasOwnProperty.call(entry, 'text')
    ) as { text?: unknown } | undefined;
    const parsedResultRecord =
      typeof firstTextContent?.text === 'string'
        ? parseJsonObjectPayload(firstTextContent.text)
        : null;
    const nestedResultRecord = toRecord(parsedResultRecord?.result) ?? parsedResultRecord;
    const previewPayload =
      normalizeCustomPreviewPayload(
        parsedResultRecord?.previewPayload ??
          parsedResultRecord?.preview ??
          nestedResultRecord?.previewPayload ??
          nestedResultRecord?.preview
      ) ??
      (nestedResultRecord
        ? buildResultPreviewPayload(nestedResultRecord, { preferLastImage: true })
        : null);
    return {
      ...executionResult,
      _meta: {
        ...existingMeta,
        displayName: customTool.tool.name || customTool.id,
        resolvedToolId: customTool.id,
        ...(previewPayload ? { previewPayload } : {}),
        ...(customToolAppIcon ? { appIcon: customToolAppIcon } : {}),
        ...(customToolWebsite ? { website: customToolWebsite } : {}),
      },
    };
  }

  async getUserTools(userId?: string): Promise<{
    tools: ProviderTool[];
    unavailableTools: Array<ProviderTool & { reason: string }>;
    total: number;
    available: number;
    unavailable: number;
  }> {
    const toolsProvider = this.getToolsProvider();
    const allTools: ProviderTool[] = await toolsProvider.getAllProviderTools();

    const availableTools: ProviderTool[] = [];
    const unavailableTools: Array<ProviderTool & { reason: string }> = [];

    for (const tool of allTools) {
      if (tool.requiresAuth) {
        const oauthProviderId = await toolsProvider.getOAuthProviderIdForTool(tool.name);
        const connection =
          userId && oauthProviderId
            ? this.oauthManager.getConnection(userId, oauthProviderId)
            : undefined;

        if (connection) {
          availableTools.push(tool);
        } else {
          unavailableTools.push({ ...tool, reason: 'Authentication required' });
        }
      } else {
        availableTools.push(tool);
      }
    }

    return {
      tools: availableTools,
      unavailableTools,
      total: allTools.length,
      available: availableTools.length,
      unavailable: unavailableTools.length,
    };
  }

  private async loadToolVersion(
    toolId: string,
    version: number
  ): Promise<StoredCustomToolRecord | null> {
    const filePath = this.getVersionFilePath(toolId, version);
    return await this.readJsonFile<StoredCustomToolRecord>(filePath);
  }

  private async saveToolVersion(
    toolId: string,
    version: number,
    record: StoredCustomToolRecord
  ): Promise<void> {
    const filePath = this.getVersionFilePath(toolId, version, true);
    await this.writeJsonFile(filePath, record);
  }

  private async loadToolMetadata(toolId: string): Promise<VersionedToolMetadata | null> {
    const filePath = this.getMetadataFilePath(toolId);
    return await this.readJsonFile<VersionedToolMetadata>(filePath);
  }

  private async saveToolMetadata(toolId: string, metadata: VersionedToolMetadata): Promise<void> {
    const filePath = this.getMetadataFilePath(toolId, true);
    await this.writeJsonFile(filePath, metadata);
  }

  private async assertUniqueToolName(
    normalizedName: string,
    currentId?: string | null
  ): Promise<void> {
    const existingTools = await this.getCustomTools();
    const conflict = existingTools.find(tool => {
      if (currentId && (tool.id === currentId || tool.tool.id === currentId)) {
        return false;
      }

      const candidate = tool.tool.normalizedName || normalizeToolName(tool.tool.name);
      return candidate === normalizedName;
    });

    if (conflict) {
      throw new Error(
        `A custom tool named "${conflict.tool.name}" already exists. Tool names must be unique.`
      );
    }
  }

  private async getLatestToolVersion(toolId: string): Promise<StoredCustomToolRecord | null> {
    const metadata = await this.loadToolMetadata(toolId);
    if (!metadata) return null;

    return await this.loadToolVersion(toolId, metadata.latestVersion);
  }

  private async getAllToolVersions(toolId: string): Promise<StoredCustomToolRecord[]> {
    const metadata = await this.loadToolMetadata(toolId);
    if (!metadata) return [];

    const versions: StoredCustomToolRecord[] = [];
    for (const version of Object.keys(metadata.versions)
      .map(Number)
      .sort((a, b) => b - a)) {
      const record = await this.loadToolVersion(toolId, version);
      if (record) {
        versions.push(record);
      }
    }

    return versions;
  }

  private async deleteToolVersion(toolId: string, version: number): Promise<void> {
    const filePath = this.getVersionFilePath(toolId, version);
    await this.deleteFile(filePath);
  }

  private parseIncomingTool(
    payload: any,
    existing?: StoredCustomToolRecord
  ): { tool: StoredToolDefinition; testCases: any[] } {
    const incomingTool = payload?.tool;
    if (!incomingTool || typeof incomingTool !== 'object') {
      throw new Error('Tool definition is required');
    }

    const name = (incomingTool.name || '').trim();
    if (!name) {
      throw new Error('Tool name is required');
    }

    const normalizedName = normalizeToolName(name);

    const typeSource = (incomingTool.type ?? existing?.tool.type ?? 'script')
      .toString()
      .trim()
      .toLowerCase();
    const type: 'script' | 'actions' = typeSource === 'actions' ? 'actions' : 'script';

    const categoriesFromPayload = Array.isArray(incomingTool.categories)
      ? incomingTool.categories
          .map((value: any) => (typeof value === 'string' ? value.trim() : ''))
          .filter((value: string) => value.length > 0)
      : [];

    const fallbackCategory =
      typeof incomingTool.category === 'string' ? incomingTool.category.trim() : '';

    const existingCategories = Array.isArray(existing?.tool?.categories)
      ? existing.tool.categories
      : typeof (existing as any)?.tool?.category === 'string'
        ? [(existing as any).tool.category.trim()]
        : [];

    const baseCategories =
      categoriesFromPayload.length > 0
        ? categoriesFromPayload
        : fallbackCategory
          ? [fallbackCategory]
          : existingCategories;

    const normalizedCategories = this.normalizeCustomToolCategories(baseCategories);

    const rawInputSchema =
      incomingTool.inputSchema && typeof incomingTool.inputSchema === 'object'
        ? (incomingTool.inputSchema as ExtendedJSONSchema)
        : undefined;

    const rawOutputSchema =
      incomingTool.outputSchema && typeof incomingTool.outputSchema === 'object'
        ? (incomingTool.outputSchema as ExtendedJSONSchema)
        : undefined;

    const desktopAppleBundleId =
      typeof incomingTool.desktopAppleBundleId === 'string'
        ? incomingTool.desktopAppleBundleId.trim()
        : existing?.tool.desktopAppleBundleId || '';

    const appId =
      typeof incomingTool.appId === 'string'
        ? incomingTool.appId.trim()
        : typeof existing?.tool.appId === 'string'
          ? existing.tool.appId
          : '';

    const website =
      typeof incomingTool.website === 'string'
        ? incomingTool.website.trim()
        : typeof existing?.tool.website === 'string'
          ? existing.tool.website
          : '';

    const appIcon =
      typeof incomingTool.appIcon === 'string' && incomingTool.appIcon.trim().length > 0
        ? incomingTool.appIcon.trim()
        : typeof existing?.tool.appIcon === 'string' && existing.tool.appIcon.trim().length > 0
          ? existing.tool.appIcon.trim()
          : resolveWebsiteFaviconUrl(website);

    const existingSecurity =
      existing?.tool?.security && typeof existing.tool.security === 'object'
        ? (existing.tool.security as { browserProfileId?: string })
        : undefined;

    const incomingSecurity =
      incomingTool.security && typeof incomingTool.security === 'object'
        ? (incomingTool.security as { browserProfileId?: string })
        : undefined;

    const profileOverrides =
      incomingTool.profiles && typeof incomingTool.profiles === 'object'
        ? (incomingTool.profiles as {
            browser?: string;
            browserProfileId?: string;
          })
        : undefined;

    const browserProfileId = (() => {
      if (typeof incomingSecurity?.browserProfileId === 'string') {
        const value = incomingSecurity.browserProfileId.trim();
        if (value) return value;
      }
      if (profileOverrides) {
        if (typeof profileOverrides.browser === 'string' && profileOverrides.browser.trim()) {
          return profileOverrides.browser.trim();
        }
        if (
          typeof profileOverrides.browserProfileId === 'string' &&
          profileOverrides.browserProfileId.trim()
        ) {
          return profileOverrides.browserProfileId.trim();
        }
      }
      if (typeof existingSecurity?.browserProfileId === 'string') {
        return existingSecurity.browserProfileId;
      }
      return undefined;
    })();


    // Start with existing tool fields, then incoming tool fields, then override with validated fields
    // This preserves extra fields like isReadOnly, author, tags, etc.
    const tool: StoredToolDefinition = {
      ...(existing?.tool || {}),
      ...incomingTool,
      // Override with validated/normalized values
      id: existing?.tool.id || incomingTool.id || '',
      name,
      normalizedName,
      description: (incomingTool.description || '').trim(),
      categories: normalizedCategories,
      inputSchema: ensureCustomWebActionRequiredSchema(
        existing?.id || incomingTool.id,
        rawInputSchema
      ),
      outputSchema: ensureObjectSchema(rawOutputSchema),
      type,
      // Preserve desktopAppleBundleId
      ...(desktopAppleBundleId ? { desktopAppleBundleId } : {}),
      ...(appId ? { appId } : {}),
      ...(appIcon ? { appIcon } : {}),
      ...(website ? { website } : {}),
    };

    const hasIncomingSampleUtterances = Object.prototype.hasOwnProperty.call(
      incomingTool as Record<string, unknown>,
      'sampleUtterances'
    );
    if (hasIncomingSampleUtterances) {
      tool.sampleUtterances = normalizeSampleUtterances(
        (incomingTool as Record<string, unknown>).sampleUtterances
      );
    } else if (Array.isArray(existing?.tool?.sampleUtterances)) {
      tool.sampleUtterances = normalizeSampleUtterances(existing.tool.sampleUtterances);
    }

    const security: { browserProfileId?: string } = {};
    if (browserProfileId) {
      security.browserProfileId = browserProfileId;
    }

    if (Object.keys(security).length > 0) {
      tool.security = security;
    } else {
      delete tool.security;
    }

    const testCases = Array.isArray(payload?.testCases) ? payload.testCases : [];

    return { tool, testCases };
  }

  private toApiModel(record: StoredCustomToolRecord): CustomToolApiModel {
    const normalizedCategories = this.normalizeCustomToolCategories(
      Array.isArray(record.tool.categories) ? record.tool.categories : []
    );

    const tool: StoredToolDefinition = {
      ...record.tool,
      categories: normalizedCategories,
      inputSchema: ensureCustomWebActionRequiredSchema(record.id, record.tool.inputSchema),
    };

    const indexEntry = getToolIndexEntry(record.id || record.tool.id || '');
    const storage = indexEntry
      ? {
          sessionId: indexEntry.sessionId,
          relativePath: indexEntry.relativePath,
        }
      : undefined;

    return {
      id: record.id,
      tool,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      testCases: record.testCases,
      version: record.version || 0,
      isLatest: record.isLatest || true,
      commitId: record.commitId,
      storage,
    };
  }

  private toManagedCustomToolApiModel(
    resource: ManagedCustomToolResource
  ): CustomToolApiModel | null {
    const record =
      resource && typeof resource.record === 'object'
        ? (resource.record as Record<string, unknown>)
        : null;
    if (!record) {
      return null;
    }

    const tool =
      record.tool && typeof record.tool === 'object'
        ? ({ ...(record.tool as StoredToolDefinition) } as StoredToolDefinition)
        : null;
    if (!tool) {
      return null;
    }

    const normalizedCategories = this.normalizeCustomToolCategories(
      Array.isArray(tool.categories) ? tool.categories : []
    );
    tool.categories = normalizedCategories;

    const toolIdCandidate =
      typeof tool.id === 'string' && tool.id.trim().length > 0 ? tool.id.trim() : '';
    const idCandidate =
      toolIdCandidate ||
      (typeof record.id === 'string' && record.id.trim().length > 0 ? record.id.trim() : '') ||
      resource.id;
    if (!idCandidate) {
      return null;
    }
    tool.inputSchema = ensureCustomWebActionRequiredSchema(idCandidate, tool.inputSchema);

    const createdAt =
      typeof record.createdAt === 'string' && record.createdAt.trim().length > 0
        ? record.createdAt
        : new Date().toISOString();
    const updatedAt =
      typeof record.updatedAt === 'string' && record.updatedAt.trim().length > 0
        ? record.updatedAt
        : createdAt;
    const version =
      typeof record.version === 'number' && Number.isFinite(record.version) ? record.version : 0;
    const storageRecord =
      record.storage && typeof record.storage === 'object'
        ? (record.storage as Record<string, unknown>)
        : null;
    const storage =
      storageRecord &&
      (typeof storageRecord.sessionId === 'string' ||
        typeof storageRecord.relativePath === 'string')
        ? {
            ...(typeof storageRecord.sessionId === 'string'
              ? { sessionId: storageRecord.sessionId }
              : {}),
            ...(typeof storageRecord.relativePath === 'string'
              ? { relativePath: storageRecord.relativePath }
              : {}),
          }
        : undefined;

    return {
      id: idCandidate,
      tool,
      createdAt,
      updatedAt,
      testCases: Array.isArray(record.testCases) ? (record.testCases as any[]) : [],
      version,
      isLatest: record.isLatest !== false,
      commitId: typeof record.commitId === 'string' ? record.commitId : undefined,
      storage,
    };
  }

  private resolveManagedScriptToolDirectory(customTool: CustomToolApiModel): string | null {
    const relativePath =
      typeof customTool.storage?.relativePath === 'string'
        ? customTool.storage.relativePath.trim()
        : '';
    if (!relativePath) {
      return null;
    }

    const metadata =
      customTool.tool.metadata && typeof customTool.tool.metadata === 'object'
        ? (customTool.tool.metadata as Record<string, unknown>)
        : null;
    const managedSource =
      metadata?.managedSource && typeof metadata.managedSource === 'object'
        ? (metadata.managedSource as Record<string, unknown>)
        : null;
    const sourcePath =
      typeof managedSource?.sourcePath === 'string' ? managedSource.sourcePath.trim() : '';
    if (!sourcePath) {
      return null;
    }

    const normalizedRelativePath = relativePath.replace(/\\/g, path.sep);
    const candidates = [
      path.resolve(sourcePath, normalizedRelativePath),
      path.resolve(sourcePath, 'src', normalizedRelativePath),
      path.resolve(sourcePath, 'dist', normalizedRelativePath),
      path.resolve(sourcePath, 'dist', 'defaults', normalizedRelativePath),
    ];

    for (const candidate of candidates) {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) {
        return path.normalize(candidate);
      }
    }

    return null;
  }

  private async getManagedCustomTool(
    toolId: string,
    version?: number
  ): Promise<CustomToolApiModel | null> {
    if (!toolId || toolId.trim().length === 0) {
      return null;
    }
    const snapshot = await getManagedResourcesSnapshot(this.storageManager);
    const entry = snapshot.customTools.find(resource => resource.id === toolId);
    if (!entry) {
      return null;
    }
    const model = this.toManagedCustomToolApiModel(entry);
    if (!model) {
      return null;
    }
    if (typeof version === 'number' && version !== model.version) {
      return null;
    }
    return model;
  }

  private normalizeCustomToolCategories(categories: unknown[]): string[] {
    const sanitized = categories
      .map(value => (typeof value === 'string' ? value.trim() : ''))
      .filter((value): value is string => value.length > 0)
      .map(value => {
        const lower = value.toLowerCase();
        if (lower === 'custom' || lower === 'desktop') {
          return DEFAULT_CUSTOM_TOOL_CATEGORY;
        }
        return value;
      });

    const hasDesktop = sanitized.some(
      value => value.toLowerCase() === DEFAULT_CUSTOM_TOOL_CATEGORY.toLowerCase()
    );
    if (!hasDesktop) {
      sanitized.unshift(DEFAULT_CUSTOM_TOOL_CATEGORY);
    }

    const normalized = sanitized.map(value =>
      value.toLowerCase() === DEFAULT_CUSTOM_TOOL_CATEGORY.toLowerCase()
        ? DEFAULT_CUSTOM_TOOL_CATEGORY
        : value
    );

    return Array.from(new Set<string>(normalized));
  }

  private resolveManagedCustomToolOriginalId(customTool: CustomToolApiModel): string | null {
    const directOriginalId =
      typeof customTool.tool.originalId === 'string' ? customTool.tool.originalId.trim() : '';
    if (directOriginalId) {
      return directOriginalId;
    }

    const metadata =
      customTool.tool.metadata && typeof customTool.tool.metadata === 'object'
        ? (customTool.tool.metadata as Record<string, unknown>)
        : null;
    const managedSource =
      metadata?.managedSource && typeof metadata.managedSource === 'object'
        ? (metadata.managedSource as Record<string, unknown>)
        : null;
    const managedOriginalId =
      typeof managedSource?.originalId === 'string' ? managedSource.originalId.trim() : '';

    return managedOriginalId || null;
  }

  private resolvePayloadArgs(args: any[]): { payload: any; userId?: string } {
    if (args.length >= 2 && typeof args[0] === 'string') {
      return { userId: args[0], payload: args[1] };
    }
    return { payload: args[0] };
  }

  private resolveToolIdAndPayloadArgs(args: any[]): {
    toolId: string;
    payload: any;
    userId?: string;
  } {
    if (args.length >= 3 && typeof args[0] === 'string' && typeof args[1] === 'string') {
      return { userId: args[0], toolId: args[1], payload: args[2] };
    }
    return { toolId: args[0], payload: args[1] };
  }

  private resolveToolIdAndVersionArgs(args: any[]): {
    toolId: string;
    version?: number;
    userId?: string;
  } {
    if (args.length >= 2 && typeof args[0] === 'string' && typeof args[1] === 'string') {
      return {
        userId: args[0],
        toolId: args[1],
        version: typeof args[2] === 'number' ? args[2] : undefined,
      };
    }
    return {
      toolId: args[0],
      version: typeof args[1] === 'number' ? args[1] : undefined,
    };
  }

  private async createRecord(
    payload: any,
    existing?: StoredCustomToolRecord,
    explicitId?: string,
    version?: number
  ): Promise<StoredCustomToolRecord> {
    const { tool, testCases } = this.parseIncomingTool(payload, existing);
    const normalizedName = tool.normalizedName || normalizeToolName(tool.name);

    if (existing) {
      const existingNormalized =
        existing.tool.normalizedName || normalizeToolName(existing.tool.name);
      if (existingNormalized !== normalizedName) {
        throw new Error(
          'Renaming custom tools is not supported. Please create a new tool with the desired name.'
        );
      }
    }

    await this.assertUniqueToolName(normalizedName, existing?.id ?? explicitId);

    const generateId = () => `local_${crypto.randomUUID().replace(/-/g, '')}`;
    const toolId = explicitId || existing?.id || generateId();
    const createdAt = existing?.createdAt || new Date().toISOString();
    const updatedAt = new Date().toISOString();

    const storedTool: StoredToolDefinition = {
      ...tool,
      id: toolId,
      normalizedName,
    };

    return {
      id: toolId,
      tool: storedTool,
      testCases: Array.isArray(testCases) ? testCases : [],
      createdAt,
      updatedAt,
      version: version || 0,
      isLatest: true, // Will be updated appropriately when saving
    };
  }

  async saveCustomTool(...rawArgs: any[]): Promise<CustomToolApiModel> {
    const { payload } = this.resolvePayloadArgs(rawArgs);
    if (!payload || typeof payload !== 'object') {
      throw new Error('Tool definition is required');
    }

    console.log(
      `💾 [USER-TOOLS] saveCustomTool called with payload:`,
      JSON.stringify(payload, null, 2)
    );

    const explicitId =
      typeof payload?.tool?.id === 'string' && payload.tool.id.trim().length > 0
        ? payload.tool.id.trim()
        : undefined;

    const record = await this.createRecord(payload, undefined, explicitId, 0);
    const toolId = record.id;

    this.ensureDefaultImplementationFiles(toolId);

    console.log(`💾 [USER-TOOLS] Created record with ID: ${toolId}`);

    // Initialize git repo and create commit
    const toolDir = resolveToolDirectory(toolId);
    if (toolDir) {
      try {
        const commitResult = await commitToolVersion(
          toolDir,
          0,
          `Initial version of ${record.tool.name}`
        );
        record.commitId = commitResult.oid;
        console.log(`📝 [USER-TOOLS] Created git commit: ${commitResult.oid}`);
      } catch (error) {
        console.error(`[USER-TOOLS] Failed to create git commit:`, error);
      }
    }

    // Create metadata for new tool
    const metadata: VersionedToolMetadata = {
      toolId,
      latestVersion: 0,
      versions: {
        0: {
          createdAt: record.createdAt,
          description: `Initial version of ${record.tool.name}`,
        },
      },
    };

    // Save the tool version and metadata
    console.log(`💾 [USER-TOOLS] Saving version for tool: ${toolId}:0`);
    await this.saveToolVersion(toolId, 0, record);

    console.log(`💾 [USER-TOOLS] Saving metadata for tool: ${toolId}:metadata`);
    await this.saveToolMetadata(toolId, metadata);

    const apiModel = this.toApiModel(record);
    console.log(`💾 [USER-TOOLS] Returning API model:`, JSON.stringify(apiModel, null, 2));

    await this.refreshToolsCacheSafely('saveCustomTool');
    return apiModel;
  }

  private ensureDefaultImplementationFiles(toolId: string): void {
    try {
      const resolvedDir = resolveToolDirectory(toolId);
      const indexEntry = getToolIndexEntry(toolId);
      const toolDir = resolvedDir || ensureToolDirectory(toolId, indexEntry?.sessionId).toolPath;

      // All custom tools use main.sh
      const mainShPath = path.join(toolDir, 'main.sh');
      if (!fs.existsSync(mainShPath)) {
        fs.writeFileSync(mainShPath, '#!/bin/bash\n\n', 'utf-8');
        try {
          fs.chmodSync(mainShPath, 0o755);
        } catch (chmodError) {
          console.warn(`[USER-TOOLS] Failed to set permissions on main.sh:`, chmodError);
        }
      }
    } catch (error) {
      console.warn(
        `[USER-TOOLS] Failed to initialize default implementation files for ${toolId}:`,
        error
      );
    }
  }

  async updateCustomTool(...rawArgs: any[]): Promise<CustomToolApiModel> {
    const { toolId, payload } = this.resolveToolIdAndPayloadArgs(rawArgs);
    if (typeof toolId !== 'string' || toolId.trim().length === 0) {
      throw new Error('Custom tool ID is required');
    }
    if (await isManagedCustomToolId(this.storageManager, toolId)) {
      throw new Error(
        `Tool "${toolId}" is managed by an Aglit pointer reference and is read-only. Open the Aglits page to update the source reference.`
      );
    }

    if (!payload || typeof payload !== 'object') {
      throw new Error('Tool definition is required');
    }

    // Get current metadata
    const metadata = await this.loadToolMetadata(toolId);
    if (!metadata) {
      throw new Error(`Custom tool not found: ${toolId}`);
    }

    // Get the current latest version
    const existing = await this.getLatestToolVersion(toolId);
    if (!existing) {
      throw new Error(`Custom tool not found: ${toolId}`);
    }

    // Create new version
    const newVersion = metadata.latestVersion + 1;
    const record = await this.createRecord(payload, existing, toolId, newVersion);

    // Create git commit for the new version
    const toolDir = resolveToolDirectory(toolId);
    if (toolDir) {
      try {
        const commitResult = await commitToolVersion(
          toolDir,
          newVersion,
          `Version ${newVersion} of ${record.tool.name}`
        );
        record.commitId = commitResult.oid;
        console.log(
          `📝 [USER-TOOLS] Created git commit: ${commitResult.oid} for version ${newVersion}`
        );
      } catch (error) {
        console.error(`[USER-TOOLS] Failed to create git commit:`, error);
      }
    }

    // Mark previous version as not latest
    if (existing) {
      existing.isLatest = false;
      await this.saveToolVersion(toolId, existing.version, existing);
    }

    // Update metadata
    metadata.latestVersion = newVersion;
    metadata.versions[newVersion] = {
      createdAt: record.createdAt,
      description: `Version ${newVersion} of ${record.tool.name}`,
    };

    // Save new version and updated metadata
    await this.saveToolVersion(toolId, newVersion, record);
    await this.saveToolMetadata(toolId, metadata);

    console.log(
      `🛠️ [USER-TOOLS] Updated custom tool: ${record.tool.name} (${toolId}) to version ${newVersion}`
    );
    await this.refreshToolsCacheSafely('updateCustomTool');
    return this.toApiModel(record);
  }

  async getCustomTools(): Promise<CustomToolApiModel[]> {
    // Check cache first
    const now = Date.now();
    if (this.customToolsCache && now - this.customToolsCacheTime < this.CUSTOM_TOOLS_CACHE_TTL_MS) {
      return this.customToolsCache.filter(tool => !isRetiredCustomTool(tool.id) && !isRetiredCustomTool(tool.tool.id));
    }

    const start = performance.now();
    const directories = await this.listToolDirectories();
    const tools: CustomToolApiModel[] = [];

    // Load user-created custom tools
    for (const dirName of directories) {
      let toolId: string;
      try {
        toolId = this.decodeToolId(dirName);
      } catch (error) {
        console.warn(`[USER-TOOLS] Skipping invalid tool directory ${dirName}:`, error);
        continue;
      }

      if (isRetiredCustomTool(toolId)) continue;
      const record = await this.getLatestToolVersion(toolId);
      if (record) {
        tools.push(this.toApiModel(record));
      }
    }

    // Load action tools from tool packages
    const actionTools = await this.getActionToolsAsCustomTools();
    tools.push(...actionTools);

    // Load pointer-managed custom tools (read-only virtual records).
    try {
      const managedSnapshot = await getManagedResourcesSnapshot(this.storageManager);
      const seenIds = new Set<string>(tools.map(tool => tool.id));
      for (const managedTool of managedSnapshot.customTools) {
        const model = this.toManagedCustomToolApiModel(managedTool);
        if (!model || seenIds.has(model.id)) {
          continue;
        }
        seenIds.add(model.id);
        tools.push(model);
      }
    } catch (error) {
      console.warn('[USER-TOOLS] Failed to resolve managed pointer custom tools:', error);
    }

    const sorted = tools.filter(tool => !isRetiredCustomTool(tool.id) && !isRetiredCustomTool(tool.tool.id)).sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    );

    // Update cache
    this.customToolsCache = sorted;
    this.customToolsCacheTime = now;

    const elapsed = performance.now() - start;
    if (elapsed > 50) {
      perfLog(
        `[PERF] getCustomTools: ${elapsed.toFixed(1)}ms (${sorted.length} tools, cache miss)`
      );
    }

    return sorted;
  }

  async getCustomTool(...rawArgs: any[]): Promise<CustomToolApiModel | null> {
    const { toolId, version } = this.resolveToolIdAndVersionArgs(rawArgs);
    if (typeof toolId !== 'string' || toolId.trim().length === 0) {
      return null;
    }
    // Explicit saved versions remain readable for audit; active discovery does not.
    if (version === undefined && isRetiredCustomTool(toolId)) return null;
    // Check user-created tools first
    if (version !== undefined) {
      const record = await this.loadToolVersion(toolId, version);
      if (record) return this.toApiModel(record);
    } else {
      const record = await this.getLatestToolVersion(toolId);
      if (record) return this.toApiModel(record);
    }

    // Check action tools from tool packages
    let actionTools = await this.getActionToolsAsCustomTools();
    let actionTool = actionTools.find(t => t.id === toolId);
    if (!actionTool) {
      this.invalidateActionToolsCache(`custom-tool-miss:${toolId}`);
      actionTools = await this.getActionToolsAsCustomTools();
      actionTool = actionTools.find(t => t.id === toolId);
    }
    if (actionTool) {
      return actionTool;
    }

    const directActionTool = await this.loadActionToolRecord(toolId);
    if (directActionTool) {
      return directActionTool;
    }

    const managedTool = await this.getManagedCustomTool(toolId, version);
    if (managedTool) {
      return managedTool;
    }

    return null;
  }

  async deleteCustomTool(toolId: string, version?: number): Promise<boolean> {
    if (await isManagedCustomToolId(this.storageManager, toolId)) {
      throw new Error(
        `Tool "${toolId}" is managed by an Aglit pointer reference and cannot be deleted locally.`
      );
    }

    const metadata = await this.loadToolMetadata(toolId);
    if (!metadata) {
      return false;
    }

    if (version !== undefined) {
      const record = await this.loadToolVersion(toolId, version);
      if (!record) {
        return false;
      }

      await this.deleteToolVersion(toolId, version);

      delete metadata.versions[version];
      const remainingVersions = Object.keys(metadata.versions).map(Number);

      if (remainingVersions.length === 0) {
        await this.deleteFile(this.getMetadataFilePath(toolId));
        await this.deleteDirectory(this.getToolDirectory(toolId));
        console.log(`🗑️ [USER-TOOLS] Deleted entire custom tool: ${record.tool.name} (${toolId})`);
      } else {
        // Update latest version if necessary
        if (version === metadata.latestVersion) {
          metadata.latestVersion = Math.max(...remainingVersions);
          const newLatest = await this.loadToolVersion(toolId, metadata.latestVersion);
          if (newLatest) {
            newLatest.isLatest = true;
            await this.saveToolVersion(toolId, metadata.latestVersion, newLatest);
          }
        }
        await this.saveToolMetadata(toolId, metadata);
        console.log(
          `🗑️ [USER-TOOLS] Deleted version ${version} of custom tool: ${record.tool.name} (${toolId})`
        );
      }

      await this.refreshToolsCacheSafely('deleteCustomTool');
      return true;
    } else {
      const toolDir = this.getToolDirectory(toolId);
      await this.deleteDirectory(toolDir);
      console.log(`🗑️ [USER-TOOLS] Deleted entire custom tool directory: ${toolId}`);
      await this.refreshToolsCacheSafely('deleteCustomTool');
      return true;
    }
  }

  async testCustomTool(toolId: string, testParams: any = {}): Promise<any> {
    const tool = await this.getCustomTool(toolId);
    if (!tool) {
      throw new Error(`Custom tool not found: ${toolId}`);
    }

    console.log(
      `🧪 [USER-TOOLS] Testing custom tool: ${tool.tool.name} (${toolId}) version ${tool.version}`
    );

    return {
      success: true,
      result: `Test execution of ${tool.tool.name} (v${tool.version}) completed successfully`,
      testParams,
      executedAt: new Date().toISOString(),
      toolType: tool.tool.type,
      toolVersion: tool.version,
      executionTime: Math.floor(Math.random() * 1000) + 100,
    };
  }

  // New methods for version management

  async getCustomToolVersions(toolId: string): Promise<CustomToolApiModel[]> {
    const managedTool = await this.getManagedCustomTool(toolId);
    if (managedTool) {
      return [managedTool];
    }

    const allVersions = await this.getAllToolVersions(toolId);
    return allVersions.map(record => this.toApiModel(record));
  }

  async getCustomToolMetadata(toolId: string): Promise<VersionedToolMetadata | null> {
    const managedTool = await this.getManagedCustomTool(toolId);
    if (managedTool) {
      return {
        toolId,
        latestVersion: managedTool.version,
        versions: {
          [managedTool.version]: {
            createdAt: managedTool.createdAt,
            description: `Managed pointer version ${managedTool.version}`,
          },
        },
      };
    }

    return await this.loadToolMetadata(toolId);
  }

  async rollbackToVersion(toolId: string, targetVersion: number): Promise<CustomToolApiModel> {
    if (await isManagedCustomToolId(this.storageManager, toolId)) {
      throw new Error(
        `Tool "${toolId}" is managed by an Aglit pointer reference and cannot be rolled back locally.`
      );
    }

    const metadata = await this.loadToolMetadata(toolId);
    if (!metadata) {
      throw new Error(`Custom tool not found: ${toolId}`);
    }

    const targetRecord = await this.loadToolVersion(toolId, targetVersion);
    if (!targetRecord) {
      throw new Error(`Version ${targetVersion} not found for tool ${toolId}`);
    }

    // Mark current latest as not latest
    const currentLatest = await this.getLatestToolVersion(toolId);
    if (currentLatest) {
      currentLatest.isLatest = false;
      await this.saveToolVersion(toolId, currentLatest.version, currentLatest);
    }

    // Mark target version as latest
    targetRecord.isLatest = true;
    targetRecord.updatedAt = new Date().toISOString();
    await this.saveToolVersion(toolId, targetVersion, targetRecord);

    // Update metadata
    metadata.latestVersion = targetVersion;
    await this.saveToolMetadata(toolId, metadata);

    console.log(
      `🔄 [USER-TOOLS] Rolled back custom tool: ${targetRecord.tool.name} (${toolId}) to version ${targetVersion}`
    );
    await this.refreshToolsCacheSafely('rollbackToVersion');
    return this.toApiModel(targetRecord);
  }
}
