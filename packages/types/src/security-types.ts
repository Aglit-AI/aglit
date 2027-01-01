// Only these chat-scoped categories can request a live desktop banner.
export const desktopChatCategories = [
  'taskCreated', 'taskCompleted', 'taskUpdates', 'todoCompleted', 'todoCancelled',
  'approvals', 'clarifications', 'chatReplies', 'stalledChats', 'reviews',
] as const;
export type DesktopChatCategory = typeof desktopChatCategories[number];
export function isDesktopChatCategory(value: unknown): value is DesktopChatCategory {
  return typeof value === 'string' && desktopChatCategories.some(key => key === value);
}

export type RemoteSessionStatus = 'active' | 'revoked' | 'expired';

export interface RemoteSessionLocation {
  city?: string | null;
  region?: string | null;
  /** Short region code, e.g. "CA". */
  regionCode?: string | null;
  /** ISO 3166-1 alpha-2 country code. */
  country?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  timezone?: string | null;
  /** Network operator the request came through, e.g. "Comcast Cable". */
  network?: string | null;
  /** Tailscale address of the requester (Staging over the tailnet). */
  tailnetAddress?: string | null;
  /** The requesting device, resolved on the approving device with `tailscale whois`. */
  tailnetDevice?: { name: string; os?: string | null; owner?: string | null } | null;
  accuracyRadiusKm?: number | null;
  lookupSource?: string | null;
  resolvedAt?: string | null;
}

/** Supported algorithms for request signing */
export type SigningKeyAlgorithm = 'Ed25519' | 'RSA-SHA256';

/** Supported algorithms for encrypted session key exchange */
export type EncryptionKeyAlgorithm = 'ECDH-P256';

export interface RemoteClientSession {
  sessionId: string;
  userEmail: string;
  deviceFingerprint: string;
  deviceLabel: string;
  userAgent?: string | null;
  userAgentSummary?: string | null;
  ipAddress?: string | null;
  location?: RemoteSessionLocation | null;
  createdAt: string;
  lastAccessedAt: string | null;
  expiresAt: string | null;
  revokedAt?: string | null;
  status: RemoteSessionStatus;

  /**
   * Public key (base64) for verifying request signatures.
   * Null for legacy sessions created before signing was introduced.
   */
  signingPublicKey?: string | null;

  /**
   * Algorithm used for the signing key (default: Ed25519).
   */
  signingKeyAlgorithm?: SigningKeyAlgorithm | null;

  /**
   * Client public key (base64 DER/SPKI) for deriving encrypted session keys.
   */
  encryptionPublicKey?: string | null;

  /**
   * Server public key (base64 DER/SPKI) that pairs with the client's key.
   */
  encryptionServerPublicKey?: string | null;

  /**
   * Algorithm used for encryption key exchange.
   */
  encryptionKeyAlgorithm?: EncryptionKeyAlgorithm | null;
}

export type RemoteTwoFactorChallengeStatus = 'pending' | 'verified' | 'expired' | 'revoked';

export interface RemoteTwoFactorChallenge {
  challengeId: string;
  userEmail: string;
  deviceFingerprint: string;
  deviceLabel: string;
  userAgent?: string | null;
  userAgentSummary?: string | null;
  ipAddress?: string | null;
  /** Approximate location of the requesting browser (IP geolocation; may be off for VPNs). */
  location?: RemoteSessionLocation | null;
  code?: string | null;
  createdAt: string;
  expiresAt: string;
  verifiedAt?: string | null;
  revokedAt?: string | null;
  attempts: number;
  lastAttemptAt?: string | null;
  status: RemoteTwoFactorChallengeStatus;
}

export interface RemoteSessionSummary {
  sessions: RemoteClientSession[];
  challenges: RemoteTwoFactorChallenge[];
}

export type RemoteSessionFailureReason =
  | 'missing_session'
  | 'invalid_session'
  | 'revoked'
  | 'expired'
  | 'two_factor_disabled'
  | 'challenge_required'
  | 'signature_required'
  | 'invalid_signature'
  | 'invalid_timestamp'
  | 'signature_expired'
  | 'nonce_reused'
  | 'no_signing_key'
  | 'no_encryption_key';

