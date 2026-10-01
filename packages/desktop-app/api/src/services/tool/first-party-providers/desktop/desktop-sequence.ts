import { createHash } from 'node:crypto';
import type { CallToolResult, P1DesktopRunSequenceInput } from '@aglit-ai/types';
export type DesktopSequenceStep = P1DesktopRunSequenceInput['steps'][number];
type Input = Omit<P1DesktopRunSequenceInput, 'action'>;
const runs = new Map<string, { at: number; hash: string; promise: Promise<CallToolResult> }>();
export async function runDesktopSequence(
  scope: string,
  input: Input,
  invoke: (args: Record<string, unknown>) => Promise<CallToolResult>
): Promise<CallToolResult> {
  if (
    !/^[a-zA-Z0-9_-]{1,80}$/.test(input.sequence_id || '') ||
    !/^\d+$/.test(input.window_id || '')
  )
    throw new Error('sequence_id and an exact numeric window_id are required');
  if (!Array.isArray(input.steps) || !input.steps.length || input.steps.length > 8)
    throw new Error('Desktop sequences allow 1–8 steps');
  let mutations = 0;
  for (const step of input.steps) {
    if (!step || !['view', 'accessibility', 'click', 'type', 'key'].includes(step.action))
      throw new Error('Unsupported desktop sequence action');
    if (
      Object.keys(step).some(
        k => !['action', 'x', 'y', 'text', 'key', 'replace_existing'].includes(k)
      )
    )
      throw new Error('Unknown desktop sequence field');
    if (step.action === 'view' || step.action === 'accessibility') mutations = 0;
    else if (++mutations > 2)
      throw new Error('Inspect view/accessibility after at most two desktop actions');
    if (step.action === 'click' && (!Number.isFinite(step.x) || !Number.isFinite(step.y)))
      throw new Error('click requires finite window-relative x/y');
    if (step.action === 'type' && (typeof step.text !== 'string' || step.text.length > 4000))
      throw new Error('type requires non-secret text up to 4000 characters');
    if (step.action === 'key' && (typeof step.key !== 'string' || step.key.length > 80))
      throw new Error('key requires a bounded key chord');
    if (step.replace_existing !== undefined && typeof step.replace_existing !== 'boolean')
      throw new Error('replace_existing must be boolean');
  }
  if (!['view', 'accessibility'].includes(input.steps.at(-1)!.action))
    throw new Error('End desktop sequences with view or accessibility proof');
  const now = Date.now();
  for (const [key, r] of runs) if (now - r.at > 3_600_000) runs.delete(key);
  const key = JSON.stringify([scope, input.sequence_id]);
  const hash = createHash('sha256').update(JSON.stringify(input)).digest('hex');
  const prior = runs.get(key);
  if (prior) {
    if (prior.hash !== hash) throw new Error('sequence_id already used with different steps');
    return prior.promise;
  }
  if (runs.size >= 512) throw new Error('Too many desktop sequences; start a fresh task later');
  const promise = (async () => {
    const started = Date.now();
    const steps = [];
    let final: CallToolResult | undefined;
    for (const [index, step] of input.steps.entries()) {
      const at = Date.now();
      try {
        if (at - started > 60_000) throw new Error('Desktop sequence deadline reached');
        final = await invoke({
          ...step,
          windowId: input.window_id,
          ...(step.action === 'click' ? { coordinateSystem: 'window' } : {}),
        });
        steps.push({
          index,
          action: step.action,
          duration_ms: Date.now() - at,
          success: !final.isError,
          ...(final.isError ? { error: final.content } : {}),
        });
        if (final.isError) break;
      } catch (error) {
        steps.push({
          index,
          action: step.action,
          duration_ms: Date.now() - at,
          success: false,
          error: String(error),
        });
        break;
      }
    }
    const success = steps.length === input.steps.length && steps.every(s => s.success);
    const data = {
      action: 'run_sequence',
      success,
      sequence_id: input.sequence_id,
      window_id: input.window_id,
      duration_ms: Date.now() - started,
      steps,
      ...(!success
        ? {
            recovery:
              'Stopped without replaying actions. Inspect the exact window and continue using a new sequence_id.',
          }
        : {}),
    };
    return {
      isError: !success,
      content: [
        { type: 'text' as const, text: JSON.stringify(data) },
        ...(Array.isArray(final?.content) ? final.content : []),
      ],
      structuredContent: data,
      _meta: { ...final?._meta, action: 'run_sequence', result: data },
    };
  })();
  runs.set(key, { at: now, hash, promise });
  return promise;
}
