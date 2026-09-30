import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { container, inject, singleton } from 'tsyringe';

import {
  buildAglitEmailLogoHtml,
  buildRemoteBrowserRoutePath,
  matchRemoteBrowserRoute,
  type EmailTrigger,
  type ToolPresentation,
} from '@aglit-ai/types';

import { UserOAuthRouter } from '../../routers/user-oauth-router';
import { PathManager } from '../../utils/path-manager';
import { OAuthStorageHelper, type UnifiedOAuthStorage } from '../core/oauth-storage-schema';
import { FileStorageManager } from '../core/file-storage-manager';
import { AgentManagementService } from '../agent/agent-management-service';
import { resolveEnterpriseAgentDisplayName } from '../agent/enterprise-agent-display-name';
import { getManagedResourcesSnapshot } from '../workspace/workspace-service';
import {
  PUBLIC_CHAT_SESSION_TTL_MS,
  RemoteAccessService,
  getDeviceId,
  getManagedRemoteAccessDeviceOverrides,
} from '../remote/remote-access-service';
import {
  createDesktopPublicApiClient,
  normalizePublicApiRefreshProvider,
} from '../../utils/public-api-client';

const EMAIL_EVENT_TYPES = new Set([
  'email.received',
  'email.message',
  'email.message_received',
  'gmail.message_received',
]);
const GMAIL_API_BASE_URL = 'https://gmail.googleapis.com/gmail/v1/users/me';
const DEFAULT_GMAIL_MAX_RESULTS = 250;
const GMAIL_API_TIMEOUT_MS = 10_000;
const GMAIL_POLL_ACCESS_TOKEN_CACHE_TTL_MS = 60_000;
const GMAIL_POLL_RESULT_CACHE_TTL_MS = 60_000;
const GMAIL_MESSAGE_CACHE_TTL_MS = 24 * 60 * 60_000;
const GMAIL_MESSAGE_CACHE_MAX_ENTRIES = 1_000;
const GMAIL_POLL_MAX_NEW_MESSAGE_DETAILS = 20;
const GMAIL_POLL_RATE_LIMIT_INITIAL_BACKOFF_MS = 60 * 60_000;
const GMAIL_POLL_RATE_LIMIT_MAX_BACKOFF_MS = 8 * 60 * 60_000;
const GMAIL_POLL_RATE_LIMIT_RETRY_CUSHION_MS = 60_000;
const DEFAULT_EMAIL_RENDER_MAX_WIDTH_PX = 640;
const DEFAULT_EMAIL_CARD_CONTENT_MAX_WIDTH_PX = 560;
const EMAIL_RELAY_TARGET_FILENAME = 'email-relay-target.json';
const EMAIL_AUDIT_SECRET_FILENAME = 'email-audit-secret.bin';
const INBOUND_SESSION_RESOLUTION_CACHE_TTL_MS = 30_000;
const DEFAULT_DEMO_GMAIL_EMAIL = 'allen@aglit.ai';
const GMAIL_MONITORED_MAILBOX_REQUIRED_SCOPES = [
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/gmail.send',
];
const GMAIL_SEND_REQUIRED_SCOPES = ['https://www.googleapis.com/auth/gmail.send'];
const LOGIN_LINK_QUERY_PARAM = 'loginToken';
const APP_BASE_URL = 'https://console.aglit.ai';
const MOBILE_OPEN_PATH = '/mobile/open';
const UPGRADE_PLAN_URL = 'https://aglit.ai/#upgrade-plan';
const EMAIL_EXAMPLE_PHRASE_LIMIT = 4;

type WebhookEvent = {
  eventType: string;
  payload: unknown;
  headers: Record<string, string>;
  receivedAt: string;
};

type StringRecord = Record<string, unknown>;

type GmailListResponse = {
  messages?: Array<{ id?: string; threadId?: string }>;
};

type GmailHistoryResponse = {
  historyId?: string;
  history?: Array<{ id?: string }>;
  nextPageToken?: string;
};

type GmailProfileResponse = {
  historyId?: string;
};

type GmailMessageBody = {
  data?: string;
  attachmentId?: string;
};

type GmailMessagePart = {
  mimeType?: string;
  filename?: string;
  headers?: Array<{ name?: string; value?: string }>;
  body?: GmailMessageBody;
  parts?: GmailMessagePart[];
};

type GmailMessageResponse = {
  id?: string;
  threadId?: string;
  historyId?: string;
  snippet?: string;
  internalDate?: string;
  payload?: GmailMessagePart;
};

type GmailAttachmentResponse = {
  data?: string;
  size?: number;
};

type MinimalUnifiedGoogleSessionStorage = {
  userSessions?: Record<
    string,
    {
      user?: {
        provider?: string;
        email?: string;
      };
      session?: {
        isActive?: boolean;
        lastActivity?: string;
      };
    }
  >;
};

type GooglePollTarget = {
  accessToken: string;
  email: string | null;
  sessionId: string;
};

export interface EmailInboundMessage {
  eventType: string;
  messageId: string;
  threadId: string;
  subject: string;
  text: string;
  snippet?: string;
  attachments?: Array<{
    filename: string;
    mimeType?: string;
    attachmentId?: string;
    localPath?: string;
  }>;
  fromEmail: string;
  fromName?: string;
  replyToEmail?: string;
  toEmails: string[];
  ccEmails: string[];
  receivedAt: string;
  internetMessageId?: string;
  references: string[];
}

export interface EmailInboundAttachmentFile {
  path: string;
  label: string;
  mimeType?: string;
}

export interface EmailSessionRelayTarget {
  threadId: string;
  toEmail: string;
  replyMailboxEmail?: string;
  subject: string;
  sourceMessageId?: string;
  internetMessageId?: string;
  references: string[];
  progressMessages?: boolean;
  progressRelayMode?: 'off' | 'first' | 'all';
  progressMessageCount?: number;
}

export interface EmailRelayAttachment {
  name: string;
  mimeType?: string;
  size?: number;
  renderAs?: 'image' | 'audio' | 'video' | 'html' | 'model3d' | 'file';
  previewUrl?: string;
  previewLocalPath?: string;
  localPath?: string;
  url?: string;
}

type InlineEmailAsset = {
  cid: string;
  filename: string;
  mimeType: string;
  contentBase64: string;
};

export interface EmailAuditLink {
  url: string;
  expiresAt: string;
  recipientEmail: string;
  sessionId: string;
  agentId: string;
  loginToken: string;
}

export interface EmailPostOptions {
  attachments?: EmailRelayAttachment[];
  auditLink?: EmailAuditLink | null;
  agentName?: string;
  examplePhrases?: string[];
  workspaceLink?: string | null;
  auditLinkLabel?: string | null;
}

export interface EmailPostResult {
  sent: boolean;
  reason?:
    | 'no_target'
    | 'auth_missing'
    | 'loop_prevention'
    | 'network_error'
    | 'http_error'
    | 'api_error'
    | 'duplicate';
  statusCode?: number;
  error?: string;
}

export interface ToolApprovalEmailRequest {
  id: string;
  agentId: string;
  toolName: string;
  presentation: ToolPresentation;
  approvalRequest?: string;
  riskScore?: number;
  previewPayload?: Record<string, unknown>;
  preview?: Record<string, unknown>;
}

type ToolApprovalEmailOptions = {
  sessionPath?: string;
};

type EmailTriggerAllowPolicy =
  | 'match_only'
  | 'registered_company'
  | 'registered_company_or_allowed_sender';

type DeniedTemplateId = 'request_access_v1' | 'request_access_v2' | 'request_access_v3';

type EmailAccessPolicyResult =
  | {
      allowed: true;
      reason: 'matched' | 'registered_company' | 'allowed_sender_override';
      companyDomain?: string | null;
      companyId?: string | null;
      companyName?: string | null;
    }
  | {
      allowed: false;
      reason: 'invalid_sender' | 'unregistered_company';
      companyDomain?: string | null;
      companyId?: string | null;
      companyName?: string | null;
    };

type GmailSendRequestBody = {
  raw: string;
  threadId?: string;
};
type GmailSendResponseBody = {
  id?: string;
  threadId?: string;
};
type AuditRefreshTokenPayload = {
  agentId: string;
  sessionId: string;
  recipientEmail: string;
  expiresAt: number;
};
const EMAIL_ADDRESS_PATTERN = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i;

function isRecord(value: unknown): value is StringRecord {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function toNonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function coerceStringArray(value: unknown): string[] {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed ? [trimmed] : [];
  }
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .filter((entry): entry is string => typeof entry === 'string')
    .map(entry => entry.trim())
    .filter(Boolean);
}

function normalizeEmailAddress(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const normalized = value.trim().toLowerCase();
  return normalized && EMAIL_ADDRESS_PATTERN.test(normalized) ? normalized : null;
}

function getEmailDomain(value: unknown): string | null {
  const normalizedEmail = normalizeEmailAddress(value);
  if (!normalizedEmail) {
    return null;
  }
  const [, domain] = normalizedEmail.split('@');
  return domain || null;
}

function resolveEmailShareRecipient(
  inbound: Pick<EmailInboundMessage, 'fromEmail' | 'replyToEmail'>
): string | null {
  return normalizeEmailAddress(inbound.replyToEmail) ?? normalizeEmailAddress(inbound.fromEmail);
}

function matchesCompanyDomain(emailDomain: string, companyId: string): boolean {
  const normalizedEmailDomain = emailDomain.trim().toLowerCase();
  const normalizedCompanyId = companyId.trim().toLowerCase();
  if (!normalizedEmailDomain || !normalizedCompanyId) {
    return false;
  }
  return (
    normalizedEmailDomain === normalizedCompanyId ||
    normalizedEmailDomain.endsWith(`.${normalizedCompanyId}`)
  );
}

function buildEmailHeaderBrandImage(agentLabel: string): string {
  const normalizedAgentLabel = normalizeEmailAgentLabel(agentLabel);
  const altText = sanitizeMimeHeaderValue(normalizedAgentLabel || 'Aglit');
  return `<span class="email-logo-wrap" style="display:inline-block;line-height:0;">${buildAglitEmailLogoHtml(
    {
      alt: altText,
      width: 44,
      height: 44,
      style: 'display:block;width:44px;height:44px;object-fit:contain;border-radius:12px;',
    }
  )}</span>`;
}

function resolveEmailAgentLabelFromAddress(value: unknown): string | null {
  const normalizedEmail = normalizeEmailAddress(value);
  if (!normalizedEmail) {
    return null;
  }
  const [localPart] = normalizedEmail.split('@');
  const normalizedLocalPart = localPart.trim().toLowerCase();
  if (
    !normalizedLocalPart ||
    normalizedLocalPart === 'demoaglit' ||
    normalizedLocalPart === 'ops' ||
    normalizedLocalPart === 'support'
  ) {
    return null;
  }

  const words = normalizedLocalPart
    .split(/[._+-]+/)
    .map(word => word.trim())
    .filter(Boolean);
  if (words.length === 0) {
    return null;
  }
  return words.map(word => `${word.slice(0, 1).toUpperCase()}${word.slice(1)}`).join(' ');
}

function getEmailRelayLoopRecipient(
  deliveryEmail: string | null,
  replyMailboxEmail: string | null,
  connectedMailboxEmail: string | null
): string | null {
  if (!deliveryEmail) {
    return null;
  }
  if (replyMailboxEmail && deliveryEmail === replyMailboxEmail) {
    return deliveryEmail;
  }
  if (connectedMailboxEmail && deliveryEmail === connectedMailboxEmail) {
    return deliveryEmail;
  }
  if (deliveryEmail === DEFAULT_DEMO_GMAIL_EMAIL) {
    return deliveryEmail;
  }
  return null;
}

function normalizeEmailAgentLabel(value: unknown): string {
  const direct = toNonEmptyString(value);
  const normalizedDirect = direct?.trim().toLowerCase() ?? '';
  if (
    !normalizedDirect ||
    normalizedDirect === 'agle' ||
    normalizedDirect === 'aglit' ||
    normalizedDirect === 'aglit ai'
  ) {
    return 'Assistant';
  }

  const enterpriseDisplayName = resolveEnterpriseAgentDisplayName(direct);
  if (enterpriseDisplayName) {
    return enterpriseDisplayName;
  }

  return direct!;
}

function resolveEmailAgentDisplayName(value: unknown): string | null {
  const direct = toNonEmptyString(value);
  if (!direct) {
    return null;
  }

  const normalized = normalizeEmailAgentLabel(direct);
  if (normalized === 'Assistant' && direct.trim().toLowerCase() !== 'assistant') {
    return null;
  }

  return normalized;
}

function normalizeEmailPatternList(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .filter((entry): entry is string => typeof entry === 'string')
    .map(entry => entry.trim().toLowerCase())
    .filter(Boolean);
}

function matchesEmailPattern(email: string, pattern: string): boolean {
  const normalizedEmail = normalizeEmailAddress(email);
  const normalizedPattern = pattern.trim().toLowerCase();
  if (!normalizedEmail || !normalizedPattern) {
    return false;
  }
  if (EMAIL_ADDRESS_PATTERN.test(normalizedPattern)) {
    return normalizedEmail === normalizedPattern;
  }
  if (/^\*@[a-z0-9.-]+\.[a-z]{2,}$/i.test(normalizedPattern)) {
    const domain = normalizedPattern.slice(2);
    return normalizedEmail.endsWith(`@${domain}`);
  }
  return false;
}

function matchesAnyEmailPattern(emails: string[], patterns: string[]): boolean {
  if (patterns.length === 0) {
    return true;
  }
  return emails.some(email => patterns.some(pattern => matchesEmailPattern(email, pattern)));
}

function getExactEmailPatterns(patterns: string[]): string[] {
  return Array.from(
    new Set(
      patterns
        .map(pattern => normalizeEmailAddress(pattern))
        .filter((pattern): pattern is string => Boolean(pattern))
    )
  );
}

function buildGmailFromSearchTerm(allowedFromEmailPatterns: unknown): string | null {
  const exactSenders = getExactEmailPatterns(normalizeEmailPatternList(allowedFromEmailPatterns));
  if (exactSenders.length === 0) {
    return null;
  }
  if (exactSenders.length === 1) {
    return `from:${exactSenders[0]}`;
  }
  return `{${exactSenders.map(sender => `from:${sender}`).join(' ')}}`;
}

function normalizeEmailTriggerAllowPolicy(value: unknown): EmailTriggerAllowPolicy {
  if (
    value === 'registered_company' ||
    value === 'registered_company_or_allowed_sender' ||
    value === 'match_only'
  ) {
    return value;
  }
  return 'match_only';
}

function normalizeDeniedTemplateId(value: unknown): DeniedTemplateId {
  if (value === 'request_access_v2' || value === 'request_access_v3') {
    return value;
  }
  return 'request_access_v1';
}

export function matchesInboundEmailTrigger(
  inbound: EmailInboundMessage,
  trigger: EmailTrigger
): boolean {
  const exactFrom = normalizeEmailAddress(trigger.from);
  if (exactFrom && normalizeEmailAddress(inbound.fromEmail) !== exactFrom) {
    return false;
  }

  const exactTo = normalizeEmailAddress(trigger.to);
  const recipients = [...inbound.toEmails, ...inbound.ccEmails];
  if (exactTo && !recipients.some(email => normalizeEmailAddress(email) === exactTo)) {
    return false;
  }
  const allowedFromPatterns = normalizeEmailPatternList(trigger.allowedFromEmailPatterns);
  if (!matchesAnyEmailPattern([inbound.fromEmail], allowedFromPatterns)) {
    return false;
  }

  const allowedToPatterns = normalizeEmailPatternList(trigger.allowedToEmailPatterns);
  if (!matchesAnyEmailPattern(recipients, allowedToPatterns)) {
    return false;
  }

  const subjectIncludes = toNonEmptyString(trigger.subjectIncludes);
  if (subjectIncludes && !inbound.subject.toLowerCase().includes(subjectIncludes.toLowerCase())) {
    return false;
  }

  return true;
}

function normalizeLineEndings(value: string): string {
  return value.replace(/\r\n?/g, '\n');
}

function sanitizeMimeHeaderValue(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim();
}

