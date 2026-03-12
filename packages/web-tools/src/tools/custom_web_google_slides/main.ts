#!/usr/bin/env -S npx ts-node
import { finalizeWebToolOutput, resetWebToolRuntimeState, resolveToolInput } from '../../web-sdk';
import { GENERATED_ACTION_HANDLERS } from './actions/generated';

const TOOL_ID = 'custom_web_google_slides';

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

    console.log(
      JSON.stringify(
        finalizeWebToolOutput({
          ...(data as Record<string, unknown>),
          action,
        })
      )
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error || 'unknown_error');
    console.log(
      JSON.stringify(
        finalizeWebToolOutput({
          success: false,
          action: 'view_presentation',
          error: message,
          tabId: '',
          appId: 'google_slides',
        })
      )
    );
  }
};

void main();
