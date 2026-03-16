export type WebSdkActionContext = {
  toolId: string;
  action: string;
  input: Record<string, unknown>;
};

export type WebSdkActionResult = {
  response: string;
  attachments: string[];
  error?: string;
  needsUserAction?: boolean;
  reason?: string;
  ready?: boolean;
  browserFallbackHint?: string;
  nextStepHint?: string;
  windowId?: string;
  tabId?: string;
  appId?: string;
};

type RuntimeFns = {
  runTool: (request: {
    toolName: string;
    args: Record<string, unknown>;
    reason: string;
    timeoutMs?: number;
    hiddenFromConversation?: boolean;
  }) => Promise<unknown>;
  unwrapToolResult: (response: unknown) => any;
  sleep: (ms: number) => Promise<void>;
};

type Target = {
  tabId?: string | number;
  windowId?: string;
};

export type WebSdkToolConfig = {
  appId: string;
  providerName?: string;
  baseUrl: string;
  newChatUrl?: string;
  settingsUrl?: string;
  signInUrl?: string;
  googleAccountChooserUrl?: string;
  composerSelectors: string[];
  responseSelectors: string[];
  uploadSelector?: string;
  fileInputKeys?: string[];
  uploadCandidateSelectors?: string[];
  uploadActivatorSelectors?: string[];
  allowUploadFailureForSend?: boolean;
  submitControlSelectors?: string[];
  submitViaEnter?: boolean;
  requireSubmitControlClick?: boolean;
  sendActions: string[];
  uploadOnlyActions: string[];
  mediaActions: string[];
};

const toNonEmptyString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const toTabId = (value: unknown): string | number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value);
  const text = toNonEmptyString(value);
  if (!text) return undefined;
  return /^\d+$/.test(text) ? Number(text) : text;
};

const toWindowId = (value: unknown): string | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(Math.trunc(value));
  }
  return toNonEmptyString(value);
};

const targetToOutput = (target: Target, appId?: string): Partial<WebSdkActionResult> => ({
  ...(target.windowId ? { windowId: target.windowId } : {}),
  ...(target.tabId !== undefined ? { tabId: String(target.tabId) } : {}),
  ...(appId ? { appId } : {}),
});

export const runWebSdkAction = async (
  context: WebSdkActionContext,
  _runtime: RuntimeFns,
  config: WebSdkToolConfig
): Promise<WebSdkActionResult> => {
  const target: Target = {
    tabId: toTabId(context.input.tabId),
    windowId: toWindowId(context.input.windowId),
  };

  return {
    response: `Shared web SDK action runtime is disabled for ${context.toolId}. Implement action logic in the custom tool implementation.`,
    attachments: [],
    error: 'unsupported_shared_runtime',
    ...targetToOutput(target, config.appId),
  };
};

export const __webActionsTestUtils = {};
