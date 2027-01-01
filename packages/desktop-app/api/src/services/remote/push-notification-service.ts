import { buildNativeChatSessionLink, buildNativeEmployeeChatLink, isDesktopChatCategory, readChatSessionTarget } from '@aglit-ai/types';
import { employeeStoragePath } from '@aglit-ai/runtime-api/node/identity/installed-employee-identity';
import type { StoredSquadCreationScope } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { resolveCurrentNotificationSessionScope, resolveLocalAttentionOwner } from './notification-session-scope';
import { preparePrivatePushPayload } from './private-push-payload';
import { subscribeMobileSignInNotifications } from './mobile-sign-in-notification';
import { createClarificationNotificationSpec, createRoutedNotificationSpec, createTaskNotificationSpec } from './notification-spec';
import { RemoteSessionService } from './remote-session-service';
import { resolveTrustedNotificationRecipient, type SignInRequester } from './trusted-notification-recipient';
import type {
  ChatAttentionData,
  DeviceRegistrationRequest,
  PushNotificationDeliveryResult,
  PushNotificationActionCredential,
  PushNotificationActionKind,
  PushNotificationPayload,
  PushNotificationService as PushService,
  RegisteredPushDevice,
} from '@aglit-ai/types';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { container, inject, singleton } from 'tsyringe';
import { APP_SCHEME } from '@aglit-ai/runtime-api/node/conversations/app-scheme';
import { getAppBaseUrl, getRemoteInfraConfig } from '../../config/remote-config';
import { FileStorageManager } from '../core/file-storage-manager';
import { PathManager } from '../../utils/path-manager';
import { createDesktopPublicApiClient } from '../../utils/public-api-client';
import { publishChatAttention } from './chat-attention-events';
import { initializeNotificationPresentations, notificationProofAssetUri, persistNotificationPresentation } from './notification-presentation-journal';

const STORAGE_NAMESPACE = 'push-devices';
const NOTIFICATION_ACTION_NAMESPACE = 'notification-actions';
const NOTIFICATION_ACTION_TTL_MS = 24 * 60 * 60 * 1000;
const getNotificationCapabilityBaseUrl = (): string =>
  process.env.AGLIT_NOTIFICATION_CAPABILITY_BASE_URL?.trim() || getAppBaseUrl();
const NOTIFICATION_DEDUPE_NAMESPACE = 'push-notification-dedupe';
const ENCRYPTED_PAYLOAD_ALGORITHM = 'AES-256-GCM' as const;
const AES_GCM_NONCE_LENGTH = 12;
// APNs may deliver later when a phone reconnects; keep encrypted media available.
const ENCRYPTED_NOTIFICATION_ASSET_TTL_MS = 24 * 60 * 60 * 1000;
const ENCRYPTED_NOTIFICATION_ASSET_MAX_BYTES = 8 * 1024 * 1024;
const ENCRYPTED_NOTIFICATION_RELAY_ASSET_MAX_BYTES = 4 * 1024 * 1024;
const ENCRYPTED_NOTIFICATION_RELAY_REQUEST_MAX_BYTES = 8 * 1024 * 1024;
const CLARIFICATION_NOTIFICATION_COOLDOWN_MS = 30 * 60 * 1000;
const APPROVAL_NOTIFICATION_DEDUPE_TTL_MS = 24 * 60 * 60 * 1000;
const TASK_CREATED_NOTIFICATION_DEDUPE_TTL_MS = 24 * 60 * 60 * 1000;
const TODO_COMPLETION_NOTIFICATION_DEDUPE_TTL_MS = 24 * 60 * 60 * 1000;
const SESSION_COMPLETION_NOTIFICATION_DEDUPE_TTL_MS = 24 * 60 * 60 * 1000;
const NOTIFICATION_RECIPIENT_EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/i;
const NOTIFICATION_AUDIT_LOG_MAX_BYTES = 1024 * 1024;
const NOTIFICATION_AUDIT_TEXT_MAX_LENGTH = 500;
const NOTIFICATION_RELAY_TIMEOUT_MS = 15_000;
// The signed relay accepts 50 recipients per request. A squad may contain 100.
const RELAY_RECIPIENT_LIMIT = 50;
type RelayBatch = { emails: string[]; headers?: Record<string, string>; sessionId?: string };

// Keep the worker proof out of URLs, provider payloads and presentation history.
// Separate the starter's delivery from squad authorization and registration failures.
function relayBatches(audience: string[], squad: Set<string>, scope?: StoredSquadCreationScope): RelayBatch[] {
  const batches: RelayBatch[] = [];
  const add = (emails: string[], proof?: StoredSquadCreationScope) => {
    const headers = proof ? { 'x-aglit-squad-proof': Buffer.from(JSON.stringify(proof)).toString('base64url') } : undefined;
    for (let start = 0; start < emails.length; start += RELAY_RECIPIENT_LIMIT) {
      batches.push({ emails: emails.slice(start, start + RELAY_RECIPIENT_LIMIT), headers, sessionId: proof?.sessionId });
    }
  };
  if (scope) {
    add(audience.filter(email => email === scope.ownerEmail), scope);
    add(audience.filter(email => !squad.has(email) && email !== scope.ownerEmail));
    add(audience.filter(email => squad.has(email) && email !== scope.ownerEmail), scope);
  } else add(audience);
  return batches.length ? batches : [{ emails: [] }];
}
// Upper bound only: each push is then fitted to the 4 KB provider limit below.
const NOTIFICATION_PRESENTATION_TEXT_MAX_LENGTH = 1536;
const NATIVE_NOTIFICATION_ACTION_CAPABILITY_KEYS = [
  'notificationActionEndpoint',
  'notificationActionToken',
  'notificationActionIdempotencyKey',
  'notificationActionExpiresAt',
  'notificationActionAllowed',
] as const;

// Native providers limit the entire encrypted envelope to 4KB. Commands belong
// in the approval record/preview; copying them into the push can prevent delivery.
function compactNativeApprovalPayload(
  sensitive: Record<string, unknown>
): Record<string, unknown> {
  const compact = { ...sensitive };
  const reason = [sensitive.approvalRequest, sensitive.toolReason, sensitive.body].find(
    value => typeof value === 'string' && value.trim().length > 0
  ) as string | undefined;
  if (reason) {
    let body = '';
    for (const character of notificationFallbackBody(reason, 'Needs your approval')) {
      if (
        Buffer.byteLength(body + character, 'utf8') >
        NOTIFICATION_PRESENTATION_TEXT_MAX_LENGTH - 3
      ) {
        body += '…';
        break;
      }
      body += character;
    }
    compact.body = body;
  }
  delete compact.toolArgs;
  delete compact.approvalRequest;
  delete compact.toolReason;
  if (compact.approvalImage === compact.proofImageUrl) delete compact.approvalImage;
  // Signed ciphertext owns routing as well as presentation; the relay's outer
  // userInfo is never trusted by native notification/action consumers.
  return compact;
}

function compactSignedNativePayload(
  input: Record<string, unknown>,
  bodyBudget = 512,
  nameBudget = 192,
  keepTodoProof = true
): Record<string, unknown> {
  const compact = { ...input };
  for (const key of ['body', 'title', 'taskName', 'toolName', 'displayName', 'actionLabel']) {
    const value = compact[key];
    if (typeof value !== 'string') continue;
    let result = '';
    const budget = key === 'body' ? bodyBudget : nameBudget;
    for (const character of value) {
      if (Buffer.byteLength(result + character, 'utf8') > budget) { result += '…'; break; }
      result += character;
    }
    compact[key] = result;
  }
  delete compact.toolArgs;
  delete compact.toolReason;
  delete compact.approvalRequest;
  if (typeof compact.imageUrl === 'string') {
    delete compact.approvalImage;
    delete compact.thumbnailUrl;
    // The capability is temporary. A verified todo tap can load the saved
    // proof through the original chat even if iOS skipped the attachment.
    const employeeId = readNotificationString(compact.employeeId);
    const sessionId = readNotificationString(compact.sessionId);
    const todoProof = keepTodoProof && compact.type === 'todo_completed' && employeeId && sessionId
      ? notificationProofAssetUri(compact.proofImageUrl, { employeeId, sessionId })
      : undefined;
    if (todoProof) compact.proofImageUrl = todoProof;
    else delete compact.proofImageUrl;
  }
  return compact;
}


interface EncryptedEnvelope {
  _aglitEncrypted: true;
  algorithm: 'AES-256-GCM';
  nonce: string;
  ciphertext: string;
}

interface EncryptedBlobPayload {
  _aglitEncryptedBlob: true;
  senderPublicKey: string;
  envelope: EncryptedEnvelope;
  mimeType: string;
  fileName: string;
  expiresAt: string;
  authentication?: Record<string, string | number>;
}

interface StoredEncryptedNotificationAsset {
  assetId: string;
  token: string;
  deviceId: string;
  createdAtMs: number;
  expiresAtMs: number;
  payload: EncryptedBlobPayload;
}

interface ResolvedLocalImageSource {
  localPath: string;
  notificationAssetBaseUrl: string;
  notificationAssetRoutingQuery: string;
  fileName: string;
  mimeType: string;
}

interface StoredNotificationDedupe {
  sentAtMs: number;
}
export interface NotificationActionScope {
  employeeId: string;
  sessionId: string;
  taskId?: string;
  todoId?: string;
  deviceId?: string;
  toolExecutionId?: string;
}
interface StoredNotificationActionCredential {
  tokenHash: string;
  idempotencyKey: string;
  allowedActions: PushNotificationActionKind[];
  scope: NotificationActionScope;
  createdAt: string;
  expiresAt: string;
  result?: Record<string, unknown>;
  consumedAt?: string;
}

type NotificationAuditTarget = {
  deviceId: string;
  platform?: string;
  service?: string;
  name?: string;
};

/**
 * Check if we're running in development mode
 */
function isDevMode(): boolean {
  return (
    process.env.NODE_ENV === 'development' ||
    process.env.AGLIT_DEV_MODE === '1' ||
    process.env.AGLIT_USE_SIMCTL_PUSH === '1'
  );
}

export function shouldUseSimulatorPushDelivery(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = os.platform()
): boolean {
  if (platform !== 'darwin') {
    return false;
  }

  const deliveryMode = env.AGLIT_PUSH_DELIVERY_MODE?.trim().toLowerCase();
  return (
    deliveryMode === 'simulator' || deliveryMode === 'simctl' || env.AGLIT_USE_SIMCTL_PUSH === '1'
  );
}

function isProductionPushBaseUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.hostname === 'console.aglit.ai';
  } catch {
    return url.includes('console.aglit.ai');
  }
}

