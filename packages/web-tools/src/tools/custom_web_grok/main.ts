#!/usr/bin/env -S npx ts-node
import type { GrokToolOutput } from './shared/action-tool-types';
import {
  finalizeWebToolOutput,
  resetWebToolRuntimeState,
  resolveToolInput,
} from '../../shared-runtime/web-sdk';
import { GENERATED_ACTION_HANDLERS } from './actions/generated';

const TOOL_ID = 'custom_web_grok';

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

    const output: GrokToolOutput = {
      ...(data as Partial<GrokToolOutput>),
      action,
    };
    console.log(JSON.stringify(finalizeWebToolOutput(output)));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error || 'unknown_error');
    const fallback = {
      response: '',
      attachments: [],
      error: message,
      windowId: '',
      tabId: '',
      appId: 'grok',
    } as unknown as GrokToolOutput;
    console.log(JSON.stringify(finalizeWebToolOutput(fallback)));
  }
};

void main();
