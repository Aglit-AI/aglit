/** Build-only, metadata-free diagnostics. No native text, paths, stack or error message is emitted. */
import bootstrapDiagnostic from '../../../../packages/host-app/electron/customer-tart-bootstrap-diagnostic.schema.json';
export const qualificationDiagnosticPhases = [
  'module-entry', 'runtime-entry', 'runtime-guard', 'candidate-binding', 'host-directory-custody',
  'candidate-directory-custody', 'app-directory-custody', 'qualification-input', 'qualification-input-read', 'app-file-custody',
  'host-home-custody', 'artifact-parent-custody', 'artifacts-root-custody', 'app-bundle-custody', 'app-contents-custody',
  'app-resources-custody', 'app-executable-directory-custody', 'tart-bundle-custody', 'tart-contents-custody', 'tart-executable-directory-custody',
  'app-input-digests', 'qualification-input-digest', 'app-physical-asar-digest', 'publisher-verify', 'publisher-bundle-seal', 'publisher-bundle-stable', 'publisher-asar', 'publisher-signature', 'publisher-gatekeeper-status',
  'publisher-gatekeeper-assessment', 'publisher-code-flags', 'publisher-bundle-id', 'archive-custody',
  'tart-directory-custody', 'tart-digest', 'tart-verify', 'tart-signature', 'tart-gatekeeper', 'tart-version',
  'capacity-admission', 'profile-create', 'profile-custody', 'electron-ready', 'protected-storage', 'native-owner', 'consumer-create',
  'consumer-status', 'runtime-handoff', 'checkpoint-read', 'checkpoint-bind', 'observation-write',
  'cleanup-owned-vm', 'cleanup-consumer', 'cleanup-custody', 'finished',
] as const;
export const qualificationDiagnosticFunctions = [
  'module', 'main', 'assertRuntime', 'Custody.directory', 'Custody.file', 'Custody.hash', 'Custody.small',
  'Custody.stable', 'Custody.sync', 'Custody.close', 'native', 'verifyPublisher', 'assessPublisher', 'PublisherBundle.seal', 'PublisherBundle.stable', 'verifyTart',
  'parseQualificationInput', 'nativeOwner', 'consumer.create', 'consumer.current', 'consumer.runtimeHandoff',
  'consumer.cancelOwnedSetup', 'consumer.dispose', 'capability.assertLive', 'capability.stopOriginal',
  'checkDesktopContract', 'safeStorage',
] as const;
export const qualificationDiagnosticErrorClasses = [
  'none', 'guard', 'native-failure', 'native-timeout', 'cancelled', 'ENOENT', 'EACCES', 'EPERM', 'ENOTDIR', 'EEXIST', 'ENOSPC', 'other', 'cleanup',
] as const;
type Phase = typeof qualificationDiagnosticPhases[number];
type SourceFunction = typeof qualificationDiagnosticFunctions[number];
type ErrorClass = typeof qualificationDiagnosticErrorClasses[number];
type Context = { phase: Phase; sourceFunction: SourceFunction; sourceLine: number | null };
let current: Context = { phase: 'module-entry', sourceFunction: 'module', sourceLine: null };
const failures = new WeakMap<object, Context & { errorClass: ErrorClass }>();
function lineOf(error: unknown): number | null {
  // Retain no stack text. Only a bounded numeric coordinate from the bundled
  // source is eligible for output; no file/function strings come from a stack.
  try {
    if (!(error instanceof Error) || typeof error.stack !== 'string') return null;
    const value = Number(/(?:main\.(?:js|ts)|runtime-diagnostic\.ts):(\d+):\d+\)?(?:\n|$)/.exec(error.stack)?.[1]);
    return Number.isInteger(value) && value > 0 && value <= 10000000 ? value : null;
  } catch { return null; }
}
function emit(context: Context, errorClass: ErrorClass): void {
  if (!qualificationDiagnosticPhases.includes(context.phase) ||
      !qualificationDiagnosticFunctions.includes(context.sourceFunction) ||
      !qualificationDiagnosticErrorClasses.includes(errorClass)) return;
  process.stderr.write(JSON.stringify({ phase: context.phase, errorClass,
    sourceFunction: context.sourceFunction, sourceLine: context.sourceLine }) + '\n');
}
export function qualificationPhase(phase: Phase, sourceFunction: SourceFunction): void {
  const coordinate = new Error(); Error.captureStackTrace?.(coordinate, qualificationPhase);
  current = { phase, sourceFunction, sourceLine: lineOf(coordinate) }; emit(current, 'none');
}
export function qualificationContext(): Context { return { ...current }; }
export function restoreQualificationContext(context: Context): void { current = { ...context }; }
export function recordQualificationFailure(error: unknown, forcedClass?: ErrorClass): void {
  if (!error || typeof error !== 'object' || failures.has(error)) return;
  let errorClass: ErrorClass = forcedClass ?? 'other';
  if (!forcedClass) {
    try { const code = (error as NodeJS.ErrnoException).code;
      if (['ENOENT', 'EACCES', 'EPERM', 'ENOTDIR', 'EEXIST', 'ENOSPC'].includes(code ?? '')) errorClass = code as ErrorClass;
    } catch { /* Closed fallback only. */ }
  }
  failures.set(error, { ...current, sourceLine: lineOf(error) ?? current.sourceLine, errorClass });
}
export function qualificationGuard(errorClass: ErrorClass = 'guard'): Error {
  const error = new Error('Native factory qualification stopped; the original candidate is preserved');
  Error.captureStackTrace?.(error, qualificationGuard); recordQualificationFailure(error, errorClass); return error;
}
export function reportQualificationFailure(error: unknown, forcedClass?: ErrorClass): void {
  // Ordinary consumers need no callback/plumbing change. Read only the closed
  // data property authored by the transport; never serialize an arbitrary error.
  try {
    const value = error && typeof error === 'object' ? Object.getOwnPropertyDescriptor(error, 'nativeBootstrapDiagnostic')?.value : undefined;
    const props = bootstrapDiagnostic.properties;
    if (value && typeof value === 'object' && !Array.isArray(value) &&
        Object.keys(value).sort().join(',') === bootstrapDiagnostic.required.slice().sort().join(',') &&
        Object.values(Object.getOwnPropertyDescriptors(value)).every(descriptor => 'value' in descriptor) &&
        value.kind === props.kind.const && props.phase.enum.includes(value.phase) && props.terminal.enum.includes(value.terminal) &&
        (value.nativeExitCode === null || Number.isInteger(value.nativeExitCode) && value.nativeExitCode >= 0 && value.nativeExitCode <= 255))
      process.stderr.write(JSON.stringify(value) + '\n');
  } catch { /* Unknown fields/values and arbitrary native text are never diagnostics. */ }
  recordQualificationFailure(error, forcedClass);
  const detail = error && typeof error === 'object' ? failures.get(error) : undefined;
  emit(detail ?? current, forcedClass ?? detail?.errorClass ?? 'other');
}