export function stripNotificationMarkdown(message: string): string {
  return message
    .replace(/```(?:[\w-]+)?\s*([\s\S]*?)```/g, '$1')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/!\[([^\]]*)\]\(([^)]+)\)/g, '$1')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1 — $2')
    .replace(/\[([^\]]+)\]\[[^\]]*\]/g, '$1')
    .replace(/^\s{0,3}(?:#{1,6}\s+|>\s?|[-+*]\s+|\d+[.)]\s+)/gm, '')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/__([^_\n]+)__/g, '$1')
    .replace(/~~([^~\n]+)~~/g, '$1')
    .replace(/(^|[\s([{])\*([^*\n]+)\*(?=$|[\s)\]},.!?:;])/gm, '$1$2')
    .replace(/(^|[\s([{])_([^_\n]+)_(?=$|[\s)\]},.!?:;])/gm, '$1$2')
    .replace(/<[^>]+>/g, '')
    .replace(/\\([\\`*_[\]{}()#+\-.!>])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

const INTERNAL_TASK_INSTRUCTION_LINE =
  /^\s*(?:BACKGROUND TASK EXECUTION|PROOF RECOVERY|CLARIFICATION POLICY):[^\r\n]*(?:\r?\n|$)/gim;

/**
 * Remove scheduler-only instructions from text that can reach a human-facing surface.
 * New task runs keep these instructions in hidden session context, but this also protects
 * notifications built from historical timelines and callers running an older generation.
 */
export function stripInternalTaskInstructions(message: string): string {
  return message.replace(INTERNAL_TASK_INSTRUCTION_LINE, '').trim();
}

function notificationFallbackBody(message: string | undefined, fallback: string): string {
  const withoutInternalTaskPreamble =
    typeof message === 'string' ? stripInternalTaskInstructions(message) : message;
  const trimmed =
    typeof withoutInternalTaskPreamble === 'string'
      ? stripNotificationMarkdown(withoutInternalTaskPreamble)
      : '';
  if (!trimmed) {
    return fallback;
  }
  // Keep enough text for an expanded mobile notification while leaving headroom for
  // routing metadata and the encrypted payload inside APNs' 4 KB payload limit.
  const maxLength = NOTIFICATION_PRESENTATION_TEXT_MAX_LENGTH;
  if (trimmed.length <= maxLength) {
    return trimmed;
  }
  return `${trimmed.slice(0, maxLength - 1).trimEnd()}…`;
}

function truncateAuditText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const normalized = value.replace(/\s+/g, ' ').trim();
  if (!normalized) return undefined;
  return normalized.length <= NOTIFICATION_AUDIT_TEXT_MAX_LENGTH
    ? normalized
    : `${normalized.slice(0, NOTIFICATION_AUDIT_TEXT_MAX_LENGTH - 1)}…`;
}

function notificationTaskIdentity(
  ticketId: string | undefined,
  taskName: string | undefined
): string | undefined {
  const normalizedTicketId = ticketId?.trim();
  const normalizedTaskName = taskName?.trim();
  if (normalizedTicketId && normalizedTaskName) {
    return `${normalizedTicketId}: ${normalizedTaskName}`;
  }
  return normalizedTicketId || normalizedTaskName || undefined;
}

function isVagueNotificationReason(message: string | undefined): boolean {
  const normalized = typeof message === 'string' ? message.trim().replace(/\s+/g, ' ') : '';
  return /^(?:because\s+)?(?:placeholder|reason placeholder|cancelled|canceled|cancelled reason|canceled reason|n\/a|na|none|unknown|not applicable|no reason|todo cancelled|todo canceled|other|error)$/i.test(
    normalized
  );
}

// Capture an inline progress image before formatting Markdown as plain text.
// Only accept a relative image from this exact session, never a remote URL,
// another worker's proof, or a file link in a quoted code example.
function inlineNotificationImage(message: string | undefined, employeeId: string, sessionId?: string) {
  if (!sessionId || !message) return;
  const text = stripInternalTaskInstructions(message).replace(/```[\s\S]*?(?:```|$)|`[^`\n]*`/g, '');
  // Prefer embeds. A plain link is eligible only inside this chat's proof folder.
  const links = /(!?)\[[^\]\n]*\]\((\/session-assets\/[\w./-]+\.(?:png|jpe?g|webp|avif|gif))\)/gi;
  const proofRoot = '/session-assets/' + encodeURIComponent(employeeId) + '/' + encodeURIComponent(sessionId) + '/proofs/';
  let linkedProof: string | undefined;
  for (const match of text.matchAll(links)) {
    const path = match[2];
    if (!path || path.includes('/../') || path.includes('/./') ||
        notificationProofAssetUri(path, { employeeId, sessionId }) !== path) continue;
    if (match[1]) return path;
    if (path.startsWith(proofRoot)) linkedProof ??= path;
  }
  return linkedProof;
}

function presentationImage(payload: PushNotificationPayload, sensitive: Record<string, unknown>,
  target: { employeeId: string; sessionId: string }) {
  const data = payload.data as Record<string, unknown> | undefined;
  for (const value of [sensitive.proofImageUrl, sensitive.imageUrl, sensitive.approvalImage,
    payload.imageUrl, data?.proofImageUrl, data?.approvalImage, data?.imageUrl]) {
    const uri = notificationProofAssetUri(value, target);
    if (uri) return uri;
  }
  return inlineNotificationImage(readNotificationString(sensitive.body) || payload.body,
    target.employeeId, target.sessionId);
}

function notificationProofImagePayload(imageUrl: string | undefined): Record<string, string> {
  const trimmed = typeof imageUrl === 'string' ? imageUrl.trim() : '';
  return trimmed ? { imageUrl: trimmed, proofImageUrl: trimmed } : {};
}
function notificationActionCredentialPayload(
  credential: PushNotificationActionCredential
): Record<string, unknown> {
  return {
    notificationActionEndpoint: credential.endpoint,
    notificationActionToken: credential.token,
    notificationActionIdempotencyKey: credential.idempotencyKey,
    notificationActionExpiresAt: credential.expiresAt,
    notificationActionAllowed: credential.allowedActions,
  };
}

function readNotificationString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function normalizeNotificationRecipientEmails(
  value: readonly string[] | null | undefined
): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const unique = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== 'string') {
      continue;
    }
    const normalized = entry.trim().toLowerCase();
    if (!normalized || !NOTIFICATION_RECIPIENT_EMAIL_PATTERN.test(normalized)) {
      continue;
    }
    unique.add(normalized);
  }
  return Array.from(unique);
}

export function resolveNotificationRemoteDeviceId(
  explicitDeviceId?: string | null
): string | undefined {
  const explicit = readNotificationString(explicitDeviceId);
  if (explicit) {
    return explicit;
  }
  const configured =
    readNotificationString(process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID);
  if (configured) {
    return configured;
  }
  return undefined;
}

function buildSessionNotificationDeepLink(
  employeeId: string,
  sessionId: string,
  options: {
    deviceId?: string | null;
    taskId?: string | null;
    ticketId?: string | null;
  } = {}
): string {
  const deviceId = resolveNotificationRemoteDeviceId(options.deviceId);
  const taskId = readNotificationString(options.taskId);
  const ticketId = readNotificationString(options.ticketId);

  const chat = readChatSessionTarget({ employeeId, sessionId, deviceId });
  const url = new URL(chat ? buildNativeChatSessionLink(chat) : buildNativeEmployeeChatLink(employeeId, { sessionId }));
  if (taskId) url.searchParams.set('taskId', taskId);
  if (ticketId) url.searchParams.set('ticketId', ticketId);
  return url.toString();
}


const encryptNotificationPayload = (
  devicePublicKeyBase64: string,
  payload: Record<string, unknown>
): {
  senderPublicKey: string;
  envelope: EncryptedEnvelope;
} => {
  return encryptPayloadWithDevicePublicKey(
    devicePublicKeyBase64,
    Buffer.from(JSON.stringify(payload ?? {}), 'utf8')
  );
};

const encryptPayloadWithDevicePublicKey = (
  devicePublicKeyBase64: string,
  plaintext: Buffer
): { senderPublicKey: string; envelope: EncryptedEnvelope } => {
  const devicePublicKey = crypto.createPublicKey({
    key: Buffer.from(devicePublicKeyBase64, 'base64'),
    format: 'der',
    type: 'spki',
  });

  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
  });
  const publicKeyDer = publicKey.export({ type: 'spki', format: 'der' });
  const privateKeyDer = privateKey.export({ type: 'pkcs8', format: 'der' });

  const senderPrivateKey = crypto.createPrivateKey({
    key: privateKeyDer,
    format: 'der',
    type: 'pkcs8',
  });

  const sharedSecret = crypto.diffieHellman({
    privateKey: senderPrivateKey,
    publicKey: devicePublicKey,
  });

  const aesKey = crypto.createHash('sha256').update(sharedSecret).digest();
  const nonce = crypto.randomBytes(AES_GCM_NONCE_LENGTH);
  const cipher = crypto.createCipheriv(
    ENCRYPTED_PAYLOAD_ALGORITHM,
    aesKey,
    nonce
  ) as crypto.CipherGCM;
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();
  const combined = Buffer.concat([ciphertext, authTag]);

  return {
    senderPublicKey: Buffer.from(publicKeyDer).toString('base64'),
    envelope: {
      _aglitEncrypted: true,
      algorithm: ENCRYPTED_PAYLOAD_ALGORITHM,
      nonce: nonce.toString('base64'),
      ciphertext: combined.toString('base64'),
    },
  };
};

/**
 * Push Notification Service
 *
 * Manages device registration and push notification delivery for mobile clients.
 * Sends notifications via the cloud relay at console.aglit.ai which handles APNs communication.
 *
 * Storage: ~/.aglit-ai/push-devices/{deviceId}.json
 */
@singleton()
export class PushNotificationService {
  private readonly encryptedNotificationAssets = new Map<
    string,
    StoredEncryptedNotificationAsset
  >();
  private lastEncryptedNotificationAssetCleanupMs = 0;
  private readonly recentClarificationNotifications = new Map<string, number>();
  private readonly recentApprovalNotifications = new Map<string, number>();
  private readonly recentTaskCreatedNotifications = new Map<string, number>();
  private readonly recentTodoCompletionNotifications = new Map<string, number>();
  private readonly recentSessionCompletionNotifications = new Map<string, number>();
  private notificationAuditWrite: Promise<void> = Promise.resolve();
  // Preserve the canonical dedupe reservation after durable in-app delivery even
  // when every OS push is disabled/unavailable. Do not report fake push success.
  private readonly persistedAttentionDeliveries = new WeakSet<PushNotificationDeliveryResult[]>();

  /** Durable in-app delivery remains a success when OS push is off or unavailable. */
  wasDeliveredInApp(results: PushNotificationDeliveryResult[]): boolean {
    return this.persistedAttentionDeliveries.has(results);
  }
  private readonly notificationActionExecutions = new Map<
    string,
    Promise<{ result: Record<string, unknown>; idempotent: boolean }>
  >();

  constructor(
    @inject('StorageManager') private storageManager: FileStorageManager,
    @inject(RemoteSessionService) private remoteSessionService: RemoteSessionService
  ) {
    void initializeNotificationPresentations(storageManager).catch(error => {
      console.warn('[PushNotificationService] Notification content import failed:', error);
    });
    console.log('🔔 [PushNotificationService] Initialized');
    subscribeMobileSignInNotifications(remoteSessionService, (payload, sensitive, options) =>
      this.sendToUser(null, payload, sensitive, options), async () => {
      const deviceId = resolveNotificationRemoteDeviceId();
      return deviceId ? resolveLocalAttentionOwner(storageManager, deviceId) : undefined;
    });
  }

  private authenticateNotificationEnvelope(
    encrypted: { senderPublicKey: string; envelope: EncryptedEnvelope },
    device: RegisteredPushDevice,
    sourceDeviceId: string
  ) {
    if (!sourceDeviceId || !device.encryptionPublicKey || !device.userEmail) {
      throw new Error('Notification sender identity is unavailable');
    }
    const authentication = {
      version: 1,
      sourceDeviceId,
      recipientAccountHash: crypto.createHash('sha256').update(device.userEmail.trim().toLowerCase()).digest('hex'),
      recipientKeyFingerprint: crypto.createHash('sha256').update(Buffer.from(device.encryptionPublicKey, 'base64')).digest('hex'),
      createdAt: Date.now(),
      expiresAt: 0,
      messageId: crypto.randomUUID(),
    };
    authentication.expiresAt = authentication.createdAt + ENCRYPTED_NOTIFICATION_ASSET_TTL_MS;
    const canonical = [
      'aglit-notification-v1', authentication.sourceDeviceId,
      authentication.recipientAccountHash, authentication.recipientKeyFingerprint,
      String(authentication.createdAt), String(authentication.expiresAt), authentication.messageId,
      encrypted.senderPublicKey, encrypted.envelope.nonce, encrypted.envelope.ciphertext,
    ].join('\n');
    const signature = crypto.sign('RSA-SHA256', Buffer.from(canonical), {
      key: fs.readFileSync(this.storageManager.getFullFilePath(['app-rsa-key.pem']), 'utf8'),
      padding: crypto.constants.RSA_PKCS1_PADDING,
    }).toString('base64');
    return { ...encrypted, authentication: { ...authentication, signature } };
  }

  public canUseManagedDeviceIdentity(): boolean {
    const deviceId = process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID?.trim();
    if (!deviceId) return false;
    return fs.existsSync(this.storageManager.getFullFilePath(['app-rsa-key.pem']));
  }

  private createManagedDeviceRequestHeaders(
    rawUrl: string,
    method: 'GET' | 'POST',
    body: string,
    deviceId: string
  ): Record<string, string> | null {
    if (!deviceId) return null;
    const keyPath = this.storageManager.getFullFilePath(['app-rsa-key.pem']);
    if (!fs.existsSync(keyPath)) return null;

    const url = new URL(rawUrl);
    const signedPath = `${url.pathname}${url.search}`;
    const timestamp = new Date().toISOString();
    const nonce = crypto.randomUUID();
    const bodySha256 = crypto.createHash('sha256').update(body).digest('hex');
    const canonical = [
      `method=${method}`,
      `path=${signedPath}`,
      `timestamp=${timestamp}`,
      `nonce=${nonce}`,
      `deviceId=${deviceId}`,
      `bodySha256=${bodySha256}`,
    ].join('\n');
    const signature = crypto
      .sign('RSA-SHA256', Buffer.from(canonical, 'utf8'), {
        key: fs.readFileSync(keyPath, 'utf8'),
        padding: crypto.constants.RSA_PKCS1_PADDING,
      })
      .toString('base64url');
    return {
      'x-aglit-device-id': deviceId,
      'x-aglit-request-timestamp': timestamp,
      'x-aglit-request-nonce': nonce,
      'x-aglit-signed-path': signedPath,
      'x-aglit-body-sha256': bodySha256,
      'x-aglit-signature-version': 'v1',
      'x-aglit-signature-algorithm': 'RSA-SHA256',
      'x-aglit-request-signature': signature,
    };
  }

  private createRelayAuthHeaders(
    rawUrl: string,
    method: 'GET' | 'POST',
    body: string,
    accessToken: string | null,
    deviceId: string
  ): Record<string, string> {
    const managedHeaders = this.createManagedDeviceRequestHeaders(rawUrl, method, body, deviceId);
    if (managedHeaders) return managedHeaders;
    const token = accessToken?.trim();
    return token ? { Authorization: `Bearer ${token}` } : {};
  }
  async issueNotificationActionCredential(
    allowedActions: PushNotificationActionKind[],
    scope: NotificationActionScope
  ): Promise<PushNotificationActionCredential> {
    const token = crypto.randomBytes(32).toString('base64url');
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    const idempotencyKey = crypto.randomUUID();
    const expiresAt = new Date(Date.now() + NOTIFICATION_ACTION_TTL_MS).toISOString();
    const stored: StoredNotificationActionCredential = {
      tokenHash,
      idempotencyKey,
      allowedActions: [...new Set(allowedActions)],
      scope,
      createdAt: new Date().toISOString(),
      expiresAt,
    };
    await this.storageManager.put(NOTIFICATION_ACTION_NAMESPACE, tokenHash, stored);
    const endpoint = new URL(
      `${getNotificationCapabilityBaseUrl().replace(/\/+$/, '')}/remote-access/api/notification-actions`
    );
    if (scope.deviceId) endpoint.searchParams.set('deviceId', scope.deviceId);
    return {
      endpoint: endpoint.toString(),
      token,
      idempotencyKey,
      expiresAt,
      allowedActions: stored.allowedActions,
    };
  }

  async executeNotificationAction(
    token: string,
    action: PushNotificationActionKind,
    idempotencyKey: string,
    execute: (scope: NotificationActionScope) => Promise<Record<string, unknown>>
  ): Promise<{ result: Record<string, unknown>; idempotent: boolean }> {
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    const inFlight = this.notificationActionExecutions.get(tokenHash);
    if (inFlight) return { ...(await inFlight), idempotent: true };
    const operation = (async () => {
      const stored = await this.storageManager.get<StoredNotificationActionCredential>(
        NOTIFICATION_ACTION_NAMESPACE,
        tokenHash
      );
      if (!stored || stored.tokenHash !== tokenHash)
        throw new Error('Invalid notification action credential');
      if (stored.idempotencyKey !== idempotencyKey)
        throw new Error('Idempotency key does not match credential');
      if (!stored.allowedActions.includes(action))
        throw new Error('Action is outside credential scope');
      if (stored.result) return { result: stored.result, idempotent: true };
      if (Date.parse(stored.expiresAt) <= Date.now())
        throw new Error('Notification action credential expired');
      const result = await execute(stored.scope);
      await this.storageManager.put(NOTIFICATION_ACTION_NAMESPACE, tokenHash, {
        ...stored,
        result,
        consumedAt: new Date().toISOString(),
      } satisfies StoredNotificationActionCredential);
      return { result, idempotent: false };
    })();
    this.notificationActionExecutions.set(tokenHash, operation);
    try {
      return await operation;
    } finally {
      this.notificationActionExecutions.delete(tokenHash);
    }
  }

