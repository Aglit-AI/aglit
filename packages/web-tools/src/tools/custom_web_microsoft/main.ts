#!/usr/bin/env -S npx ts-node
import type { Microsoft365ToolOutput } from './shared/action-tool-types';
import {
  finalizeWebToolOutput,
  resetWebToolRuntimeState,
  resolveToolInput,
} from '../../web-sdk';
import { GENERATED_ACTION_HANDLERS } from './actions/generated';

const TOOL_ID = 'custom_web_microsoft';

const parseAction = (input: Record<string, unknown>): string => {
  const value = input.action;
  return typeof value === 'string' ? value.trim() : '';
};

const emitAndExit = (payload: Microsoft365ToolOutput) => {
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
    const output: Microsoft365ToolOutput = {
      ...(data as Partial<Microsoft365ToolOutput>),
      action,
    };
    emitAndExit(output);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error || 'unknown_error');
    emitAndExit({
      provider: 'microsoft_365',
      action: 'open',
      status: 'error',
      success: false,
      needsUserAction: false,
      reason: 'tool_execution_failed',
      error: message,
      appId: 'microsoft_365',
      evidence: {
        source: 'custom_web_microsoft',
        error: message,
      },
    });
  }
};

void main();
