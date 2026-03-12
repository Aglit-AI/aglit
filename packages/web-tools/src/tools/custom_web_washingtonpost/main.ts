#!/usr/bin/env -S npx ts-node
import type { CnnToolOutput } from './shared/action-tool-types';
import { resolveToolInput } from './shared/args';
import { finalizeWebToolOutput, resetWebToolRuntimeState } from './shared/runtime';
import { GENERATED_ACTION_HANDLERS } from './actions/generated';

const TOOL_ID = 'custom_web_washingtonpost';

const parseAction = (input: Record<string, unknown>): string => {
  const value = input.action;
  return typeof value === 'string' ? value.trim() : '';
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

    const data = await handler({
      toolId: TOOL_ID,
      action,
      input: rawInput,
    });

    const output: CnnToolOutput = {
      ...(data as Partial<CnnToolOutput>),
      action,
    };
    console.log(JSON.stringify(finalizeWebToolOutput(output)));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error || 'unknown_error');
    const fallback = {
      success: false,
      error: message,
    } as unknown as CnnToolOutput;
    console.log(JSON.stringify(finalizeWebToolOutput(fallback)));
  }
};

void main();
