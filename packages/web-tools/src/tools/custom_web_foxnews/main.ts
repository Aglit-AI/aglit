#!/usr/bin/env -S npx ts-node
import type { FoxnewsToolOutput } from './shared/action-tool-types';
import { resolveToolInput } from './shared/args';
import { finalizeWebToolOutput, resetWebToolRuntimeState } from './shared/runtime';
import { GENERATED_ACTION_HANDLERS } from './actions/generated';

const TOOL_ID = 'custom_web_foxnews';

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

    const output: FoxnewsToolOutput = {
      ...(data as Partial<FoxnewsToolOutput>),
      action,
    };
    console.log(JSON.stringify(finalizeWebToolOutput(output)));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error || 'unknown_error');
    const fallback = {
      success: false,
      error: message,
    } as unknown as FoxnewsToolOutput;
    console.log(JSON.stringify(finalizeWebToolOutput(fallback)));
  }
};

void main();