  private sanitizeNotificationAuditImage(value: unknown): string | undefined {
    if (typeof value !== 'string' || !value.trim()) return undefined;
    const trimmed = value.trim();
    if (/^data:/i.test(trimmed)) return '[embedded image omitted]';
    try {
      const parsed = new URL(trimmed);
      return `${parsed.origin}${parsed.pathname}`;
    } catch {
      return truncateAuditText(trimmed);
    }
  }

  private enqueueNotificationAudit(params: {
    payload: PushNotificationPayload;
    sensitivePayload?: Record<string, unknown>;
    recipientEmails: string[];
    targets?: NotificationAuditTarget[];
    results: PushNotificationDeliveryResult[];
    mode: 'simulator' | 'relay' | 'blocked';
    error?: string;
  }): void {
    const sensitive = params.sensitivePayload ?? {};
    const data =
      params.payload.data && typeof params.payload.data === 'object' ? params.payload.data : {};
    const title = typeof sensitive.title === 'string' ? sensitive.title : params.payload.title;
    const body = typeof sensitive.body === 'string' ? sensitive.body : params.payload.body;
    const image =
      sensitive.imageUrl ??
      sensitive.proofImageUrl ??
      params.payload.imageUrl ??
      (data as Record<string, unknown>).proofImageUrl;
    const target = readChatSessionTarget(data);
    const eventId = readNotificationString(data.eventId);
    const presentation = target && eventId && params.payload.type !== 'sign_in_requested'
      ? {
          ...target,
          eventId,
          title,
          body,
          imageAssetUri: presentationImage(params.payload, sensitive, target),
        }
      : undefined;
    const record = {
      timestamp: new Date().toISOString(),
      mode: params.mode,
      ...(presentation ? { presentation } : {}),
      recipients:
        params.recipientEmails.length > 0 ? params.recipientEmails : ['authenticated-owner'],
      content: {
        title: truncateAuditText(title),
        body: truncateAuditText(body),
        category: truncateAuditText(params.payload.category),
        imageReference: this.sanitizeNotificationAuditImage(image),
        taskId: truncateAuditText((data as Record<string, unknown>).taskId),
        ticketId: truncateAuditText((data as Record<string, unknown>).ticketId),
        sessionId: truncateAuditText((data as Record<string, unknown>).sessionId),
        remoteDeviceId: truncateAuditText((data as Record<string, unknown>).deviceId),
      },
      targets: (params.targets ?? []).map(target => ({
        deviceId: target.deviceId,
        platform: target.platform,
        service: target.service,
        name: target.name,
      })),
      results: params.results.map(result => ({
        deviceId: result.deviceId,
        success: result.success,
        suppressed: result.suppressed,
        selected: result.selected,
        reason: truncateAuditText(result.reason),
        selectedDeviceId: result.selectedDeviceId,
        error: truncateAuditText(result.error),
      })),
      error: truncateAuditText(params.error),
    };
    void persistNotificationPresentation(this.storageManager, record).catch(error => {
      console.warn('[PushNotificationService] Failed to persist notification content:', error);
    });
    void this.appendNotificationAuditRecord(record).catch(error => {
      console.warn('[PushNotificationService] Failed to append notification audit log:', error);
    });
  }

  private appendNotificationAuditRecord(record: Record<string, unknown>): Promise<void> {
    this.notificationAuditWrite = this.notificationAuditWrite
      .catch(() => undefined)
      .then(async () => {
        const logDirectory = PathManager.getHelperLogDirectory();
        const logPath = path.join(logDirectory, 'notification-delivery.jsonl');
        await fs.promises.mkdir(logDirectory, { recursive: true });
        const size = await fs.promises
          .stat(logPath)
          .then(stat => stat.size)
          .catch(() => 0);
        if (size >= NOTIFICATION_AUDIT_LOG_MAX_BYTES) {
          await fs.promises.rename(logPath, `${logPath}.1`).catch(() => undefined);
        }
        await fs.promises.appendFile(logPath, `${JSON.stringify(record)}\n`, 'utf8');
      });
    return this.notificationAuditWrite;
  }

  private notificationDedupeStorageKey(kind: string, value: string): string {
    return `${kind}-${crypto.createHash('sha256').update(value).digest('hex')}`;
  }

  private notificationDedupeLockPath(storageKey: string): string {
    return this.storageManager.getFullFilePath(
      ['locks', 'push-notification-dedupe', `${storageKey}.lock`],
      { ensureParent: true }
    );
  }

