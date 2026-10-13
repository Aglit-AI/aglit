/** Native setup contract. These fields never authenticate a backend account. */
export const customerLocalProviders = ['codex', 'claude', 'grok', 'gemini'] as const;
export type CustomerLocalProvider = typeof customerLocalProviders[number];

export const customerLocalDraftSchema = {
  type: 'object', additionalProperties: false,
  required: ['employeeName', 'providers', 'primaryProvider', 'model', 'systemPrompt'],
  properties: {
    employeeName: { type: 'string', minLength: 1, maxLength: 100 },
    providers: { type: 'array', maxItems: 4, uniqueItems: true, items: { enum: customerLocalProviders } },
    primaryProvider: { enum: [...customerLocalProviders, null] },
    model: { type: ['string', 'null'], maxLength: 100 },
    systemPrompt: { type: 'string', maxLength: 16000 },
  },
} as const;

export interface CustomerLocalDraft {
  employeeName: string;
  providers: CustomerLocalProvider[];
  primaryProvider: CustomerLocalProvider | null;
  model: string | null;
  systemPrompt: string;
}
export interface CustomerLocalDetection {
  provider: CustomerLocalProvider;
  status: 'available' | 'missing' | 'unavailable';
  source?: 'default-file' | 'default-keychain';
}
/** Historical setup evidence. This never authorizes a computer action. */
export interface CustomerLocalNativeValidation {
  state: 'waiting-for-native-onboarding' | 'validating' | 'validated' | 'revoked';
  reason: 'start-chat' | 'choose-one-chat' | 'browser-action-pending' | 'browser-action-rejected' |
    'browser-frame-pending' | 'verified' | 'owner-or-invocation-changed' | 'expired';
  validatedAt?: number;
}
export interface CustomerLocalSetupState {
  localSetupAvailable: true;
  configurationAvailable: boolean;
  providerChoicesEditable?: boolean;
  platform: { supported: true; os: 'mac'; vmEngine: 'tart' } |
    { supported: true; os: 'windows'; vmEngine: 'virtualbox-whp'; preparation: 'ready' | 'enable-virtualization' | 'enable-windows-feature' | 'restart-windows' } |
    { supported: false; os: 'mac' | 'windows' | 'other'; reason: string };
  engine?: 'missing' | 'ready' | 'verification-unavailable';
  detectedAccounts: CustomerLocalDetection[];
  draft: CustomerLocalDraft | null;
  signedInAccount?: { email: string };
  vm: {
    state: 'new' | 'creating' | 'setup' | 'enrolled';
    vmId?: string;
    phase?: string;
    downloadedBytes?: number;
    renewalRequired?: boolean;
    guidedSteps?: readonly string[];
    selectionLocked?: boolean;
    nativeValidation?: CustomerLocalNativeValidation;
    runtime?: { state: 'stopped' | 'starting' | 'ready' | 'recovering' | 'error'; error?: string };
    configuration?: {
      state: 'installed' | 'bootstrapping' | 'waiting-for-login' | 'ready' | 'error';
      agentId?: string;
    };
  };
}


/** Parse only the closed private SDK result and compare its native scope with
 * independently enrolled host custody. Return no IDs, tokens or file paths to UI. */
export function parseCustomerNativeValidation(value: unknown, installationId: string): CustomerLocalNativeValidation {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Native setup result unavailable');
  const result = value as Record<string, unknown>;
  const allowed = ['state', 'reason', 'sessionId', 'local_installation_id', 'validatedAt', 'imageAssetUri'];
  if (Object.keys(result).some(key => !allowed.includes(key)) ||
      result.local_installation_id !== installationId ||
      typeof result.state !== 'string' || typeof result.reason !== 'string' ||
      !['waiting-for-native-onboarding', 'validating', 'validated', 'revoked'].includes(result.state) ||
      !['start-chat', 'choose-one-chat', 'browser-action-pending', 'browser-action-rejected', 'browser-frame-pending',
        'verified', 'owner-or-invocation-changed', 'expired'].includes(result.reason) ||
      (result.sessionId !== undefined && (typeof result.sessionId !== 'string' || !/^[A-Za-z0-9._-]{1,128}$/.test(result.sessionId))))
    throw new Error('Native setup result is outside this mini computer');
  if (result.state === 'validated') {
    const asset = typeof result.imageAssetUri === 'string' ?
      /^\/session-assets\/[A-Za-z0-9_-]+\/([A-Za-z0-9._-]+)\/native-control\/browser\/([1-9][0-9]{0,15})\/[a-f0-9]{64}\.(png|jpg)$/.exec(result.imageAssetUri) : null;
    if (result.reason !== 'verified' || typeof result.sessionId !== 'string' ||
        !Number.isSafeInteger(result.validatedAt) || (result.validatedAt as number) < 0 ||
        !asset || asset[1] !== result.sessionId || !Number.isSafeInteger(Number(asset[2])))
      throw new Error('Accepted native browser evidence unavailable');
  } else if (result.validatedAt !== undefined || result.imageAssetUri !== undefined || result.reason === 'verified') {
    throw new Error('Unexpected native browser evidence');
  }
  return { state: result.state as CustomerLocalNativeValidation['state'],
    reason: result.reason as CustomerLocalNativeValidation['reason'],
    ...(result.state === 'validated' ? { validatedAt: result.validatedAt as number } : {}) };
}