export interface RemoteSessionAuthStatus {
  authenticated: boolean;
  requiresTwoFactor: boolean;
  sessionId?: string | null;
  sessionToken?: string | null;
  serverEncryptionPublicKey?: string | null;
  challenge?: {
    challengeId: string;
    deviceLabel: string;
    userAgentSummary?: string | null;
    expiresAt: string;
    createdAt: string;
  } | null;
  reason?: RemoteSessionFailureReason;
}

export type RemoteChallengeVerificationFailure =
  | 'challenge_not_found'
  | 'challenge_expired'
  | 'challenge_revoked'
  | 'invalid_code'
  | 'already_verified'
  | 'two_factor_disabled'
  | 'encryption_key_missing'
  | 'encryption_key_invalid'
  | 'signing_key_invalid';

export interface RemoteChallengeVerificationResult {
  success: boolean;
  sessionToken?: string;
  session?: RemoteClientSession;
  reason?: RemoteChallengeVerificationFailure;
  message?: string;
  /** Whether a signing key was stored for this session */
  signingKeyRegistered?: boolean;
  /** Whether an encryption key was stored for this session */
  encryptionKeyRegistered?: boolean;
  /** Server encryption public key to allow the client to derive the shared secret */
  serverEncryptionPublicKey?: string | null;
}

// ===============================
// PUSH NOTIFICATION TYPES
// ===============================

export type PushNotificationPlatform = 'ios' | 'android' | 'web';

export type PushNotificationService = 'apns' | 'fcm' | 'expo' | 'webpush';

export type APNsEnvironment = 'development' | 'production';

export type PushNotificationStatus = 'active' | 'revoked' | 'expired';

export interface RegisteredPushDevice {
  deviceId: string;
  userEmail: string;
  pushToken: string;
  platform: PushNotificationPlatform;
  service: PushNotificationService;
  deviceLabel: string;
  /** Stable opaque identity for one app installation. */
  installationId?: string | null;
  /** Signed aps-environment entitlement for an iOS APNs installation. */
  apnsEnvironment?: APNsEnvironment | null;
  deviceFingerprint?: string | null;
  /** Base64 SPKI DER public key for notification payload encryption */
  encryptionPublicKey?: string | null;
  /** Web Push subscription keys for browser notification subscriptions */
  webPushKeys?: {
    p256dh: string;
    auth: string;
  } | null;
  appVersion?: string | null;
  osVersion?: string | null;
  createdAt: string;
  updatedAt: string;
  lastNotificationAt?: string | null;
  status: PushNotificationStatus;
}

export type PushNotificationType =
  | 'sign_in_requested'
  | 'tool_approval_required'
  | 'task_clarification_required'
  | 'task_created'
  | 'task_updated'
  | 'agent_message'
  | 'session_completed'
  | 'session_error'
  | 'todo_completed'
  | 'todo_cancelled';

/**
 * Action button for actionable notifications
 */
export interface PushNotificationAction {
  /** Unique identifier for this action */
  id: string;
  /** Button label shown to user */
  title: string;
  /** Options for this action */
  options?: {
    /** Whether this is a destructive action (shown in red on iOS) */
    destructive?: boolean;
    /** Whether authentication is required to perform this action */
    authenticationRequired?: boolean;
    /** Whether this action opens the app in foreground */
    foreground?: boolean;
  };
}

export type PushNotificationActionKind =
  | 'reply'
  | 'approve'
  | 'reject'
  | 'add_todo'
  | 'reopen_todo'
  | 'send_clarification';

/**
 * A short-lived credential embedded only in the encrypted notification payload.
 * It is scoped to one canonical task/session/action and consumed idempotently.
 */
export interface PushNotificationActionCredential {
  endpoint: string;
  token: string;
  idempotencyKey: string;
  expiresAt: string;
  allowedActions: PushNotificationActionKind[];
}

