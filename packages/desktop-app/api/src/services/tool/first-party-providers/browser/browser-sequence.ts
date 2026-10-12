import { createHash } from 'node:crypto';
import type { CallToolResult, P1BrowserRunSequenceInput } from '@aglit-ai/types';

export type SequenceStep = P1BrowserRunSequenceInput['steps'][number];
// Internal read-only view of the schema-generated discriminated union. Public inputs remain strict.
type UnionKeys<T> = T extends unknown ? keyof T : never;
type UnionValue<T, K extends PropertyKey> = T extends unknown
  ? K extends keyof T
    ? T[K]
    : never
  : never;
type StepView = {
  [K in UnionKeys<SequenceStep>]?: UnionValue<SequenceStep, K>;
} & {
  action: SequenceStep['action'];
};
export type SequenceInput = Omit<P1BrowserRunSequenceInput, 'action'>;
type Invoke = (args: Record<string, unknown>) => Promise<CallToolResult>;
type RecordValue = Record<string, any>;
interface Scope {
  touched: number;
  tabs: Map<string, number>;
  runs: Map<string, { hash: string; promise: Promise<CallToolResult> }>;
}
const scopes = new Map<string, Scope>();
const actionFields = {
  open_tab: ['url', 'save_tab_as'],
  get_state: [],
  fill: ['role', 'name', 'text', 'expect_value', 'timeout_ms'],
  click: ['selector', 'role', 'name', 'expect_text', 'timeout_ms'],
  select: ['selector', 'role', 'name', 'value', 'expect_text', 'timeout_ms'],
  press_key: ['key', 'expect_text', 'timeout_ms'],
  screenshot: [],
  wait_for_text: ['text', 'timeout_ms'],
  wait_for_value: ['role', 'name', 'value', 'timeout_ms'],
} satisfies Record<SequenceStep['action'], string[]>;
function object(value: unknown): RecordValue {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as RecordValue) : {};
}
function stateOf(result: CallToolResult): RecordValue {
  return object(
    object(result.structuredContent).state ??
      object(result._meta).browserStateAfter ??
      object(result.structuredContent).result ??
      object(result._meta).browserState ??
      object(result._meta).result
  );
}
/** Establish the existing browser proof stream once per tab, never per intermediate action. */
export function createBrowserSequenceInvoker(invoke: Invoke, signal?: AbortSignal): Invoke {
  const streamedTabs = new Set<number>();
  const checkCancelled = () => {
    if (signal?.aborted) throw new Error('Browser sequence cancelled');
  };
  return async step => {
    checkCancelled();
    const tabId = typeof step.tabId === 'number' ? step.tabId : undefined;
    if (tabId !== undefined && !streamedTabs.has(tabId)) {
      const initialState = await invoke({
        action: 'get_state',
        tabId,
        captureFrame: true,
      });
      if (initialState.isError) return initialState;
      streamedTabs.add(tabId);
      if (step.action === 'get_state') return initialState;
      checkCancelled();
    }
    const result = await invoke(step);
    const openedTab =
      object(object(result.structuredContent).target).tabId ?? object(result._meta).tabId;
    if (!result.isError && step.action === 'open_tab' && typeof openedTab === 'number') {
      streamedTabs.add(openedTab);
    }
    return result;
  };
}

