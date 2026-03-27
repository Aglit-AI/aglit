#!/usr/bin/env -S npx ts-node
import { finalizeWebToolOutput, resetWebToolRuntimeState, resolveToolInput } from '../web-sdk';
import { GENERATED_ACTION_HANDLERS } from './actions/generated';

const TOOL_ID = 'custom_web_google_sheets';
const ACTION_ALIASES: Record<string, string> = {
  sheet_batch_update: 'sheets.spreadsheets.batchUpdate',
  sheet_create: 'sheets.spreadsheets.create',
  sheet_metadata_get: 'sheets.spreadsheets.developerMetadata.get',
  sheet_metadata_search: 'sheets.spreadsheets.developerMetadata.search',
  sheet_get: 'sheets.spreadsheets.get',
  sheet_get_by_data_filter: 'sheets.spreadsheets.getByDataFilter',
  sheet_copy_to: 'sheets.spreadsheets.sheets.copyTo',
  sheet_values_append: 'sheets.spreadsheets.values.append',
  sheet_values_batch_clear: 'sheets.spreadsheets.values.batchClear',
  sheet_values_batch_clear_by_data_filter: 'sheets.spreadsheets.values.batchClearByDataFilter',
  sheet_values_batch_get: 'sheets.spreadsheets.values.batchGet',
  sheet_values_batch_get_by_data_filter: 'sheets.spreadsheets.values.batchGetByDataFilter',
  sheet_values_batch_update: 'sheets.spreadsheets.values.batchUpdate',
  sheet_values_batch_update_by_data_filter: 'sheets.spreadsheets.values.batchUpdateByDataFilter',
  sheet_values_clear: 'sheets.spreadsheets.values.clear',
  sheet_values_get: 'sheets.spreadsheets.values.get',
  sheet_values_update: 'sheets.spreadsheets.values.update',
};

const parseAction = (input: Record<string, unknown>): string => {
  const value = input.action;
  return typeof value === 'string' ? value.trim() : '';
};

const emitAndExit = (payload: object) => {
  const serialized = JSON.stringify(finalizeWebToolOutput(payload));
  process.stdout.write(`${serialized}\n`, () => process.exit(0));
};

const main = async () => {
  let action = 'unknown_action';
  let canonicalAction = 'unknown_action';
  try {
    resetWebToolRuntimeState();
    const rawInput = resolveToolInput({ requireAction: true });
    action = parseAction(rawInput);
    canonicalAction = ACTION_ALIASES[action] ?? action;
    const handler = GENERATED_ACTION_HANDLERS[canonicalAction];
    if (!handler) {
      throw new Error(`Unsupported action "${action}" for ${TOOL_ID}.`);
    }

    const data = await handler({
      toolId: TOOL_ID,
      action: canonicalAction,
      input: {
        ...rawInput,
        action: canonicalAction,
      },
    });

    const output = {
      ...(data as Record<string, unknown>),
      action,
      canonicalAction,
    };
    emitAndExit(output);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error || 'unknown_error');
    emitAndExit({
      success: false,
      action,
      canonicalAction,
      status: 500,
      error: message,
      tabId: '',
      appId: 'google_sheets',
    });
  }
};

void main();
