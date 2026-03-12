#!/usr/bin/env -S npx ts-node
import type { DoordashToolOutput } from './shared/action-tool-types';
import {
  resolveToolInput,
  finalizeWebToolOutput,
  resetWebToolRuntimeState,
} from '../../web-sdk';
import { GENERATED_ACTION_HANDLERS } from './actions/generated';

const TOOL_ID = 'custom_web_doordash';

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

    const data = await handler({ toolId: TOOL_ID, action, input: rawInput });
    const output: DoordashToolOutput = {
      ...(data as Partial<DoordashToolOutput>),
      action,
    };
    console.log(JSON.stringify(finalizeWebToolOutput(output)));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error || 'unknown_error');
    const fallback = {
      success: false,
      error: message,
    } as unknown as DoordashToolOutput;
    console.log(JSON.stringify(finalizeWebToolOutput(fallback)));
  }
};

void main();