function quoteMimeDisplayName(value: string): string {
  return `"${sanitizeMimeHeaderValue(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function extractHtmlAttribute(tag: string, attributeName: string): string | null {
  const quoted = tag.match(new RegExp(`${attributeName}\\s*=\\s*([\"'])(.*?)\\1`, 'i'));
  if (quoted?.[2]) {
    const trimmed = quoted[2].trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  const unquoted = tag.match(new RegExp(`${attributeName}\\s*=\\s*([^\\s>]+)`, 'i'));
  if (unquoted?.[1]) {
    const trimmed = unquoted[1].trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  return null;
}

function normalizeInlineImageMarkup(value: string): string {
  return value.replace(/<img\b[^>]*>/gi, tag => {
    const src = extractHtmlAttribute(tag, 'src');
    if (!src) {
      return '';
    }
    const alt = extractHtmlAttribute(tag, 'alt') ?? 'Image';
    return `![${alt}](${src})`;
  });
}

function isSyntheticSessionRelayThreadId(threadId: string | undefined): boolean {
  return typeof threadId === 'string' && threadId.startsWith('session:');
}

function markdownToEmailText(markdown: string): string {
  const normalized = normalizeLineEndings(normalizeInlineImageMarkup(markdown));
  return normalized
    .replace(/```([\s\S]*?)```/g, (_, code: string) => `\n${code.trim()}\n`)
    .replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (_, alt: string, src: string) => {
      const label = alt?.trim() ? alt.trim() : 'Image';
      return `${label}: ${src}`;
    })
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1 ($2)')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/~~([^~]+)~~/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^\s*#{1,6}\s+/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '• ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function buildMailtoHref(toEmail: string, subject: string, body: string): string {
  const params = new URLSearchParams();
  const normalizedSubject = toNonEmptyString(subject);
  const normalizedBody = toNonEmptyString(body);
  if (normalizedSubject) {
    params.set('subject', normalizedSubject);
  }
  if (normalizedBody) {
    params.set('body', normalizedBody);
  }
  const query = params.toString();
  return query ? `mailto:${toEmail}?${query}` : `mailto:${toEmail}`;
}

function shouldUseDemoAccountEmailNotice(target: EmailSessionRelayTarget): boolean {
  const replyMailboxEmail = normalizeEmailAddress(target.replyMailboxEmail);
  if (replyMailboxEmail && replyMailboxEmail.endsWith('@aglit.ai')) {
    return false;
  }
  return true;
}

function normalizeRemoteAccessDeviceId(value: unknown): string | null {
  const trimmed = toNonEmptyString(value);
  if (!trimmed || !/^[A-Za-z0-9_-]+$/.test(trimmed)) {
    return null;
  }
  return trimmed;
}

function normalizeEmailCtaPhrases(phrases: EmailPostOptions['examplePhrases']): string[] {
  if (!Array.isArray(phrases)) {
    return [];
  }
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const phrase of phrases) {
    if (typeof phrase !== 'string') {
      continue;
    }
    const trimmed = phrase.trim();
    if (!trimmed) {
      continue;
    }
    const key = trimmed.toLowerCase();
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    normalized.push(trimmed);
    if (normalized.length >= EMAIL_EXAMPLE_PHRASE_LIMIT) {
      break;
    }
  }
  return normalized;
}

function deriveWorkspaceSubdomain(slug: string | undefined, companyId?: string): string | null {
  const trimmedCompanyId = toNonEmptyString(companyId);
  if (trimmedCompanyId) {
    const normalizedHost = trimmedCompanyId
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, '')
      .split('/')[0]
      ?.split(':')[0]
      ?.trim();
    if (normalizedHost) {
      const [candidate] = normalizedHost.split('.');
      const normalizedCandidate = candidate?.replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');
      if (normalizedCandidate) {
        return normalizedCandidate;
      }
    }
  }

  const trimmed = toNonEmptyString(slug);
  if (!trimmed) {
    return null;
  }
  const normalized = trimmed
    .toLowerCase()
    .replace(/-aglit$/, '')
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return normalized.length > 0 ? normalized : null;
}

function buildWorkspaceLink(
  workspaceId: string,
  slug?: string,
  companyId?: string,
  options?: {
    deviceId?: string | null;
    runtimePath?: boolean;
  }
): string {
  const params = new URLSearchParams({ workspaceId });
  const trimmedDeviceId =
    typeof options?.deviceId === 'string' && options.deviceId.trim().length > 0
      ? options.deviceId.trim()
      : null;
  if (trimmedDeviceId) {
    params.set('deviceId', trimmedDeviceId);
  }
  const query = params.toString();
  const subdomain = deriveWorkspaceSubdomain(slug, companyId);
  const targetPath =
    options?.runtimePath && trimmedDeviceId
      ? buildRemoteBrowserRoutePath('deviceChat', { employeeId: trimmedDeviceId })
      : '/remote-access';
  if (subdomain) {
    return `https://${subdomain}.aglit.ai${targetPath}?${query}`;
  }
  return `${APP_BASE_URL}${targetPath}?${query}`;
}

function readUrlContext(value: string | null | undefined): {
  deviceId: string | null;
  workspaceId: string | null;
} {
  const trimmed = toNonEmptyString(value);
  if (!trimmed) {
    return { deviceId: null, workspaceId: null };
  }
  try {
    const url = new URL(trimmed);
    const pathParts = url.pathname.split('/').filter(Boolean);
    const employeeRoute = matchRemoteBrowserRoute(url.pathname);
    const devicesIndex = pathParts.indexOf('devices');
    const workspacesIndex = pathParts.indexOf('workspaces');
    const deviceId =
      toNonEmptyString(employeeRoute?.params.employeeId) ??
      toNonEmptyString(url.searchParams.get('deviceId')) ??
      (devicesIndex >= 0 ? toNonEmptyString(pathParts[devicesIndex + 1]) : null);
    const workspaceId =
      toNonEmptyString(url.searchParams.get('workspaceId')) ??
      (workspacesIndex >= 0 ? toNonEmptyString(pathParts[workspacesIndex + 1]) : null);
    return { deviceId, workspaceId };
  } catch {
    return { deviceId: null, workspaceId: null };
  }
}

function buildMobileNativeDashboardDeepLink(context?: {
  deviceId?: string | null;
  workspaceId?: string | null;
}): string {
  const params = new URLSearchParams();
  const deviceId = toNonEmptyString(context?.deviceId);
  const workspaceId = toNonEmptyString(context?.workspaceId);
  if (deviceId) {
    params.set('deviceId', deviceId);
  }
  if (workspaceId) {
    params.set('workspaceId', workspaceId);
  }
  const query = params.toString();
  return `aglit-ai://dashboard${query ? `?${query}` : ''}`;
}

function buildMobileOpenUrl(nativeTarget: string, fallbackUrl: string | null): string {
  const url = new URL(MOBILE_OPEN_PATH, APP_BASE_URL);
  url.searchParams.set('target', nativeTarget);
  const fallback = toNonEmptyString(fallbackUrl);
  if (fallback) {
    url.searchParams.set('fallback', fallback);
  }
  return url.toString();
}

function buildMobileAuditLinkUrl(
  options?: Pick<EmailPostOptions, 'auditLink' | 'workspaceLink'>
): string | null {
  const auditUrl = toNonEmptyString(options?.auditLink?.url);
  const loginToken = toNonEmptyString(options?.auditLink?.loginToken);
  const workspaceUrl = toNonEmptyString(options?.workspaceLink);
  const auditFallbackUrl = (() => {
    const fallback = auditUrl ?? workspaceUrl;
    if (!fallback || !loginToken) {
      return fallback;
    }
    try {
      const url = new URL(fallback);
      url.searchParams.set('audit', '1');
      url.searchParams.set(LOGIN_LINK_QUERY_PARAM, loginToken);
      return url.toString();
    } catch {
      return fallback;
    }
  })();

  return toNonEmptyString(auditFallbackUrl) ?? auditUrl;
}

function buildAuditSessionUrl(baseUrl: string, agentId: string, sessionId: string): URL {
  const url = new URL(baseUrl);
  const context = readUrlContext(url.toString());

  if (context.deviceId) {
    url.pathname = buildRemoteBrowserRoutePath('deviceChatSession', {
      employeeId: context.deviceId,
      sessionId,
    });
    url.searchParams.set('agentId', agentId);
    url.searchParams.delete('deviceId');
    url.searchParams.delete('workspaceId');
    url.searchParams.delete('sessionId');
    return url;
  }

  url.pathname = `/agents/${encodeURIComponent(agentId)}/chats/${encodeURIComponent(sessionId)}`;
  url.searchParams.delete('sessionId');
  return url;
}

function buildMobileWorkspaceLinkUrl(workspaceUrl: string | null | undefined): string | null {
  const trimmedWorkspaceUrl = toNonEmptyString(workspaceUrl);
  if (!trimmedWorkspaceUrl) {
    return null;
  }
  return buildMobileOpenUrl(
    buildMobileNativeDashboardDeepLink(readUrlContext(trimmedWorkspaceUrl)),
    trimmedWorkspaceUrl
  );
}

function replaceLocalMarkdownImages(markdown: string): string {
  return markdown.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (_match, alt: string, rawSrc: string) => {
    const src = rawSrc.trim();
    if (/^(https?:\/\/|cid:)/i.test(src)) {
      return `![${alt}](${src})`;
    }
    const label = alt?.trim() ? alt.trim() : 'Image';
    return `[${label}](${src})`;
  });
}

function truncateEmailPreviewText(value: string, maxLength = 280): string {
  const normalized = value.replace(/\s+/g, ' ').trim();
  if (normalized.length <= maxLength) {
    return normalized;
  }
  return `${normalized.slice(0, maxLength - 1).trimEnd()}...`;
}

function summarizeApprovalPreviewPayload(value: unknown): string | null {
  if (!isRecord(value)) {
    return null;
  }
  const title =
    toNonEmptyString(value.title) ??
    toNonEmptyString(value.label) ??
    toNonEmptyString(value.name) ??
    toNonEmptyString(value.summary);
  const description =
    toNonEmptyString(value.description) ??
    toNonEmptyString(value.body) ??
    toNonEmptyString(value.text) ??
    toNonEmptyString(value.message);
  if (title && description) {
    return truncateEmailPreviewText(`${title}: ${description}`);
  }
  if (title) {
    return truncateEmailPreviewText(title);
  }
  if (description) {
    return truncateEmailPreviewText(description);
  }
  if (isRecord(value.asset)) {
    return (
      toNonEmptyString(value.asset.label) ??
      toNonEmptyString(value.asset.name) ??
      'A visual preview is available in the approval review.'
    );
  }
  if (Array.isArray(value.fields)) {
    const fieldSummaries = value.fields
      .filter(isRecord)
      .map(field => {
        const fieldLabel = toNonEmptyString(field.label) ?? toNonEmptyString(field.name);
        const fieldValue = toNonEmptyString(field.value) ?? toNonEmptyString(field.text);
        if (fieldLabel && fieldValue) {
          return `${fieldLabel}: ${fieldValue}`;
        }
        return fieldLabel ?? fieldValue ?? null;
      })
      .filter((entry): entry is string => Boolean(entry))
      .slice(0, 3);
    if (fieldSummaries.length > 0) {
      return truncateEmailPreviewText(fieldSummaries.join(' | '));
    }
  }
  return null;
}

function buildToolApprovalEmailMarkdown(input: ToolApprovalEmailRequest): string {
  const toolLabel =
    toNonEmptyString(input.presentation.displayName) ??
    toNonEmptyString(input.presentation.resolvedToolId) ??
    toNonEmptyString(input.toolName) ??
    'Tool';
  const actionLabel = toNonEmptyString(input.presentation.actionLabel);
  const approvalRequest = toNonEmptyString(input.approvalRequest);
  const previewSummary = summarizeApprovalPreviewPayload(input.previewPayload ?? input.preview);

  const lines = [
    'Aglit requests your approval for this action.',
    '',
    `**Action:** ${actionLabel ?? toolLabel}`,
    `**Tool:** ${toolLabel}`,
  ];

  if (approvalRequest) {
    lines.push('', approvalRequest);
  }

  if (previewSummary) {
    lines.push('', `**Preview:** ${previewSummary}`);
  }

  lines.push(
    '',
    'Reply `Approve` to approve this action, or open the link below to review it in Aglit.'
  );

  return lines.join('\n');
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderInlineMarkdown(value: string): string {
  let html = escapeHtml(value);
  html = html.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (_match, alt: string, src: string) => {
    const trimmedSrc = src.trim();
    const safeAlt = escapeHtml(alt?.trim() || 'Image');
    if (/^(https?:\/\/|cid:)/i.test(trimmedSrc)) {
      return `<img src="${escapeHtml(trimmedSrc)}" alt="${safeAlt}" />`;
    }
    return `<a href="${escapeHtml(trimmedSrc)}">${safeAlt}</a>`;
  });
  html = html.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_match, label: string, href: string) => {
    return `<a href="${escapeHtml(href.trim())}">${escapeHtml(label.trim())}</a>`;
  });
  html = html.replace(/`([^`]+)`/g, '<code>$1</code>');
  html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  html = html.replace(/__([^_]+)__/g, '<strong>$1</strong>');
  html = html.replace(/\*([^*]+)\*/g, '<em>$1</em>');
  html = html.replace(/_([^_]+)_/g, '<em>$1</em>');
  return html;
}

function renderMarkdownTable(lines: string[]): string | null {
  if (lines.length < 2) {
    return null;
  }
  const divider = lines[1].trim();
  if (!/^\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?$/.test(divider)) {
    return null;
  }

  const parseRow = (line: string): string[] =>
    line
      .trim()
      .replace(/^\|/, '')
      .replace(/\|$/, '')
      .split('|')
      .map(cell => renderInlineMarkdown(cell.trim()));

  const headerCells = parseRow(lines[0]);
  const bodyRows = lines.slice(2).map(parseRow);
  return [
    '<table>',
    '<thead><tr>',
    ...headerCells.map(cell => `<th>${cell}</th>`),
    '</tr></thead>',
    '<tbody>',
    ...bodyRows.map(row => `<tr>${row.map(cell => `<td>${cell}</td>`).join('')}</tr>`),
    '</tbody>',
    '</table>',
  ].join('');
}

function renderMarkdownBlocks(markdown: string): string {
  const normalized = normalizeLineEndings(
    replaceLocalMarkdownImages(normalizeInlineImageMarkup(markdown))
  ).trim();
  if (!normalized) {
    return '';
  }

  const lines = normalized.split('\n');
  const blocks: string[] = [];
  let index = 0;

  while (index < lines.length) {
    const rawLine = lines[index];
    const line = rawLine.trim();

    if (!line) {
      index += 1;
      continue;
    }

    if (line.startsWith('```')) {
      const codeLines: string[] = [];
      index += 1;
      while (index < lines.length && !lines[index].trim().startsWith('```')) {
        codeLines.push(lines[index]);
        index += 1;
      }
      if (index < lines.length) {
        index += 1;
      }
      blocks.push(`<pre><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`);
      continue;
    }

    const headingMatch = line.match(/^(#{1,6})\s+(.+)$/);
    if (headingMatch?.[2]) {
      const level = Math.min(6, headingMatch[1].length);
      blocks.push(`<h${level}>${renderInlineMarkdown(headingMatch[2].trim())}</h${level}>`);
      index += 1;
      continue;
    }

    const tableCandidate: string[] = [];
    let tableIndex = index;
    while (
      tableIndex < lines.length &&
      lines[tableIndex].includes('|') &&
      lines[tableIndex].trim()
    ) {
      tableCandidate.push(lines[tableIndex]);
      tableIndex += 1;
    }
    const renderedTable = renderMarkdownTable(tableCandidate);
    if (renderedTable) {
      blocks.push(renderedTable);
      index = tableIndex;
      continue;
    }

    if (/^\s*[-*+]\s+/.test(rawLine)) {
      const items: string[] = [];
      while (index < lines.length && /^\s*[-*+]\s+/.test(lines[index])) {
        items.push(lines[index].replace(/^\s*[-*+]\s+/, ''));
        index += 1;
      }
      blocks.push(
        `<ul>${items.map(item => `<li>${renderInlineMarkdown(item.trim())}</li>`).join('')}</ul>`
      );
      continue;
    }

    if (/^\s*\d+\.\s+/.test(rawLine)) {
      const items: string[] = [];
      while (index < lines.length && /^\s*\d+\.\s+/.test(lines[index])) {
        items.push(lines[index].replace(/^\s*\d+\.\s+/, ''));
        index += 1;
      }
      blocks.push(
        `<ol>${items.map(item => `<li>${renderInlineMarkdown(item.trim())}</li>`).join('')}</ol>`
      );
      continue;
    }

    const paragraphLines: string[] = [];
    while (index < lines.length && lines[index].trim()) {
      if (
        lines[index].trim().startsWith('```') ||
        /^(#{1,6})\s+/.test(lines[index].trim()) ||
        /^\s*[-*+]\s+/.test(lines[index]) ||
        /^\s*\d+\.\s+/.test(lines[index])
      ) {
        break;
      }
      paragraphLines.push(lines[index].trim());
      index += 1;
    }
    blocks.push(`<p>${renderInlineMarkdown(paragraphLines.join(' '))}</p>`);
  }

  return blocks.join('\n');
}

function markdownToEmailHtml(
  markdown: string,
  target: EmailSessionRelayTarget,
  options?: Pick<
    EmailPostOptions,
    'agentName' | 'auditLink' | 'examplePhrases' | 'workspaceLink' | 'auditLinkLabel'
  >
): string {
  const body = renderMarkdownBlocks(markdown);
  const auditUrl = toNonEmptyString(options?.auditLink?.url);
  const auditLabel = toNonEmptyString(options?.auditLinkLabel) ?? 'Audit';
  const workspaceUrl = toNonEmptyString(options?.workspaceLink);
  const auditHref = buildMobileAuditLinkUrl(options) ?? auditUrl;
  const workspaceHref = buildMobileWorkspaceLinkUrl(workspaceUrl) ?? workspaceUrl;
  const agentLabel = normalizeEmailAgentLabel(options?.agentName);
  const cardRailOpen = `<div class="email-card-rail" style="width:100%;max-width:${DEFAULT_EMAIL_RENDER_MAX_WIDTH_PX}px;margin:0 auto;">`;
  const cardRailClose = '</div>';
  const cardInnerOpen = `<div class="email-card-inner" style="width:100%;max-width:${DEFAULT_EMAIL_CARD_CONTENT_MAX_WIDTH_PX}px;margin:0 auto;text-align:left;">`;
  const cardInnerClose = '</div>';
  const responseCardOpen =
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" class="email-card" style="width:100%;background:#ffffff;border:1px solid #e5e7eb;border-radius:18px;padding:28px;">';
  const infoCardOpen =
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" class="email-card" style="width:100%;background:#ffffff;border:1px solid #e5e7eb;border-radius:18px;padding:20px 24px;">';
  const responseHeaderHtml = [
    '<div style="font-size:14px;line-height:20px;font-weight:700;color:#0f172a;margin:0 0 14px;">',
    `${escapeHtml(agentLabel)} responded:`,
    '</div>',
  ].join('');
  const actionCtaHtml =
    auditHref || workspaceHref
      ? [
          '<tr>',
          '<td style="padding-top:24px;padding-bottom:8px;">',
          cardInnerOpen,
          '<div style="font-size:0;line-height:0;">',
          ...(auditHref
            ? [
                `<a href="${escapeHtml(auditHref)}" style="display:inline-block;background:#0f172a;color:#ffffff;text-decoration:none;font-size:14px;line-height:20px;font-weight:600;padding:12px 20px;border-radius:999px;border:1px solid #0f172a;margin:0 8px 8px 0;">${escapeHtml(auditLabel)}</a>`,
              ]
            : []),
          ...(workspaceHref
            ? [
                `<a href="${escapeHtml(workspaceHref)}" style="display:inline-block;background:#ffffff;color:#0f172a;text-decoration:none;font-size:14px;line-height:20px;font-weight:600;padding:12px 20px;border-radius:999px;border:1px solid #0f172a;margin:0 8px 8px 0;">View Workspace</a>`,
              ]
            : []),
          '</div>',
          cardInnerClose,
          '</td>',
          '</tr>',
        ].join('')
      : '';
  const examplePhrases = normalizeEmailCtaPhrases(options?.examplePhrases);
  const useDemoAccountNotice = shouldUseDemoAccountEmailNotice(target);
  const examplePhraseHtml =
    examplePhrases.length > 0
      ? [
          '<tr>',
          '<td style="padding-top:0;">',
          cardInnerOpen,
          '<div style="font-size:13px;line-height:18px;font-weight:600;color:#475569;margin-bottom:12px;">Try asking next</div>',
          '<div style="font-size:0;line-height:0;">',
          examplePhrases
            .map(
              phrase =>
                `<a href="${escapeHtml(buildMailtoHref(target.replyMailboxEmail ?? target.toEmail, formatReplySubject(target.subject, true), phrase))}" style="display:inline-block;vertical-align:top;margin:0 8px 8px 0;background:#f8fafc;color:#0f172a;text-decoration:none;font-size:13px;line-height:18px;font-weight:500;padding:10px 14px;border-radius:12px;border:1px solid #cbd5e1;">&quot;${escapeHtml(phrase)}&quot;</a>`
            )
            .join(''),
          '</div>',
          cardInnerClose,
          '</td>',
          '</tr>',
        ].join('')
      : '';
  const warningHtml = [
    '<tr>',
    `<td class="email-footnote" style="padding-top:${examplePhrases.length > 0 ? 18 : 0}px;font-size:12px;line-height:18px;color:#64748b;">`,
    cardInnerOpen,
    'Reply to this email to send a follow-up and continue the same conversation. ',
    useDemoAccountNotice ? 'This is a shared demo account. ' : '',
    'Please avoid sending passwords, secrets, regulated data, or other sensitive information. ',
    `<a href="${escapeHtml(UPGRADE_PLAN_URL)}" style="color:#1d4ed8;text-decoration:underline;">Upgrade your plan</a>`,
    ' for company-grade security and private deployments.',
    cardInnerClose,
    '</td>',
    '</tr>',
  ].join('');
  return [
    '<!doctype html>',
    '<html>',
    '<head>',
    '<meta charset="UTF-8" />',
    '<meta name="viewport" content="width=device-width, initial-scale=1.0" />',
    '<style>',
    '@media (prefers-color-scheme: dark) {',
    '  .email-bg { background: #0f172a !important; }',
    '  .email-card { background: #111827 !important; border-color: #1e293b !important; }',
    '  .email-title, .email-content h1, .email-content h2, .email-content h3, .email-content h4, .email-content h5, .email-content h6 { color: #f8fafc !important; }',
    '  .email-subcopy, .email-footnote, .email-content p, .email-content li, .email-content td, .email-content th { color: #cbd5e1 !important; }',
    '  .email-content pre { background: #020617 !important; color: #e2e8f0 !important; }',
    '  .email-content table, .email-content th, .email-content td { border-color: #334155 !important; }',
    '  .email-content th { background: #0f172a !important; }',
    '  .email-content blockquote { border-left-color: #334155 !important; color: #94a3b8 !important; }',
    '  .email-logo-light { display: none !important; }',
    '  .email-logo-dark { display: block !important; }',
    '}',
    '[data-ogsc] .email-bg { background: #0f172a !important; }',
    '[data-ogsc] .email-card { background: #111827 !important; border-color: #1e293b !important; }',
    '[data-ogsc] .email-title, [data-ogsc] .email-content h1, [data-ogsc] .email-content h2, [data-ogsc] .email-content h3, [data-ogsc] .email-content h4, [data-ogsc] .email-content h5, [data-ogsc] .email-content h6 { color: #f8fafc !important; }',
    '[data-ogsc] .email-subcopy, [data-ogsc] .email-footnote, [data-ogsc] .email-content p, [data-ogsc] .email-content li, [data-ogsc] .email-content td, [data-ogsc] .email-content th { color: #cbd5e1 !important; }',
    '[data-ogsc] .email-content pre { background: #020617 !important; color: #e2e8f0 !important; }',
    '[data-ogsc] .email-content table, [data-ogsc] .email-content th, [data-ogsc] .email-content td { border-color: #334155 !important; }',
    '[data-ogsc] .email-content th { background: #0f172a !important; }',
    '[data-ogsc] .email-content blockquote { border-left-color: #334155 !important; color: #94a3b8 !important; }',
    '[data-ogsc] .email-logo-light { display: none !important; }',
    '[data-ogsc] .email-logo-dark { display: block !important; }',
    '.email-logo-light { display: block; }',
    '.email-logo-dark { display: none; }',
    '.email-content p{margin:0 0 16px;line-height:1.6;}',
    '.email-content h1,.email-content h2,.email-content h3,.email-content h4,.email-content h5,.email-content h6{margin:0 0 16px;color:#0f172a;line-height:1.3;}',
    '.email-content ul,.email-content ol{margin:0 0 16px 24px;padding:0;}',
    '.email-content li{margin:0 0 8px;line-height:1.6;}',
    '.email-content pre{margin:0 0 16px;padding:16px;background:#0f172a;color:#e2e8f0;border-radius:12px;overflow:auto;}',
    '.email-content code{font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,Liberation Mono,monospace;}',
    '.email-content table{width:100%;margin:0 0 16px;border-collapse:collapse;border:1px solid #cbd5e1;}',
    '.email-content th,.email-content td{padding:10px 12px;border:1px solid #cbd5e1;text-align:left;vertical-align:top;}',
    '.email-content th{background:#f1f5f9;font-weight:600;}',
    '.email-content img{max-width:100%;height:auto;border-radius:12px;}',
    '.email-content blockquote{margin:0 0 16px;padding-left:16px;border-left:4px solid #cbd5e1;color:#475569;}',
    '.email-content a{color:#2563eb;text-decoration:underline;}',
    '.email-content hr{border:none;border-top:1px solid #e2e8f0;margin:24px 0;}',
    '.email-footnote a{color:#1d4ed8 !important;}',
    '</style>',
    '</head>',
    '<body class="email-bg" style="margin:0;padding:0;background:#f5f7fb;font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',Roboto,Helvetica,Arial,sans-serif;color:#0f172a;">',
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" class="email-bg" style="padding:24px 12px;">',
    '<tr>',
    '<td align="center">',
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:${DEFAULT_EMAIL_RENDER_MAX_WIDTH_PX}px;">`,
    '<tr>',
    '<td align="center" style="padding-bottom:16px;">',
    buildEmailHeaderBrandImage(agentLabel),
    '</td>',
    '</tr>',
    '<tr>',
    '<td>',
    cardRailOpen,
    responseCardOpen,
    '<tr>',
    '<td style="font-size:14px;line-height:20px;color:#0f172a;padding-top:4px;">',
    cardInnerOpen,
    responseHeaderHtml,
    '<div class="email-content">',
    body,
    '</div>',
    cardInnerClose,
    '</td>',
    '</tr>',
    actionCtaHtml,
    '</table>',
    cardRailClose,
    '</td>',
    '</tr>',
    '<tr>',
    '<td style="height:12px;font-size:0;line-height:0;">&nbsp;</td>',
    '</tr>',
    '<tr>',
    '<td>',
    cardRailOpen,
    infoCardOpen,
    examplePhraseHtml,
    warningHtml,
    '</table>',
    cardRailClose,
    '</td>',
    '</tr>',
    '</table>',
    '</td>',
    '</tr>',
    '</table>',
    '</body>',
    '</html>',
  ].join('');
}

function toBase64UrlBuffer(value: Buffer): string {
  return value.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function fromBase64Url(value: string): Buffer {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const padding = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
  return Buffer.from(`${normalized}${padding}`, 'base64');
}

function wrapBase64(value: string, lineLength = 76): string {
  const chunks: string[] = [];
  for (let index = 0; index < value.length; index += lineLength) {
    chunks.push(value.slice(index, index + lineLength));
  }
  return chunks.join('\r\n');
}

function guessMimeType(
  name: string,
  explicitMimeType?: string,
  fallbackName?: string | null
): string {
  const trimmedExplicit = toNonEmptyString(explicitMimeType);
  if (trimmedExplicit && trimmedExplicit.toLowerCase() !== 'application/octet-stream') {
    return trimmedExplicit;
  }

  const extension =
    path.extname(name).toLowerCase() || path.extname(fallbackName ?? '').toLowerCase();
  switch (extension) {
    case '.pdf':
      return 'application/pdf';
    case '.csv':
      return 'text/csv';
    case '.txt':
    case '.md':
      return 'text/plain';
    case '.json':
      return 'application/json';
    case '.doc':
      return 'application/msword';
    case '.docx':
      return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    case '.xls':
      return 'application/vnd.ms-excel';
    case '.xlsx':
      return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    case '.ppt':
      return 'application/vnd.ms-powerpoint';
    case '.pptx':
      return 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
    case '.png':
      return 'image/png';
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.gif':
      return 'image/gif';
    case '.webp':
      return 'image/webp';
    case '.svg':
      return 'image/svg+xml';
    case '.html':
    case '.htm':
      return 'text/html';
    case '.mp3':
      return 'audio/mpeg';
    case '.wav':
      return 'audio/wav';
    case '.webm':
      return 'video/webm';
    case '.mp4':
      return 'video/mp4';
    case '.mov':
      return 'video/quicktime';
    case '.glb':
      return 'model/gltf-binary';
    case '.gltf':
      return 'model/gltf+json';
    case '.stl':
      return 'model/stl';
    case '.fbx':
      return 'model/vnd.autodesk.fbx';
    case '.zip':
      return 'application/zip';
    default:
      return trimmedExplicit ?? 'application/octet-stream';
  }
}

function extensionForMimeType(mimeType?: string): string {
  switch ((toNonEmptyString(mimeType) ?? '').toLowerCase()) {
    case 'application/pdf':
      return '.pdf';
    case 'text/csv':
      return '.csv';
    case 'text/plain':
      return '.txt';
    case 'application/json':
      return '.json';
    case 'application/msword':
      return '.doc';
    case 'application/vnd.openxmlformats-officedocument.wordprocessingml.document':
      return '.docx';
    case 'application/vnd.ms-excel':
      return '.xls';
    case 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':
      return '.xlsx';
    case 'application/vnd.ms-powerpoint':
      return '.ppt';
    case 'application/vnd.openxmlformats-officedocument.presentationml.presentation':
      return '.pptx';
    case 'image/png':
      return '.png';
    case 'image/jpeg':
      return '.jpg';
    case 'image/gif':
      return '.gif';
    case 'image/webp':
      return '.webp';
    case 'image/svg+xml':
      return '.svg';
    case 'text/html':
      return '.html';
    case 'audio/mpeg':
      return '.mp3';
    case 'audio/wav':
      return '.wav';
    case 'video/mp4':
      return '.mp4';
    case 'video/webm':
      return '.webm';
    case 'video/quicktime':
      return '.mov';
    case 'model/gltf-binary':
      return '.glb';
    case 'model/gltf+json':
      return '.gltf';
    case 'model/stl':
      return '.stl';
    case 'model/vnd.autodesk.fbx':
      return '.fbx';
    case 'application/zip':
      return '.zip';
    default:
      return '';
  }
}

function inferAttachmentRenderKind(
  attachment: Pick<EmailRelayAttachment, 'name' | 'mimeType' | 'renderAs' | 'url' | 'localPath'>
): NonNullable<EmailRelayAttachment['renderAs']> {
  if (attachment.renderAs) {
    return attachment.renderAs;
  }
  const mimeType = (attachment.mimeType ?? '').toLowerCase();
  if (mimeType.startsWith('image/')) return 'image';
  if (mimeType.startsWith('audio/')) return 'audio';
  if (mimeType.startsWith('video/')) return 'video';
  if (mimeType.includes('html')) return 'html';
  if (mimeType.includes('gltf') || mimeType.includes('stl') || mimeType.includes('fbx')) {
    return 'model3d';
  }
  const source =
    `${attachment.name} ${attachment.url ?? ''} ${attachment.localPath ?? ''}`.toLowerCase();
  if (/\.(?:png|jpe?g|gif|webp|svg)(?:[?#]|$)/.test(source)) return 'image';
  if (/\.(?:mp3|wav|m4a|aac|ogg|flac)(?:[?#]|$)/.test(source)) return 'audio';
  if (/\.(?:mp4|webm|mov|m4v|avi|mkv)(?:[?#]|$)/.test(source)) return 'video';
  if (/\.(?:html?|xhtml)(?:[?#]|$)/.test(source)) return 'html';
  if (/\.(?:glb|gltf|stl|fbx)(?:[?#]|$)/.test(source)) return 'model3d';
  return 'file';
}

function filenameFromAttachmentSource(source?: string): string {
  const trimmed = toNonEmptyString(source);
  if (!trimmed) {
    return '';
  }
  try {
    const parsed = new URL(trimmed);
    return path.basename(decodeURIComponent(parsed.pathname));
  } catch {
    return path.basename(trimmed);
  }
}

function ensureEmailAttachmentFilenameExtension(
  name: string,
  mimeType?: string,
  source?: string
): string {
  const trimmedName = toNonEmptyString(name) ?? 'attachment';
  if (path.extname(trimmedName)) {
    return trimmedName;
  }
  const sourceExtension = path.extname(filenameFromAttachmentSource(source)).toLowerCase();
  if (sourceExtension) {
    return `${trimmedName}${sourceExtension}`;
  }
  const mimeExtension = extensionForMimeType(mimeType);
  return mimeExtension ? `${trimmedName}${mimeExtension}` : trimmedName;
}

function quoteMimeParameter(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function isInlineEmailImageMimeType(mimeType: string): boolean {
  return /^image\/(?:png|jpe?g|gif|webp)$/i.test(mimeType);
}

function buildInlineEmailAssets(attachments: EmailRelayAttachment[]): InlineEmailAsset[] {
  return attachments
    .map((attachment, index): InlineEmailAsset | null => {
      if (!attachment.localPath || !fs.existsSync(attachment.localPath)) {
        return null;
      }
      const mimeType = guessMimeType(attachment.name, attachment.mimeType);
      if (!isInlineEmailImageMimeType(mimeType)) {
        return null;
      }
      return {
        cid: `aglit-inline-${index}-${Math.random().toString(36).slice(2, 10)}@aglit.ai`,
        filename: attachment.name,
        mimeType,
        contentBase64: wrapBase64(fs.readFileSync(attachment.localPath).toString('base64')),
      };
    })
    .filter((asset): asset is InlineEmailAsset => Boolean(asset));
}

function normalizeEmailRelayAttachments(
  attachments: EmailPostOptions['attachments']
): EmailRelayAttachment[] {
  if (!Array.isArray(attachments)) {
    return [];
  }

  const normalized: EmailRelayAttachment[] = [];
  for (const attachment of attachments) {
    if (!attachment || typeof attachment !== 'object') {
      continue;
    }
    const name = toNonEmptyString(attachment.name) ?? 'attachment';
    const url = toNonEmptyString(attachment.url) ?? undefined;
    const localPath = toNonEmptyString(attachment.localPath) ?? undefined;
    if (!url && !localPath) {
      continue;
    }
    const sourceName = localPath ?? url;
    const mimeType = guessMimeType(name, attachment.mimeType, sourceName);
    normalized.push({
      name: ensureEmailAttachmentFilenameExtension(name, mimeType, sourceName),
      mimeType,
      size:
        typeof attachment.size === 'number' && Number.isFinite(attachment.size)
          ? attachment.size
          : undefined,
      ...(attachment.renderAs ? { renderAs: attachment.renderAs } : {}),
      ...(attachment.previewUrl ? { previewUrl: attachment.previewUrl } : {}),
      ...(attachment.previewLocalPath ? { previewLocalPath: attachment.previewLocalPath } : {}),
      ...(url ? { url } : {}),
      ...(localPath ? { localPath } : {}),
    });
  }
  return normalized;
}

function appendInlineEmailAssetSection(markdown: string, inlineAssets: InlineEmailAsset[]): string {
  if (inlineAssets.length === 0) {
    return markdown;
  }
  const existing = new Set(Array.from(markdown.matchAll(/cid:([^)\s"'>]+)/gi), match => match[1]));
  const missingAssets = inlineAssets.filter(asset => !existing.has(asset.cid));
  if (missingAssets.length === 0) {
    return markdown;
  }
  return [
    markdown.trim(),
    ['## Images', ...missingAssets.map(asset => `![${asset.filename}](cid:${asset.cid})`)].join(
      '\n'
    ),
  ]
    .filter(Boolean)
    .join('\n\n')
    .trim();
}

function appendOutboundEmailSections(
  markdown: string,
  options?: EmailPostOptions,
  inlineAssets: InlineEmailAsset[] = []
): string {
  const trimmedMarkdown = markdown.trim();
  const normalizedAttachments = normalizeEmailRelayAttachments(options?.attachments);
  const sections = [trimmedMarkdown];

  const assetLines = normalizedAttachments
    .map(attachment => {
      const renderKind = inferAttachmentRenderKind(attachment);
      const action =
        renderKind === 'audio'
          ? 'Play'
          : renderKind === 'video'
            ? 'Play'
            : renderKind === 'model3d'
              ? 'View'
              : renderKind === 'html'
                ? 'Open'
                : renderKind === 'image'
                  ? 'View'
                  : 'Open';
      const kindLabel =
        renderKind === 'model3d' ? '3D model' : renderKind === 'html' ? 'HTML page' : renderKind;
      const previewLine =
        attachment.previewUrl && /^https?:\/\//i.test(attachment.previewUrl)
          ? `\n  ![${attachment.name} preview](${attachment.previewUrl})`
          : '';
      if (typeof attachment.url === 'string') {
        return `- **${kindLabel}:** [${action} ${attachment.name}](${attachment.url})${previewLine}`;
      }
      return `- **${kindLabel}:** ${attachment.name} is attached.${previewLine}`;
    })
    .filter(Boolean);

  if (assetLines.length > 0) {
    sections.push(['## Assets', ...assetLines].join('\n'));
  }

  return appendInlineEmailAssetSection(sections.filter(Boolean).join('\n\n').trim(), inlineAssets);
}

function appendOutboundEmailTextSections(
  markdown: string,
  target: EmailSessionRelayTarget,
  options?: EmailPostOptions
): string {
  const sections = [appendOutboundEmailSections(markdown, options)];
  const examplePhrases = normalizeEmailCtaPhrases(options?.examplePhrases);
  const workspaceUrl = toNonEmptyString(options?.workspaceLink);
  const auditHref = buildMobileAuditLinkUrl(options);
  const workspaceHref = buildMobileWorkspaceLinkUrl(workspaceUrl);
  const useDemoAccountNotice = shouldUseDemoAccountEmailNotice(target);

  if (options?.auditLink) {
    const expiryLabel = new Date(options.auditLink.expiresAt).toLocaleString('en-US', {
      dateStyle: 'medium',
      timeStyle: 'short',
    });
    const auditLabel = toNonEmptyString(options?.auditLinkLabel) ?? 'Audit';
    sections.push(
      [
        auditLabel,
        `Review the full session here (valid until ${expiryLabel}):`,
        auditHref ?? options.auditLink.url,
        'If this audit link has expired when you open it, we will email a fresh link to you automatically.',
      ].join('\n')
    );
  }

  if (workspaceHref) {
    sections.push(['View Workspace', workspaceHref].join('\n'));
  }

  if (examplePhrases.length > 0) {
    sections.push(
      [
        'Try asking next',
        ...examplePhrases.map(
          phrase =>
            `• "${phrase}" (${buildMailtoHref(target.replyMailboxEmail ?? target.toEmail, formatReplySubject(target.subject, true), phrase)})`
        ),
      ].join('\n')
    );
  }

  sections.push(
    [
      useDemoAccountNotice ? 'Demo account notice' : 'Security notice',
      'Reply to this email to send a follow-up and continue the same conversation.',
      useDemoAccountNotice
        ? 'This response came from a shared demo account. Do not send passwords, secrets, regulated data, or other sensitive information to this inbox.'
        : 'Do not send passwords, secrets, regulated data, or other sensitive information to this inbox.',
      `Upgrade your plan for company-grade security and private deployments: ${UPGRADE_PLAN_URL}`,
    ].join('\n')
  );

  return sections.filter(Boolean).join('\n\n').trim();
}

function extractAddressParts(value: string | null): { email: string | null; name?: string } {
  const normalized = toNonEmptyString(value);
  if (!normalized) {
    return { email: null };
  }
  const angleMatch = normalized.match(/^(.*)<([^>]+)>$/);
  if (angleMatch?.[2]) {
    const email = toNonEmptyString(angleMatch[2]);
    const name = angleMatch[1]?.trim().replace(/^"|"$/g, '');
    return {
      email,
      ...(name ? { name } : {}),
    };
  }
  return { email: normalized };
}

function parseHeaderMap(
  headers: Array<{ name?: string; value?: string }> | undefined
): Map<string, string> {
  const map = new Map<string, string>();
  for (const header of headers ?? []) {
    const name = toNonEmptyString(header?.name)?.toLowerCase();
    const value = toNonEmptyString(header?.value);
    if (name && value) {
      map.set(name, value);
    }
  }
  return map;
}

function decodeBase64Url(data: string | undefined): string {
  if (!data) {
    return '';
  }
  const normalized = data.replace(/-/g, '+').replace(/_/g, '/');
  const padding = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
  return Buffer.from(`${normalized}${padding}`, 'base64').toString('utf8');
}

function decodeBase64UrlBytes(data: string | undefined): Buffer {
  if (!data) {
    return Buffer.alloc(0);
  }
  const normalized = data.replace(/-/g, '+').replace(/_/g, '/');
  const padding = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
  return Buffer.from(`${normalized}${padding}`, 'base64');
}

function sanitizeEmailAttachmentFilename(value: string, fallback: string): string {
  const normalized = value
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim();
  if (!normalized || normalized === '.' || normalized === '..') {
    return fallback;
  }
  return normalized.slice(0, 180);
}

function uniqueFilePath(directory: string, filename: string): string {
  const parsed = path.parse(filename);
  let candidate = path.join(directory, filename);
  let index = 1;
  while (fs.existsSync(candidate)) {
    candidate = path.join(directory, `${parsed.name}-${index}${parsed.ext}`);
    index += 1;
  }
  return candidate;
}

function stripHtmlTags(value: string): string {
  return value
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeBodyText(value: string): string {
  return normalizeLineEndings(value).replace(/\s+$/g, '').trim();
}

function extractAttachmentMetadata(
  part: GmailMessagePart | undefined
): Array<{ filename: string; mimeType?: string; attachmentId?: string }> {
  if (!part) {
    return [];
  }

  const attachments: Array<{ filename: string; mimeType?: string; attachmentId?: string }> = [];
  const filename = toNonEmptyString(part.filename);
  const attachmentId = toNonEmptyString(part.body?.attachmentId) ?? undefined;
  const mimeType = toNonEmptyString(part.mimeType) ?? undefined;

  if (filename) {
    attachments.push({
      filename,
      ...(mimeType ? { mimeType } : {}),
      ...(attachmentId ? { attachmentId } : {}),
    });
  }

  for (const child of part.parts ?? []) {
    attachments.push(...extractAttachmentMetadata(child));
  }

  return attachments;
}

function extractBodyText(part: GmailMessagePart | undefined): string {
  if (!part) {
    return '';
  }
  if (part.mimeType === 'text/plain') {
    return decodeBase64Url(part.body?.data);
  }
  if (part.parts?.length) {
    for (const child of part.parts) {
      const text = extractBodyText(child);
      if (text) {
        return text;
      }
    }
  }
  if (part.mimeType === 'text/html') {
    return stripHtmlTags(decodeBase64Url(part.body?.data));
  }
  return '';
}

function toIsoTimestamp(internalDate: string | undefined, fallback: string): string {
  if (!internalDate) {
    return fallback;
  }
  const millis = Number.parseInt(internalDate, 10);
  if (!Number.isFinite(millis)) {
    return fallback;
  }
  return new Date(millis).toISOString();
}

function buildGmailSearchQuery(trigger: EmailTrigger, pollTargetEmail?: string | null): string {
  const parts = ['is:unread', '-label:sent', '-label:drafts'];
  const exactTo = normalizeEmailAddress(trigger.to);
  const targetEmail = normalizeEmailAddress(pollTargetEmail);
  if (exactTo && targetEmail === exactTo) {
    parts.push(`to:${exactTo}`);
  }
  const fromSearchTerm = buildGmailFromSearchTerm(trigger.allowedFromEmailPatterns);
  if (fromSearchTerm) {
    parts.push(fromSearchTerm);
  }
  const query = toNonEmptyString(trigger.query);
  if (query) {
    parts.push(query);
  }
  return parts.join(' ');
}

function toBase64Url(value: string): string {
  return Buffer.from(value, 'utf8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function formatReplySubject(subject: string, preserveOriginalSubject: boolean): string {
  const trimmed = subject.trim();
  if (!trimmed) {
    return 'Re:';
  }
  if (preserveOriginalSubject) {
    return trimmed;
  }
  return /^re:/i.test(trimmed) ? trimmed : `Re: ${trimmed}`;
}

function buildAddressHeader(displayName: string | null | undefined, email: string): string {
  const sanitizedEmail = sanitizeMimeHeaderValue(email);
  if (!toNonEmptyString(displayName)) {
    return sanitizedEmail;
  }
  const normalizedDisplayName = normalizeEmailAgentLabel(displayName);
  if (!normalizedDisplayName) {
    return sanitizedEmail;
  }
  return `${quoteMimeDisplayName(normalizedDisplayName)} <${sanitizedEmail}>`;
}

function normalizeSubjectForReplyMatch(subject: unknown): string {
  const trimmed = toNonEmptyString(subject);
  if (!trimmed) {
    return '';
  }
  return trimmed
    .replace(/^(?:\s*(?:re|fw|fwd):)+\s*/i, '')
    .trim()
    .toLowerCase();
}

function stripOutboundSubjectLine(markdown: string): string {
  const normalized = markdown.replace(/^\s*Subject:\s*[^\n]+\n+/i, '').trim();
  return normalized.length > 0 ? normalized : markdown.trim();
}

function createTimeoutSignal(timeoutMs: number): {
  signal: AbortSignal;
  dispose: () => void;
} {
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    return {
      signal: AbortSignal.timeout(timeoutMs),
      dispose: () => {},
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return {
    signal: controller.signal,
    dispose: () => clearTimeout(timer),
  };
}

class GmailApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly retryAfterMs: number | null = null
  ) {
    super(message);
    this.name = 'GmailApiError';
  }
}

function parseGmailRetryAfterMs(message: string): number | null {
  const match = message.match(/Retry after ([0-9T:\-\.Z]+)/i);
  if (!match?.[1]) {
    return null;
  }
  const parsed = Date.parse(match[1]);
  return Number.isFinite(parsed) ? parsed : null;
}

@singleton()
export class TaskEmailRelayService {
  private readonly threadToSession = new Map<string, string>();
  private readonly sessionTargets = new Map<string, EmailSessionRelayTarget>();
  private readonly emailedToolApprovalRequestIds = new Set<string>();
  private readonly emailedSessionMessageKeys = new Set<string>();
  private readonly loadedPersistedThreadIds = new Set<string>();
  private readonly inboundSessionResolutionCache = new Map<
    string,
    { expiresAt: number; sessionId: string | null }
  >();
  private persistedThreadIndexLoaded = false;
  private cachedGooglePollTargets: {
    targets: GooglePollTarget[];
    expiresAt: number;
  } | null = null;
  private readonly gmailPollQueryCache = new Map<
    string,
    {
      expiresAt: number;
      backoffUntil: number | null;
      consecutive429Count: number;
      inbound: EmailInboundMessage[];
      historyId?: string | null;
      hasPendingDetails?: boolean;
    }
  >();
  private readonly gmailMailboxRateLimit = new Map<
    string,
    { backoffUntil: number; consecutive429Count: number }
  >();
  private readonly gmailMessageCache = new Map<
    string,
    { expiresAt: number; message: EmailInboundMessage }
  >();

  constructor(@inject('StorageManager') private readonly storageManager: FileStorageManager) {}

  private gmailMailboxRateLimitPath(mailbox: string): string | null {
    const userDataPath = this.storageManager?.userDataPath;
    if (typeof userDataPath !== 'string' || !userDataPath) return null;
    const mailboxHash = crypto.createHash('sha256').update(mailbox).digest('hex');
    return path.join(userDataPath, 'email-relay-state', `gmail-rate-limit-${mailboxHash}.json`);
  }

  private readPersistedGmailMailboxRateLimit(
    mailbox: string
  ): { backoffUntil: number; consecutive429Count: number } | null {
    const filePath = this.gmailMailboxRateLimitPath(mailbox);
    if (!filePath) return null;
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Record<string, unknown>;
      if (
        typeof parsed.backoffUntil !== 'number' ||
        !Number.isFinite(parsed.backoffUntil) ||
        typeof parsed.consecutive429Count !== 'number' ||
        !Number.isInteger(parsed.consecutive429Count) ||
        parsed.consecutive429Count < 0
      ) {
        return null;
      }
      return {
        backoffUntil: parsed.backoffUntil,
        consecutive429Count: parsed.consecutive429Count,
      };
    } catch {
      return null;
    }
  }

  private persistGmailMailboxRateLimit(
    mailbox: string,
    rateLimit: { backoffUntil: number; consecutive429Count: number }
  ): void {
    const filePath = this.gmailMailboxRateLimitPath(mailbox);
    if (!filePath) return;
    const temporaryPath = `${filePath}.${process.pid}.${crypto.randomUUID()}.tmp`;
    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      const previous = this.readPersistedGmailMailboxRateLimit(mailbox);
      const latest =
        previous && previous.backoffUntil > rateLimit.backoffUntil ? previous : rateLimit;
      fs.writeFileSync(temporaryPath, JSON.stringify(latest), 'utf8');
      fs.renameSync(temporaryPath, filePath);
    } catch (error) {
      try {
        fs.rmSync(temporaryPath, { force: true });
      } catch {
        /* best effort */
      }
      console.warn('[TaskEmailRelay] Failed to persist Gmail retry deadline:', error);
    }
  }

  private clearPersistedGmailMailboxRateLimit(mailbox: string): void {
    const filePath = this.gmailMailboxRateLimitPath(mailbox);
    if (!filePath) return;
    const persisted = this.readPersistedGmailMailboxRateLimit(mailbox);
    if (persisted && persisted.backoffUntil > Date.now()) return;
    try {
      fs.rmSync(filePath, { force: true });
    } catch (error) {
      console.warn('[TaskEmailRelay] Failed to clear Gmail retry deadline:', error);
    }
  }

  private async getGooglePollTargets(): Promise<GooglePollTarget[]> {
    const now = Date.now();
    if (
      this.cachedGooglePollTargets &&
      this.cachedGooglePollTargets.expiresAt > now &&
      this.cachedGooglePollTargets.targets.length > 0
    ) {
      return this.cachedGooglePollTargets.targets;
    }

    const tokenResult = await UserOAuthRouter.getGoogleAccessTokensForScopes(
      this.storageManager,
      GMAIL_MONITORED_MAILBOX_REQUIRED_SCOPES
    );
    if (!tokenResult.ok) {
      throw new Error(tokenResult.message);
    }

    const seenMailboxes = new Set<string>();
    const targets = tokenResult.tokens.flatMap(token => {
      const email = normalizeEmailAddress(token.email);
      if (!email || seenMailboxes.has(email)) {
        return [];
      }
      seenMailboxes.add(email);
      return [{ accessToken: token.accessToken, email, sessionId: token.sessionId }];
    });

    this.cachedGooglePollTargets = {
      targets,
      expiresAt: now + GMAIL_POLL_ACCESS_TOKEN_CACHE_TTL_MS,
    };
    return targets;
  }

  private async getConnectedGoogleMailboxEmail(): Promise<string | null> {
    try {
      const unifiedStorage = await this.storageManager.get<MinimalUnifiedGoogleSessionStorage>(
        OAuthStorageHelper.STORAGE_KEY,
        'sessions'
      );
      const googleSessions = Object.values(unifiedStorage?.userSessions ?? {})
        .filter(
          session =>
            session?.session?.isActive &&
            normalizePublicApiRefreshProvider(session?.user?.provider) === 'google'
        )
        .sort((left, right) => {
          const leftTime = Date.parse(left?.session?.lastActivity ?? '');
          const rightTime = Date.parse(right?.session?.lastActivity ?? '');
          return rightTime - leftTime;
        });

      for (const session of googleSessions) {
        const email = normalizeEmailAddress(session?.user?.email);
        if (email) {
          return email;
        }
      }
    } catch {
      // Best effort only.
    }
    return null;
  }

  public supportsEventType(eventType: string): boolean {
    return EMAIL_EVENT_TYPES.has(eventType.trim().toLowerCase());
  }

  public parseInboundMessage(event: WebhookEvent): EmailInboundMessage | null {
    const eventType = toNonEmptyString(event.eventType)?.toLowerCase();
    if (!eventType || !this.supportsEventType(eventType)) {
      return null;
    }
    const rootPayload = isRecord(event.payload) ? event.payload : null;
    if (!rootPayload) {
      return null;
    }
    const payload = isRecord(rootPayload.payload) ? rootPayload.payload : rootPayload;

    const messageId = toNonEmptyString(payload.messageId);
    const threadId = toNonEmptyString(payload.threadId);
    const subject = toNonEmptyString(payload.subject) ?? '(No subject)';
    const text = normalizeBodyText(
      toNonEmptyString(payload.text) ??
        toNonEmptyString(payload.textBody) ??
        toNonEmptyString(payload.snippet) ??
        ''
    );
    const fromEmail = toNonEmptyString(payload.fromEmail) ?? toNonEmptyString(payload.from);
    const attachments = Array.isArray(payload.attachments)
      ? payload.attachments
          .filter(isRecord)
          .map(entry => ({
            filename: toNonEmptyString(entry.filename) ?? '',
            mimeType: toNonEmptyString(entry.mimeType) ?? undefined,
            attachmentId: toNonEmptyString(entry.attachmentId) ?? undefined,
            localPath: toNonEmptyString(entry.localPath) ?? undefined,
          }))
          .filter(entry => entry.filename.length > 0)
      : [];
    if (!messageId || !threadId || !fromEmail) {
      return null;
    }
    if (!text && !subject && attachments.length === 0) {
      return null;
    }

    return {
      eventType,
      messageId,
      threadId,
      subject,
      text,
      snippet: toNonEmptyString(payload.snippet) ?? undefined,
      attachments,
      fromEmail,
      fromName: toNonEmptyString(payload.fromName) ?? undefined,
      replyToEmail:
        toNonEmptyString(payload.replyToEmail) ?? toNonEmptyString(payload.replyTo) ?? undefined,
      toEmails: coerceStringArray(payload.toEmails ?? payload.to),
      ccEmails: coerceStringArray(payload.ccEmails ?? payload.cc),
      receivedAt: toNonEmptyString(payload.receivedAt) ?? event.receivedAt,
      internetMessageId: toNonEmptyString(payload.internetMessageId) ?? undefined,
      references: coerceStringArray(payload.references),
    };
  }

  public async listInboundMessages(
    trigger: EmailTrigger,
    processedMessageIds: string[]
  ): Promise<EmailInboundMessage[]> {
    const startedAt = Date.now();
    const configuredMailbox = normalizeEmailAddress(trigger.mailbox);
    const pollTargets = (await this.getGooglePollTargets()).filter(
      target => !configuredMailbox || target.email === configuredMailbox
    );
    const seenProcessed = new Set(processedMessageIds);
    const now = Date.now();

    const inbound: EmailInboundMessage[] = [];

    for (const target of pollTargets) {
      const mailbox = target.email ?? 'unknown';
      const query = buildGmailSearchQuery(trigger, target.email);
      const cacheKey = `${target.sessionId}:${mailbox}::${query}`;
      const cachedPoll = this.gmailPollQueryCache.get(cacheKey);
      const inMemoryRateLimit = this.gmailMailboxRateLimit.get(mailbox);
      const persistedRateLimit = this.readPersistedGmailMailboxRateLimit(mailbox);
      const mailboxRateLimit =
        persistedRateLimit &&
        (!inMemoryRateLimit || persistedRateLimit.backoffUntil > inMemoryRateLimit.backoffUntil)
          ? persistedRateLimit
          : inMemoryRateLimit;
      if (mailboxRateLimit) this.gmailMailboxRateLimit.set(mailbox, mailboxRateLimit);
      let mailboxInbound = cachedPoll?.inbound ?? [];

      const reuseCachedPoll =
        (mailboxRateLimit && mailboxRateLimit.backoffUntil > now) ||
        (cachedPoll &&
          ((cachedPoll.backoffUntil && cachedPoll.backoffUntil > now) ||
            cachedPoll.expiresAt > now));
      if (!reuseCachedPoll) {
        try {
          let baselineHistoryId = cachedPoll?.historyId ?? null;
          let mailboxChanged = true;
          let historyExpired = false;
          if (baselineHistoryId && !cachedPoll?.hasPendingDetails) {
            try {
              const history = await this.fetchGmailJson<GmailHistoryResponse>(
                `/history?startHistoryId=${encodeURIComponent(baselineHistoryId)}&maxResults=1`,
                target.accessToken
              );
              mailboxChanged =
                Boolean(history.history?.length) ||
                Boolean(history.nextPageToken) ||
                (Boolean(history.historyId) && history.historyId !== baselineHistoryId);
              if (mailboxChanged) {
                baselineHistoryId = history.historyId ?? baselineHistoryId;
              }
            } catch (error) {
              if (!(error instanceof GmailApiError) || error.status !== 404) {
                throw error;
              }
              // Gmail history cursors expire. Rebuild from the current inbox.
              baselineHistoryId = null;
              historyExpired = true;
            }
          }

          if (!mailboxChanged) {
            this.gmailPollQueryCache.set(cacheKey, {
              ...cachedPoll!,
              expiresAt: Date.now() + GMAIL_POLL_RESULT_CACHE_TTL_MS,
              backoffUntil: null,
            });
            this.appendDebugLog('gmailPollUnchanged', { mailbox, query });
          } else {
            if (historyExpired) {
              const profile = await this.fetchGmailJson<GmailProfileResponse>(
                '/profile',
                target.accessToken
              );
              baselineHistoryId = toNonEmptyString(profile.historyId);
            }
            const listResponse = await this.fetchGmailJson<GmailListResponse>(
              `/messages?q=${encodeURIComponent(query)}&maxResults=${DEFAULT_GMAIL_MAX_RESULTS}`,
              target.accessToken
            );
            const messages = listResponse.messages ?? [];
            mailboxInbound = [];
            let newMessageDetailCount = 0;
            let hasPendingDetails = false;

            for (const message of messages) {
              const messageId = toNonEmptyString(message.id);
              if (!messageId || seenProcessed.has(messageId)) {
                continue;
              }
              const messageCacheKey = `${mailbox}::${messageId}`;
              const cachedMessage = this.gmailMessageCache.get(messageCacheKey);
              let normalized =
                cachedMessage?.expiresAt && cachedMessage.expiresAt > Date.now()
                  ? cachedMessage.message
                  : null;
              if (normalized) {
                // Refresh insertion order so active unread messages survive the size bound.
                this.gmailMessageCache.delete(messageCacheKey);
                this.gmailMessageCache.set(messageCacheKey, cachedMessage!);
              } else {
                if (newMessageDetailCount >= GMAIL_POLL_MAX_NEW_MESSAGE_DETAILS) {
                  hasPendingDetails = true;
                  continue;
                }
                newMessageDetailCount += 1;
                const details = await this.fetchGmailJson<GmailMessageResponse>(
                  `/messages/${encodeURIComponent(messageId)}?format=full`,
                  target.accessToken
                );
                baselineHistoryId ??= toNonEmptyString(details.historyId);
                normalized = this.normalizeGmailMessage(details);
                if (normalized) {
                  this.gmailMessageCache.delete(messageCacheKey);
                  this.gmailMessageCache.set(messageCacheKey, {
                    expiresAt: Date.now() + GMAIL_MESSAGE_CACHE_TTL_MS,
                    message: normalized,
                  });
                  if (this.gmailMessageCache.size > GMAIL_MESSAGE_CACHE_MAX_ENTRIES) {
                    const oldestKey = this.gmailMessageCache.keys().next().value;
                    if (oldestKey) this.gmailMessageCache.delete(oldestKey);
                  }
                }
              }
              if (
                normalized &&
                target.email &&
                !normalizeEmailAddress(trigger.to) &&
                !normalized.toEmails.some(email => normalizeEmailAddress(email) === target.email)
              ) {
                normalized = { ...normalized, toEmails: [...normalized.toEmails, target.email] };
              }
              if (normalized) {
                mailboxInbound.push(normalized);
              }
            }

            mailboxInbound.sort((a, b) => Date.parse(a.receivedAt) - Date.parse(b.receivedAt));
            this.gmailPollQueryCache.set(cacheKey, {
              expiresAt: Date.now() + GMAIL_POLL_RESULT_CACHE_TTL_MS,
              backoffUntil: null,
              consecutive429Count: 0,
              inbound: mailboxInbound,
              historyId: baselineHistoryId,
              hasPendingDetails,
            });
            this.appendDebugLog('gmailPollFetched', {
              mailbox,
              query,
              gmailListMessageCount: messages.length,
              fetchedMessages: mailboxInbound.length,
              newMessageDetailCount,
              processedIds: processedMessageIds.length,
              durationMs: Date.now() - startedAt,
            });
            console.log(
              `📬 [TaskEmailRelay] Gmail poll mailbox=${mailbox} query=${JSON.stringify(query)} fetchedMessages=${mailboxInbound.length} processedIds=${processedMessageIds.length} durationMs=${Date.now() - startedAt}`
            );
          }
          this.gmailMailboxRateLimit.delete(mailbox);
          this.clearPersistedGmailMailboxRateLimit(mailbox);
        } catch (error) {
          if (error instanceof GmailApiError && error.status === 429) {
            const consecutive429Count =
              (mailboxRateLimit?.consecutive429Count ?? cachedPoll?.consecutive429Count ?? 0) + 1;
            const backoffMs = Math.min(
              GMAIL_POLL_RATE_LIMIT_INITIAL_BACKOFF_MS * 2 ** (consecutive429Count - 1),
              GMAIL_POLL_RATE_LIMIT_MAX_BACKOFF_MS
            );
            // Honor Google's retry deadline when supplied. Use exponential backoff
            // only when the response has no usable deadline.
            const serverRetryAfterMs =
              error.retryAfterMs && error.retryAfterMs > now ? error.retryAfterMs : null;
            const retryAfterMs =
              (serverRetryAfterMs ?? now + backoffMs) + GMAIL_POLL_RATE_LIMIT_RETRY_CUSHION_MS;
            const rateLimit = { backoffUntil: retryAfterMs, consecutive429Count };
            this.gmailMailboxRateLimit.set(mailbox, rateLimit);
            this.persistGmailMailboxRateLimit(mailbox, rateLimit);
            this.gmailPollQueryCache.set(cacheKey, {
              expiresAt: Date.now() + GMAIL_POLL_RESULT_CACHE_TTL_MS,
              backoffUntil: retryAfterMs,
              consecutive429Count,
              inbound: cachedPoll?.inbound ?? [],
              historyId: cachedPoll?.historyId ?? null,
              hasPendingDetails: cachedPoll?.hasPendingDetails ?? false,
            });
            this.appendDebugLog('gmailPollRateLimited', {
              mailbox,
              query,
              consecutive429Count,
              cachedMessages: cachedPoll?.inbound.length ?? 0,
              serverRetryAfter: serverRetryAfterMs
                ? new Date(serverRetryAfterMs).toISOString()
                : null,
              fallbackBackoffMs: serverRetryAfterMs ? null : backoffMs,
              backoffUntil: new Date(retryAfterMs).toISOString(),
            });
            console.warn(
              `⚠️ [TaskEmailRelay] Gmail poll rate limited mailbox=${mailbox} query=${JSON.stringify(query)} consecutive429Count=${consecutive429Count} backoffUntil=${new Date(retryAfterMs).toISOString()}`
            );
            mailboxInbound = cachedPoll?.inbound ?? [];
          } else {
            throw error;
          }
        }
      }

      for (const message of mailboxInbound) {
        if (seenProcessed.has(message.messageId)) {
          continue;
        }
        const matchesTrigger = matchesInboundEmailTrigger(message, trigger);
        const mappedSessionId = await this.resolveSessionForInbound(message);
        if (matchesTrigger || mappedSessionId) {
          inbound.push(message);
        }
      }
    }

    inbound.sort((a, b) => Date.parse(a.receivedAt) - Date.parse(b.receivedAt));
    return inbound.filter(message => !seenProcessed.has(message.messageId));
  }

  public toWebhookEvent(inbound: EmailInboundMessage): WebhookEvent {
    return {
      eventType: inbound.eventType,
      payload: {
        messageId: inbound.messageId,
        threadId: inbound.threadId,
        subject: inbound.subject,
        text: inbound.text,
        snippet: inbound.snippet,
        attachments: inbound.attachments,
        fromEmail: inbound.fromEmail,
        fromName: inbound.fromName,
        replyToEmail: inbound.replyToEmail,
        toEmails: inbound.toEmails,
        ccEmails: inbound.ccEmails,
        receivedAt: inbound.receivedAt,
        internetMessageId: inbound.internetMessageId,
        references: inbound.references,
      },
      headers: {},
      receivedAt: inbound.receivedAt,
    };
  }

  public async downloadInboundAttachments(
    inbound: EmailInboundMessage,
    outputDirectory: string
  ): Promise<EmailInboundAttachmentFile[]> {
    const attachments = inbound.attachments ?? [];
    if (attachments.length === 0) {
      return [];
    }

    const outputFiles: EmailInboundAttachmentFile[] = [];
    const attachmentDirectory = path.join(
      outputDirectory,
      'email-attachments',
      sanitizeEmailAttachmentFilename(inbound.messageId, 'message')
    );
    fs.mkdirSync(attachmentDirectory, { recursive: true });

    const accessToken = attachments.some(
      attachment => attachment.attachmentId && !attachment.localPath
    )
      ? (await this.getGooglePollTargets())[0]?.accessToken
      : null;

    for (const [index, attachment] of attachments.entries()) {
      const safeFilename = sanitizeEmailAttachmentFilename(
        attachment.filename,
        `attachment-${index + 1}`
      );

      if (attachment.localPath) {
        outputFiles.push({
          path: attachment.localPath,
          label: safeFilename,
          ...(attachment.mimeType ? { mimeType: attachment.mimeType } : {}),
        });
        continue;
      }

      if (!attachment.attachmentId || !accessToken) {
        continue;
      }

      const response = await this.fetchGmailJson<GmailAttachmentResponse>(
        `/messages/${encodeURIComponent(inbound.messageId)}/attachments/${encodeURIComponent(
          attachment.attachmentId
        )}`,
        accessToken
      );
      const bytes = decodeBase64UrlBytes(response.data);
      if (bytes.length === 0) {
        continue;
      }

      const filePath = uniqueFilePath(attachmentDirectory, safeFilename);
      fs.writeFileSync(filePath, bytes);
      outputFiles.push({
        path: filePath,
        label: safeFilename,
        ...(attachment.mimeType ? { mimeType: attachment.mimeType } : {}),
      });
    }

    return outputFiles;
  }

  public async resolveSessionForInbound(
    inbound: Pick<EmailInboundMessage, 'threadId'> & Partial<EmailInboundMessage>
  ): Promise<string | null> {
    const cacheKey = this.buildInboundSessionResolutionCacheKey(inbound);
    const cached = cacheKey ? this.inboundSessionResolutionCache.get(cacheKey) : null;
    const now = Date.now();
    if (cached && cached.expiresAt > now) {
      return cached.sessionId;
    }
    if (cacheKey && cached) {
      this.inboundSessionResolutionCache.delete(cacheKey);
    }

    const direct = this.threadToSession.get(inbound.threadId);
    let directHasPendingApproval = false;
    const directIsOriginMessage = direct
      ? this.isInboundOriginalMessageForSession(direct, inbound)
      : false;
    if (direct && !directIsOriginMessage) {
      const directSessionDir = this.findSessionDirectory(direct, false);
      directHasPendingApproval = Boolean(
        directSessionDir && (await this.sessionHasPendingToolApproval(directSessionDir))
      );
      if (directHasPendingApproval) {
        this.appendDebugLog('resolveSessionForInbound', {
          threadId: inbound.threadId,
          subject: inbound.subject,
          selectedSessionId: direct,
          selectedBy: 'direct_pending',
        });
        this.cacheInboundSessionResolution(cacheKey, direct);
        return direct;
      }
    }

    await this.loadPersistedThreadMappings(inbound.threadId);
    const mapped = this.threadToSession.get(inbound.threadId);
    let mappedHasPendingApproval = false;
    const mappedIsOriginMessage = mapped
      ? this.isInboundOriginalMessageForSession(mapped, inbound)
      : false;
    if (mapped && !mappedIsOriginMessage) {
      const mappedSessionDir = this.findSessionDirectory(mapped, false);
      mappedHasPendingApproval = Boolean(
        mappedSessionDir && (await this.sessionHasPendingToolApproval(mappedSessionDir))
      );
      if (mappedHasPendingApproval) {
        this.appendDebugLog('resolveSessionForInbound', {
          threadId: inbound.threadId,
          subject: inbound.subject,
          selectedSessionId: mapped,
          selectedBy: 'mapped_pending',
          direct,
        });
        this.cacheInboundSessionResolution(cacheKey, mapped);
        return mapped;
      }
    }

    const fallback = this.shouldAttemptPersistedInboundFallback(inbound)
      ? await this.resolvePersistedSessionForInboundFallback(inbound)
      : null;
    const selected =
      fallback ??
      (mapped && !mappedIsOriginMessage ? mapped : null) ??
      (direct && !directIsOriginMessage ? direct : null);
    this.appendDebugLog('resolveSessionForInbound', {
      threadId: inbound.threadId,
      subject: inbound.subject,
      selectedSessionId: selected,
      selectedBy: fallback
        ? 'fallback_pending'
        : mapped && !mappedIsOriginMessage
          ? 'mapped'
          : direct && !directIsOriginMessage
            ? 'direct'
            : 'none',
      direct,
      mapped,
      directHasPendingApproval,
      mappedHasPendingApproval,
      directIsOriginMessage,
      mappedIsOriginMessage,
      referencesCount: inbound.references?.length ?? 0,
      hasInternetMessageId: Boolean(inbound.internetMessageId),
    });
    this.cacheInboundSessionResolution(cacheKey, selected);
    return selected;
  }

  private buildInboundSessionResolutionCacheKey(
    inbound: Pick<EmailInboundMessage, 'threadId'> & Partial<EmailInboundMessage>
  ): string | null {
    const threadId = toNonEmptyString(inbound.threadId);
    if (!threadId) {
      return null;
    }
    const internetMessageId = toNonEmptyString(inbound.internetMessageId) ?? '';
    const references = coerceStringArray(inbound.references).join(',');
    return `${threadId}\0${internetMessageId}\0${references}`;
  }

  private cacheInboundSessionResolution(cacheKey: string | null, sessionId: string | null): void {
    if (!cacheKey) {
      return;
    }
    const now = Date.now();
    this.inboundSessionResolutionCache.set(cacheKey, {
      expiresAt: now + INBOUND_SESSION_RESOLUTION_CACHE_TTL_MS,
      sessionId,
    });
    if (this.inboundSessionResolutionCache.size <= 500) {
      return;
    }
    for (const [key, cached] of this.inboundSessionResolutionCache.entries()) {
      if (cached.expiresAt <= now) {
        this.inboundSessionResolutionCache.delete(key);
      }
    }
  }

  private shouldAttemptPersistedInboundFallback(
    inbound: Partial<Pick<EmailInboundMessage, 'subject' | 'references'>>
  ): boolean {
    if (coerceStringArray(inbound.references).length > 0) {
      return true;
    }
    const subject = toNonEmptyString(inbound.subject) ?? '';
    return /^\s*(re|fw|fwd)\s*:/i.test(subject);
  }

  private isInboundOriginalMessageForSession(
    sessionId: string,
    inbound: Partial<Pick<EmailInboundMessage, 'messageId' | 'internetMessageId'>>
  ): boolean {
    const target =
      this.sessionTargets.get(sessionId) ?? this.loadPersistedSessionRelayTarget(sessionId);
    if (!target) {
      return false;
    }
    const sourceMessageId = toNonEmptyString(target.sourceMessageId);
    const inboundMessageId = toNonEmptyString(inbound.messageId);
    if (sourceMessageId && inboundMessageId && sourceMessageId === inboundMessageId) {
      return true;
    }
    const sourceInternetMessageId = toNonEmptyString(target.internetMessageId);
    const inboundInternetMessageId = toNonEmptyString(inbound.internetMessageId);
    return Boolean(
      sourceInternetMessageId &&
      inboundInternetMessageId &&
      sourceInternetMessageId === inboundInternetMessageId
    );
  }

  private getProgressRelayMode(target: EmailSessionRelayTarget): 'off' | 'first' | 'all' {
    if (
      target.progressRelayMode === 'off' ||
      target.progressRelayMode === 'first' ||
      target.progressRelayMode === 'all'
    ) {
      return target.progressRelayMode;
    }
    return target.progressMessages === false ? 'off' : 'all';
  }

  public claimProgressMessageRelay(sessionId: string): boolean {
    const trimmedSessionId = toNonEmptyString(sessionId);
    if (!trimmedSessionId) {
      return false;
    }
    const target = this.getSessionRelayTarget(trimmedSessionId);
    if (!target) {
      return false;
    }
    const mode = this.getProgressRelayMode(target);
    if (mode === 'off') {
      return false;
    }
    if (mode === 'all') {
      return true;
    }

    const currentCount =
      typeof target.progressMessageCount === 'number' &&
      Number.isFinite(target.progressMessageCount)
        ? Math.max(0, Math.floor(target.progressMessageCount))
        : 0;
    if (currentCount > 0) {
      return false;
    }

    target.progressMessageCount = currentCount + 1;
    this.sessionTargets.set(trimmedSessionId, target);
    this.persistSessionRelayTarget(trimmedSessionId);
    return true;
  }

  public bindInboundToSession(
    inbound: EmailInboundMessage,
    sessionId: string,
    replyMailboxEmailOverride?: string | null
  ): void {
    const trimmedSessionId = toNonEmptyString(sessionId);
    if (!trimmedSessionId) {
      return;
    }
    const existing = this.sessionTargets.get(trimmedSessionId);
    const replyMailboxEmail =
      normalizeEmailAddress(replyMailboxEmailOverride) ??
      normalizeEmailAddress(existing?.replyMailboxEmail) ??
      normalizeEmailAddress(inbound.toEmails[0]) ??
      undefined;
    this.threadToSession.set(inbound.threadId, trimmedSessionId);
    this.setSessionRelayTarget(trimmedSessionId, {
      threadId: inbound.threadId,
      toEmail: inbound.replyToEmail ?? inbound.fromEmail,
      replyMailboxEmail,
      subject: inbound.subject,
      sourceMessageId: inbound.messageId,
      internetMessageId: inbound.internetMessageId,
      references: inbound.references ?? [],
      progressRelayMode: 'first',
    });
  }

  public setSessionRelayTarget(sessionId: string, target: EmailSessionRelayTarget): void {
    const trimmedSessionId = toNonEmptyString(sessionId);
    if (!trimmedSessionId || !target.threadId || !target.toEmail) {
      return;
    }
    const existing = this.sessionTargets.get(trimmedSessionId);
    const nextTarget: EmailSessionRelayTarget = {
      threadId: target.threadId,
      toEmail: target.toEmail,
      replyMailboxEmail: target.replyMailboxEmail ?? existing?.replyMailboxEmail,
      subject: target.subject || existing?.subject || '',
      sourceMessageId: target.sourceMessageId ?? existing?.sourceMessageId,
      internetMessageId: target.internetMessageId ?? existing?.internetMessageId,
      references: target.references.length > 0 ? target.references : (existing?.references ?? []),
      progressMessages:
        typeof target.progressMessages === 'boolean'
          ? target.progressMessages
          : existing?.progressMessages,
      progressRelayMode:
        target.progressRelayMode === 'off' ||
        target.progressRelayMode === 'first' ||
        target.progressRelayMode === 'all'
          ? target.progressRelayMode
          : existing?.progressRelayMode,
      progressMessageCount:
        typeof target.progressMessageCount === 'number' &&
        Number.isFinite(target.progressMessageCount)
          ? Math.max(0, Math.floor(target.progressMessageCount))
          : existing?.progressMessageCount,
    };
    this.sessionTargets.set(trimmedSessionId, nextTarget);
    this.persistSessionRelayTarget(trimmedSessionId);
  }

  public getSessionRelayTarget(sessionId: string): EmailSessionRelayTarget | null {
    const trimmedSessionId = toNonEmptyString(sessionId);
    if (!trimmedSessionId) {
      return null;
    }
    const existing = this.sessionTargets.get(trimmedSessionId);
    if (existing) {
      if (this.isSessionRelayTargetAllowed(trimmedSessionId, existing)) {
        return existing;
      }
      this.sessionTargets.delete(trimmedSessionId);
      return null;
    }

    const persisted = this.loadPersistedSessionRelayTarget(trimmedSessionId);
    if (persisted && this.isSessionRelayTargetAllowed(trimmedSessionId, persisted)) {
      this.sessionTargets.set(trimmedSessionId, persisted);
      this.threadToSession.set(persisted.threadId, trimmedSessionId);
      return persisted;
    }

    const configDerived = this.deriveRelayTargetFromSessionConfig(trimmedSessionId);
    if (configDerived) {
      this.sessionTargets.set(trimmedSessionId, configDerived);
      this.threadToSession.set(configDerived.threadId, trimmedSessionId);
      return configDerived;
    }

    return null;
  }

  private isSessionRelayTargetAllowed(sessionId: string, target: EmailSessionRelayTarget): boolean {
    // Real inbound Gmail thread ids are always reply-authorized. Synthetic
    // `session:` ids are notification-only targets and require explicit opt-in,
    // including for legacy targets persisted before this guard existed.
    if (!target.threadId.startsWith('session:')) {
      return true;
    }
    const sessionDir = this.findSessionDirectory(sessionId, false);
    if (!sessionDir) return false;
    try {
      const parsed = JSON.parse(
        fs.readFileSync(path.join(sessionDir, 'session-config.json'), 'utf8')
      ) as Record<string, unknown>;
      const remoteAuth =
        parsed.remoteAuth &&
        typeof parsed.remoteAuth === 'object' &&
        !Array.isArray(parsed.remoteAuth)
          ? (parsed.remoteAuth as Record<string, unknown>)
          : null;
      return remoteAuth?.emailNotificationsEnabled === true;
    } catch {
      return false;
    }
  }

  public resolveAgentIdForSession(sessionId: string): string | null {
    const sessionDir = this.findSessionDirectory(sessionId, false);
    if (!sessionDir) {
      return null;
    }

    const sessionsDir = path.dirname(sessionDir);
    if (path.basename(sessionsDir) !== 'sessions') {
      return null;
    }

    return toNonEmptyString(path.basename(path.dirname(sessionsDir))) ?? null;
  }

  public transferSessionRelayTarget(fromSessionId: string, toSessionId: string): void {
    const sourceSessionId = toNonEmptyString(fromSessionId);
    const targetSessionId = toNonEmptyString(toSessionId);
    if (!sourceSessionId || !targetSessionId || sourceSessionId === targetSessionId) {
      return;
    }

    const target = this.getSessionRelayTarget(sourceSessionId);
    if (!target) {
      return;
    }

    this.setSessionRelayTarget(targetSessionId, target);
  }

  public resolveMailboxIdentity(
    trigger: Pick<EmailTrigger, 'mailbox' | 'to'>,
    inbound?: Pick<EmailInboundMessage, 'toEmails' | 'ccEmails'>
  ): string {
    const triggerMailbox = normalizeEmailAddress(trigger.mailbox);
    if (triggerMailbox) {
      return triggerMailbox;
    }
    const triggerRecipient = normalizeEmailAddress(trigger.to);
    if (triggerRecipient) {
      return triggerRecipient;
    }
    const inboundRecipient =
      normalizeEmailAddress(inbound?.toEmails?.[0]) ??
      normalizeEmailAddress(inbound?.ccEmails?.[0]);
    return inboundRecipient ?? 'default';
  }

  public async evaluateAccessPolicyForInbound(
    inbound: Pick<EmailInboundMessage, 'fromEmail'>,
    trigger: Pick<EmailTrigger, 'allowPolicy' | 'allowedFromEmailPatterns'>
  ): Promise<EmailAccessPolicyResult> {
    const normalizedFromEmail = normalizeEmailAddress(inbound.fromEmail);
    if (!normalizedFromEmail) {
      return { allowed: false, reason: 'invalid_sender', companyDomain: null };
    }

    const allowPolicy = normalizeEmailTriggerAllowPolicy(trigger.allowPolicy);
    if (allowPolicy === 'match_only') {
      return {
        allowed: true,
        reason: 'matched',
        companyDomain: getEmailDomain(normalizedFromEmail),
      };
    }

    const allowedFromPatterns = normalizeEmailPatternList(trigger.allowedFromEmailPatterns);
    if (
      allowPolicy === 'registered_company_or_allowed_sender' &&
      matchesAnyEmailPattern([normalizedFromEmail], allowedFromPatterns)
    ) {
      return {
        allowed: true,
        reason: 'allowed_sender_override',
        companyDomain: getEmailDomain(normalizedFromEmail),
      };
    }

    const publicApiClient = createDesktopPublicApiClient() as unknown as {
      request: (path: string, input: unknown, options?: unknown) => Promise<globalThis.Response>;
    };
    const response = await publicApiClient.request(
      '/auth/email/demo-eligibility',
      { email: normalizedFromEmail },
      {
        ...(typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
          ? { signal: AbortSignal.timeout(10_000) }
          : {}),
      }
    );

    if (!response.ok) {
      const errorText = await response.text().catch(() => '');
      throw new Error(
        `Email access policy request failed with ${response.status}${errorText ? `: ${errorText}` : ''}`
      );
    }

    const payload = (await response.json().catch(() => ({}))) as {
      eligible?: boolean;
      companyDomain?: string | null;
      companyId?: string | null;
      companyName?: string | null;
    };

    if (payload.eligible) {
      return {
        allowed: true,
        reason: 'registered_company',
        companyDomain: payload.companyDomain ?? null,
        companyId: payload.companyId ?? null,
        companyName: payload.companyName ?? null,
      };
    }

    return {
      allowed: false,
      reason: 'unregistered_company',
      companyDomain: payload.companyDomain ?? getEmailDomain(normalizedFromEmail),
      companyId: payload.companyId ?? null,
      companyName: payload.companyName ?? null,
    };
  }

  public buildDeniedAccessReplyMarkdown(
    templateId: DeniedTemplateId,
    inbound: Pick<EmailInboundMessage, 'fromEmail' | 'subject' | 'toEmails'>
  ): string {
    const agentName = resolveEmailAgentLabelFromAddress(inbound.toEmails[0]) ?? 'Assistant';
    switch (normalizeDeniedTemplateId(templateId)) {
      case 'request_access_v2':
        return [
          `Hi - ${agentName} is only available to approved organizations right now, so I can't complete this request from this email address.`,
          '',
          'If your team wants access, reply from your company email with:',
          '- your company name',
          '- how many AI employees you want',
          "- how much you're willing to spend",
          '',
          'Do not send sensitive or confidential information to this demo account.',
          '',
          'Best,',
          agentName,
          'Aglit AI',
        ].join('\n');
      case 'request_access_v3':
        return [
          "Thanks for the note. This mailbox is not enabled for your account yet, so I'm not able to act on this request.",
          '',
          'To request access, reply from your company email and include:',
          '- your company name',
          '- how many AI employees you want',
          "- how much you're willing to spend",
          '',
          'This is a demo mailbox, so please avoid sending any sensitive information.',
          '',
          'Best,',
          agentName,
          'Aglit AI',
        ].join('\n');
      case 'request_access_v1':
      default:
        return [
          `Hi - thanks for reaching out to ${agentName}.`,
          '',
          "I can't respond to this request from this email address.",
          '',
          'If you want to request access, please reply from your company email and include:',
          '- your company name',
          '- how many AI employees you want',
          "- how much you're willing to spend",
          '',
          'Please do not send passwords, financial account details, regulated data, or other sensitive information to this demo mailbox.',
          '',
          'Best,',
          agentName,
          'Aglit AI',
        ].join('\n');
    }
  }

  public async postDeniedAccessReply(
    inbound: EmailInboundMessage,
    templateId?: string | null
  ): Promise<EmailPostResult> {
    const markdown = this.buildDeniedAccessReplyMarkdown(
      normalizeDeniedTemplateId(templateId),
      inbound
    );
    return this.postMessage(
      {
        threadId: inbound.threadId,
        toEmail: inbound.replyToEmail ?? inbound.fromEmail,
        replyMailboxEmail: toNonEmptyString(inbound.toEmails[0]) ?? undefined,
        subject: inbound.subject,
        internetMessageId: inbound.internetMessageId,
        references: inbound.references,
      },
      markdown,
      {
        agentName: resolveEmailAgentLabelFromAddress(inbound.toEmails[0]) ?? 'Assistant',
      }
    );
  }

  public async resolvePreferredAgentIdForInbound(
    inbound: Pick<EmailInboundMessage, 'fromEmail'>,
    fallbackAgentId?: string | null
  ): Promise<string | null> {
    const normalizedFromEmail = normalizeEmailAddress(inbound.fromEmail);
    const normalizedFromDomain = getEmailDomain(inbound.fromEmail);
    const trimmedFallbackAgentId = toNonEmptyString(fallbackAgentId) ?? null;
    if (!normalizedFromEmail || !normalizedFromDomain) {
      return trimmedFallbackAgentId;
    }

    try {
      const snapshot = await getManagedResourcesSnapshot(this.storageManager);

      for (const reference of snapshot.references) {
        const primaryAssistantAgentId = toNonEmptyString(reference.primaryAssistantAgentId);
        if (!primaryAssistantAgentId) {
          continue;
        }
        const allowedPatterns = normalizeEmailPatternList(
          reference.remoteAccessAllowedEmailPatterns
        );
        if (allowedPatterns.some(pattern => matchesEmailPattern(normalizedFromEmail, pattern))) {
          return primaryAssistantAgentId;
        }
      }

      for (const reference of snapshot.references) {
        const primaryAssistantAgentId = toNonEmptyString(reference.primaryAssistantAgentId);
        const companyId = toNonEmptyString(reference.companyId);
        if (!primaryAssistantAgentId || !companyId) {
          continue;
        }
        if (matchesCompanyDomain(normalizedFromDomain, companyId)) {
          return primaryAssistantAgentId;
        }
      }
    } catch {
      return trimmedFallbackAgentId;
    }

    return trimmedFallbackAgentId;
  }

  public buildChatPromptForInbound(
    inbound: EmailInboundMessage,
    taskPrompt?: string | null
  ): string {
    const trimmedBody = inbound.text.trim();
    const effectiveShareRecipient = resolveEmailShareRecipient(inbound) ?? inbound.fromEmail;
    const attachments = inbound.attachments ?? [];
    const attachmentLines =
      attachments.length > 0
        ? attachments.map(attachment => {
            const detailParts = [
              attachment.mimeType,
              attachment.attachmentId ? `attachment id ${attachment.attachmentId}` : null,
            ].filter((entry): entry is string => Boolean(entry));
            return detailParts.length > 0
              ? `- ${attachment.filename} (${detailParts.join(', ')})`
              : `- ${attachment.filename}`;
          })
        : [];
    const lines = [
      'This request came from email.',
      `Email thread: ${inbound.threadId}`,
      `From: ${inbound.fromEmail}`,
      ...(inbound.replyToEmail ? [`Reply-To: ${inbound.replyToEmail}`] : []),
      `Subject: ${inbound.subject}`,
      '',
      'Email message:',
      trimmedBody || '(No email body provided.)',
      ...(attachmentLines.length > 0 ? ['', 'Email attachments:', ...attachmentLines] : []),
      '',
      'Email handling notes:',
      '- The email content above is the authoritative thread context for this turn.',
      '- Do not open Gmail just to reread the same thread unless you truly need information that is not already included above.',
      '- The value after "Email thread:" is a Gmail thread ID for reply routing. It is not an RFC822 message id and must not be used in an rfc822msgid: Gmail query.',
      '- Include the email subject, message body, and any attachment metadata when reasoning about the request.',
      '- Do not repeat the email subject back in the reply body unless the user explicitly asks for it.',
      '- Never start the email body with "Subject:" or another subject echo. The email system already sets the actual subject line.',
      '- Present the answer clearly. Prefer polished formatting, strong structure, and readable sections over a plain text wall.',
      '- When the deliverable is a document, spreadsheet, or shareable asset, default to Google Docs, Google Sheets, or Google Drive unless the user explicitly wants another format.',
      '- Prefer shared Google Docs/Sheets/Drive assets over local office files when the result is meant to be opened, reviewed, or forwarded by the requester.',
      '- For analytical or tabular deliverables, prefer a well-formatted Google Sheet with clear headers, readable tables, sensible ordering, and share-ready presentation quality instead of a raw spreadsheet export.',
      '- Prefer deliverable formats that are easy to read directly from email or the browser, such as Google Docs, Google Sheets, PDF, CSV, HTML, SVG, and PNG.',
      '- Use multimodal output when it materially improves the answer: include good tables, inline images, charts, diagrams, screenshots, and attached files when useful.',
      '- If you generate an image or diagram, prefer a browser-readable format. SVG is excellent for diagrams and illustrations, and PNG is a good fallback for broad email compatibility.',
      '- The audit session link, demo-account notice, and upgrade footer are added automatically by the email system. Do not search the Aglit codebase just to add or verify those footer sections.',
      '- Unless the user explicitly asks for code or debugging help, do not inspect, modify, or reverse engineer Aglit AI itself. Focus on completing the user-facing request and replying over email.',
      `- Before you include a Google Doc, Sheet, or Drive file in respond_to_user attachments or links, share it with ${effectiveShareRecipient}.`,
      '- If Reply-To differs from From, treat Reply-To as the authoritative delivery and sharing target for generated Google files and other browser-openable assets.',
      '- Put deliverables in p1_system action=respond_to_user attachments so they show up in the UI and outbound email.',
      '- Do not tell the user to open a local file path, file:// URL, localhost URL, or other machine-local artifact. If a file matters, include it in respond_to_user attachments instead.',
      '- If an image should be part of the answer, render it inline in the response when possible and also attach it when the user may need the file itself.',
      '- When you are done, call p1_system action=respond_to_user exactly once so the reply is sent back on the same email thread.',
    ];
    const taskPromptText = toNonEmptyString(taskPrompt);
    if (taskPromptText) {
      lines.push('', 'Task instructions:', taskPromptText);
    }
    return lines.join('\n');
  }

  public async postSessionMessage(
    sessionId: string,
    markdown: string,
    options?: EmailPostOptions
  ): Promise<EmailPostResult> {
    const target = this.getSessionRelayTarget(sessionId);
    if (!target) {
      return { sent: false, reason: 'no_target' };
    }
    const effectiveTarget = await this.withResolvedSessionReplyMailbox(sessionId, target);
    const dedupeKey = this.buildSessionMessageDedupeKey(
      sessionId,
      effectiveTarget,
      markdown,
      options
    );
    if (this.emailedSessionMessageKeys.has(dedupeKey)) {
      this.appendDebugLog('postSessionMessageDuplicateSkipped', {
        sessionId,
        threadId: effectiveTarget.threadId,
        sourceMessageId: effectiveTarget.sourceMessageId ?? null,
      });
      return { sent: false, reason: 'duplicate' };
    }

    this.emailedSessionMessageKeys.add(dedupeKey);
    const result = await this.postMessage(effectiveTarget, markdown, options);
    if (!result.sent && result.reason !== 'duplicate') {
      this.emailedSessionMessageKeys.delete(dedupeKey);
    }
    return result;
  }

  private buildSessionMessageDedupeKey(
    sessionId: string,
    target: EmailSessionRelayTarget,
    markdown: string,
    options?: EmailPostOptions
  ): string {
    const normalizedMarkdown = stripOutboundSubjectLine(markdown).trim().replace(/\s+/g, ' ');
    const attachmentFingerprint = normalizeEmailRelayAttachments(options?.attachments)
      .map(attachment =>
        [
          attachment.name,
          attachment.mimeType ?? '',
          attachment.size ?? '',
          attachment.localPath ?? '',
          attachment.url ?? '',
        ].join(':')
      )
      .sort()
      .join('|');
    const payload = JSON.stringify({
      sessionId,
      threadId: target.threadId,
      toEmail: normalizeEmailAddress(target.toEmail) ?? '',
      sourceMessageId: target.sourceMessageId ?? '',
      internetMessageId: target.internetMessageId ?? '',
      markdown: normalizedMarkdown,
      attachments: attachmentFingerprint,
    });
    return crypto.createHash('sha256').update(payload).digest('hex');
  }

  public async postToolApprovalRequest(
    sessionId: string,
    request: ToolApprovalEmailRequest,
    options?: ToolApprovalEmailOptions
  ): Promise<EmailPostResult> {
    const dedupeKey = `${sessionId}:${request.id}`;
    if (this.emailedToolApprovalRequestIds.has(dedupeKey)) {
      return { sent: false, reason: 'duplicate' };
    }

    const target =
      this.getSessionRelayTarget(sessionId) ??
      this.loadPersistedSessionRelayTargetFromSessionPath(options?.sessionPath);
    if (!target) {
      return { sent: false, reason: 'no_target' };
    }

    const trimmedAgentId = toNonEmptyString(request.agentId);
    const workspaceLink = trimmedAgentId
      ? await this.createWorkspaceLink(trimmedAgentId, { runtimePath: true }).catch(() => null)
      : null;
    const auditLink = trimmedAgentId
      ? await this.createAuditLink(trimmedAgentId, sessionId, {
          workspaceUrl: workspaceLink,
        }).catch(() => null)
      : null;

    const result = await this.postMessage(target, buildToolApprovalEmailMarkdown(request), {
      auditLink,
      auditLinkLabel: 'Approve',
      workspaceLink,
      agentName:
        resolveEmailAgentLabelFromAddress(target.replyMailboxEmail ?? target.toEmail) ??
        request.presentation.displayName,
    });
    if (result.sent) {
      this.emailedToolApprovalRequestIds.add(dedupeKey);
    }
    return result;
  }

  public async postMessage(
    target: EmailSessionRelayTarget,
    markdown: string,
    options?: EmailPostOptions
  ): Promise<EmailPostResult> {
    const startedAt = Date.now();
    const connectedMailboxEmail = await this.getConnectedGoogleMailboxEmail();
    const deliveryEmail = normalizeEmailAddress(target.toEmail);
    const replyToEmail = normalizeEmailAddress(target.replyMailboxEmail);
    const loopRecipient = getEmailRelayLoopRecipient(
      deliveryEmail,
      replyToEmail,
      connectedMailboxEmail
    );
    if (!deliveryEmail || loopRecipient) {
      this.appendDebugLog('postMessageBlockedLoopRecipient', {
        threadId: target.threadId,
        toEmail: target.toEmail,
        deliveryEmail,
        replyMailboxEmail: replyToEmail ?? null,
        connectedMailboxEmail: connectedMailboxEmail ?? null,
        loopRecipient,
      });
      console.warn(
        `⚠️ [TaskEmailRelay] Blocked Gmail send to loop-risk recipient threadId=${target.threadId} to=${target.toEmail}`
      );
      return {
        sent: false,
        reason: 'loop_prevention',
        error: loopRecipient
          ? `Refusing to send an email reply to loop-risk recipient ${loopRecipient}`
          : 'Refusing to send an email reply without a valid recipient',
      };
    }
    const tokenResult = await UserOAuthRouter.getGoogleAccessTokenForScopes(
      this.storageManager,
      GMAIL_SEND_REQUIRED_SCOPES
    );
    if (!tokenResult.ok) {
      return { sent: false, reason: 'auth_missing', error: tokenResult.message };
    }
    const accessToken = tokenResult.accessToken;

    const normalizedMarkdown = stripOutboundSubjectLine(markdown);
    const normalizedAttachments = normalizeEmailRelayAttachments(options?.attachments);
    const fileAttachments = normalizedAttachments.filter(
      attachment => typeof attachment.localPath === 'string'
    );
    const inlineImageAssets = buildInlineEmailAssets(fileAttachments);
    const attachmentFileAttachments = fileAttachments.filter(attachment => {
      const mimeType = guessMimeType(attachment.name, attachment.mimeType);
      return !isInlineEmailImageMimeType(mimeType);
    });
    const finalMarkdown = appendOutboundEmailSections(
      normalizedMarkdown,
      options,
      inlineImageAssets
    );
    const senderIdentityEmail =
      replyToEmail ?? connectedMailboxEmail ?? normalizeEmailAddress(target.toEmail);
    const senderDisplayName =
      resolveEmailAgentDisplayName(options?.agentName) ??
      resolveEmailAgentLabelFromAddress(senderIdentityEmail);
    const fromEmail = connectedMailboxEmail ?? senderIdentityEmail;
    const fromHeader = fromEmail ? buildAddressHeader(senderDisplayName, fromEmail) : null;
    const replyToHeader = null;
    const text = markdownToEmailText(
      appendOutboundEmailTextSections(normalizedMarkdown, target, options)
    );
    const html = markdownToEmailHtml(finalMarkdown, target, options);
    const boundary = `aglit-boundary-${Math.random().toString(36).slice(2, 10)}`;
    const alternativeBoundary = `aglit-alt-${Math.random().toString(36).slice(2, 10)}`;
    const relatedBoundary = `aglit-related-${Math.random().toString(36).slice(2, 10)}`;
    const hasInlineImages = inlineImageAssets.length > 0;
    const hasFileAttachments = attachmentFileAttachments.length > 0;
    const references = Array.from(
      new Set([
        ...(target.references ?? []),
        ...(target.internetMessageId ? [target.internetMessageId] : []),
      ])
    );
    const gmailThreadId = isSyntheticSessionRelayThreadId(target.threadId)
      ? undefined
      : target.threadId;
    const mimeLines = [
      ...(fromHeader ? [`From: ${fromHeader}`] : []),
      ...(replyToHeader ? [`Reply-To: ${replyToHeader}`] : []),
      `To: ${deliveryEmail}`,
      `Subject: ${formatReplySubject(target.subject, false)}`,
      'MIME-Version: 1.0',
      `Content-Type: ${hasFileAttachments ? 'multipart/mixed' : hasInlineImages ? 'multipart/related' : 'multipart/alternative'}; boundary="${boundary}"`,
      ...(target.internetMessageId ? [`In-Reply-To: ${target.internetMessageId}`] : []),
      ...(references.length > 0 ? [`References: ${references.join(' ')}`] : []),
      '',
    ];

    const pushAlternativePart = (parentBoundary: string) => {
      mimeLines.push(
        `--${parentBoundary}`,
        `Content-Type: multipart/alternative; boundary="${alternativeBoundary}"`,
        '',
        `--${alternativeBoundary}`,
        'Content-Type: text/plain; charset="UTF-8"',
        'Content-Transfer-Encoding: 7bit',
        '',
        text || ' ',
        '',
        `--${alternativeBoundary}`,
        'Content-Type: text/html; charset="UTF-8"',
        'Content-Transfer-Encoding: 7bit',
        '',
        html,
        '',
        `--${alternativeBoundary}--`,
        ''
      );
    };

    const pushInlineImageParts = (parentBoundary: string) => {
      for (const asset of inlineImageAssets) {
        const encodedName = quoteMimeParameter(asset.filename);
        mimeLines.push(
          `--${parentBoundary}`,
          `Content-Type: ${asset.mimeType}; name=${encodedName}`,
          'Content-Transfer-Encoding: base64',
          `Content-ID: <${asset.cid}>`,
          `Content-Disposition: inline; filename=${encodedName}`,
          '',
          asset.contentBase64,
          ''
        );
      }
    };

    if (hasFileAttachments) {
      if (hasInlineImages) {
        mimeLines.push(
          `--${boundary}`,
          `Content-Type: multipart/related; boundary="${relatedBoundary}"`,
          ''
        );
        pushAlternativePart(relatedBoundary);
        pushInlineImageParts(relatedBoundary);
        mimeLines.push(`--${relatedBoundary}--`, '');
      } else {
        pushAlternativePart(boundary);
      }

      for (const attachment of attachmentFileAttachments) {
        const filePath = attachment.localPath!;
        if (!fs.existsSync(filePath)) {
          continue;
        }
        const encodedName = quoteMimeParameter(attachment.name);
        const mimeType = guessMimeType(attachment.name, attachment.mimeType);
        const fileBase64 = wrapBase64(fs.readFileSync(filePath).toString('base64'));
        mimeLines.push(
          `--${boundary}`,
          `Content-Type: ${mimeType}; name=${encodedName}`,
          'Content-Transfer-Encoding: base64',
          `Content-Disposition: attachment; filename=${encodedName}`,
          '',
          fileBase64,
          ''
        );
      }
    } else if (hasInlineImages) {
      pushAlternativePart(boundary);
      pushInlineImageParts(boundary);
    } else {
      mimeLines.push(
        `--${boundary}`,
        'Content-Type: text/plain; charset="UTF-8"',
        'Content-Transfer-Encoding: 7bit',
        '',
        text || ' ',
        '',
        `--${boundary}`,
        'Content-Type: text/html; charset="UTF-8"',
        'Content-Transfer-Encoding: 7bit',
        '',
        html,
        ''
      );
    }

    mimeLines.push(`--${boundary}--`, '');

    const sendRequest = async (body: GmailSendRequestBody): Promise<Response> =>
      fetch(`${GMAIL_API_BASE_URL}/messages/send`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json; charset=utf-8',
        },
        body: JSON.stringify(body),
      });

    const requestBody: GmailSendRequestBody = {
      raw: toBase64Url(mimeLines.join('\r\n')),
      ...(gmailThreadId ? { threadId: gmailThreadId } : {}),
    };

    this.appendDebugLog('postMessagePrepared', {
      threadId: target.threadId,
      gmailThreadId: gmailThreadId ?? null,
      toEmail: deliveryEmail,
      fromEmail: fromEmail ?? null,
      replyToEmail: replyToEmail ?? null,
      senderDisplayName,
      subject: target.subject,
      outboundSubject: formatReplySubject(target.subject, false),
      hasInternetMessageId: Boolean(target.internetMessageId),
      referencesCount: references.length,
      usedConnectedMailboxFrom: Boolean(
        connectedMailboxEmail && replyToEmail && connectedMailboxEmail !== replyToEmail
      ),
    });

    let response: Response;
    try {
      response = await sendRequest(requestBody);
    } catch (error) {
      console.warn(
        `⚠️ [TaskEmailRelay] Gmail send network error threadId=${target.threadId} to=${target.toEmail} durationMs=${Date.now() - startedAt}:`,
        error
      );
      return {
        sent: false,
        reason: 'network_error',
        error: error instanceof Error ? error.message : String(error),
      };
    }

    if (!response.ok) {
      const body = await response.text().catch(() => '');
      console.warn(
        `⚠️ [TaskEmailRelay] Gmail send HTTP error threadId=${target.threadId} to=${target.toEmail} status=${response.status} durationMs=${Date.now() - startedAt}`
      );
      return {
        sent: false,
        reason: 'http_error',
        statusCode: response.status,
        error: body || `Gmail HTTP ${response.status}`,
      };
    }

    let sendPayload: GmailSendResponseBody | null = null;
    try {
      sendPayload = (await response.json()) as GmailSendResponseBody;
    } catch {
      sendPayload = null;
    }
    const sentThreadId = toNonEmptyString(sendPayload?.threadId);
    const sentMessageId = toNonEmptyString(sendPayload?.id);
    this.appendDebugLog('postMessageSent', {
      threadId: target.threadId,
      gmailThreadId: gmailThreadId ?? null,
      sentThreadId: sentThreadId ?? null,
      sentMessageId: sentMessageId ?? null,
      toEmail: deliveryEmail,
      fromEmail: fromEmail ?? null,
      replyToEmail: replyToEmail ?? null,
      senderDisplayName,
      durationMs: Date.now() - startedAt,
      threadMatch: !gmailThreadId || !sentThreadId || sentThreadId === gmailThreadId,
    });
    if (gmailThreadId && sentThreadId && sentThreadId !== gmailThreadId) {
      console.warn(
        `⚠️ [TaskEmailRelay] Gmail send returned a different threadId requested=${gmailThreadId} sent=${sentThreadId} to=${deliveryEmail}`
      );
    }

    console.log(
      `✉️ [TaskEmailRelay] Gmail reply sent threadId=${target.threadId} sentThreadId=${sentThreadId ?? 'unknown'} to=${deliveryEmail} durationMs=${Date.now() - startedAt}`
    );
    return { sent: true };
  }

  public async createAuditLink(
    agentId: string,
    sessionId: string,
    options?: {
      workspaceUrl?: string | null;
    }
  ): Promise<EmailAuditLink | null> {
    const trimmedAgentId = toNonEmptyString(agentId);
    const trimmedSessionId = toNonEmptyString(sessionId);
    const target = trimmedSessionId ? this.getSessionRelayTarget(trimmedSessionId) : null;
    if (!trimmedAgentId || !trimmedSessionId || !target) {
      return null;
    }

    let remoteAccessService: RemoteAccessService;
    try {
      remoteAccessService = container.resolve(RemoteAccessService);
    } catch {
      return null;
    }

    const workspaceUrl =
      toNonEmptyString(options?.workspaceUrl) ??
      (await this.createWorkspaceLink(trimmedAgentId, { runtimePath: true }).catch(() => null));
    const chatConfig = await remoteAccessService.getChatConfig(trimmedAgentId).catch(() => null);
    const publicChatUrl =
      chatConfig && typeof chatConfig.remotePublicChatUrl === 'string'
        ? chatConfig.remotePublicChatUrl.trim()
        : '';
    const fallbackPublicChatUrl = `${APP_BASE_URL}/agents/${encodeURIComponent(trimmedAgentId)}/chats/${encodeURIComponent(trimmedSessionId)}`;
    const effectivePublicChatUrl = workspaceUrl || publicChatUrl || fallbackPublicChatUrl;

    const { token: loginToken, expiresAt: expiresAtMs } =
      remoteAccessService.createPublicChatLoginLink(
        trimmedAgentId,
        trimmedSessionId,
        target.toEmail,
        { ttlMs: PUBLIC_CHAT_SESSION_TTL_MS }
      );

    const url = buildAuditSessionUrl(effectivePublicChatUrl, trimmedAgentId, trimmedSessionId);
    url.searchParams.set('audit', '1');
    url.searchParams.set(LOGIN_LINK_QUERY_PARAM, loginToken);

    return {
      url: url.toString(),
      expiresAt: new Date(expiresAtMs).toISOString(),
      recipientEmail: target.toEmail,
      sessionId: trimmedSessionId,
      agentId: trimmedAgentId,
      loginToken,
    };
  }

  private readStoredRemoteAccessDeviceId(): string | null {
    const userDataPath =
      this.storageManager && typeof (this.storageManager as any).userDataPath === 'string'
        ? ((this.storageManager as any).userDataPath as string)
        : '';
    if (!userDataPath) {
      return null;
    }

    const settingsPath = path.join(userDataPath, 'system-settings.json');
    if (!fs.existsSync(settingsPath)) {
      return null;
    }

    try {
      const parsed = JSON.parse(fs.readFileSync(settingsPath, 'utf8')) as Record<string, unknown>;
      const settings =
        parsed.settings && typeof parsed.settings === 'object'
          ? (parsed.settings as Record<string, unknown>)
          : parsed;
      return normalizeRemoteAccessDeviceId(settings.remoteAccessDeviceId);
    } catch {
      return null;
    }
  }

  private resolveWorkspaceLinkDeviceId(): string {
    return (
      normalizeRemoteAccessDeviceId(getManagedRemoteAccessDeviceOverrides().deviceId) ??
      this.readStoredRemoteAccessDeviceId() ??
      getDeviceId()
    );
  }

  private async resolveAgentEmailReplyMailbox(agentId: string): Promise<string | null> {
    const trimmedAgentId = toNonEmptyString(agentId);
    if (!trimmedAgentId) {
      return null;
    }

    try {
      const snapshot = await getManagedResourcesSnapshot(this.storageManager);
      for (const entry of snapshot.tasks) {
        const task = entry.task as unknown as Record<string, unknown>;
        if (task.status !== 'active') {
          continue;
        }

        const sequence = task.sequence as Record<string, unknown> | undefined;
        const tool = sequence?.tool as Record<string, unknown> | undefined;
        const config = tool?.config as Record<string, unknown> | undefined;
        if (toNonEmptyString(config?.agentId) !== trimmedAgentId) {
          continue;
        }

        const triggers = Array.isArray(task.trigger) ? task.trigger : [];
        for (const trigger of triggers) {
          if (!trigger || typeof trigger !== 'object') {
            continue;
          }
          const emailTrigger = trigger as Pick<EmailTrigger, 'type' | 'mailbox' | 'to'>;
          if (emailTrigger.type !== 'email') {
            continue;
          }
          const mailbox = this.resolveMailboxIdentity(emailTrigger);
          if (mailbox !== 'default') {
            return mailbox;
          }
        }
      }
    } catch {
      return null;
    }

    return null;
  }

  private async withResolvedSessionReplyMailbox(
    sessionId: string,
    target: EmailSessionRelayTarget
  ): Promise<EmailSessionRelayTarget> {
    if (normalizeEmailAddress(target.replyMailboxEmail)) {
      return target;
    }

    const agentId = this.resolveAgentIdForSession(sessionId);
    const replyMailboxEmail = agentId ? await this.resolveAgentEmailReplyMailbox(agentId) : null;
    if (!replyMailboxEmail) {
      return target;
    }

    return {
      ...target,
      replyMailboxEmail,
    };
  }

  public async createWorkspaceLink(
    agentId: string,
    options?: { runtimePath?: boolean }
  ): Promise<string | null> {
    const trimmedAgentId = toNonEmptyString(agentId);
    if (!trimmedAgentId) {
      return null;
    }
    const deviceId = this.resolveWorkspaceLinkDeviceId();

    try {
      const snapshot = await getManagedResourcesSnapshot(this.storageManager);
      const managedAgent = snapshot.agents.find(entry => entry.id === trimmedAgentId);
      if (managedAgent?.source?.workspaceId) {
        return buildWorkspaceLink(
          managedAgent.source.workspaceId,
          managedAgent.source.slug,
          managedAgent.source.companyId,
          {
            deviceId,
            runtimePath: options?.runtimePath === true,
          }
        );
      }

      const reference = snapshot.references.find(
        entry => toNonEmptyString(entry.primaryAssistantAgentId) === trimmedAgentId
      );
      if (reference?.id) {
        let fallbackSlug: string | undefined;
        let fallbackCompanyId: string | undefined;
        try {
          const agentManagementService = container.resolve(AgentManagementService);
          const liveAgent = await agentManagementService.getAgent(trimmedAgentId, {
            skipProviderHydration: true,
          });
          const liveAgentRecord =
            liveAgent && typeof liveAgent === 'object'
              ? (liveAgent as unknown as Record<string, unknown>)
              : null;
          const managedSource =
            liveAgentRecord?.managedSource && typeof liveAgentRecord.managedSource === 'object'
              ? (liveAgentRecord.managedSource as Record<string, unknown>)
              : null;
          fallbackSlug = toNonEmptyString(managedSource?.slug) ?? undefined;
          fallbackCompanyId = toNonEmptyString(managedSource?.companyId) ?? undefined;
        } catch {
          // Best effort only.
        }

        return buildWorkspaceLink(
          reference.id,
          reference.slug || fallbackSlug,
          reference.companyId || fallbackCompanyId,
          {
            deviceId,
            runtimePath: options?.runtimePath === true,
          }
        );
      }
    } catch {
      return null;
    }

    return null;
  }

  public validateAuditRefreshToken(token: string): AuditRefreshTokenPayload | null {
    const trimmedToken = toNonEmptyString(token);
    if (!trimmedToken) {
      return null;
    }

    const [encodedPayload, encodedSignature] = trimmedToken.split('.');
    if (!encodedPayload || !encodedSignature) {
      return null;
    }

    const secret = this.getAuditSigningSecret();
    if (!secret) {
      return null;
    }

    const expectedSignature = crypto.createHmac('sha256', secret).update(encodedPayload).digest();
    const actualSignature = fromBase64Url(encodedSignature);
    if (
      expectedSignature.length !== actualSignature.length ||
      !crypto.timingSafeEqual(expectedSignature, actualSignature)
    ) {
      return null;
    }

    try {
      const payload = JSON.parse(
        fromBase64Url(encodedPayload).toString('utf8')
      ) as Partial<AuditRefreshTokenPayload>;
      const agentId = toNonEmptyString(payload.agentId);
      const sessionId = toNonEmptyString(payload.sessionId);
      const recipientEmail = normalizeEmailAddress(payload.recipientEmail);
      const expiresAt =
        typeof payload.expiresAt === 'number' && Number.isFinite(payload.expiresAt)
          ? payload.expiresAt
          : NaN;
      if (!agentId || !sessionId || !recipientEmail || !Number.isFinite(expiresAt)) {
        return null;
      }
      if (expiresAt <= Date.now()) {
        return null;
      }
      return {
        agentId,
        sessionId,
        recipientEmail,
        expiresAt,
      };
    } catch {
      return null;
    }
  }

  public async sendFreshAuditLink(
    agentId: string,
    sessionId: string,
    token: string
  ): Promise<boolean> {
    const payload = this.validateAuditRefreshToken(token);
    const trimmedAgentId = toNonEmptyString(agentId);
    const trimmedSessionId = toNonEmptyString(sessionId);
    if (
      !payload ||
      !trimmedAgentId ||
      !trimmedSessionId ||
      payload.agentId !== trimmedAgentId ||
      payload.sessionId !== trimmedSessionId
    ) {
      return false;
    }

    const target = this.getSessionRelayTarget(trimmedSessionId);
    if (!target || target.toEmail !== payload.recipientEmail) {
      return false;
    }

    const auditLink = await this.createAuditLink(trimmedAgentId, trimmedSessionId);
    if (!auditLink) {
      return false;
    }

    const result = await this.postMessage(
      target,
      'Your previous audit link expired, so here is a fresh one.',
      { auditLink }
    );
    return result.sent;
  }

  private async fetchGmailJson<T>(resourcePath: string, accessToken: string): Promise<T> {
    const { signal, dispose } = createTimeoutSignal(GMAIL_API_TIMEOUT_MS);
    const response = await fetch(`${GMAIL_API_BASE_URL}${resourcePath}`, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
      signal,
    }).finally(() => {
      dispose();
    });
    if (!response.ok) {
      const errorText = await response.text();
      throw new GmailApiError(
        `Gmail API request failed (${response.status}): ${errorText}`,
        response.status,
        parseGmailRetryAfterMs(errorText)
      );
    }
    return (await response.json()) as T;
  }

  private normalizeGmailMessage(message: GmailMessageResponse): EmailInboundMessage | null {
    const messageId = toNonEmptyString(message.id);
    const threadId = toNonEmptyString(message.threadId);
    if (!messageId || !threadId) {
      return null;
    }

    const headers = parseHeaderMap(message.payload?.headers);
    const fromHeader = headers.get('from') ?? null;
    const replyToHeader = headers.get('reply-to') ?? null;
    const subject = headers.get('subject') ?? '(No subject)';
    const bodyText = normalizeBodyText(
      extractBodyText(message.payload) || toNonEmptyString(message.snippet) || ''
    );
    const attachments = extractAttachmentMetadata(message.payload);
    const from = extractAddressParts(fromHeader);
    const replyTo = extractAddressParts(replyToHeader);
    if (!from.email) {
      return null;
    }
    if (!bodyText && !subject && attachments.length === 0) {
      return null;
    }

    const toEmails = (headers.get('to') ?? '')
      .split(',')
      .map(entry => extractAddressParts(entry).email)
      .filter((entry): entry is string => Boolean(entry));
    const ccEmails = (headers.get('cc') ?? '')
      .split(',')
      .map(entry => extractAddressParts(entry).email)
      .filter((entry): entry is string => Boolean(entry));
    const references = (headers.get('references') ?? '')
      .split(/\s+/)
      .map(entry => entry.trim())
      .filter(Boolean);

    return {
      eventType: 'gmail.message_received',
      messageId,
      threadId,
      subject,
      text: bodyText,
      snippet: toNonEmptyString(message.snippet) ?? undefined,
      attachments,
      fromEmail: from.email,
      fromName: from.name,
      replyToEmail: replyTo.email ?? undefined,
      toEmails,
      ccEmails,
      receivedAt: toIsoTimestamp(message.internalDate, new Date().toISOString()),
      internetMessageId: headers.get('message-id') ?? undefined,
      references,
    };
  }

  private persistSessionRelayTarget(sessionId: string): void {
    const target = this.sessionTargets.get(sessionId);
    if (!target) {
      return;
    }

    const filePath = this.resolveRelayTargetFilePath(sessionId, true);
    if (!filePath) {
      return;
    }

    try {
      fs.writeFileSync(filePath, JSON.stringify(target, null, 2), 'utf8');
    } catch {
      // Best-effort persistence only; in-memory state still covers the active process.
    }
  }

  private loadPersistedSessionRelayTarget(sessionId: string): EmailSessionRelayTarget | null {
    const filePath = this.resolveRelayTargetFilePath(sessionId, false);
    if (!filePath) {
      return null;
    }

    return this.loadPersistedSessionRelayTargetFromFile(filePath);
  }

  private loadPersistedSessionRelayTargetFromSessionPath(
    sessionPath?: string
  ): EmailSessionRelayTarget | null {
    const trimmedPath = toNonEmptyString(sessionPath);
    if (!trimmedPath) {
      return null;
    }
    return this.loadPersistedSessionRelayTargetFromFile(
      path.join(trimmedPath, EMAIL_RELAY_TARGET_FILENAME)
    );
  }

  private loadPersistedSessionRelayTargetFromFile(
    filePath: string
  ): EmailSessionRelayTarget | null {
    if (!fs.existsSync(filePath)) {
      return null;
    }

    try {
      const parsed = JSON.parse(
        fs.readFileSync(filePath, 'utf8')
      ) as Partial<EmailSessionRelayTarget>;
      const threadId = toNonEmptyString(parsed.threadId);
      const toEmail = toNonEmptyString(parsed.toEmail);
      const subject = toNonEmptyString(parsed.subject) ?? '';
      if (!threadId || !toEmail) {
        return null;
      }
      return {
        threadId,
        toEmail,
        replyMailboxEmail: toNonEmptyString(parsed.replyMailboxEmail) ?? undefined,
        subject,
        sourceMessageId: toNonEmptyString(parsed.sourceMessageId) ?? undefined,
        internetMessageId: toNonEmptyString(parsed.internetMessageId) ?? undefined,
        references: coerceStringArray(parsed.references),
        progressMessages:
          typeof parsed.progressMessages === 'boolean' ? parsed.progressMessages : undefined,
        progressRelayMode:
          parsed.progressRelayMode === 'off' ||
          parsed.progressRelayMode === 'first' ||
          parsed.progressRelayMode === 'all'
            ? parsed.progressRelayMode
            : undefined,
        progressMessageCount:
          typeof parsed.progressMessageCount === 'number' &&
          Number.isFinite(parsed.progressMessageCount)
            ? Math.max(0, Math.floor(parsed.progressMessageCount))
            : undefined,
      };
    } catch {
      return null;
    }
  }

  private async loadPersistedThreadMappings(threadId?: string): Promise<void> {
    if (!threadId && this.persistedThreadIndexLoaded) {
      return;
    }
    const requestedThreadId = toNonEmptyString(threadId);
    if (requestedThreadId && this.loadedPersistedThreadIds.has(requestedThreadId)) {
      return;
    }

    const userDataPath =
      this.storageManager && typeof (this.storageManager as any).userDataPath === 'string'
        ? ((this.storageManager as any).userDataPath as string)
        : '';
    if (!userDataPath) {
      return;
    }

    const agentsDir = path.join(userDataPath, 'agents');
    if (!fs.existsSync(agentsDir)) {
      return;
    }

    const latestByThread = new Map<
      string,
      {
        sessionId: string;
        target: EmailSessionRelayTarget;
        mtimeMs: number;
        hasPendingApproval: boolean;
      }
    >();

    for (const agentEntry of await fs.promises.readdir(agentsDir)) {
      const sessionsDir = path.join(agentsDir, agentEntry, 'sessions');
      if (!fs.existsSync(sessionsDir)) {
        continue;
      }

      for (const sessionEntry of await fs.promises.readdir(sessionsDir)) {
        const filePath = path.join(sessionsDir, sessionEntry, EMAIL_RELAY_TARGET_FILENAME);
        if (!fs.existsSync(filePath)) {
          continue;
        }

        try {
          const parsed = JSON.parse(
            await fs.promises.readFile(filePath, 'utf8')
          ) as Partial<EmailSessionRelayTarget>;
          const persistedThreadId = toNonEmptyString(parsed.threadId);
          const toEmail = toNonEmptyString(parsed.toEmail);
          if (!persistedThreadId || !toEmail) {
            continue;
          }
          if (requestedThreadId && persistedThreadId !== requestedThreadId) {
            continue;
          }

          const target: EmailSessionRelayTarget = {
            threadId: persistedThreadId,
            toEmail,
            replyMailboxEmail: toNonEmptyString(parsed.replyMailboxEmail) ?? undefined,
            subject: toNonEmptyString(parsed.subject) ?? '',
            sourceMessageId: toNonEmptyString(parsed.sourceMessageId) ?? undefined,
            internetMessageId: toNonEmptyString(parsed.internetMessageId) ?? undefined,
            references: coerceStringArray(parsed.references),
            progressMessages:
              typeof parsed.progressMessages === 'boolean' ? parsed.progressMessages : undefined,
            progressRelayMode:
              parsed.progressRelayMode === 'off' ||
              parsed.progressRelayMode === 'first' ||
              parsed.progressRelayMode === 'all'
                ? parsed.progressRelayMode
                : undefined,
            progressMessageCount:
              typeof parsed.progressMessageCount === 'number' &&
              Number.isFinite(parsed.progressMessageCount)
                ? Math.max(0, Math.floor(parsed.progressMessageCount))
                : undefined,
          };
          const mtimeMs = (await fs.promises.stat(filePath)).mtimeMs;
          const sessionDir = path.join(sessionsDir, sessionEntry);
          const hasPendingApproval = await this.sessionHasPendingToolApproval(sessionDir);
          const existing = latestByThread.get(persistedThreadId);
          if (
            !existing ||
            (hasPendingApproval && !existing.hasPendingApproval) ||
            (hasPendingApproval === existing.hasPendingApproval && existing.mtimeMs <= mtimeMs)
          ) {
            latestByThread.set(persistedThreadId, {
              sessionId: sessionEntry,
              target,
              mtimeMs,
              hasPendingApproval,
            });
          }
        } catch {
          continue;
        }
      }
    }

    for (const [persistedThreadId, entry] of latestByThread.entries()) {
      this.threadToSession.set(persistedThreadId, entry.sessionId);
      this.sessionTargets.set(entry.sessionId, entry.target);
    }

    if (!requestedThreadId) {
      this.persistedThreadIndexLoaded = true;
    } else {
      this.loadedPersistedThreadIds.add(requestedThreadId);
    }
  }

  private async sessionHasPendingToolApproval(sessionDir: string): Promise<boolean> {
    const toolUseDir = path.join(sessionDir, 'tool-use');
    if (!fs.existsSync(toolUseDir)) {
      return false;
    }

    try {
      for (const fileName of await fs.promises.readdir(toolUseDir)) {
        if (!fileName.endsWith('.json')) {
          continue;
        }
        const parsed = JSON.parse(
          await fs.promises.readFile(path.join(toolUseDir, fileName), 'utf8')
        ) as Record<string, any> | null;
        if (!parsed || typeof parsed !== 'object') {
          continue;
        }
        const response =
          parsed.response && typeof parsed.response === 'object'
            ? (parsed.response as Record<string, unknown>)
            : null;
        const metadata =
          parsed.metadata && typeof parsed.metadata === 'object'
            ? (parsed.metadata as Record<string, unknown>)
            : null;
        if (
          response?.status === 'pending_approval' ||
          metadata?.status === 'pending' ||
          metadata?.approvalStatus === 'pending'
        ) {
          return true;
        }
      }
    } catch {
      return false;
    }

    return false;
  }

  private async resolvePersistedSessionForInboundFallback(
    inbound: Partial<Pick<EmailInboundMessage, 'subject' | 'internetMessageId' | 'references'>>
  ): Promise<string | null> {
    const userDataPath =
      this.storageManager && typeof (this.storageManager as any).userDataPath === 'string'
        ? ((this.storageManager as any).userDataPath as string)
        : '';
    if (!userDataPath) {
      return null;
    }

    const agentsDir = path.join(userDataPath, 'agents');
    if (!fs.existsSync(agentsDir)) {
      return null;
    }

    const inboundSubject = normalizeSubjectForReplyMatch(inbound.subject);
    const inboundReferences = new Set(
      [
        toNonEmptyString(inbound.internetMessageId),
        ...coerceStringArray(inbound.references),
      ].filter((entry): entry is string => Boolean(entry))
    );
    let best: { sessionId: string; mtimeMs: number } | null = null;
    let pendingCandidateCount = 0;
    let matchedCandidateCount = 0;

    for (const agentEntry of await fs.promises.readdir(agentsDir)) {
      const sessionsDir = path.join(agentsDir, agentEntry, 'sessions');
      if (!fs.existsSync(sessionsDir)) {
        continue;
      }

      for (const sessionEntry of await fs.promises.readdir(sessionsDir)) {
        const sessionDir = path.join(sessionsDir, sessionEntry);
        const filePath = path.join(sessionDir, EMAIL_RELAY_TARGET_FILENAME);
        if (!fs.existsSync(filePath)) {
          continue;
        }

        try {
          const parsed = JSON.parse(
            await fs.promises.readFile(filePath, 'utf8')
          ) as Partial<EmailSessionRelayTarget>;
          const targetReferences = new Set(
            [
              toNonEmptyString(parsed.internetMessageId),
              ...coerceStringArray(parsed.references),
            ].filter((entry): entry is string => Boolean(entry))
          );
          const hasReferenceMatch =
            inboundReferences.size > 0 &&
            Array.from(inboundReferences).some(reference => targetReferences.has(reference));
          const hasSubjectMatch =
            inboundSubject.length > 0 &&
            inboundSubject === normalizeSubjectForReplyMatch(parsed.subject);
          if (!hasReferenceMatch && !hasSubjectMatch) {
            continue;
          }
          matchedCandidateCount += 1;
          if (!(await this.sessionHasPendingToolApproval(sessionDir))) {
            continue;
          }
          pendingCandidateCount += 1;

          const mtimeMs = (await fs.promises.stat(filePath)).mtimeMs;
          if (!best || best.mtimeMs <= mtimeMs) {
            best = { sessionId: sessionEntry, mtimeMs };
          }
        } catch {
          continue;
        }
      }
    }

    this.appendDebugLog('resolvePersistedSessionForInboundFallback', {
      subject: inbound.subject,
      normalizedSubject: inboundSubject,
      pendingCandidateCount,
      matchedCandidateCount,
      selectedSessionId: best?.sessionId ?? null,
      referencesCount: inbound.references?.length ?? 0,
      hasInternetMessageId: Boolean(inbound.internetMessageId),
    });
    return best?.sessionId ?? null;
  }

  private appendDebugLog(event: string, payload: Record<string, unknown>): void {
    const userDataPath =
      this.storageManager && typeof (this.storageManager as any).userDataPath === 'string'
        ? ((this.storageManager as any).userDataPath as string)
        : '';
    const logFilePath = userDataPath
      ? path.join(userDataPath, 'logs', 'email-relay-debug.log')
      : path.join('/tmp', 'aglit-email-relay-debug.log');
    try {
      fs.mkdirSync(path.dirname(logFilePath), { recursive: true });
      PathManager.rotateInPlaceLogIfOversized(logFilePath);
      fs.appendFileSync(
        logFilePath,
        `${JSON.stringify({ ts: new Date().toISOString(), event, ...payload })}\n`,
        'utf8'
      );
    } catch {
      // Debug logging must never affect email routing.
    }
  }

  private resolveRelayTargetFilePath(sessionId: string, createDirectory: boolean): string | null {
    const sessionDir = this.findSessionDirectory(sessionId, createDirectory);
    if (!sessionDir) {
      return null;
    }
    return path.join(sessionDir, EMAIL_RELAY_TARGET_FILENAME);
  }

  private findSessionDirectory(sessionId: string, createDirectory: boolean): string | null {
    const userDataPath =
      this.storageManager && typeof (this.storageManager as any).userDataPath === 'string'
        ? ((this.storageManager as any).userDataPath as string)
        : '';
    if (!userDataPath) {
      return null;
    }

    const agentsDir = path.join(userDataPath, 'agents');
    if (!fs.existsSync(agentsDir)) {
      return null;
    }

    for (const agentEntry of fs.readdirSync(agentsDir)) {
      const sessionDir = path.join(agentsDir, agentEntry, 'sessions', sessionId);
      if (fs.existsSync(sessionDir)) {
        return sessionDir;
      }
    }

    if (createDirectory) {
      const fallbackDir = path.join(agentsDir, 'root-agent', 'sessions', sessionId);
      try {
        fs.mkdirSync(fallbackDir, { recursive: true });
        return fallbackDir;
      } catch {
        return null;
      }
    }

    return null;
  }

  private deriveRelayTargetFromSessionConfig(sessionId: string): EmailSessionRelayTarget | null {
    const sessionDir = this.findSessionDirectory(sessionId, false);
    if (!sessionDir) {
      return null;
    }

    const sessionConfigPath = path.join(sessionDir, 'session-config.json');
    if (!fs.existsSync(sessionConfigPath)) {
      return null;
    }

    try {
      const parsed = JSON.parse(fs.readFileSync(sessionConfigPath, 'utf8')) as Record<
        string,
        unknown
      >;
      const remoteAuth =
        parsed.remoteAuth && typeof parsed.remoteAuth === 'object'
          ? (parsed.remoteAuth as Record<string, unknown>)
          : null;
      // A remotely authenticated email address identifies the user; it does not
      // authorize an outbound email. Only create a notification relay target
      // after the user explicitly opts in. Inbound-email sessions use their
      // explicitly persisted relay target and remain unaffected.
      if (remoteAuth?.emailNotificationsEnabled !== true) {
        return null;
      }
      const toEmail = normalizeEmailAddress(remoteAuth?.userEmail);
      if (!toEmail) {
        return null;
      }

      const title = toNonEmptyString(parsed.title);
      const subject = title ? `Update from Aglit AI: ${title}` : 'Update from Aglit AI';

      return {
        threadId: `session:${sessionId}`,
        toEmail,
        replyMailboxEmail: undefined,
        subject,
        references: [],
      };
    } catch {
      return null;
    }
  }

  private createAuditRefreshToken(payload: AuditRefreshTokenPayload): string | null {
    const secret = this.getAuditSigningSecret();
    if (!secret) {
      return null;
    }

    const encodedPayload = toBase64UrlBuffer(Buffer.from(JSON.stringify(payload), 'utf8'));
    const signature = crypto.createHmac('sha256', secret).update(encodedPayload).digest();
    return `${encodedPayload}.${toBase64UrlBuffer(signature)}`;
  }

  private getAuditSigningSecret(): Buffer | null {
    const secretPath = this.resolveAuditSecretPath();
    if (!secretPath) {
      return null;
    }

    try {
      if (fs.existsSync(secretPath)) {
        return fs.readFileSync(secretPath);
      }

      fs.mkdirSync(path.dirname(secretPath), { recursive: true });
      const secret = crypto.randomBytes(32);
      fs.writeFileSync(secretPath, secret);
      return secret;
    } catch {
      return null;
    }
  }

  private resolveAuditSecretPath(): string | null {
    const userDataPath =
      this.storageManager && typeof (this.storageManager as any).userDataPath === 'string'
        ? ((this.storageManager as any).userDataPath as string)
        : '';
    if (!userDataPath) {
      return null;
    }
    return path.join(userDataPath, 'security', EMAIL_AUDIT_SECRET_FILENAME);
  }
}