  private async claimNotificationDedupeLock(
    storageKey: string,
    now: number,
    ttlMs: number
  ): Promise<boolean> {
    const lockPath = this.notificationDedupeLockPath(storageKey);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const handle = await fs.promises.open(lockPath, 'wx');
        try {
          await handle.writeFile(JSON.stringify({ claimedAtMs: now }), 'utf8');
        } finally {
          await handle.close();
        }
        return true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code !== 'EEXIST') {
          throw error;
        }
        const stat = await fs.promises.stat(lockPath).catch(() => null);
        if (stat && now - stat.mtimeMs < ttlMs) {
          return false;
        }
        await fs.promises.rm(lockPath, { force: true }).catch(() => undefined);
      }
    }
    return false;
  }

  private async reserveNotificationDedupe(
    kind: string,
    value: string,
    ttlMs: number,
    cache: Map<string, number>
  ): Promise<{ reserved: boolean; storageKey: string }> {
    const now = Date.now();
    const storageKey = this.notificationDedupeStorageKey(kind, value);
    const cachedAt = cache.get(storageKey);
    if (cachedAt !== undefined && now - cachedAt < ttlMs) {
      return { reserved: false, storageKey };
    }

    // Reserve in memory before the persistent read so concurrent callers in this
    // process cannot both observe an empty durable record and send duplicates.
    cache.set(storageKey, now);
    const persisted = await this.storageManager
      .get<StoredNotificationDedupe>(NOTIFICATION_DEDUPE_NAMESPACE, storageKey)
      .catch(() => null);
    if (persisted?.sentAtMs && now - persisted.sentAtMs < ttlMs) {
      cache.set(storageKey, persisted.sentAtMs);
      return { reserved: false, storageKey };
    }

    let claimed = false;
    try {
      claimed = await this.claimNotificationDedupeLock(storageKey, now, ttlMs);
    } catch (error) {
      cache.delete(storageKey);
      console.warn('[PushNotificationService] Failed to claim notification dedupe:', error);
      return { reserved: false, storageKey };
    }
    if (!claimed) {
      cache.delete(storageKey);
      return { reserved: false, storageKey };
    }

    await this.storageManager
      .put(NOTIFICATION_DEDUPE_NAMESPACE, storageKey, { sentAtMs: now })
      .catch(error => {
        console.warn('[PushNotificationService] Failed to persist notification dedupe:', error);
      });
    return { reserved: true, storageKey };
  }

  private async releaseNotificationDedupe(
    storageKey: string,
    cache: Map<string, number>
  ): Promise<void> {
    cache.delete(storageKey);
    await fs.promises
      .rm(this.notificationDedupeLockPath(storageKey), { force: true })
      .catch(() => undefined);
    await this.storageManager
      .delete(NOTIFICATION_DEDUPE_NAMESPACE, storageKey)
      .catch(() => undefined);
  }

  private encryptedNotificationAssetDirectory(): string {
    return path.join(PathManager.getUserDataPath(), 'notification-assets');
  }

  private encryptedNotificationAssetPath(assetId: string): string | null {
    // Asset IDs are generated UUIDs. Reject path components before touching disk.
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(assetId)
      ? path.join(this.encryptedNotificationAssetDirectory(), `${assetId}.json`)
      : null;
  }

  private cleanupExpiredEncryptedNotificationAssets(now = Date.now()): void {
    for (const [assetId, entry] of this.encryptedNotificationAssets.entries()) {
      if (entry.expiresAtMs <= now) {
        this.encryptedNotificationAssets.delete(assetId);
      }
    }
    if (now - this.lastEncryptedNotificationAssetCleanupMs < ENCRYPTED_NOTIFICATION_ASSET_TTL_MS) {
      return;
    }
    this.lastEncryptedNotificationAssetCleanupMs = now;
    const directory = this.encryptedNotificationAssetDirectory();
    try {
      for (const fileName of fs.readdirSync(directory)) {
        if (!/^[0-9a-f-]{36}\.json$/i.test(fileName)) continue;
        const filePath = path.join(directory, fileName);
        try {
          const entry = JSON.parse(
            fs.readFileSync(filePath, 'utf8')
          ) as StoredEncryptedNotificationAsset;
          if (entry.expiresAtMs <= now) fs.rmSync(filePath, { force: true });
        } catch {
          // An interrupted or malformed write must not keep serving an asset.
          fs.rmSync(filePath, { force: true });
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.warn(
          '[PushNotificationService] Failed to clean encrypted notification assets:',
          error
        );
      }
    }
  }

  private isTimingSafeTokenMatch(expected: string, provided: string): boolean {
    const expectedBuffer = Buffer.from(expected, 'utf8');
    const providedBuffer = Buffer.from(provided, 'utf8');
    if (expectedBuffer.length !== providedBuffer.length) {
      return false;
    }
    return crypto.timingSafeEqual(expectedBuffer, providedBuffer);
  }

  private resolveMimeType(filePath: string): string {
    const ext = path.extname(filePath).toLowerCase();
    switch (ext) {
      case '.png':
        return 'image/png';
      case '.jpg':
      case '.jpeg':
        return 'image/jpeg';
      case '.gif':
        return 'image/gif';
      case '.webp':
        return 'image/webp';
      default:
        return 'application/octet-stream';
    }
  }

  private resolveLocalImageSource(
    imageUrl: string,
    routing?: { deviceId?: string }
  ): ResolvedLocalImageSource | null {
    try {
      const normalizedImageUrl = imageUrl.trim();
      const parsed = normalizedImageUrl.startsWith('/session-assets/')
        ? new URL(`/remote-access/api${normalizedImageUrl}`, getAppBaseUrl())
        : new URL(normalizedImageUrl);
      if (normalizedImageUrl.startsWith('/session-assets/')) {
        if (routing?.deviceId) parsed.searchParams.set('deviceId', routing.deviceId);
      }
      const segments = parsed.pathname.split('/').filter(Boolean);
      const sessionAssetsIndex = segments.indexOf('session-assets');
      if (sessionAssetsIndex === -1 || segments.length < sessionAssetsIndex + 4) {
        return null;
      }

      const scopeSegment = decodeURIComponent(segments[sessionAssetsIndex + 1]);
      const sessionId = decodeURIComponent(segments[sessionAssetsIndex + 2]);
      const isScopedSessionAsset = scopeSegment === 'sessions';
      const restSegments = segments
        .slice(sessionAssetsIndex + 3)
        .map(segment => decodeURIComponent(segment));
      if (
        restSegments.length === 0 ||
        restSegments.some(segment => !segment || segment === '.' || segment === '..')
      ) {
        return null;
      }

      const sessionRoot = isScopedSessionAsset
        ? this.storageManager.getFullFilePath(['sessions', sessionId], {
            ensureDirectory: false,
          })
        : employeeStoragePath(PathManager.getUserDataPath(), scopeSegment, 'sessions', sessionId);
      const localPath = path.resolve(sessionRoot, ...restSegments);
      if (!localPath.startsWith(`${path.resolve(sessionRoot)}${path.sep}`)) {
        return null;
      }
      if (!fs.existsSync(localPath)) {
        console.warn(
          `🔔 [PushNotificationService] Local notification image file missing: ${localPath}`
        );
        return null;
      }

      return {
        localPath,
        // Preserve any public proxy prefix before /session-assets. The stable
        // Anywhere Access route exposes desktop endpoints below that same
        // prefix (for example /remote-access/notification-assets). Dropping it
        // produces a valid-looking URL that returns the web application shell
        // instead of the encrypted attachment blob on physical devices.
        notificationAssetBaseUrl: `${parsed.origin}/${segments
          .slice(0, sessionAssetsIndex)
          .map(segment => encodeURIComponent(decodeURIComponent(segment)))
          .join('/')}`.replace(/\/$/, ''),
        notificationAssetRoutingQuery: (() => {
          const routing = new URLSearchParams();
          for (const key of ['deviceId']) {
            const value = parsed.searchParams.get(key)?.trim();
            if (value) routing.set(key, value);
          }
          return routing.toString();
        })(),
        fileName: path.basename(localPath) || 'proof-image',
        mimeType: this.resolveMimeType(localPath),
      };
    } catch {
      return null;
    }
  }

  private createEncryptedNotificationImageUrl(
    device: RegisteredPushDevice,
    localSource: ResolvedLocalImageSource,
    sourceDeviceId: string
  ): string | null {
    if (!device.encryptionPublicKey) {
      return null;
    }

    let plaintext: Buffer;
    try {
      plaintext = fs.readFileSync(localSource.localPath);
    } catch (error) {
      console.warn(
        `🔔 [PushNotificationService] Failed to read notification image ${localSource.localPath}:`,
        error
      );
      return null;
    }

    if (
      plaintext.byteLength === 0 ||
      plaintext.byteLength > ENCRYPTED_NOTIFICATION_ASSET_MAX_BYTES
    ) {
      console.warn(
        `🔔 [PushNotificationService] Notification image size is invalid (${plaintext.byteLength} bytes): ${localSource.localPath}`
      );
      return null;
    }

    const encrypted = this.authenticateNotificationEnvelope(
      encryptPayloadWithDevicePublicKey(device.encryptionPublicKey, plaintext), device, sourceDeviceId
    );
    const createdAtMs = Date.now();
    const expiresAtMs = createdAtMs + ENCRYPTED_NOTIFICATION_ASSET_TTL_MS;
    const assetId = crypto.randomUUID();
    const token = crypto.randomBytes(24).toString('base64url');
    const payload: EncryptedBlobPayload = {
      _aglitEncryptedBlob: true,
      senderPublicKey: encrypted.senderPublicKey,
      envelope: encrypted.envelope,
      authentication: encrypted.authentication,
      mimeType: localSource.mimeType,
      // The extension selects the attachment type from mimeType. Do not expose
      // the original local basename to the relay or notification provider.
      fileName: 'notification-image',
      expiresAt: new Date(expiresAtMs).toISOString(),
    };

    const entry: StoredEncryptedNotificationAsset = {
      assetId,
      token,
      deviceId: device.deviceId,
      createdAtMs,
      expiresAtMs,
      payload,
    };
    // The push can be emitted by a draining generation while the capability
    // request reaches its successor. Both generations share this user-data path.
    const assetPath = this.encryptedNotificationAssetPath(assetId)!;
    const temporaryPath = `${assetPath}.${process.pid}.tmp`;
    try {
      fs.mkdirSync(path.dirname(assetPath), { recursive: true, mode: 0o700 });
      fs.writeFileSync(temporaryPath, JSON.stringify(entry), { mode: 0o600 });
      fs.renameSync(temporaryPath, assetPath);
    } catch (error) {
      fs.rmSync(temporaryPath, { force: true });
      console.warn(
        '[PushNotificationService] Failed to persist encrypted notification asset:',
        error
      );
      return null;
    }
    this.encryptedNotificationAssets.set(assetId, entry);
    this.cleanupExpiredEncryptedNotificationAssets(createdAtMs);

    const query = new URLSearchParams(localSource.notificationAssetRoutingQuery);
    query.set('token', token);
    return `${getNotificationCapabilityBaseUrl().replace(/\/+$/, '')}/remote-access/api/notification-assets/${encodeURIComponent(assetId)}?${query.toString()}`;
  }

  public getEncryptedNotificationAsset(
    assetId: string,
    token: string
  ): EncryptedBlobPayload | null {
    this.cleanupExpiredEncryptedNotificationAssets();
    const assetPath = this.encryptedNotificationAssetPath(assetId);
    if (!assetPath) return null;
    let entry = this.encryptedNotificationAssets.get(assetId);
    if (!entry) {
      try {
        entry = JSON.parse(fs.readFileSync(assetPath, 'utf8')) as StoredEncryptedNotificationAsset;
      } catch {
        return null;
      }
    }
    if (entry.assetId !== assetId || entry.expiresAtMs <= Date.now()) {
      this.encryptedNotificationAssets.delete(assetId);
      fs.rmSync(assetPath, { force: true });
      return null;
    }
    if (!this.isTimingSafeTokenMatch(entry.token, token)) {
      return null;
    }
    return entry.payload;
  }

  /**
   * Generate a unique device ID
   */
  private generateDeviceId(): string {
    return `device_${crypto.randomBytes(16).toString('hex')}`;
  }

  /**
   * Register a device for push notifications
   */
  async registerDevice(
    userEmail: string,
    request: DeviceRegistrationRequest
  ): Promise<{ success: boolean; deviceId?: string; error?: string }> {
    try {
      console.log(`🔔 [PushNotificationService] Registering device for user: ${userEmail}`);

      // Check if device with same push token already exists
      const existingDevice = await this.findDeviceByPushToken(request.pushToken);
      if (existingDevice) {
        // Update existing device
        const updatedDevice: RegisteredPushDevice = {
          ...existingDevice,
          userEmail,
          service: request.service ?? existingDevice.service,
          deviceLabel: request.deviceLabel,
          deviceFingerprint: request.deviceFingerprint ?? existingDevice.deviceFingerprint,
          encryptionPublicKey:
            request.encryptionPublicKey ?? existingDevice.encryptionPublicKey ?? null,
          webPushKeys: request.webPushKeys ?? existingDevice.webPushKeys ?? null,
          appVersion: request.appVersion ?? existingDevice.appVersion,
          osVersion: request.osVersion ?? existingDevice.osVersion,
          updatedAt: new Date().toISOString(),
          status: 'active',
        };

        await this.storageManager.put(STORAGE_NAMESPACE, existingDevice.deviceId, updatedDevice);
        console.log(
          `🔔 [PushNotificationService] Updated existing device: ${existingDevice.deviceId}`
        );

        return { success: true, deviceId: existingDevice.deviceId };
      }

      // Create new device registration
      const deviceId = this.generateDeviceId();
      const now = new Date().toISOString();

      // Infer service from platform if not provided
      const service: PushService =
        request.service ??
        (request.platform === 'ios' ? 'apns' : request.platform === 'web' ? 'webpush' : 'fcm');

      const device: RegisteredPushDevice = {
        deviceId,
        userEmail,
        pushToken: request.pushToken,
        platform: request.platform,
        service,
        deviceLabel: request.deviceLabel,
        deviceFingerprint: request.deviceFingerprint ?? null,
        encryptionPublicKey: request.encryptionPublicKey ?? null,
        webPushKeys: request.webPushKeys ?? null,
        appVersion: request.appVersion ?? null,
        osVersion: request.osVersion ?? null,
        createdAt: now,
        updatedAt: now,
        lastNotificationAt: null,
        status: 'active',
      };

      await this.storageManager.put(STORAGE_NAMESPACE, deviceId, device);
      console.log(`🔔 [PushNotificationService] Registered new device: ${deviceId}`);

      return { success: true, deviceId };
    } catch (error) {
      console.error('❌ [PushNotificationService] Failed to register device:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to register device',
      };
    }
  }

  /**
   * Unregister a device
   */
  async unregisterDevice(
    userEmail: string,
    deviceId: string
  ): Promise<{ success: boolean; error?: string }> {
    try {
      console.log(
        `🔔 [PushNotificationService] Unregistering device ${deviceId} for user: ${userEmail}`
      );

      const device = await this.storageManager.get<RegisteredPushDevice>(
        STORAGE_NAMESPACE,
        deviceId
      );

      if (!device) {
        return { success: false, error: 'Device not found' };
      }

      // Verify ownership
      if (device.userEmail !== userEmail) {
        console.warn(
          `🚫 [PushNotificationService] User ${userEmail} attempted to unregister device owned by ${device.userEmail}`
        );
        return { success: false, error: 'Unauthorized' };
      }

      await this.storageManager.delete(STORAGE_NAMESPACE, deviceId);
      console.log(`🔔 [PushNotificationService] Unregistered device: ${deviceId}`);

      return { success: true };
    } catch (error) {
      console.error('❌ [PushNotificationService] Failed to unregister device:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to unregister device',
      };
    }
  }

  /**
   * Get all devices for a user
   */
  async getUserDevices(userEmail: string): Promise<RegisteredPushDevice[]> {
    try {
      const allDeviceIds = await this.storageManager.list(STORAGE_NAMESPACE);
      const devices: RegisteredPushDevice[] = [];

      for (const deviceId of allDeviceIds) {
        const device = await this.storageManager.get<RegisteredPushDevice>(
          STORAGE_NAMESPACE,
          deviceId
        );
        if (device && device.userEmail === userEmail && device.status === 'active') {
          devices.push(device);
        }
      }

      return devices;
    } catch (error) {
      console.error('❌ [PushNotificationService] Failed to get user devices:', error);
      return [];
    }
  }

  /**
   * Find a device by push token
   */
  private async findDeviceByPushToken(pushToken: string): Promise<RegisteredPushDevice | null> {
    try {
      const allDeviceIds = await this.storageManager.list(STORAGE_NAMESPACE);

      for (const deviceId of allDeviceIds) {
        const device = await this.storageManager.get<RegisteredPushDevice>(
          STORAGE_NAMESPACE,
          deviceId
        );
        if (device && device.pushToken === pushToken) {
          return device;
        }
      }

      return null;
    } catch (error) {
      console.error('❌ [PushNotificationService] Failed to find device by push token:', error);
      return null;
    }
  }

  /** Broadcast authenticated attention to connected clients. */
  private async sessionRelayAudience(employeeId: string, sessionId: string) {
    const squad = new Set<string>();
    let proof: StoredSquadCreationScope | undefined;
    const session = await resolveCurrentNotificationSessionScope(this.storageManager, employeeId, sessionId,
      undefined, (scope, emails) => {
        proof = scope;
        for (const email of emails) squad.add(email);
      });
    return {
      emails: session.allowedNotificationRecipientEmails,
      batches: (emails: string[]) => relayBatches(emails, squad, proof),
    };
  }

  async publishInAppAttention(
    payload: PushNotificationPayload,
    recipientEmails: readonly string[],
    sensitivePayload?: Record<string, unknown>,
    preparedBatches?: readonly RelayBatch[]
  ): Promise<ChatAttentionData | null> {
    const attention = await publishChatAttention(payload, sensitivePayload, recipientEmails);
    // Only actual push requests carry prepared batches. In-app-only events
    // (including opening a chat window) must never become OS notifications.
    const category = payload.data?.preferenceCategory;
    const desktopCategory = preparedBatches && isDesktopChatCategory(category) ? category : undefined;
    const target = readChatSessionTarget(payload.data ?? {});
    const route = attention ?? (desktopCategory && target && payload.data?.eventId ? {
      ...target, eventId: payload.data.eventId, createdAt: payload.data.createdAt || new Date().toISOString(),
      attentionKind: 'open_window' as const,
    } : null);
    if (route && recipientEmails.length) {
      // Commit private contents before account history can make this event visible.
      await persistNotificationPresentation(this.storageManager, {
        mode: 'relay', timestamp: route.createdAt,
        recipients: [...recipientEmails],
        presentation: {
          ...route,
          imageAssetUri: attention?.imageAssetUri ?? presentationImage(payload, sensitivePayload ?? {}, route),
          title: attention?.title || (typeof sensitivePayload?.title === 'string' && sensitivePayload.title.trim()) || payload.title,
          body: attention?.body || (typeof sensitivePayload?.body === 'string' && sensitivePayload.body.trim()) || payload.body,
        },
      });
      try {
        const { RemoteAccessService } = await import('./remote-access-service');
        const sourceDeviceId = await container.resolve(RemoteAccessService).getRegisteredDeviceId();
        if (sourceDeviceId !== route.deviceId) throw new Error('Attention source device differs');
        const client = createDesktopPublicApiClient();
        // Never relay conversation text, titles, asset URLs or action credentials.
        const { employeeId, sessionId, deviceId, eventId, createdAt, attentionKind } = route;
        const batches = preparedBatches ?? (await this.sessionRelayAudience(employeeId, sessionId)).batches([...recipientEmails]);
        for (const batch of batches) {
          const input = {
            recipientEmails: batch.emails,
            attention: { employeeId, sessionId, deviceId, eventId, createdAt, attentionKind },
          };
          const url = client.resolveUrl('/users/me/push/attention', input);
          const post = (body: string) => fetch(url, {
            method: 'POST', body, signal: AbortSignal.timeout(NOTIFICATION_RELAY_TIMEOUT_MS),
            headers: { 'Content-Type': 'application/json',
              ...batch.headers, ...this.createRelayAuthHeaders(url, 'POST', body, null, sourceDeviceId) },
          });
          let response = await post(JSON.stringify(desktopCategory
            ? { ...input, desktopCategory, desktopOnly: !attention } : input));
          // Older servers reject unknown fields before publishing anything.
          if (response.status === 400 && desktopCategory && attention) {
            await response.body?.cancel();
            response = await post(JSON.stringify(input));
          }
          if (!response.ok) {
            // The gateway answers with a short fixed reason; without it a refusal cannot be told apart.
            const refusal = await response.json().catch(() => null) as { error?: unknown } | null;
            console.warn('[PushNotificationService] Account attention refused', {
              status: response.status,
              reason: typeof refusal?.error === 'string' ? refusal.error.slice(0, 120) : 'unknown',
              deviceId, employeeId, sessionId, attentionKind,
              recipients: batch.emails.length, squadProof: Boolean(batch.headers?.['x-aglit-squad-proof']),
            });
          }
        }
      } catch (error) {
        // Preserve selected-device delivery if the account-wide transport is unavailable.
        console.warn('[PushNotificationService] Account attention unavailable:', error);
      }
    }
    return attention;
  }

  /**
   * Send a push notification to all of a user's devices
   *
   * Native delivery uses endpoint-enrolled keys and signed recipient ciphertext.
   * Simulator delivery is unsupported and returns an explicit failure.
   *
   * In production, calls the cloud /me/push/send endpoint which authenticates
   * via access token, reads device tokens from KV storage, and sends via APNs.
   */
  async sendToUser(
    accessToken: string | null,
    payload: PushNotificationPayload,
    sensitivePayload?: Record<string, unknown>,
    options?: { recipientEmails?: string[]; shouldDeliver?: () => boolean; excludeRequester?: SignInRequester }
  ): Promise<PushNotificationDeliveryResult[]> {
    if (options?.shouldDeliver && !options.shouldDeliver()) return [];
    // This is the last shared boundary before simulator, web push, APNs and audit delivery.
    // Sanitize presentation fields even when a caller bypasses the higher-level helpers.
    payload = {
      ...payload,
      title: notificationFallbackBody(payload.title, 'Aglit AI'),
      body: notificationFallbackBody(payload.body, 'Open Aglit AI for details'),
    };
    if (sensitivePayload) {
      sensitivePayload = {
        ...sensitivePayload,
        ...(typeof sensitivePayload.title === 'string'
          ? {
              title: notificationFallbackBody(sensitivePayload.title, 'Aglit AI'),
            }
          : {}),
        ...(typeof sensitivePayload.body === 'string'
          ? {
              body: notificationFallbackBody(sensitivePayload.body, 'Open Aglit AI for details'),
            }
          : {}),
      };
    }
    // Retired native action credentials must not reach in-app attention or audit.
    // Keep category/actionable so the verified in-app approval flow still works.
    if (payload.data) payload.data = { ...payload.data };
    for (const key of NATIVE_NOTIFICATION_ACTION_CAPABILITY_KEYS) {
      delete (payload as unknown as Record<string, unknown>)[key];
      if (payload.data) delete payload.data[key];
      if (sensitivePayload) delete sensitivePayload[key];
    }
    const results: PushNotificationDeliveryResult[] = [];
    const sensitiveRecipientEmails =
      sensitivePayload && typeof sensitivePayload === 'object'
        ? (
            sensitivePayload as {
              allowedNotificationRecipientEmails?: string[];
            }
          ).allowedNotificationRecipientEmails
        : undefined;
    const payloadRecipientEmails =
      payload.data && typeof payload.data === 'object'
        ? (payload.data as { allowedNotificationRecipientEmails?: string[] })
            .allowedNotificationRecipientEmails
        : undefined;
    const attentionIdentity = { ...payload.data, ...sensitivePayload } as Record<string, unknown>;
    const relay = typeof attentionIdentity.employeeId === 'string' &&
      typeof attentionIdentity.sessionId === 'string'
      ? await this.sessionRelayAudience(attentionIdentity.employeeId, attentionIdentity.sessionId)
      : undefined;
    const sessionAudience = relay?.emails;
    const explicitAudience = sessionAudience ?? options?.recipientEmails ?? sensitiveRecipientEmails ?? payloadRecipientEmails;
    const localDeviceId = resolveNotificationRemoteDeviceId(
      typeof attentionIdentity.deviceId === 'string' ? attentionIdentity.deviceId : undefined
    );
    const localOwner = !explicitAudience && localDeviceId
      ? await resolveLocalAttentionOwner(this.storageManager, localDeviceId)
      : undefined;
    const recipientEmails = normalizeNotificationRecipientEmails(
      explicitAudience ?? (localOwner ? [localOwner] : [])
    );
    if (sessionAudience && recipientEmails.length === 0) {
      console.warn('[PushNotifications] Suppressed attention with unresolved task participants');
      return [];
    }
    if (sessionAudience) {
      payload = { ...payload, data: { ...payload.data, allowedNotificationRecipientEmails: recipientEmails } };
      if (sensitivePayload) sensitivePayload = { ...sensitivePayload, allowedNotificationRecipientEmails: recipientEmails };
    }
    if (readChatSessionTarget(payload.data ?? {}) &&
        (typeof payload.data?.eventId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(payload.data.eventId))) {
      payload = { ...payload, data: { ...payload.data, eventId: crypto.randomUUID() } };
    }
    // In-app attention is independent of OS push subscription/preferences. Keep
    // those policies in the unchanged relay path below, not on the chat stream.
    const batches = relay ? relay.batches(recipientEmails) : relayBatches(recipientEmails, new Set());
    const attention = await this.publishInAppAttention(payload, recipientEmails, sensitivePayload, batches);
    if (attention) {
      payload = {
        ...payload,
        data: {
          ...payload.data,
          eventId: attention.eventId,
          createdAt: attention.createdAt,
        },
      };
    }
    // One event and one presentation journal audience, even for overlapping squads.
    for (const batch of batches) {
      const delivery = await this.deliverNativeBatch(accessToken, payload, sensitivePayload, batch, recipientEmails, options);
      results.push(...delivery);
    }
    if (attention) this.persistedAttentionDeliveries.add(results);
    return results;
  }

  private async deliverNativeBatch(
    accessToken: string | null, payload: PushNotificationPayload, sensitivePayload: Record<string, unknown> | undefined,
    batch: RelayBatch, audience: string[],
    options?: { shouldDeliver?: () => boolean; excludeRequester?: SignInRequester }
  ): Promise<PushNotificationDeliveryResult[]> {
    const results: PushNotificationDeliveryResult[] = [];
    const recipientEmails = batch.emails;
    if (audience.length > recipientEmails.length) {
      payload = { ...payload, data: { ...payload.data, allowedNotificationRecipientEmails: recipientEmails } };
      if (sensitivePayload) sensitivePayload = { ...sensitivePayload, allowedNotificationRecipientEmails: recipientEmails };
    }
    let auditTargets: NotificationAuditTarget[] = [];
    const auditAndReturn = (
      deliveryResults: PushNotificationDeliveryResult[],
      mode: 'simulator' | 'relay' | 'blocked',
      error?: string
    ): PushNotificationDeliveryResult[] => {
      this.enqueueNotificationAudit({
        payload,
        sensitivePayload,
        recipientEmails: audience,
        targets:
          auditTargets.length > 0
            ? auditTargets
            : deliveryResults.map(result => ({ deviceId: result.deviceId })),
        results: deliveryResults,
        mode,
        error,
      });
      return deliveryResults;
    };

    // Native delivery requires an endpoint-enrolled physical installation. Never
    // send the construction-only envelope through a simulator or plaintext fallback.
    if (shouldUseSimulatorPushDelivery()) {
      return auditAndReturn([{
        deviceId: 'native-enrollment-required',
        success: false,
        error: 'Signed notification delivery requires an enrolled physical device',
        timestamp: new Date().toISOString(),
      }], 'blocked', 'native_signed_notification_enrollment_required');
    }

    try {
      const config = getRemoteInfraConfig();
      const pushSendBaseUrl = process.env.AGLIT_PUSH_RELAY_URL || config.managementApiUrl;
      if (
        isDevMode() &&
        isProductionPushBaseUrl(pushSendBaseUrl) &&
        process.env.AGLIT_ALLOW_PROD_PUSH_IN_DEV !== '1'
      ) {
        const error =
          'Refusing to send push notifications to production from development. Set AGLIT_ALLOW_PROD_PUSH_IN_DEV=1 to override.';
        console.error(`❌ [PushNotificationService] ${error} base=${pushSendBaseUrl}`);
        return auditAndReturn(
          [
            {
              deviceId: 'push-base-guard',
              success: false,
              error,
              timestamp: new Date().toISOString(),
            },
          ],
          'blocked',
          error
        );
      }
      // Registration is authoritative for native and source profiles alike.
      // Environment-only IDs omit signed authentication on ordinary Dev installs.
      const { RemoteAccessService } = await import('./remote-access-service');
      const sourceDeviceId = await container.resolve(RemoteAccessService).getRegisteredDeviceId();
      const pushRelayClient = createDesktopPublicApiClient(pushSendBaseUrl);
      // Todo completion awaits delivery. Bound discovery and sending together so
      // an unavailable relay cannot hold an already persisted completion open.
      const relaySignal = AbortSignal.timeout(NOTIFICATION_RELAY_TIMEOUT_MS);
      const devicesUrl = new URL(pushRelayClient.resolveUrl('/users/me/push/devices', {}));
      if (batch.sessionId) devicesUrl.searchParams.set('squadSessionId', batch.sessionId);
      for (const recipientEmail of recipientEmails) {
        devicesUrl.searchParams.append('recipientEmail', recipientEmail);
      }
      const sendUrl = pushRelayClient.resolveUrl('/users/me/push/send', {});

      console.log(`🔔 [PushNotificationService] Sending notification via ${sendUrl}`);

      // The relay supplies delivery addresses, not encryption authority. Preserve
      // private content locally and encrypt only to endpoint-enrolled recipients.
      const prepared = preparePrivatePushPayload(payload, sensitivePayload);
      payload = prepared.outer;
      // OS notification actions sent reply text through a relay capability.
      // The app's existing verified remote channel owns those actions now.
      sensitivePayload = { ...prepared.sensitive, actionable: false };
      const deliverySensitivePayload = sensitivePayload;
      for (const key of ['category', 'categoryId', ...NATIVE_NOTIFICATION_ACTION_CAPABILITY_KEYS]) {
        delete sensitivePayload[key];
      }
      let perDevicePayloads: Array<{ deviceId: string; payload: PushNotificationPayload }>;
      const relayEncryptedAssets: Array<{ assetId: string; token: string; blob: EncryptedBlobPayload }> = [];
      let relayEncryptedAssetsBytes = 0;

      {
        const devicesResponse = await fetch(devicesUrl.toString(), {
          method: 'GET',
          signal: relaySignal,
          headers: { ...batch.headers, ...this.createRelayAuthHeaders(devicesUrl.toString(), 'GET', '', accessToken, sourceDeviceId) },
        });

        if (!devicesResponse.ok) {
          const errorBody = await devicesResponse.json().catch(() => ({}));
          const errorMessage =
            (errorBody as { error?: string }).error || `HTTP ${devicesResponse.status}`;
          throw new Error(errorMessage);
        }

        const devicesData = (await devicesResponse.json()) as {
          success: boolean;
          devices?: RegisteredPushDevice[];
        };
        const devices = devicesData.devices ?? [];
        auditTargets = devices
          .filter(device => device.status === 'active')
          .map(device => ({
            deviceId: device.deviceId,
            platform: device.platform,
            service: device.service,
            name: device.deviceLabel,
          }));
        const baseData = payload.data ?? {};
        // The resolved respond_to_user proof belongs to the encrypted payload. Use
        // that value as the source of truth for native devices, while retaining the
        // envelope value as a compatibility fallback for older callers and web push.
        const resolvedProofImageUrl =
          typeof sensitivePayload.imageUrl === 'string' &&
          sensitivePayload.imageUrl.trim().length > 0
            ? sensitivePayload.imageUrl
            : typeof payload.imageUrl === 'string' && payload.imageUrl.trim().length > 0
              ? payload.imageUrl
              : undefined;
        const resolvedLocalImageSource = resolvedProofImageUrl
          ? this.resolveLocalImageSource(resolvedProofImageUrl, {
              deviceId: typeof baseData.deviceId === 'string' ? baseData.deviceId : undefined,
            })
          : null;

        const trustedDevices: RegisteredPushDevice[] = [];
        for (const relayDevice of devices.filter(device => device.status === 'active')) {
          try {
            const trusted = await resolveTrustedNotificationRecipient(
              this.storageManager, this.remoteSessionService, relayDevice, recipientEmails,
              options?.excludeRequester
            );
            if (trusted) trustedDevices.push(trusted);
            else results.push({ deviceId: relayDevice.deviceId, success: false,
              error: 'notification_recipient_not_enrolled', timestamp: new Date().toISOString() });
          } catch {
            // One unreadable/revoked binding must not block other authorized recipients.
            results.push({ deviceId: relayDevice.deviceId, success: false,
              error: 'notification_recipient_lookup_failed', timestamp: new Date().toISOString() });
          }
        }
        perDevicePayloads = trustedDevices.flatMap(device => {
            if (!device.encryptionPublicKey) {
              console.warn(
                `🔔 [PushNotificationService] Device missing encryption key, skipping: ${device.deviceId}`
              );
              results.push({
                deviceId: device.deviceId,
                success: false,
                error: 'missing_encryption_public_key',
                timestamp: new Date().toISOString(),
              });
              return [];
            }

            try {
              let deviceSensitivePayload = deliverySensitivePayload;
              let encryptedImageUrl: string | null = null;
              let pendingImage: StoredEncryptedNotificationAsset | undefined;
              let pendingImageBytes = 0;
              if (resolvedLocalImageSource) {
                const originalImageUrl =
                  typeof deliverySensitivePayload.imageUrl === 'string'
                    ? deliverySensitivePayload.imageUrl
                    : typeof payload.imageUrl === 'string'
                      ? payload.imageUrl
                      : undefined;
                encryptedImageUrl = this.createEncryptedNotificationImageUrl(
                  device,
                  resolvedLocalImageSource,
                  sourceDeviceId
                );
                if (encryptedImageUrl) {
                  const assetId = new URL(encryptedImageUrl).pathname.split('/').pop();
                  const storedAsset = assetId
                    ? this.encryptedNotificationAssets.get(assetId)
                    : undefined;
                  if (storedAsset) {
                    const blobBytes = Buffer.byteLength(JSON.stringify(storedAsset.payload));
                    if (
                      blobBytes <= ENCRYPTED_NOTIFICATION_RELAY_ASSET_MAX_BYTES &&
                      relayEncryptedAssetsBytes + blobBytes <=
                        ENCRYPTED_NOTIFICATION_RELAY_REQUEST_MAX_BYTES
                    ) {
                      // The relay rejects the entire batch for an unreferenced image.
                      // Commit the blob only once this recipient's final alert fits.
                      pendingImage = storedAsset;
                      pendingImageBytes = blobBytes;
                    } else {
                      console.warn(
                        '[PushNotificationService] Encrypted image exceeds relay size budget; using device capability'
                      );
                    }
                  }
                  deviceSensitivePayload = {
                    ...sensitivePayload,
                    ...(originalImageUrl ? { proofImageUrl: originalImageUrl } : {}),
                    imageUrl: encryptedImageUrl,
                  };
                  console.info(
                    `🔔 [PushNotificationService] Resolved encrypted proof image URL for device ${device.deviceId}: ${this.sanitizeNotificationAuditImage(encryptedImageUrl)}`
                  );
                } else {
                  console.warn(
                    `🔔 [PushNotificationService] Could not create encrypted image URL for device ${device.deviceId}`
                  );
                }
              }

              if (payload.type === 'sign_in_requested') {
                const { signInChallenge, ...presentation } = deviceSensitivePayload;
                // Native notification extensions persist decrypted presentation
                // in OS userInfo. Keep the code sealed until the app opens it.
                deviceSensitivePayload = {
                  ...presentation,
                  encryptedSignInChallenge: encryptNotificationPayload(
                    device.encryptionPublicKey, { signInChallenge }
                  ),
                };
              }
              const recipientEncryptionKey = device.encryptionPublicKey;
              const presentationPayload = payload.type === 'tool_approval_required'
                ? compactNativeApprovalPayload(deviceSensitivePayload)
                : deviceSensitivePayload;
              const encryptPresentation = (bodyBudget: number) => this.authenticateNotificationEnvelope(
                encryptNotificationPayload(
                  recipientEncryptionKey,
                  compactSignedNativePayload(presentationPayload, bodyBudget)
                ), device, sourceDeviceId
              );

              const sanitizedPayload: PushNotificationPayload = {
                ...payload,
                // Actions become available only after the native extension decrypts.
                actionable: false,
              };
              if (sanitizedPayload.imageUrl) {
                delete (sanitizedPayload as { imageUrl?: string }).imageUrl;
              }
              if (encryptedImageUrl) {
                sanitizedPayload.imageUrl = encryptedImageUrl;
              }

              // Carry as much of the message as the provider budget allows: start
              // from the full presentation text and step down only while oversized.
              let nativePayload: PushNotificationPayload = {
                ...sanitizedPayload,
                data: { ...baseData, encryptedPayload: encryptPresentation(NOTIFICATION_PRESENTATION_TEXT_MAX_LENGTH) },
              };
              for (const bodyBudget of [1280, 1024, 896, 768, 640, 512]) {
                if (Buffer.byteLength(JSON.stringify(nativePayload), 'utf8') <= 3800) break;
                nativePayload = {
                  ...sanitizedPayload,
                  data: { ...baseData, encryptedPayload: encryptPresentation(bodyBudget) },
                };
              }
              // Leave headroom for provider-specific APS/FCM framing, including RSA proof.
              if (Buffer.byteLength(JSON.stringify(nativePayload), 'utf8') > 3800) {
                const encryptionPublicKey = device.encryptionPublicKey;
                const encryptSmaller = (bodyBudget: number, keepSpec: boolean, keepTodoProof = true) => {
                  const smaller = compactSignedNativePayload(deviceSensitivePayload, bodyBudget, 64, keepTodoProof);
                  for (const key of ['taskName', 'displayName', 'actionLabel', 'agentName', 'taskTicketId', 'toolReason', 'approvalRequest']) delete smaller[key];
                  if (!keepSpec) delete smaller.notificationSpec;
                  return {
                    ...sanitizedPayload,
                    data: {
                      ...baseData,
                      encryptedPayload: this.authenticateNotificationEnvelope(
                        encryptNotificationPayload(encryptionPublicKey, smaller), device, sourceDeviceId
                      ),
                    },
                  };
                };
                // Keep as much of the message as fits. Cutting straight to 128
                // bytes made oversized notifications lose most of their text.
                const specChoices = (deviceSensitivePayload as Record<string, unknown>).notificationSpec !== undefined ? [true, false] : [false];
                fit: for (const keepSpec of specChoices) {
                  for (const bodyBudget of [448, 384, 320, 256, 192, 128]) {
                    nativePayload = encryptSmaller(bodyBudget, keepSpec);
                    if (Buffer.byteLength(JSON.stringify(nativePayload), 'utf8') <= 3800) break fit;
                  }
                }
                if (payload.type === 'todo_completed' &&
                    Buffer.byteLength(JSON.stringify(nativePayload), 'utf8') > 3800) {
                  // Keep the encrypted attachment and chat route when the
                  // additional saved proof reference will not fit.
                  nativePayload = encryptSmaller(128, false, false);
                }
                if (encryptedImageUrl && Buffer.byteLength(JSON.stringify(nativePayload), 'utf8') > 3800) {
                  // A preview is optional. Keep the authenticated text and chat
                  // route when the two copies of the image URL would lose the alert.
                  delete sanitizedPayload.imageUrl;
                  deviceSensitivePayload = { ...deviceSensitivePayload };
                  for (const key of ['imageUrl', 'proofImageUrl', 'approvalImage', 'thumbnailUrl']) {
                    delete deviceSensitivePayload[key];
                  }
                  nativePayload = encryptSmaller(128, false, false);
                }
              }
              if (Buffer.byteLength(JSON.stringify(nativePayload), 'utf8') > 3800) {
                throw new Error('Signed notification exceeds native provider size budget');
              }
              if (pendingImage && nativePayload.imageUrl) {
                relayEncryptedAssets.push({
                  assetId: pendingImage.assetId,
                  token: pendingImage.token,
                  blob: pendingImage.payload,
                });
                relayEncryptedAssetsBytes += pendingImageBytes;
              }
              return [{ deviceId: device.deviceId, payload: nativePayload }];
            } catch (error) {
              console.warn(
                `🔔 [PushNotificationService] Failed to encrypt payload for device ${device.deviceId}:`,
                error
              );
              results.push({
                deviceId: device.deviceId,
                success: false,
                error: 'notification_payload_encryption_failed',
                timestamp: new Date().toISOString(),
              });
              return [];
            }
          });


        if (!perDevicePayloads || perDevicePayloads.length === 0) {
          console.warn(
            '🔔 [PushNotificationService] No trusted notification recipients'
          );
          return auditAndReturn(results, 'relay', 'no_trusted_recipients');
        }
      }

      // Recheck after recipient/session lookup and encryption, immediately before
      // handing the alert to the provider. A resolved approval needs no late push.
      if (options?.shouldDeliver && !options.shouldDeliver()) {
        return auditAndReturn(results, 'blocked', 'approval_resolved_before_push_delivery');
      }
      const sendBody = JSON.stringify({
        ...(perDevicePayloads ? { perDevicePayloads } : { payload }),
        ...(relayEncryptedAssets.length > 0 ? { encryptedAssets: relayEncryptedAssets } : {}),
        ...(recipientEmails.length > 0 ? { recipientEmails } : {}),
      });
      const response = await fetch(sendUrl, {
        method: 'POST',
        signal: relaySignal,
        headers: {
          'Content-Type': 'application/json',
          ...batch.headers,
          ...this.createRelayAuthHeaders(sendUrl, 'POST', sendBody, accessToken, sourceDeviceId),
        },
        body: sendBody,
      });

      if (!response.ok) {
        const errorBody = await response.json().catch(() => ({}));
        const errorMessage = (errorBody as { error?: string }).error || `HTTP ${response.status}`;
        throw new Error(errorMessage);
      }

      const responseData = (await response.json()) as {
        success: boolean;
        sent: number;
        results: Array<{
          deviceId: string;
          success: boolean;
          error?: string;
          suppressed?: boolean;
          selected?: boolean;
          reason?: string;
          selectedDeviceId?: string;
        }>;
      };

      console.log(`✅ [PushNotificationService] Cloud API sent ${responseData.sent} notifications`);

      // Convert cloud response to our result format
      for (const result of responseData.results) {
        results.push({
          deviceId: result.deviceId,
          success: result.success,
          error: result.error,
          suppressed: result.suppressed,
          selected: result.selected,
          reason: result.reason,
          selectedDeviceId: result.selectedDeviceId,
          timestamp: new Date().toISOString(),
        });
      }

      return auditAndReturn(results, 'relay');
    } catch (error) {
      console.error(`❌ [PushNotificationService] Failed to send notifications:`, error);

      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      return auditAndReturn(
        [
          {
            deviceId: 'cloud-api',
            success: false,
            error: errorMessage,
            timestamp: new Date().toISOString(),
          },
        ],
        'relay',
        errorMessage
      );
    }
  }

  /**
   * Send a tool approval notification
   */
  async sendToolApprovalNotification(
    accessToken: string | null,
    employeeId: string,
    sessionId: string,
    toolExecutionId: string,
    options?: {
      agentName?: string;
      toolName?: string;
      toolReason?: string;
      approvalRequest?: string;
      actionLabel?: string | null;
      appIcon?: string | null;
      taskTicketId?: string;
      taskName?: string;
      approvalImage?: string;
      hasApprovalResource?: boolean;
      toolArgs?: string;
      deviceId?: string;
      isStillPending?: () => boolean;
    }
  ): Promise<PushNotificationDeliveryResult[]> {
    const notificationKey = `${sessionId}:${toolExecutionId}`;
    const approvalDedupe = await this.reserveNotificationDedupe(
      'approval',
      notificationKey,
      APPROVAL_NOTIFICATION_DEDUPE_TTL_MS,
      this.recentApprovalNotifications
    );
    if (!approvalDedupe.reserved) {
      console.log('🔕 [PushNotificationService] Suppressing duplicate approval notification', {
        sessionId,
        toolExecutionId,
      });
      return [];
    }

    // Generic title/body for unencrypted envelope (what Apple servers see)
    const agentLabel = notificationFallbackBody(options?.agentName, 'Agent');
    const taskTicketId = options?.taskTicketId?.trim();
    const taskIdentity = notificationTaskIdentity(taskTicketId, options?.taskName);
    const genericTitle = `⚠️ ${agentLabel} needs approval${taskTicketId ? ` (${taskTicketId})` : ''}`;
    const genericBody = 'Needs your approval';

    // Sensitive title/body for encrypted payload (what user sees after decryption)
    const toolLabel = options?.toolName || 'Tool';
    const actionLabel = notificationFallbackBody(options?.actionLabel ?? undefined, toolLabel);
    const sensitiveTitle = `⚠️ ${agentLabel} needs approval${taskIdentity ? ` (${taskIdentity})` : ''}`;
    const sensitiveBody = notificationFallbackBody(
      [options?.approvalRequest ?? options?.toolReason, options?.toolArgs]
        .map(value => value?.trim())
        .filter(Boolean)
        .filter((value, index, values) => values.indexOf(value) === index)
        .join('\n'),
      `${agentLabel} requested approval`
    );

    const notificationDeviceId = resolveNotificationRemoteDeviceId(
      options?.deviceId
    );
    const deepLink = buildSessionNotificationDeepLink(employeeId, sessionId, {
      deviceId: notificationDeviceId,
    });
    const actionCredential = await this.issueNotificationActionCredential(['approve', 'reject'], {
      employeeId,
      sessionId,
      deviceId: notificationDeviceId,
      toolExecutionId,
    });
    const sensitivePayload = {
      type: 'tool_approval_required',
      notificationSpec: createRoutedNotificationSpec(options?.hasApprovalResource ? 'approvalResource' : 'approval'),
      title: sensitiveTitle,
      body: sensitiveBody,
      employeeId,
      sessionId,
      deviceId: notificationDeviceId,
      id: toolExecutionId,
      ...notificationActionCredentialPayload(actionCredential),
      displayName: toolLabel,
      toolName: toolLabel,
      ...(options?.toolReason ? { toolReason: options.toolReason } : {}),
      ...(options?.approvalRequest ? { approvalRequest: options.approvalRequest } : {}),
      ...(actionLabel ? { actionLabel } : {}),
      ...(options?.appIcon ? { appIcon: options.appIcon } : {}),
      ...(options?.taskTicketId ? { taskTicketId: options.taskTicketId } : {}),
      ...(options?.taskName ? { taskName: options.taskName } : {}),
      ...(options?.approvalImage ? { approvalImage: options.approvalImage } : {}),
      ...(options?.hasApprovalResource ? { hasApprovalResource: true } : {}),
      ...(options?.toolArgs ? { toolArgs: options.toolArgs } : {}),
      ...notificationProofImagePayload(options?.approvalImage),
      deepLink,
    };

    const payload: PushNotificationPayload = {
      type: 'tool_approval_required',
      title: genericTitle,
      body: genericBody,
      actionable: true,
      category: 'tool_approval',
      autoDismiss: false,
      data: {
        employeeId,
        agentName: agentLabel,
        sessionId,
        id: toolExecutionId,
        taskName: options?.taskName,
        ticketId: options?.taskTicketId,
        deviceId: notificationDeviceId,
          deepLink,
        attentionKind: 'approval',
        preferenceCategory: 'approvals',
      },
      ...notificationProofImagePayload(options?.approvalImage),
    };

    const results = await this.sendToUser(accessToken, payload, sensitivePayload, {
      shouldDeliver: options?.isStillPending,
    });
    if (
      !results.some(result => result.success) &&
      !this.persistedAttentionDeliveries.has(results)
    ) {
      await this.releaseNotificationDedupe(
        approvalDedupe.storageKey,
        this.recentApprovalNotifications
      );
    }
    return results;
  }

  async sendTaskClarificationRequiredNotification(
    accessToken: string | null,
    employeeId: string,
    sessionId: string,
    summary: string,
    options?: {
      agentName?: string;
      taskId?: string;
      taskName?: string;
      taskTicketId?: string;
      deviceId?: string;
      toolExecutionId?: string;
      reason?: 'question' | 'stalled';
      nativeQuestionId?: string | null;
      nativeQuestionChoices?: readonly string[];
      imageUrl?: string;
      allowedNotificationRecipientEmails?: string[];
    }
  ): Promise<PushNotificationDeliveryResult[]> {
    const stalled = options?.reason === 'stalled';
    const dedupeKey = options?.toolExecutionId
      ? `${employeeId}:session:${sessionId}:question:${options.toolExecutionId}`
      : options?.taskId?.trim()
      ? `task:${options.taskId.trim()}`
      : `${employeeId.trim()}:session:${sessionId.trim()}`;
    const clarificationDedupe = await this.reserveNotificationDedupe(
      stalled ? 'stalled' : 'clarification',
      dedupeKey,
      CLARIFICATION_NOTIFICATION_COOLDOWN_MS,
      this.recentClarificationNotifications
    );
    if (!clarificationDedupe.reserved) {
      return [];
    }
    const agentLabel = notificationFallbackBody(options?.agentName, 'Aglit AI');
    const body = notificationFallbackBody(summary, 'Your input is required to continue');
    const taskIdentity = options?.taskTicketId?.trim() || options?.taskId?.trim();
    const taskName = notificationFallbackBody(options?.taskName, '');
    const taskContext = taskIdentity
      ? `${taskIdentity}${taskName ? `: ${taskName}` : ''}`
      : taskName;
    const title = `⚠️ ${agentLabel} ${stalled ? 'stopped with unfinished work' : 'needs your input'}${taskContext ? ` (${taskContext})` : ''}`;
    const notificationDeviceId = resolveNotificationRemoteDeviceId(
      options?.deviceId
    );
    const deepLink = buildSessionNotificationDeepLink(employeeId, sessionId, {
      ...options,
      deviceId: notificationDeviceId,
      ticketId: options?.taskTicketId,
    });
    const actionCredential = await this.issueNotificationActionCredential(['reply'], {
      employeeId,
      sessionId,
      taskId: options?.taskId,
      deviceId: notificationDeviceId,
      toolExecutionId: options?.toolExecutionId,
    });
    const nativeQuestionId = options?.nativeQuestionId;
    const nativeQuestionRequestId = options?.toolExecutionId;
    const canReply = stalled || Boolean(nativeQuestionId && nativeQuestionRequestId);
    const notificationSpec = !stalled && canReply
      ? createClarificationNotificationSpec(options?.nativeQuestionChoices)
      : undefined;
    const sensitivePayload = {
      type: 'task_clarification_required',
      title,
      body,
      employeeId,
      sessionId,
      ...(notificationSpec ? { notificationSpec } : {}),
      ...(stalled ? { clarificationReason: 'stalled' } : nativeQuestionId && nativeQuestionRequestId
        ? { nativeQuestionId, id: nativeQuestionRequestId } : { nativeQuestionRequiresChat: true }),
      ...notificationActionCredentialPayload(actionCredential),
      taskId: options?.taskId,
      taskName: options?.taskName,
      taskTicketId: options?.taskTicketId,
      deviceId: notificationDeviceId,
      allowedNotificationRecipientEmails: options?.allowedNotificationRecipientEmails,
      deepLink,
      urgent: true,
      ...notificationProofImagePayload(options?.imageUrl),
    };
    const results = await this.sendToUser(
      accessToken,
      {
        type: 'task_clarification_required',
        title,
        body,
        actionable: true,
        category: canReply ? 'session_reply' : undefined,
        autoDismiss: false,
        data: {
          employeeId,
          agentName: agentLabel,
          sessionId,
          taskId: options?.taskId,
          taskName: options?.taskName,
          ticketId: options?.taskTicketId,
          deviceId: notificationDeviceId,
              deepLink,
          // Paused tasks are excluded from the stopped-todo inventory. Keep the
          // legacy attention event until that projection supports stalled tasks.
          attentionKind: 'clarification',
          urgent: true,
          preferenceCategory: stalled ? 'stalledChats' : 'clarifications',
          ...(options?.imageUrl ? { proofImageUrl: options.imageUrl } : {}),
        },
        ...notificationProofImagePayload(options?.imageUrl),
      },
      sensitivePayload,
      { recipientEmails: options?.allowedNotificationRecipientEmails }
    );
    if (
      !results.some(result => result.success) &&
      !this.persistedAttentionDeliveries.has(results)
    ) {
      await this.releaseNotificationDedupe(
        clarificationDedupe.storageKey,
        this.recentClarificationNotifications
      );
    }
    return results;
  }

  async sendAgentMessageNotification(
    accessToken: string | null,
    employeeId: string,
    sessionId: string,
    options: {
      senderName: string;
      recipientName: string;
      message: string;
      deviceId?: string;
      ticketId?: string;
      taskName?: string;
      allowedNotificationRecipientEmails?: string[];
    }
  ): Promise<PushNotificationDeliveryResult[]> {
    const senderName = notificationFallbackBody(options.senderName, 'Agent');
    const recipientName = notificationFallbackBody(options.recipientName, 'Agent');
    const taskIdentity = notificationTaskIdentity(options.ticketId, options.taskName);
    const title = `${senderName} messaged ${recipientName}${taskIdentity ? ` (${taskIdentity})` : ''}`;
    const body = notificationFallbackBody(options.message, 'Open the chat to read the message');
    const deviceId = resolveNotificationRemoteDeviceId(options.deviceId);
    const deepLink = buildSessionNotificationDeepLink(employeeId, sessionId, {
      deviceId,
      ticketId: options.ticketId,
    });
    const data = {
      employeeId,
      sessionId,
      deviceId,
      ticketId: options.ticketId,
      deepLink,
      preferenceCategory: 'chatReplies' as const,
    };
    return this.sendToUser(
      accessToken,
      { type: 'agent_message', title, body, actionable: true, category: 'session_reply', data },
      { type: 'agent_message', title, body, ...data, notificationSpec: createRoutedNotificationSpec('session') },
      { recipientEmails: options.allowedNotificationRecipientEmails }
    );
  }

  /** Pipeline completions use the same encrypted broadcast and dedupe as chat replies. */
  async sendPipelineStepCompletedNotification(
    input: import('@aglit-ai/pipeline-app/device-service').PipelineStepCompletion & { deepLink: string }
  ): Promise<{ delivered: boolean }> {
    const key = [input.scope.ownerId, input.scope.deviceId, input.pipelineId, input.runId, input.attemptId].join(':');
    const reservation = await this.reserveNotificationDedupe(
      'pipeline-step-completed', key, SESSION_COMPLETION_NOTIFICATION_DEDUPE_TTL_MS,
      this.recentSessionCompletionNotifications
    );
    if (!reservation.reserved) return { delivered: true };
    try {
      let response = input.result?.message;
      let outcome: 'succeeded' | 'failed' | 'blocked' = input.status;
      let proof: string[] = [];
      try {
        const report = response && JSON.parse(response);
        if (!input.result?.truncated && report?.kind === 'aglit-workflow-result-v1' &&
            ['succeeded', 'failed', 'blocked'].includes(report.status) && typeof report.response === 'string') {
          response = report.response;
          outcome = input.status === 'failed' && report.status === 'succeeded' ? 'failed' : report.status;
          proof = Array.isArray(report.proof) ? report.proof.filter((value: unknown): value is string => typeof value === 'string') : [];
        }
      } catch { /* Ordinary command output remains the original response. */ }
      const title = `${input.pipelineName} · ${input.stepName} ${outcome === 'succeeded' ? 'succeeded' : outcome === 'blocked' ? 'blocked' : 'failed'}`;
      const failure = input.status === 'failed' ? input.error : undefined;
      const explanation = failure && response && !response.includes(failure)
        ? `${failure}

${response}` : response || failure;
      const body = notificationFallbackBody(explanation,
        outcome === 'succeeded' ? 'The workflow completed successfully.' : 'The workflow failed. Open its original result for details.') +
        (proof.length ? `
${proof.length} proof ${proof.length === 1 ? 'attachment' : 'attachments'}. Open to inspect the original evidence.` : '');
      // Remote proof stays on its original employee. The Pipeline detail reader
      // resolves it through its existing authenticated source-attempt route.
      const localTask = input.task?.deviceId === input.scope.deviceId &&
        input.task.employeeId === input.scope.employeeId && input.task.sessionId ? input.task : undefined;
      const imageUrl = localTask ? proof.map(reference =>
        notificationProofAssetUri(reference, { employeeId: localTask.employeeId!, sessionId: localTask.sessionId! }))
        .find(reference => reference && /\.(png|jpe?g|webp|gif|avif)$/i.test(reference)) : undefined;
      const data = {
        employeeId: input.scope.employeeId, deviceId: input.scope.deviceId,
        ...(localTask ? { sessionId: localTask.sessionId } : {}),
        pipelineId: input.pipelineId, pipelineRunId: input.runId,
        pipelineAttemptId: input.attemptId, pipelineNodeKey: input.nodeKey,
        eventId: reservation.storageKey, createdAt: input.completedAt,
        preferenceCategory: 'pipelineHealth' as const,
        deepLink: input.deepLink,
      };
      const results = await this.sendToUser(null,
        { type: 'task_updated', title, body, actionable: Boolean(localTask),
          ...(localTask ? { category: 'session_reply' } : {}), data, ...(imageUrl ? { imageUrl } : {}) },
        { type: 'task_updated', title, body, ...data, ...(imageUrl ? { imageUrl } : {}),
          notificationSpec: createRoutedNotificationSpec(localTask ? 'workflowWithSession' : 'workflow') },
        { recipientEmails: [input.scope.ownerEmail] }
      );
      if (results.some(result => result.success) || this.persistedAttentionDeliveries.has(results)) {
        return { delivered: true };
      }
    } catch (error) {
      await this.releaseNotificationDedupe(reservation.storageKey, this.recentSessionCompletionNotifications);
      throw error;
    }
    await this.releaseNotificationDedupe(reservation.storageKey, this.recentSessionCompletionNotifications);
    return { delivered: false };
  }

  async sendTaskCreatedNotification(
    accessToken: string | null,
    employeeId: string,
    taskId: string,
    options: {
      agentName?: string;
      taskName: string;
      ticketId?: string;
      deviceId?: string;
          sessionId?: string;
      imageUrl?: string;
      toolReason?: string;
      assignedByName?: string;
      allowedNotificationRecipientEmails?: string[];
    }
  ): Promise<PushNotificationDeliveryResult[]> {
    const taskCreatedDedupe = await this.reserveNotificationDedupe(
      'task-created',
      `${employeeId.trim()}:${taskId.trim()}:${options.sessionId?.trim() || 'task-only'}`,
      TASK_CREATED_NOTIFICATION_DEDUPE_TTL_MS,
      this.recentTaskCreatedNotifications
    );
    if (!taskCreatedDedupe.reserved) {
      console.log('🔕 [PushNotificationService] Suppressing duplicate task created notification', {
        employeeId,
        taskId,
      });
      return [];
    }
    const agentLabel = notificationFallbackBody(options.agentName, 'Aglit AI');
    const taskLabel = notificationFallbackBody(options.taskName, 'New task');
    const publicTaskId = notificationFallbackBody(options.ticketId, taskId);
    const title = options.assignedByName
      ? `${notificationFallbackBody(options.assignedByName, 'Agent')} assigned ${publicTaskId} to ${agentLabel}${options.taskName.trim() ? `: ${taskLabel}` : ''}`
      : `${agentLabel} created task ${publicTaskId}: ${taskLabel}`;
    const body = options.assignedByName
      ? taskLabel
      : notificationFallbackBody(options.toolReason, taskLabel);
    const notificationDeviceId = resolveNotificationRemoteDeviceId(
      options.deviceId
    );
    const deepLinkParams = new URLSearchParams();
    if (notificationDeviceId) {
      deepLinkParams.set('deviceId', notificationDeviceId);
    }
    deepLinkParams.set('taskId', taskId);
    if (options.ticketId) {
      deepLinkParams.set('ticketId', options.ticketId);
    }
    const deepLinkQuery = deepLinkParams.toString();
    const deepLink = options.sessionId
      ? buildSessionNotificationDeepLink(employeeId, options.sessionId, {
          deviceId: notificationDeviceId,
              taskId,
          ticketId: options.ticketId,
        })
      : `${APP_SCHEME}://dashboard${deepLinkQuery ? `?${deepLinkQuery}` : ''}`;

    const actionCredential = options.sessionId
      ? await this.issueNotificationActionCredential(['add_todo', 'send_clarification'], {
          employeeId,
          sessionId: options.sessionId,
          taskId,
          deviceId: notificationDeviceId,
            })
      : null;
    const notificationSpec = createTaskNotificationSpec(taskId, options.sessionId);
    const sensitivePayload = {
      type: 'task_created',
      ...(notificationSpec ? { notificationSpec } : {}),
      ...(actionCredential ? notificationActionCredentialPayload(actionCredential) : {}),
      title,
      body,
      employeeId,
      taskId,
      taskName: options.taskName,
      ticketId: options.ticketId,
      deviceId: notificationDeviceId,
      sessionId: options.sessionId,
      toolReason: options.toolReason,
      deepLink,
      ...notificationProofImagePayload(options.imageUrl),
    };

    const payload: PushNotificationPayload = {
      type: 'task_created',
      title,
      body,
      actionable: false,
      category: actionCredential ? 'task_actions' : undefined,
      autoDismiss: actionCredential ? false : undefined,
      data: {
        employeeId,
        taskId,
        taskName: options.taskName,
        ticketId: options.ticketId,
        deviceId: notificationDeviceId,
          sessionId: options.sessionId,
        deepLink,
        preferenceCategory: 'taskCreated',
        ...(options.imageUrl ? { proofImageUrl: options.imageUrl } : {}),
      },
      ...notificationProofImagePayload(options.imageUrl),
    };

    const results = await this.sendToUser(accessToken, payload, sensitivePayload, {
      recipientEmails: options.allowedNotificationRecipientEmails,
    });
    if (
      !results.some(result => result.success) &&
      !this.persistedAttentionDeliveries.has(results)
    ) {
      await this.releaseNotificationDedupe(
        taskCreatedDedupe.storageKey,
        this.recentTaskCreatedNotifications
      );
    }
    return results;
  }

  async sendTaskUpdatedNotification(
    accessToken: string | null,
    employeeId: string,
    taskId: string,
    options: {
      agentName?: string;
      taskName: string;
      ticketId?: string;
      status?: string;
      deviceId?: string;
          sessionId?: string;
      imageUrl?: string;
      finalMessage?: string;
      isRecurring?: boolean;
      progressMessage?: string;
      taskRunId?: string;
      taskUpdateInterval?: number;
      attentionKind?: 'speak';
    }
  ): Promise<PushNotificationDeliveryResult[]> {
    const agentLabel = notificationFallbackBody(options.agentName, 'Aglit AI');
    const taskLabel = notificationFallbackBody(options.taskName, 'Task updated');
    const statusLabel = notificationFallbackBody(options.status, 'updated');
    const isCompleted = /^(completed|complete|done|finished|succeeded|success)$/i.test(statusLabel);
    const proofImage = options.imageUrl?.trim() || inlineNotificationImage(
      isCompleted ? options.finalMessage : options.progressMessage, employeeId, options.sessionId
    );
    const completionMessage = notificationFallbackBody(options.finalMessage, '');
    if (isCompleted && !completionMessage) {
      console.warn(
        `[PushNotificationService] Skipping finished-task notification without respond_to_user message: ${taskId}`
      );
      return [];
    }
    // Review requests follow their own setting, independently of routine updates.
    const preferenceCategory: 'reviews' | 'taskCompleted' | 'taskUpdates' =
      statusLabel.toLowerCase() === 'ready_for_review' ? 'reviews'
        : isCompleted ? 'taskCompleted' : 'taskUpdates';
    const taskPublicId = options.ticketId?.trim();
    const taskIdentity = notificationTaskIdentity(taskPublicId, options.taskName);
    const taskTitle = notificationFallbackBody(options.taskName, 'Task');
    const progressMessage = notificationFallbackBody(options.progressMessage, '');
    const title = isCompleted
      ? `${options.isRecurring ? '🔁' : '✨'} ${agentLabel} finished task${taskIdentity ? ` (${taskIdentity})` : ''}`
      : options.attentionKind === 'speak'
        ? options.taskUpdateInterval === 0
          ? `${agentLabel} has started task (${taskIdentity || taskId})`
          : `${agentLabel}${taskIdentity ? ` (${taskIdentity})` : ''} says`
        : progressMessage
          ? `${agentLabel} task update${taskPublicId ? ` (${taskPublicId})` : ''}: ${taskTitle}`
          : taskLabel;
    const body = isCompleted
      ? completionMessage
      : notificationFallbackBody(progressMessage, `${agentLabel} updated this task`);
    const notificationDeviceId = resolveNotificationRemoteDeviceId(
      options.deviceId
    );
    const deepLink = options.sessionId
      ? buildSessionNotificationDeepLink(employeeId, options.sessionId, {
          deviceId: notificationDeviceId,
              taskId,
          ticketId: options.ticketId,
        })
      : `${APP_SCHEME}://dashboard?${new URLSearchParams({
          ...(notificationDeviceId ? { deviceId: notificationDeviceId } : {}),
          taskId,
          ...(options.ticketId ? { ticketId: options.ticketId } : {}),
        }).toString()}`;
    const actionCredential = options.sessionId
      ? await this.issueNotificationActionCredential(['reply'], {
          employeeId,
          sessionId: options.sessionId,
          deviceId: notificationDeviceId,
            })
      : null;
    const commonData = {
      type: 'task_updated',
      title,
      body,
      employeeId,
      agentName: agentLabel,
      taskId,
      taskName: options.taskName,
      ticketId: options.ticketId,
      status: options.status,
      deviceId: notificationDeviceId,
      sessionId: options.sessionId,
      deepLink,
      preferenceCategory,
      taskRunId: options.taskRunId,
      taskUpdateInterval: options.taskUpdateInterval,
      attentionKind: options.attentionKind,
      ...notificationProofImagePayload(proofImage),
    };
    const notificationSpec = createTaskNotificationSpec(taskId, options.sessionId);
    return this.sendToUser(
      accessToken,
      {
        type: 'task_updated',
        title,
        body,
        actionable: Boolean(actionCredential),
        ...(actionCredential ? { category: 'session_reply', autoDismiss: false } : {}),
        data: commonData,
        ...notificationProofImagePayload(proofImage),
      },
      {
        ...commonData,
        ...(notificationSpec ? { notificationSpec } : {}),
        ...(actionCredential ? notificationActionCredentialPayload(actionCredential) : {}),
      }
    );
  }

  /**
   * Send a session completed notification
   */
  async sendSessionCompletedNotification(
    accessToken: string | null,
    employeeId: string,
    sessionId: string,
    options?: {
      agentName?: string;
      finalMessage?: string;
      taskName?: string;
      taskTicketId?: string;
      isRecurring?: boolean;
      attentionKind?: 'reply' | 'speak';
      replyEvent?: { id: string; createdAt: string };
      deviceId?: string;
          imageUrl?: string;
      allowedNotificationRecipientEmails?: string[];
    }
  ): Promise<PushNotificationDeliveryResult[]> {
    // Generic title/body for unencrypted envelope (what Apple servers see)
    const agentLabel = notificationFallbackBody(options?.agentName, 'Aglit AI');
    // Speech is attention, not a completed-task handoff. Keep it out of the
    // completion proof gate and completion dedupe reservation.
    const isSpeak = options?.attentionKind === 'speak';
    // Native commentary carries a durable item identity just like a final reply.
    const replyEvent = options?.replyEvent;
    const notificationType = isSpeak || replyEvent ? 'task_updated' : 'session_completed';
    const taskIdentity = notificationTaskIdentity(options?.taskTicketId, options?.taskName);
    const taskPublicId = options?.taskTicketId?.trim();
    const proofImage = options?.imageUrl?.trim() || inlineNotificationImage(options?.finalMessage, employeeId, sessionId);
    const taskFinalMessage = notificationFallbackBody(options?.finalMessage, '');
    if (!isSpeak && taskIdentity && !taskFinalMessage) {
      console.warn(
        `[PushNotificationService] Skipping finished-task session notification without respond_to_user message: ${sessionId}`
      );
      return [];
    }
    const genericTitle = isSpeak || taskPublicId
      ? `${agentLabel}${taskPublicId ? ` (${taskPublicId})` : ''} says`
      : `${agentLabel} replied`;
    const genericBody = notificationFallbackBody(
      options?.finalMessage,
      isSpeak || replyEvent ? 'Open the chat for an update' : 'Your task is complete'
    );
    const completionContentHash = crypto
      .createHash('sha256')
      .update(`${genericTitle}\0${genericBody}\0${proofImage ?? ''}`)
      .digest('hex');
    // Recurring runs reuse their chat. Suppress retries of the same handoff,
    // while allowing a later run's distinct result to reach the user.
    const completionDedupeValue =
      replyEvent
        ? `reply:${employeeId}:${sessionId}:${replyEvent.id}`
        : !isSpeak && taskIdentity
        ? `task:${sessionId}:${taskPublicId ?? taskIdentity}${options?.isRecurring ? `:${completionContentHash}` : ''}`
        : `chat:${sessionId}:${completionContentHash}`;
    const completionDedupe = await this.reserveNotificationDedupe(
      isSpeak ? 'session-speak' : 'session-completed',
      completionDedupeValue,
      SESSION_COMPLETION_NOTIFICATION_DEDUPE_TTL_MS,
      this.recentSessionCompletionNotifications
    );
    if (!completionDedupe.reserved) return [];
    const notificationDeviceId = resolveNotificationRemoteDeviceId(
      options?.deviceId
    );
    const deepLink = buildSessionNotificationDeepLink(employeeId, sessionId, {
      deviceId: notificationDeviceId,
    });
    const actionCredential = await this.issueNotificationActionCredential(['reply'], {
      employeeId,
      sessionId,
      deviceId: notificationDeviceId,
    });

    // Sensitive title/body for encrypted payload (what user sees after decryption)
    const sensitiveTitle = taskIdentity ? `${agentLabel} (${taskIdentity}) says` : genericTitle;
    const sensitiveBody = genericBody;

    const sensitivePayload = {
      type: notificationType,
      notificationSpec: createRoutedNotificationSpec('session'),
      attentionKind: isSpeak ? 'speak' : 'reply',
      title: sensitiveTitle,
      body: sensitiveBody,
      employeeId,
      sessionId,
      ...(replyEvent ? { eventId: replyEvent.id, createdAt: replyEvent.createdAt } : {}),
      ...(actionCredential ? notificationActionCredentialPayload(actionCredential) : {}),
      deviceId: notificationDeviceId,
      taskName: options?.taskName,
      taskTicketId: options?.taskTicketId,
      isRecurring: options?.isRecurring,
      allowedNotificationRecipientEmails: options?.allowedNotificationRecipientEmails,
      deepLink,
      ...notificationProofImagePayload(proofImage),
    };

    const payload: PushNotificationPayload = {
      type: notificationType,
      title: genericTitle,
      body: genericBody,
      // Suggested follow-ups are dynamic text, while iOS notification category
      // button labels are registered statically. Exposing them as numbered
      // actions produces meaningless "Option 1/2/3" controls. Keep the
      // suggestions in structured data for in-app presentation, but reserve
      // native notification actions for explicit commands such as Reply,
      // Approve, and Reject.
      actionable: true,
      category: 'session_reply',
      autoDismiss: false,
      data: {
        employeeId,
        agentName: agentLabel,
        sessionId,
        ...(replyEvent ? { eventId: replyEvent.id, createdAt: replyEvent.createdAt } : {}),
        taskName: options?.taskName,
        ticketId: options?.taskTicketId,
        deviceId: notificationDeviceId,
          deepLink,
        attentionKind: isSpeak ? 'speak' : 'reply',
        preferenceCategory: replyEvent ? 'chatReplies' : isSpeak
          ? options?.taskName
            ? 'taskUpdates'
            : 'chatReplies'
          : options?.taskName
            ? 'taskCompleted'
            : 'chatReplies',
          ...(proofImage ? { proofImageUrl: proofImage } : {}),
      },
      ...notificationProofImagePayload(proofImage),
    };

    const results = await this.sendToUser(accessToken, payload, sensitivePayload, {
      recipientEmails: options?.allowedNotificationRecipientEmails,
    });
    if (
      !results.some(result => result.success) &&
      !this.persistedAttentionDeliveries.has(results)
    ) {
      await this.releaseNotificationDedupe(
        completionDedupe.storageKey,
        this.recentSessionCompletionNotifications
      );
    }
    return results;
  }

  async sendTodoCompletedNotification(
    accessToken: string | null,
    employeeId: string,
    sessionId: string,
    options: {
      agentName?: string;
      todoId: string;
      todoContent: string;
      completionSummary: string;
      taskTicketId?: string;
      taskName?: string;
      deviceId?: string;
          imageUrl?: string;
      toolExecutionId?: string;
      toolName?: string;
      allowedNotificationRecipientEmails?: string[];
    }
  ): Promise<PushNotificationDeliveryResult[]> {
    const normalizedTodoContent = options.todoContent.trim().toLowerCase().replace(/\s+/g, ' ');
    const normalizedCompletionSummary = options.completionSummary
      .trim()
      .toLowerCase()
      .replace(/\s+/g, ' ');
    const todoCompletionDedupe = await this.reserveNotificationDedupe(
      'todo-completion',
      [employeeId, sessionId, options.todoId, normalizedTodoContent, normalizedCompletionSummary].join(':'),
      TODO_COMPLETION_NOTIFICATION_DEDUPE_TTL_MS,
      this.recentTodoCompletionNotifications
    );
    if (!todoCompletionDedupe.reserved) {
      return [];
    }

    const agentLabel = notificationFallbackBody(options.agentName, 'Aglit AI');
    const todoLabel = notificationFallbackBody(options.todoContent, 'Todo completed');
    const completionLabel = notificationFallbackBody(options.completionSummary, 'Step completed');
    const taskIdentity = notificationTaskIdentity(options.taskTicketId, options.taskName);
    const title = `✅ ${agentLabel} finished todo${taskIdentity ? ` (${taskIdentity})` : ''}`;
    const body =
      todoLabel.trim().toLowerCase() === completionLabel.trim().toLowerCase()
        ? todoLabel
        : `${todoLabel}: ${completionLabel}`;
    const notificationDeviceId = resolveNotificationRemoteDeviceId(
      options.deviceId
    );
    const deepLink = buildSessionNotificationDeepLink(employeeId, sessionId, {
      deviceId: notificationDeviceId,
      ticketId: options.taskTicketId,
    });

    const actionCredential = await this.issueNotificationActionCredential(
      ['reply', 'reopen_todo', 'add_todo', 'send_clarification'],
      {
        employeeId,
        sessionId,
        todoId: options.todoId,
        deviceId: notificationDeviceId,
        }
    );
    const proofImage = options.imageUrl?.trim() ||
      inlineNotificationImage(options.completionSummary, employeeId, sessionId);
    const sensitivePayload = {
      type: 'todo_completed',
      notificationSpec: createRoutedNotificationSpec('todo'),
      todoId: options.todoId,
      toolExecutionId: options.toolExecutionId,
      toolName: options.toolName,
      ...notificationActionCredentialPayload(actionCredential),
      title,
      body,
      employeeId,
      sessionId,
      deviceId: notificationDeviceId,
      taskTicketId: options.taskTicketId,
      allowedNotificationRecipientEmails: options.allowedNotificationRecipientEmails,
      deepLink,
      ...notificationProofImagePayload(proofImage),
    };

    const payload: PushNotificationPayload = {
      type: 'todo_completed',
      title,
      body,
      actionable: true,
      category: 'todo_actions',
      autoDismiss: false,
      data: {
        employeeId,
        sessionId,
        deviceId: notificationDeviceId,
          deepLink,
        preferenceCategory: 'todoCompleted',
        ticketId: options.taskTicketId,
        taskName: options.taskName,
        agentName: options.agentName,
        toolExecutionId: options.toolExecutionId,
        toolName: options.toolName,
        ...(proofImage ? { proofImageUrl: proofImage } : {}),
      },
      ...notificationProofImagePayload(proofImage),
    };

    const results = await this.sendToUser(accessToken, payload, sensitivePayload);
    if (!results.some(result => result.success) && !this.wasDeliveredInApp(results)) {
      await this.releaseNotificationDedupe(
        todoCompletionDedupe.storageKey,
        this.recentTodoCompletionNotifications
      );
    }
    return results;
  }

  async sendTodoCancelledNotification(
    accessToken: string | null,
    employeeId: string,
    sessionId: string,
    options: {
      agentName?: string;
      todoId: string;
      todoContent: string;
      cancelledReason: string;
      cancelledType?: string;
      deviceId?: string;
          allowedNotificationRecipientEmails?: string[];
    }
  ): Promise<PushNotificationDeliveryResult[]> {
    const agentLabel = notificationFallbackBody(options.agentName, 'Aglit AI');
    const todoLabel = notificationFallbackBody(options.todoContent, 'Todo cancelled');
    const reasonLabel = isVagueNotificationReason(options.cancelledReason)
      ? 'Cancelled without a concrete reason'
      : notificationFallbackBody(options.cancelledReason, 'Cancelled by agent');
    const title = `${agentLabel} cancelled todo`;
    const body = `${todoLabel}\nReason: ${reasonLabel}`;
    const notificationDeviceId = resolveNotificationRemoteDeviceId(
      options.deviceId
    );
    const deepLink = buildSessionNotificationDeepLink(employeeId, sessionId, {
      deviceId: notificationDeviceId,
    });

    const actionCredential = await this.issueNotificationActionCredential(
      ['reply', 'reopen_todo', 'add_todo', 'send_clarification'],
      {
        employeeId,
        sessionId,
        todoId: options.todoId,
        deviceId: notificationDeviceId,
        }
    );
    const sensitivePayload = {
      type: 'todo_cancelled',
      notificationSpec: createRoutedNotificationSpec('todo'),
      todoId: options.todoId,
      ...notificationActionCredentialPayload(actionCredential),
      title,
      body,
      employeeId,
      sessionId,
      deviceId: notificationDeviceId,
      allowedNotificationRecipientEmails: options.allowedNotificationRecipientEmails,
      cancelledType: options.cancelledType,
      cancelledReason: reasonLabel,
      deepLink,
    };

    const payload: PushNotificationPayload = {
      type: 'todo_cancelled',
      title,
      body,
      actionable: true,
      category: 'todo_actions',
      autoDismiss: false,
      data: {
        employeeId,
        sessionId,
        deviceId: notificationDeviceId,
          cancelledType: options.cancelledType,
        cancelledReason: reasonLabel,
        deepLink,
        preferenceCategory: 'todoCancelled',
      },
    };

    return this.sendToUser(accessToken, payload, sensitivePayload);
  }

  /**
   * Send a session error notification
   */
  async sendSessionErrorNotification(
    accessToken: string | null,
    employeeId: string,
    sessionId: string
  ): Promise<PushNotificationDeliveryResult[]> {
    const deviceId = resolveNotificationRemoteDeviceId();
    const sensitivePayload = {
      type: 'session_error',
      notificationSpec: createRoutedNotificationSpec('session'),
      employeeId,
      sessionId,
      deviceId,
      deepLink: buildSessionNotificationDeepLink(employeeId, sessionId, { deviceId }),
    };

    const payload: PushNotificationPayload = {
      type: 'session_error',
      title: 'Aglit AI',
      body: 'Something went wrong',
      actionable: true,
      category: 'session_reply',
      data: { employeeId, sessionId, deviceId },
    };

    return this.sendToUser(accessToken, payload, sensitivePayload);
  }

  /**
   * Revoke a device (mark as revoked without deleting)
   */
  async revokeDevice(
    userEmail: string,
    deviceId: string
  ): Promise<{ success: boolean; error?: string }> {
    try {
      const device = await this.storageManager.get<RegisteredPushDevice>(
        STORAGE_NAMESPACE,
        deviceId
      );

      if (!device) {
        return { success: false, error: 'Device not found' };
      }

      if (device.userEmail !== userEmail) {
        return { success: false, error: 'Unauthorized' };
      }

      const updatedDevice: RegisteredPushDevice = {
        ...device,
        status: 'revoked',
        updatedAt: new Date().toISOString(),
      };

      await this.storageManager.put(STORAGE_NAMESPACE, deviceId, updatedDevice);
      console.log(`🔔 [PushNotificationService] Revoked device: ${deviceId}`);

      return { success: true };
    } catch (error) {
      console.error('❌ [PushNotificationService] Failed to revoke device:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to revoke device',
      };
    }
  }
}
