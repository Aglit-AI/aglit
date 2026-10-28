/** Public diagnostics only. No error text, account data or native paths cross IPC. */
export const customerWindowsSetupSaveFailureSchema = {
  type: 'object', additionalProperties: false, required: ['kind', 'stage', 'errorClass', 'nativeCode'],
  properties: {
    kind: { const: 'customer-windows-setup-save-failure-v1' },
    stage: { enum: ['state', 'models', 'owner', 'selection', 'preferences', 'apply', 'persist'] },
    errorClass: { enum: ['Error', 'TypeError', 'SyntaxError', 'RangeError', 'ReferenceError', 'AggregateError', 'AbortError', 'TimeoutError', 'SecurityError', 'Unknown'] },
    nativeCode: { enum: ['EACCES', 'EPERM', 'ENOENT', 'ETIMEDOUT', 'ABORT_ERR', 'ECONNREFUSED', 'ECONNRESET', 'ENETUNREACH', 'EPIPE', 'NONE'] },
  },
} as const;
export type CustomerWindowsSetupSaveStage = typeof customerWindowsSetupSaveFailureSchema.properties.stage.enum[number];
export type CustomerWindowsSetupSaveFailure = Readonly<{
  kind: typeof customerWindowsSetupSaveFailureSchema.properties.kind.const;
  stage: CustomerWindowsSetupSaveStage;
  errorClass: typeof customerWindowsSetupSaveFailureSchema.properties.errorClass.enum[number];
  nativeCode: typeof customerWindowsSetupSaveFailureSchema.properties.nativeCode.enum[number];
}>;
const prefix = 'AGLIT_WINDOWS_SETUP_SAVE:';
export function customerWindowsSetupSaveFailure(stage: CustomerWindowsSetupSaveStage, error: unknown): CustomerWindowsSetupSaveFailure {
  const properties = customerWindowsSetupSaveFailureSchema.properties;
  const name = error instanceof Error ? error.name : undefined;
  const code = error instanceof Error ? Object.getOwnPropertyDescriptor(error, 'code')?.value : undefined;
  return Object.freeze({ kind: properties.kind.const, stage,
    errorClass: properties.errorClass.enum.find(value => value === name) ?? 'Unknown',
    nativeCode: properties.nativeCode.enum.find(value => value === code) ?? 'NONE' });
}
export function customerWindowsSetupSaveFailureMessage(failure: CustomerWindowsSetupSaveFailure): string {
  return prefix + failure.stage + ':' + failure.errorClass + ':' + failure.nativeCode;
}
export function parseCustomerWindowsSetupSaveFailureMessage(message: string): CustomerWindowsSetupSaveFailure | null {
  const wrapper = "Error invoking remote method 'customer-first-party-setup': Error: ";
  const value = message.startsWith(wrapper) ? message.slice(wrapper.length) : message;
  if (!value.startsWith(prefix)) return null;
  const fields = value.slice(prefix.length).split(':');
  if (fields.length !== 3) return null;
  const properties = customerWindowsSetupSaveFailureSchema.properties;
  const stage = properties.stage.enum.find(value => value === fields[0]);
  const errorClass = properties.errorClass.enum.find(value => value === fields[1]);
  const nativeCode = properties.nativeCode.enum.find(value => value === fields[2]);
  return stage && errorClass && nativeCode ? Object.freeze({ kind: properties.kind.const, stage, errorClass, nativeCode }) : null;
}
