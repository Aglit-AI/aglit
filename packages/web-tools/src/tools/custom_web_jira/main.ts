#!/usr/bin/env -S npx ts-node
import type { JiraToolOutput } from './shared/action-tool-types';
import {
  resolveToolInput,
  finalizeWebToolOutput,
  resetWebToolRuntimeState,
} from '../../web-sdk';
import { GENERATED_ACTION_HANDLERS } from './actions/generated';

const TOOL_ID = 'custom_web_jira';

const parseAction = (input: Record<string, unknown>): string => {
  const value = input.action;
  return typeof value === 'string' ? value.trim() : '';
};

const emitAndExit = (payload: JiraToolOutput) => {
  const serialized = JSON.stringify(finalizeWebToolOutput(payload));
  process.stdout.write(`${serialized}\n`, () => process.exit(0));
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
    const output: JiraToolOutput = {
      ...(data as Partial<JiraToolOutput>),
      action,
    };
    emitAndExit(output);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error || 'unknown_error');
    const fallback = {
      success: false,
      error: message,
    } as unknown as JiraToolOutput;
    emitAndExit(fallback);
  }
};

void main();
