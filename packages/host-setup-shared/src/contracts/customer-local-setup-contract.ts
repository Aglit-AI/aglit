import type { ComputerSetupResourceOffer } from './customer-computer-resources';
import {customerWindowsConfiguredEmployeeIdPattern} from './customer-windows-configured-agent';
/** Presentation only. The MAS producer additionally requires native admission;
 * neither this enum nor a renderer claim grants VM/runtime authority. */
export const customerMacHostPlatformSchema={type:'object',additionalProperties:false,required:['supported','os','vmEngine'],properties:{supported:{const:true},os:{const:'mac'},vmEngine:{enum:['tart','apple-virtualization']}}} as const;
export type CustomerMacHostPlatform={supported:true;os:'mac';vmEngine:typeof customerMacHostPlatformSchema.properties.vmEngine.enum[number]};
export function parseCustomerMacHostPlatform(value:unknown):Readonly<CustomerMacHostPlatform> {
  const v=value as CustomerMacHostPlatform;
  if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).sort().join(',')!=='os,supported,vmEngine'||v.supported!==true||v.os!=='mac'||!customerMacHostPlatformSchema.properties.vmEngine.enum.includes(v.vmEngine))throw Error('Closed native Mac platform required');
  return Object.freeze({...v});
}
/** Native setup contract. These fields never authenticate a backend account. */
export const customerDefaultEmployeeName = 'Lucas';
export function resolveCustomerDefaultEmployeeName(platform: 'desktop' | 'mobile'): string {
  return platform === 'mobile' ? 'Myra' : customerDefaultEmployeeName;
}
export const customerLocalProviders = ['codex'] as const;
export const customerMacLocalProviders = ['codex', 'grok', 'muse', 'antigravity', 'claude'] as const;
export const customerWindowsLocalProviders = customerMacLocalProviders;
export type CustomerLocalProvider = typeof customerMacLocalProviders[number];

/** A new provider session is created only through explicit native OAuth. */
export const customerLocalProviderConnectionSchema = {
  type: 'object', additionalProperties: false, required: ['provider', 'source'],
  properties: { provider: { enum: customerLocalProviders }, source: { enum: ['new-login'] } },
} as const;
export type CustomerLocalProviderConnection = { provider: typeof customerLocalProviders[number]; source: typeof customerLocalProviderConnectionSchema.properties.source.enum[number] };

export const customerLocalDraftSchema = {
  type: 'object', additionalProperties: false,
  required: ['providers', 'primaryProvider', 'model', 'systemPrompt'],
  properties: {
    employeeName: { type: 'string', maxLength: 100 },
    providers: { type: 'array', minItems: 1, maxItems: customerMacLocalProviders.length, uniqueItems: true, items: { enum: customerMacLocalProviders } },
    primaryProvider: { enum: customerMacLocalProviders },
    model: { type: 'string', minLength: 1, maxLength: 128 },
    systemPrompt: { type: 'string', maxLength: 16000 },
    modelSource: { const: 'account-pool' },
  },
} as const;

/** Explicit team account pool choice. The guest holds no provider credential; its turns use
 * `local:aglit-account-pool` through its own enrolled device key and fail visibly without a grant. */
export const customerAccountPoolModelSource = 'account-pool' as const;
export type CustomerAccountPoolOffer = { name: string; models: string[] };

export interface CustomerLocalDraft {
  employeeName: string;
  providers: CustomerLocalProvider[];
  primaryProvider: CustomerLocalProvider | null;
  model: string | null;
  systemPrompt: string;
  modelSource?: typeof customerAccountPoolModelSource;
}

