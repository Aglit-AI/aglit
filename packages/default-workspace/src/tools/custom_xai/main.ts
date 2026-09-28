#!/usr/bin/env -S npx ts-node
import { finalizeWebToolOutput, resetWebToolRuntimeState, resolveToolInput } from '../web-sdk';
import { GENERATED_ACTION_HANDLERS } from './actions/generated';

const TOOL_ID = 'custom_xai';

type XaiToolOutput = Record<string, unknown> & {
  success: boolean;
  action?: string;
  error?: string;
};

const parseAction = (input: Record<string, unknown>): string => {
  const value = input.action;
  return typeof value === 'string' ? value.trim() : '';
};

const emitAndExit = (payload: XaiToolOutput) => {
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

    const result = await handler({
      toolId: TOOL_ID,
      action,
      input: rawInput,
    });

    emitAndExit({
      success: true,
      ...(result as Partial<XaiToolOutput>),
      action,
    });
  } catch (error) {
    emitAndExit({
      success: false,
      error: error instanceof Error ? error.message : String(error || 'unknown_error'),
    });
  }
};

void main();
