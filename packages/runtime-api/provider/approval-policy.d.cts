export type ConsumerToolApprovalMode = 'intelligent' | 'read_only' | 'all';

export interface RuntimeToolApprovalPolicyInput {
  /** Derived from the canonical password action, never from caller approval claims. */
  credentialConsumption?: boolean;
  /** An explicit per-chat choice overrides legacy automatic/hidden bypasses. */
  consumerApprovalMode?: 'intelligent' | 'read_only' | 'all';
  authenticatedEmployeeTaskDelegation: boolean;
  enforceActionPolicy?: boolean;
  requiresApproval: boolean;
  /** Code-owned intelligent policy cannot be disabled by legacy autopilot/hidden flags. */
  enforceActionPolicy?: boolean;
  enableDesktopApprovals: boolean;
  sessionAutoApprove: boolean;
  userInitiated: boolean;
  hiddenToolCallRequested: boolean;
  executeToolsChildCall: boolean;
}

export function consumerToolApprovalMode(value: unknown): ConsumerToolApprovalMode | null;
export function consumerToolRequiresApproval(input: {
  mode: ConsumerToolApprovalMode;
  readOnly: boolean;
  riskScore: number | null;
  sensitive: boolean;
  policyRequiresApproval?: boolean | null;
}): boolean;
export function shouldRequireRuntimeToolApproval(input: RuntimeToolApprovalPolicyInput): boolean;

export function validateToolRiskScore(value: unknown): number | undefined;
export function isToolExecutionAuthorized(input: object): boolean;
export function executeToolWithApproval<T extends object, R>(
  input: T,
  signal: AbortSignal,
  requiresApproval: (input: Readonly<T>) => boolean,
  requestApproval: (input: Readonly<T>, signal: AbortSignal) => Promise<() => boolean>,
  execute: (input: T, signal: AbortSignal) => Promise<R>
): Promise<R>;

/** Managed Codex homes only; the runtime connector admission hook must be installed. */
export function codexRuntimeApprovalConfig(): Record<string, string | boolean>;