/** Main-owned completion only; never a renderer claim or runtime authorization. */
export const customerLocalNativeSetupCompleteSchema = {
  type: 'object', additionalProperties: false,
  required: ['kind', 'uid', 'installationId', 'hostBinding', 'vmId', 'enrollmentRevision', 'employeeId'],
  properties: {
    kind: { const: 'customer-local-native-setup-complete-v1' },
    uid: { type: 'integer', minimum: 1 },
    installationId: { type: 'string', format: 'uuid' },
    hostBinding: { type: 'string', pattern: '^customer-mac:[a-f0-9]{64}$' },
    vmId: { type: 'string', pattern: '^aglit-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$' },
    enrollmentRevision: { type: 'string', format: 'uuid' }, employeeId: { type: 'string', format: 'uuid' },
  },
} as const;
export type CustomerLocalNativeSetupComplete = Readonly<{
  kind: 'customer-local-native-setup-complete-v1'; uid: number; installationId: string;
  hostBinding: string; vmId: string; enrollmentRevision: string; employeeId: string;
}>;
export function parseCustomerLocalNativeSetupComplete(value: unknown): CustomerLocalNativeSetupComplete {
  const v = value as CustomerLocalNativeSetupComplete;
  const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
  if (!v || typeof v !== 'object' || Array.isArray(v) ||
      Object.keys(v).sort().join(',') !== 'employeeId,enrollmentRevision,hostBinding,installationId,kind,uid,vmId' ||
      v.kind !== 'customer-local-native-setup-complete-v1' || !Number.isSafeInteger(v.uid) || v.uid < 1 ||
      [v.installationId, v.enrollmentRevision, v.employeeId, v.hostBinding, v.vmId].some(item => typeof item !== 'string') ||
      !uuid.test(v.installationId) || !uuid.test(v.enrollmentRevision) || !uuid.test(v.employeeId) ||
      !/^customer-mac:[a-f0-9]{64}$/.test(v.hostBinding) || !v.vmId.startsWith('aglit-') || !uuid.test(v.vmId.slice(6)))
    throw Error('Mini computer enrollment receipt does not match its original identity');
  return Object.freeze({ kind: v.kind, uid: v.uid, installationId: v.installationId,
    hostBinding: v.hostBinding, vmId: v.vmId, enrollmentRevision: v.enrollmentRevision, employeeId: v.employeeId });
}
export interface CustomerLocalDetection {
  provider: CustomerLocalProvider;
  status: 'available' | 'missing' | 'unavailable';
  source?: 'default-file' | 'default-keychain' | 'protected-local-login';
}
/** Historical setup evidence. This never authorizes a computer action. */
export interface CustomerLocalNativeValidation {
  state: 'waiting-for-native-onboarding' | 'validating' | 'validated' | 'revoked';
  reason: 'start-chat' | 'choose-one-chat' | 'browser-action-pending' | 'browser-action-rejected' |
    'browser-frame-pending' | 'verified' | 'owner-or-invocation-changed' | 'expired';
  validatedAt?: number;
}
/** Private Windows setup receipts are progress only, never computer-access grants. */
export const customerWindowsActivationSchema = {
  type: 'object', additionalProperties: false, required: ['state'],
  properties: {
    state: { enum: ['bootstrapping', 'waiting-for-codex-installation', 'installed', 'error'] },
    employeeId: { type: 'string', pattern: customerWindowsConfiguredEmployeeIdPattern },
  },
  if: { required: ['employeeId'] }, then: { properties: { state: { const: 'installed' } } },
} as const;
export interface CustomerWindowsActivationCheckpoint {
  state: 'bootstrapping' | 'waiting-for-codex-installation' | 'installed' | 'error';
  employeeId?: string;
}
export const customerWindowsApplicationBootstrapSchema = {
  oneOf: [
    {
      type: 'object', additionalProperties: false,
      required: ['state', 'sourceCommit', 'version', 'nativeRuntimeHandoff'],
      properties: {
        state: { const: 'waiting-for-codex-installation' },
        sourceCommit: { type: 'string', pattern: '^[a-f0-9]{40}$' },
        version: { type: 'string', pattern: '^\\d+\\.\\d+\\.\\d+$' },
        nativeRuntimeHandoff: { const: 'unverified' },
      },
    },
    {
      type: 'object', additionalProperties: false,
      required: ['state', 'sourceCommit', 'version', 'nativeRuntimeHandoff'],
      properties: {
        state: { const: 'installed' },
        sourceCommit: { type: 'string', pattern: '^[a-f0-9]{40}$' },
        version: { type: 'string', pattern: '^\\d+\\.\\d+\\.\\d+$' },
        nativeRuntimeHandoff: { const: 'unverified' },
      },
    },
  ],
} as const;
export type CustomerWindowsApplicationBootstrap = {
  state: 'waiting-for-codex-installation'; sourceCommit: string; version: string;
  nativeRuntimeHandoff: 'unverified';
} | {
  state: 'installed'; sourceCommit: string; version: string; nativeRuntimeHandoff: 'unverified';
};
export function parseCustomerWindowsActivation(value: unknown): CustomerWindowsActivationCheckpoint {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Native Windows setup checkpoint unavailable');
  const v = value as Record<string, unknown>;
  if (Object.keys(v).some(key => !['state', 'employeeId'].includes(key)) ||
      !customerWindowsActivationSchema.properties.state.enum.some(state => state === v.state) ||
      (v.employeeId !== undefined && (v.state !== 'installed' || typeof v.employeeId !== 'string' ||
        !new RegExp(customerWindowsActivationSchema.properties.employeeId.pattern).test(v.employeeId))))
    throw new Error('Closed native Windows setup checkpoint required');
  return { state: v.state as CustomerWindowsActivationCheckpoint['state'],
    ...(v.employeeId !== undefined ? { employeeId: v.employeeId as string } : {}) };
}
export function parseCustomerWindowsApplicationBootstrap(value: unknown, sourceCommit: string, version: string): CustomerWindowsApplicationBootstrap {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Native Windows app setup receipt unavailable');
  const v = value as Record<string, unknown>;
  const branch = v.state === 'waiting-for-codex-installation' ? customerWindowsApplicationBootstrapSchema.oneOf[0]
    : v.state === 'installed' ? customerWindowsApplicationBootstrapSchema.oneOf[1] : null;
  if (!branch || Object.keys(v).sort().join(',') !== [...branch.required].sort().join(',') ||
      v.sourceCommit !== sourceCommit || !/^[a-f0-9]{40}$/.test(sourceCommit) ||
      v.version !== version || !/^\d+\.\d+\.\d+$/.test(version) || v.nativeRuntimeHandoff !== 'unverified')
    throw new Error('Closed source-bound Windows app setup receipt required');
  return { ...v } as CustomerWindowsApplicationBootstrap;
}
export type CustomerWindowsVmEngine='openvmm';
export interface CustomerLocalSetupState {
  localSetupAvailable: true;
  /** Main derives these documents from the selected original image and engine. */
  setupTerms?:import('./customer-computer-setup').ComputerSetupTerms;
  resourceOffer?: ComputerSetupResourceOffer;
  /** Whole GB free on the host volume holding the mini computer. */
  hostFreeGB?: number;
  configurationAvailable: boolean;
  /** A historical draft is displayed as Codex recovery choices until explicitly saved. */
  requiresConfigurationSave?: boolean;
  providerChoicesEditable?: boolean;
  platform: CustomerMacHostPlatform |
    { supported: true; os: 'windows'; vmEngine: CustomerWindowsVmEngine; preparation: 'ready' | 'enable-virtualization' | 'enable-windows-feature' | 'restart-windows' } |
    { supported: false; os: 'mac' | 'windows' | 'other'; reason: string };
  engine?: 'missing' | 'ready' | 'verification-unavailable';
  detectedAccounts: CustomerLocalDetection[];
  modelAccounts?: import('./customer-oauth-account').CustomerModelAccountView[];
  /** Present only when this computer's team holds an Aglit Account Pool grant. */
  accountPool?: CustomerAccountPoolOffer | null;
  draft: CustomerLocalDraft | null;
  signedInAccount?: { email: string };
  vm: {
    /** Main-owned presentation only; actual resume still validates native enrollment and health. */
    setupComplete?: boolean;
    /** Explicit native stop intent, exposed only after the original VM is confirmed stopped. */
    manuallyStopped?: boolean;
    state: 'new' | 'creating' | 'setup' | 'enrolled';
    creationRetryAvailable?: boolean;
    vmId?: string;
    imageDigest?:string;
    tartVersion?:string;
    phase?: string;
    pauseReason?: 'host-memory';
    downloadedBytes?: number;
    renewalRequired?: boolean;
    /** Native progress only. Enrollment does not grant runtime or GUI readiness. */
    setupMethod?: 'factory' | 'vendor';
    factoryCheckpoint?: 'preparing' | 'account-enrolled' | 'desktop-verified' | 'interrupted';
    guidedSteps?: readonly string[];
    selectionLocked?: boolean;
    /** Native copy progress only. A host sign-in cannot replace this guest login. */
    codexAccountCopy?: 'not-copied' | 'copying' | 'ready';
    providerAccountCopies?: Partial<Record<CustomerLocalProvider, 'not-copied' | 'copying' | 'ready'>>;
    nativeValidation?: CustomerLocalNativeValidation;
    runtime?: { state: 'stopped' | 'starting' | 'ready' | 'recovering' | 'error'; error?: string };
    /** Latest guest setup failure since configuration last succeeded; mapped to known messages in the UI. */
    lastSetupFailure?: { error: string; at: number; count: number };
    configuration?: {
      state: 'installed' | 'bootstrapping' | 'waiting-for-login' | 'waiting-for-codex-installation' | 'ready' | 'error';
      employeeId?: string;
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

/** A configured guest can open its product UI to perform native onboarding.
 * This does not promote installation to validated readiness. */
export function canOpenCustomerHostProduct(setup: CustomerLocalSetupState): boolean {
  return setup.vm.state === 'enrolled' && Boolean(setup.vm.configuration?.employeeId) &&
    ['installed', 'ready'].includes(setup.vm.configuration?.state ?? '') &&
    setup.vm.runtime?.state === 'ready' &&
    // Windows tool readiness belongs to Desktop and cannot block reconnecting
    // its already configured product. This grants no native tool authority.
    (setup.platform.os === 'windows' || !setup.vm.nativeValidation ||
      ['waiting-for-native-onboarding', 'validating', 'validated'].includes(setup.vm.nativeValidation.state));
}

