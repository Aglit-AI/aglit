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
export interface CustomerLocalSetupState {
  localSetupAvailable: true;
  configurationAvailable: boolean;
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
    runtime?: { state: 'stopped' | 'starting' | 'ready' | 'recovering' | 'error'; error?: string };
    configuration?: {
      state: 'installed' | 'bootstrapping' | 'waiting-for-login' | 'ready' | 'error';
      agentId?: string;
    };
  };
}