export const TASK_LIFECYCLE_ACTIONS = [
  { identifier: 'cancel_task', buttonTitle: 'Cancel Task' },
  { identifier: 'reassign_task', buttonTitle: 'Reassign' },
  { identifier: 'complete_task', buttonTitle: 'Mark Complete' },
] as const;

export type TaskLifecycleAction = (typeof TASK_LIFECYCLE_ACTIONS)[number]['identifier'];

export const isTaskLifecycleAction = (value: unknown): value is TaskLifecycleAction =>
  TASK_LIFECYCLE_ACTIONS.some(({ identifier }) => identifier === value);

export const TASK_CONTINUE_MESSAGE = 'Continue where you left off';

const isNotificationActionLabel = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 48 && value.trim() === value &&
  !/[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/.test(value);

export interface TaskNotificationSpecV1 {
  version: 1;
  destination: 'task';
  actions: { kind: TaskLifecycleAction | 'continue_task'; label: string }[];
}

export function readTaskNotificationSpec(value: unknown): TaskNotificationSpecV1 | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const spec = value as Record<string, unknown>;
  if (Object.keys(spec).length !== 3 || spec.version !== 1 || spec.destination !== 'task' ||
      !Array.isArray(spec.actions) || spec.actions.length < 1 || spec.actions.length > 4) return null;
  const actions: TaskNotificationSpecV1['actions'] = [];
  for (const candidate of spec.actions) {
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate) ||
        Object.keys(candidate).length !== 2) return null;
    const { kind, label } = candidate as Record<string, unknown>;
    if ((!isTaskLifecycleAction(kind) && kind !== 'continue_task') ||
        !isNotificationActionLabel(label) ||
        actions.some(action => action.kind === kind)) return null;
    actions.push({ kind, label });
  }
  return { version: 1, destination: 'task', actions };
}

const chatReply = { kind: 'reply', label: 'Reply' } as const;
const addTodo = { kind: 'add_todo', label: 'Add to-do' } as const;
const approvalActions = [
  { kind: 'approve', label: 'Approve' },
  { kind: 'reject', label: 'Reject' },
  chatReply,
] as const;

export const ROUTED_NOTIFICATION_POLICIES = {
  session: { destination: 'chat', actions: [chatReply, addTodo] },
  todo: { destination: 'chat', actions: [chatReply, addTodo, { kind: 'reopen_todo', label: 'Reopen to-do' }] },
  approval: { destination: 'chat', actions: approvalActions },
  approvalResource: {
    destination: 'chat', actions: [{ kind: 'open_approval_resource', label: 'Open resource' }, ...approvalActions],
  },
  workflow: { destination: 'workflow', actions: [] },
  workflowWithSession: { destination: 'workflow', actions: [chatReply, addTodo] },
} as const;

export type RoutedNotificationPolicy = keyof typeof ROUTED_NOTIFICATION_POLICIES;
type RouteActionKind = (typeof ROUTED_NOTIFICATION_POLICIES)[RoutedNotificationPolicy]['actions'][number]['kind'];

export interface RoutedNotificationSpecV1 {
  version: 1;
  destination: 'chat' | 'workflow';
  actions: { kind: RouteActionKind; label: string }[];
}

export function readRoutedNotificationSpec(
  value: unknown, policy: RoutedNotificationPolicy
): RoutedNotificationSpecV1 | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const { destination } = ROUTED_NOTIFICATION_POLICIES[policy];
  const allowedActions: readonly RoutedNotificationSpecV1['actions'][number][] = ROUTED_NOTIFICATION_POLICIES[policy].actions;
  const spec = value as Record<string, unknown>;
  if (Object.keys(spec).length !== 3 || spec.version !== 1 || spec.destination !== destination ||
      !Array.isArray(spec.actions) || spec.actions.length > allowedActions.length) return null;
  const actions: RoutedNotificationSpecV1['actions'] = [];
  for (const candidate of spec.actions) {
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate) ||
        Object.keys(candidate).length !== 2) return null;
    const { kind, label } = candidate as Record<string, unknown>;
    const allowedAction = allowedActions.find(action => action.kind === kind);
    if (!allowedAction || !isNotificationActionLabel(label) ||
        actions.some(action => action.kind === allowedAction.kind)) return null;
    actions.push({ kind: allowedAction.kind, label });
  }
  return { version: 1, destination, actions };
}

