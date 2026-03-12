#!/usr/bin/env -S npx ts-node
import type { GoogleSheetsGeminiToolOutput } from './shared/action-tool-types';
import {
  finalizeWebToolOutput,
  resetWebToolRuntimeState,
  resolveToolInput,
} from '../../web-sdk';
import { GENERATED_ACTION_HANDLERS } from './actions/generated';

const TOOL_ID = 'custom_web_google_sheets';

const parseAction = (input: Record<string, unknown>): string => {
  const value = input.action;
  return typeof value === 'string' ? value.trim() : '';
};

const emitAndExit = (payload: unknown) => {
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

    const data = await handler({
      toolId: TOOL_ID,
      action,
      input: rawInput,
    });

    const output: GoogleSheetsGeminiToolOutput = {
      ...(data as Partial<GoogleSheetsGeminiToolOutput>),
      action,
    };
    emitAndExit(output);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error || 'unknown_error');
    const fallback = {
      success: false,
      action: 'view_sheet',
      error: message,
      tabId: '',
      appId: 'google_sheets',
    } as unknown as GoogleSheetsGeminiToolOutput;
    emitAndExit(fallback);
  }
};

void main();