function fail(message: string): never {
  throw new Error(message);
}
export function validateBrowserSequence(input: SequenceInput): void {
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(input.sequence_id || ''))
    fail('sequence_id must be 1–80 letters, digits, underscores or hyphens');
  if (!Array.isArray(input.steps) || input.steps.length < 1 || input.steps.length > 24)
    fail('Provide 1–24 steps');
  for (const step of input.steps as StepView[]) {
    if (
      !step ||
      typeof step !== 'object' ||
      !Object.prototype.hasOwnProperty.call(actionFields, step.action)
    )
      fail('Unsupported sequence action');
    const allowed = new Set<string>([
      'action',
      ...actionFields[step.action],
      ...(step.action === 'open_tab' ? [] : ['tab_id', 'tab_name']),
    ]);
    for (const key of Object.keys(step))
      if (!allowed.has(key)) fail(`Unknown sequence field for ${step.action}: ${key}`);
    if (step.tab_id !== undefined && (!Number.isSafeInteger(step.tab_id) || step.tab_id <= 0))
      fail('Invalid tab_id');
    if (step.tab_id !== undefined && step.tab_name) fail('Use tab_id or tab_name, not both');
    for (const key of ['tab_name', 'save_tab_as'] as const)
      if (step[key] !== undefined && !/^[a-zA-Z0-9_-]{1,64}$/.test(step[key]!))
        fail(`Invalid ${key}`);
    if (
      step.timeout_ms !== undefined &&
      (!Number.isInteger(step.timeout_ms) || step.timeout_ms < 100 || step.timeout_ms > 15000)
    )
      fail('timeout_ms must be 100–15000');
    for (const key of [
      'url',
      'selector',
      'role',
      'name',
      'text',
      'value',
      'expect_text',
      'expect_value',
    ] as const) {
      if (step[key] !== undefined && (typeof step[key] !== 'string' || step[key]!.length > 4000))
        fail(`Invalid ${key}`);
    }
    if (step.action !== 'open_tab' && !step.tab_id && !step.tab_name)
      fail('Every step must identify its tab');
    if (step.action === 'open_tab' && (!step.url || !/^https?:\/\//i.test(step.url)))
      fail('open_tab requires an HTTP(S) URL');
    if (step.selector && (step.role || step.name)) fail('Use selector or role/name, not both');
    if (
      ['fill', 'click', 'select'].includes(step.action) &&
      !step.selector &&
      !(step.role && step.name)
    )
      fail('Action requires a selector or exact role/name');
    if (step.action === 'fill' && (step.text === undefined || !(step.role && step.name)))
      fail(
        'fill requires text and an exact role/name target; secret entry uses sensitive_text separately'
      );
    if (step.action === 'select' && step.value === undefined) fail('select requires value');
    if (step.action === 'press_key' && !['Tab', 'Enter', 'Escape'].includes(step.key || ''))
      fail('Invalid key');
    if (step.action === 'wait_for_text' && (typeof step.text !== 'string' || !step.text.length))
      fail('wait_for_text requires non-empty text');
    if (
      step.action === 'wait_for_value' &&
      (!(step.role && step.name) || typeof step.value !== 'string')
    )
      fail('wait_for_value requires exact role/name and a string value (empty is allowed)');
    if (step.expect_value !== undefined && !(step.role && step.name))
      fail('expect_value requires exact role/name');
  }
}

/** Session scoped, bounded workflow state; no arbitrary code or independent browser stack. */
export async function runBrowserSequence(
  scopeKey: string,
  input: SequenceInput,
  invoke: Invoke
): Promise<CallToolResult> {
  validateBrowserSequence(input); // Validate every step before any browser side effect.
  const now = Date.now();
  for (const [key, scope] of scopes) if (now - scope.touched > 60 * 60_000) scopes.delete(key);
  if (!scopes.has(scopeKey) && scopes.size >= 64) fail('Too many active browser workflow sessions');
  const scope = scopes.get(scopeKey) ?? {
    touched: now,
    tabs: new Map(),
    runs: new Map(),
  };
  scopes.set(scopeKey, scope);
  scope.touched = now;
  const hash = createHash('sha256').update(JSON.stringify(input.steps)).digest('hex');
  const existing = scope.runs.get(input.sequence_id);
  if (existing) {
    if (existing.hash !== hash) fail('sequence_id already used with different steps');
    return existing.promise; // A retried call never repeats a possibly completed submission.
  }
  if (scope.runs.size >= 128) fail('Session sequence limit reached; start a fresh task');
  const promise = execute(input, scope, invoke);
  scope.runs.set(input.sequence_id, { hash, promise });
  return promise;
}
async function execute(
  input: SequenceInput,
  scope: Scope,
  invoke: Invoke
): Promise<CallToolResult> {
  const started = Date.now();
  const outcomes: RecordValue[] = [];
  let finalState: RecordValue = {};
  let lastResult: CallToolResult | undefined;
  let stateTab: number | undefined;
  let previewTarget: RecordValue = {};
  const observeTarget = (result: CallToolResult, tabId: number | undefined): void => {
    const source = {
      ...object(result._meta),
      ...object(object(result.structuredContent).target),
    };
    // Never retain another tab's proof or identity after a target switch.
    if (tabId !== previewTarget.tabId) {
      previewTarget = tabId ? { tabId } : {};
      if (stateTab !== tabId) finalState = {};
    }
    for (const key of [
      'windowId',
      'streamId',
      'appId',
      'appIcon',
      'displayName',
      'tabName',
      'url',
      'title',
    ]) {
      if (source[key] !== undefined) previewTarget[key] = source[key];
    }
  };
  const read = async (tabId: number): Promise<RecordValue> => {
    const result = await invoke({
      action: 'get_state',
      tabId,
      captureFrame: false,
    });
    observeTarget(result, tabId);
    if (result.isError) fail(JSON.stringify(result.content).slice(0, 800));
    stateTab = tabId;
    return stateOf(result);
  };
  const match = (
    state: RecordValue,
    step: StepView,
    allowPending = false
  ): RecordValue | undefined => {
    const matches = (state.elements ?? []).filter(
      (e: RecordValue) => e.role === step.role && e.name === step.name
    );
    if (allowPending && (matches.length === 0 || (matches.length === 1 && matches[0].disabled)))
      return undefined;
    if (matches.length !== 1)
      fail(
        `Expected one ${step.role} named ${JSON.stringify(step.name)}; found ${matches.length}. Inspect get_state.`
      );
    if (matches[0].disabled) fail('Target is disabled; inspect state instead of clicking again');
    if (matches[0].sensitive) fail('Secret entry must use the separate sensitive_text tool action');
    return matches[0];
  };
  for (let index = 0; index < input.steps.length; index++) {
    const step: StepView = input.steps[index];
    const stepStarted = Date.now();
    let tabId = step.tab_id ?? (step.tab_name ? scope.tabs.get(step.tab_name) : undefined);
    try {
      if (Date.now() - started > 90_000)
        fail('Sequence time budget reached; inspect completed steps before continuing');
      if (step.action !== 'open_tab' && !tabId) fail(`Unknown tab_name: ${step.tab_name}`);
      observeTarget({ content: [] }, tabId);
      let target: RecordValue = {};
      if (step.role && step.name && step.action !== 'wait_for_value') {
        const deadline = Math.min(started + 90_000, Date.now() + (step.timeout_ms ?? 5000));
        for (;;) {
          if (stateTab !== tabId) finalState = await read(tabId!);
          const element = match(finalState, step, true);
          if (element) {
            target = { elementId: element.id };
            break;
          }
          if (Date.now() >= deadline) fail('Target did not become ready; no action was performed');
          stateTab = undefined;
          await new Promise(resolve => setTimeout(resolve, 200));
        }
      } else if (step.selector) target = { selector: step.selector };
      const args: RecordValue = {
        tabId,
        ...target,
        skipPostActionPreview: true,
      };
      switch (step.action) {
        case 'open_tab':
          Object.assign(args, {
            action: 'open_tab',
            url: step.url,
            openInBackground: true,
          });
          delete args.tabId;
          break;
        case 'fill':
          Object.assign(args, {
            action: 'type_text',
            text: step.text,
            clear_before_type: true,
          });
          break;
        case 'select':
          Object.assign(args, { action: 'select_option', value: step.value });
          break;
        case 'click':
          args.action = 'click';
          break;
        case 'press_key':
          Object.assign(args, { action: 'press_key', key: step.key });
          break;
        case 'screenshot':
          if (stateTab !== tabId) finalState = await read(tabId!);
          args.action = 'view';
          delete args.skipPostActionPreview;
          break;
        default:
          Object.assign(args, { action: 'get_state', captureFrame: false });
      }
      if (['open_tab', 'fill', 'select', 'click', 'press_key'].includes(step.action))
        stateTab = undefined;
      lastResult = await invoke(args);
      observeTarget(lastResult, tabId);
      if (lastResult.isError) fail(JSON.stringify(lastResult.content).slice(0, 800));
      const data = object(lastResult.structuredContent);
      const meta = object(lastResult._meta);
      if (step.action === 'open_tab') {
        const candidate = object(data.target).tabId ?? meta.tabId ?? object(meta.result).tabId;
        tabId = Number(candidate);
        if (!Number.isSafeInteger(tabId) || tabId! <= 0)
          fail('Open succeeded but no tab handle returned; inspect list_tabs before opening again');
        observeTarget(lastResult, tabId);
        if (step.save_tab_as) scope.tabs.set(step.save_tab_as, tabId!);
      } else if (step.save_tab_as) scope.tabs.set(step.save_tab_as, tabId!);
      const returnedState = stateOf(lastResult);
      if (Array.isArray(returnedState.elements)) {
        finalState = returnedState;
        stateTab = tabId;
      }
      const expectedText = step.action === 'wait_for_text' ? step.text : step.expect_text;
      const expectedValue =
        step.action === 'wait_for_value'
          ? step.value
          : (step.expect_value ?? (step.action === 'fill' ? step.text : undefined));
      if (expectedText !== undefined || expectedValue !== undefined) {
        const deadline = Math.min(started + 90_000, Date.now() + (step.timeout_ms ?? 5000));
        for (;;) {
          if (stateTab !== tabId) finalState = await read(tabId!);
          const textOK =
            expectedText === undefined ||
            String(finalState.visibleText ?? '').includes(expectedText);
          const valueOK =
            expectedValue === undefined || match(finalState, step, true)?.value === expectedValue;
          if (textOK && valueOK) break;
          if (Date.now() >= deadline)
            fail(
              expectedValue !== undefined
                ? `Expected field value ${JSON.stringify(expectedValue)}, observed ${JSON.stringify(match(finalState, step, true)?.value)}. No submission followed. If the page applies a known input mask, provide its observed formatted value as expect_value; the action was not repeated.`
                : `Timed out waiting for visible text ${JSON.stringify(expectedText)}; latest state returned. No action was repeated.`
            );
          stateTab = undefined;
          await new Promise(resolve => setTimeout(resolve, 200));
        }
      } else if (step.action === 'get_state') {
        finalState = stateOf(lastResult);
        stateTab = tabId;
      }
      const screenshotData = object(data.result);
      const screenshotPath =
        screenshotData.localScreenshotPath ?? data.localScreenshotPath ?? meta.localScreenshotPath;
      const screenshotUri =
        data.imageAssetUri ?? screenshotData.imageAssetUri ?? meta.imageAssetUri;
      if (
        step.action === 'screenshot' &&
        (typeof screenshotPath !== 'string' || typeof screenshotUri !== 'string')
      )
        fail(
          'Screenshot completed without a local proof path and asset URI; inspect this step before continuing'
        );
      outcomes.push({
        index,
        action: step.action,
        tab_id: tabId,
        duration_ms: Date.now() - stepStarted,
        ...(step.action === 'screenshot'
          ? {
              proof: { assetUri: screenshotUri },
              localScreenshotPath: screenshotPath,
              observedState: {
                url: finalState.url ?? '',
                title: finalState.title ?? '',
                visibleText: String(finalState.visibleText ?? '').slice(0, 6000),
                fields: (finalState.elements ?? [])
                  .filter(
                    (element: RecordValue) =>
                      typeof element.value === 'string' && !element.sensitive
                  )
                  .map((element: RecordValue) => ({
                    role: element.role,
                    name: element.name,
                    value: element.value,
                  })),
              },
            }
          : {}),
      });
    } catch (error) {
      outcomes.push({
        index,
        action: step.action,
        tab_id: tabId,
        duration_ms: Date.now() - stepStarted,
        error: error instanceof Error ? error.message : String(error),
      });
      return result(
        false,
        outcomes,
        finalState,
        Date.now() - started,
        input.sequence_id,
        previewTarget
      );
    }
  }
  return result(true, outcomes, finalState, Date.now() - started, input.sequence_id, previewTarget);
}
function result(
  success: boolean,
  steps: RecordValue[],
  state: RecordValue,
  duration: number,
  id: string,
  target: RecordValue
): CallToolResult {
  const finalScreenshot: RecordValue =
    success && steps[steps.length - 1]?.action === 'screenshot' ? steps[steps.length - 1] : {};
  const assetUri = object(finalScreenshot.proof).assetUri;
  const localScreenshotPath = finalScreenshot.localScreenshotPath;
  const data = {
    action: 'run_sequence',
    success,
    ...(typeof assetUri === 'string' ? { proof: { assetUri } } : {}),
    ...(typeof localScreenshotPath === 'string' ? { localScreenshotPath } : {}),
    sequence_id: id,
    duration_ms: duration,
    steps,
    target,
    state,
    ...(!success
      ? {
          recovery:
            'Stopped at the first failure. Completed actions were not rolled back. Inspect the returned state, then continue with a NEW sequence_id; do not replay submissions.',
        }
      : {}),
  };
  return {
    content: [{ type: 'text', text: JSON.stringify(data) }],
    isError: !success,
    structuredContent: data,
    _meta: {
      ...target,
      action: 'run_sequence',
      previewKind: 'live_stream',
      result: data,
    },
  };
}