/** Categories define which action buttons appear for notification types. */
export type PushNotificationCategory =
  | 'tool_approval'
  | 'session_reply'
  | 'task_actions'
  | 'task_management'
  | 'todo_actions'
  | 'session_reply_1'
  | 'session_reply_2'
  | 'session_reply_3';

export interface PushNotificationPayload {
  type: PushNotificationType;
  title: string;
  body: string;
  /**
   * When true, this is an actionable notification with full details and action buttons.
   *
   * ⚠️ PRIVACY WARNING: Actionable notification content is NOT encrypted.
   * The title, body, and data pass through Apple (APNs) or Google (FCM) servers
   * in plain text - Apple/Google can read this content.
   */
  actionable?: boolean;
  /** Category identifier for action buttons (e.g., 'tool_approval', 'session_reply') */
  category?: PushNotificationCategory;
  /** Keep the delivered notification visible after interaction where the platform supports it. */
  autoDismiss?: boolean;
  /**
   * URL to an image to display in the notification (rich notification).
   * On iOS, requires a Notification Service Extension to download and attach.
   * On macOS, displayed as the notification icon.
   */
  imageUrl?: string;
  data?: {
    /** Endpoint-authorized recipient audience; content redaction must preserve this restriction. */
    allowedNotificationRecipientEmails?: string[];
    /** Canonical attention identity shared by authenticated SSE and push delivery. */
    eventId?: string;
    /** Producer timestamp; transport delivery must not reset replay freshness. */
    createdAt?: string;
    employeeId?: string;
    agentName?: string;
    sessionId?: string;
    taskId?: string;
    taskRunId?: string;
    todoId?: string;
    taskName?: string;
    ticketId?: string;
    deviceId?: string;
    workspaceId?: string;
    id?: string;
    displayName?: string;
    actionLabel?: string;
    appIcon?: string;
    toolName?: string;
    /** Original audited execution associated with a completion notification. */
    toolExecutionId?: string;
    /** Original proof image attached to a completion notification. */
    proofImageUrl?: string;
    toolReason?: string;
    approvalImage?: string;
    /** Tool arguments for display (only sent when actionable is true) */
    toolArgs?: string;
    /** Full final message content (only sent when actionable is true) */
    finalMessage?: string;
    /** Original user message that started the session */
    userMessage?: string;
    cancelledType?: string;
    cancelledReason?: string;
    deepLink?: string;
    /** Native background action endpoint; only present after per-device decryption. */
    notificationActionEndpoint?: string;
    /** Scoped single-use credential; only present after per-device decryption. */
    notificationActionToken?: string;
    /** Stable retry key used to return the original result without re-executing. */
    notificationActionIdempotencyKey?: string;
    notificationActionExpiresAt?: string;
    notificationActionAllowed?: PushNotificationActionKind[];
    /** Backend-owned reason the in-product chat should request attention. */
    attentionKind?: 'speak' | 'reply' | 'clarification' | 'approval' | 'open_window';
    /** Marks a notification as requiring prompt user attention. */
    urgent?: boolean;
    /** User-global preference bucket used by the public push worker. */
    preferenceCategory?:
      | 'taskCreated'
      | 'taskCompleted'
      | 'taskUpdates'
      | 'todoCompleted'
      | 'todoCancelled'
      | 'approvals'
      | 'clarifications'
      | 'chatReplies'
      | 'taskReassigned'
      | 'handoffFailures'
      | 'handoffSettled'
      | 'stalledChats'
      | 'reviews'
      | 'teamInvitations'
      | 'employeeHealth'
      | 'pipelineHealth'
      | 'hostHealth';
    /** Follow-up suggestion 1 (only sent when actionable is true) */
    followUp1?: string;
    /** Follow-up suggestion 2 (only sent when actionable is true) */
    followUp2?: string;
    /** Follow-up suggestion 3 (only sent when actionable is true) */
    followUp3?: string;
    /** Encrypted payload for per-device notification data */
    encryptedPayload?: {
      senderPublicKey: string;
      envelope: {
        _aglitEncrypted: true;
        algorithm: 'AES-256-GCM';
        nonce: string;
        ciphertext: string;
      };
    };
  };
}

