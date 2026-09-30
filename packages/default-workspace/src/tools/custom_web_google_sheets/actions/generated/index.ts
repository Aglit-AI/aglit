import type { GeneratedActionHandler } from './types';
import { runToolAction } from './impl';

export const GENERATED_ACTION_IDS = [
  'sheets.spreadsheets.batchUpdate',
  'sheets.spreadsheets.create',
  'sheets.spreadsheets.developerMetadata.get',
  'sheets.spreadsheets.developerMetadata.search',
  'sheets.spreadsheets.get',
  'sheets.spreadsheets.getByDataFilter',
  'sheets.spreadsheets.sheets.copyTo',
  'sheets.spreadsheets.values.append',
  'sheets.spreadsheets.values.batchClear',
  'sheets.spreadsheets.values.batchClearByDataFilter',
  'sheets.spreadsheets.values.batchGet',
  'sheets.spreadsheets.values.batchGetByDataFilter',
  'sheets.spreadsheets.values.batchUpdate',
  'sheets.spreadsheets.values.batchUpdateByDataFilter',
  'sheets.spreadsheets.values.clear',
  'sheets.spreadsheets.values.get',
  'sheets.spreadsheets.values.update',
] as const;

export const GENERATED_ACTION_HANDLERS: Record<string, GeneratedActionHandler> = Object.fromEntries(
  GENERATED_ACTION_IDS.map(action => [action, runToolAction])
) as Record<string, GeneratedActionHandler>;
