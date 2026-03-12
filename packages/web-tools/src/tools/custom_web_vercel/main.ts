#!/usr/bin/env -S npx ts-node
import type { VercelToolOutput } from './shared/action-tool-types';
import {
  resolveToolInput,
  finalizeWebToolOutput,
  resetWebToolRuntimeState,
} from '../../web-sdk';
import { GENERATED_ACTION_HANDLERS } from './actions/generated';

const TOOL_ID = 'custom_web_vercel';

const parseAction = (input: Record<string, unknown>): string => {
  const value = input.action;
  return typeof value === 'string' ? value.trim() : '';
};

const emitAndExit = (payload: VercelToolOutput) => {
  const serialized = JSON.stringify(finalizeWebToolOutput(payload));
  process.stdout.write(`${serialized}\n`, () => {
    process.exit(0);
  });
};

const main = async () => {
  try {
    resetWebToolRuntimeState();
    const rawInput = resolveToolInput({ requireAction: true });
    const action = parseAction(rawInput);
    const handler = GENERATED_ACTION_HANDLERS[action];
    if (!handler) {
      throw new Error(`Unsupported action "${action}" for ${TOOL_ID}.`);
    }

    const data = await handler({ toolId: TOOL_ID, action, input: rawInput });
    const output: VercelToolOutput = {
      ...(data as Partial<VercelToolOutput>),
      action,
    };
    emitAndExit(output);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error || 'unknown_error');
    const fallback = {
      success: false,
      error: message,
    } as unknown as VercelToolOutput;
    emitAndExit(fallback);
  }
};

void main();