export interface PushNotificationDeliveryResult {
  deviceId: string;
  success: boolean;
  error?: string;
  /** The relay intentionally did not attempt delivery (for example a disabled preference). */
  suppressed?: boolean;
  /** Whether this registration was selected as the canonical physical installation target. */
  selected?: boolean;
  /** Machine-readable relay selection/suppression reason. */
  reason?: string;
  selectedDeviceId?: string;
  timestamp: string;
}

export type PushNotificationAuditOutcome =
  | 'delivered'
  | 'partially_delivered'
  | 'failed'
  | 'suppressed'
  | 'no_devices';

export interface PushNotificationAuditAttempt {
  deviceId: string;
  platform: PushNotificationPlatform;
  service: PushNotificationService;
  success: boolean;
  suppressed?: boolean;
  reason?: string;
  error?: string;
}

/** Durable, token-free record of one notification dispatch for the authenticated recipient. */
export interface PushNotificationAuditAttention {
  eventId?: string;
  employeeId: string;
  sessionId: string;
  deviceId: string;
  taskId?: string;
  taskName?: string;
  ticketId?: string;
  agentName?: string;
  attentionKind?: string;
}

export interface PushNotificationAuditRecord {
  id: string;
  type: PushNotificationType | 'team_invitation_sent';
  title: string;
  body: string;
  imageUrl?: string | null;
  createdAt: string;
  outcome: PushNotificationAuditOutcome;
  deliveredCount: number;
  attempts: PushNotificationAuditAttempt[];
  /** Allowlisted chat target; never contains notification action credentials. */
  attention?: PushNotificationAuditAttention;
}
export {
  REMOTE_ACCESS_CORS_ALLOWED_HEADERS,
  REMOTE_ACCESS_CORS_ALLOWED_HEADERS_VALUE,
} from './security/cors';

export interface DeviceRegistrationRequest {
  pushToken: string;
  platform: PushNotificationPlatform;
  service?: PushNotificationService;
  deviceLabel: string;
  /** Stable opaque identity for one app installation. */
  installationId?: string;
  /** Signed aps-environment entitlement for an iOS APNs installation. */
  apnsEnvironment?: APNsEnvironment;
  deviceFingerprint?: string;
  /** Base64 SPKI DER public key for notification payload encryption */
  encryptionPublicKey?: string | null;
  /** Web Push subscription keys for browser notification subscriptions */
  webPushKeys?: {
    p256dh: string;
    auth: string;
  };
  appVersion?: string;
  osVersion?: string;
}

export interface DeviceRegistrationResponse {
  success: boolean;
  deviceId?: string;
  error?: string;
}

export interface DeviceUnregistrationResponse {
  success: boolean;
  error?: string;
}

export interface UserDevicesResponse {
  success: boolean;
  devices: RegisteredPushDevice[];
}

// ===============================
// REQUEST SIGNING TYPES
// ===============================

/**
 * Result of verifying a signed request.
 */
export interface SignatureVerificationResult {
  /** Whether the signature is valid */
  valid: boolean;
  /** Reason for failure if not valid */
  reason?: RemoteSessionFailureReason;
  /** Error message for logging */
  error?: string;
}

/**
 * Headers required for signed requests.
 */
export interface SignedRequestHeaders {
  /** Unique nonce (UUID) - prevents replay attacks */
  'x-aglit-request-nonce': string;
  /** Signature of sha256(JSON.stringify(body) + nonce), base64 encoded */
  'x-aglit-request-signature': string;
}
