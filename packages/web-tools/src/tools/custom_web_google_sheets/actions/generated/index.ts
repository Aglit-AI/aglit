import type { GeneratedActionHandler } from './types';
import { runOpenAction } from './open';
import { runOpenSheetAction } from './open-sheet';
import { runEnableGeminiAction } from './enable-gemini';
import { runUpdateSheetAction } from './update-sheet';
import { runAppendRowsAction } from './append-rows';
import { runInsertRowsAction } from './insert-rows';
import { runDeleteRowsAction } from './delete-rows';
import { runCreateChartAction } from './create-chart';
import { runOpenGeminiAction } from './open-gemini';
import { runSwitchAccountAction } from './switch-account';
import { runAskGeminiAction } from './ask-gemini';
import { runFormatSheetAction } from './format-sheet';
import { runAnalyzeSheetAction } from './analyze-sheet';
import { runModifySheetAction } from './modify-sheet';

export const GENERATED_ACTION_IDS = [
  'view_sheets_home',
  'view_sheet',
  'enable_gemini',
  'update_sheet',
  'append_rows',
  'insert_rows',
  'delete_rows',
  'create_chart',
  'view_gemini',
  'switch_account',
  'ask_gemini',
  'format_sheet',
  'analyze_sheet',
  'modify_sheet',
] as const;

export const GENERATED_ACTION_HANDLERS: Record<string, GeneratedActionHandler> = {
  view_sheets_home: runOpenAction,
  view_sheet: runOpenSheetAction,
  enable_gemini: runEnableGeminiAction,
  update_sheet: runUpdateSheetAction,
  append_rows: runAppendRowsAction,
  insert_rows: runInsertRowsAction,
  delete_rows: runDeleteRowsAction,
  create_chart: runCreateChartAction,
  view_gemini: runOpenGeminiAction,
  switch_account: runSwitchAccountAction,
  ask_gemini: runAskGeminiAction,
  format_sheet: runFormatSheetAction,
  analyze_sheet: runAnalyzeSheetAction,
  modify_sheet: runModifySheetAction,
};
