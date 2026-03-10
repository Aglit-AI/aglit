#!/usr/bin/env -S npx ts-node
import type {
  GoogleSheetsGeminiToolInput,
  GoogleSheetsGeminiToolOutput,
} from './shared/action-tool-types';
import { resolveToolInput } from './shared/args';
import { runTool, sleep, unwrapToolResult, finalizeWebToolOutput } from './shared/runtime';
import { runOpenAction } from './actions/open';
import { runOpenSheetAction } from './actions/open-sheet';
import { runEnableGeminiAction } from './actions/enable-gemini';
import { runUpdateSheetAction } from './actions/update-sheet';
import { runAppendRowsAction } from './actions/append-rows';
import { runInsertRowsAction } from './actions/insert-rows';
import { runDeleteRowsAction } from './actions/delete-rows';
import { runCreateChartAction } from './actions/create-chart';
import { runOpenGeminiAction } from './actions/open-gemini';
import { runSwitchAccountAction } from './actions/switch-account';
import { runAskGeminiAction } from './actions/ask-gemini';
import { runFormatSheetAction } from './actions/format-sheet';
import { runAnalyzeSheetAction } from './actions/analyze-sheet';
import { runModifySheetAction } from './actions/modify-sheet';

type GoogleSheetsGeminiAction =
  | GoogleSheetsGeminiToolInput['action']
  | 'enable_gemini'
  | 'update_sheet'
  | 'append_rows'
  | 'insert_rows'
  | 'delete_rows'
  | 'create_chart';

type NavigationResult = {
  windowId: string;
  appId?: string;
  url?: string;
  title?: string;
  capturePath?: string;
  screenshotPath?: string;
};

type GeminiAvailability = {
  hasAskGeminiButton: boolean;
  hasPanelInput: boolean;
  hasRefreshEnrollmentPrompt: boolean;
  refreshEnrollmentLabel?: string;
};

type ViewSummary = {
  indexPath?: string;
  indexUri?: string;
  windowId?: string;
};

type SheetUpdateMode = 'set_cell' | 'set_range' | 'clear_range';
type RowInsertPosition = 'above' | 'below';
type ChartPlacement = 'new_sheet' | 'current_sheet';

type SheetCellValue = string | number | boolean | null;

const DEFAULT_WAIT_MS = 1200;
const DEFAULT_RESPONSE_TIMEOUT_MS = 30000;
const RESPONSE_POLL_MS = 1500;
const DIRECT_UPDATE_TIMEOUT_MS = 20000;

const parseString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
};

const parseStringOrNumber = (value: unknown): string | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return parseString(value);
};

const parseNumber = (value: unknown): number | undefined => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return value;
};

const parseBoolean = (value: unknown): boolean | undefined => {
  if (typeof value !== 'boolean') return undefined;
  return value;
};

const parseJsonMaybe = (value: unknown): unknown => {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  if (!trimmed) return value;
  if (
    !(
      (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
      (trimmed.startsWith('[') && trimmed.endsWith(']'))
    )
  ) {
    return value;
  }
  try {
    return JSON.parse(trimmed);
  } catch {
    return value;
  }
};

const parseSheetCellValue = (value: unknown): SheetCellValue | undefined => {
  if (value === null) return null;
  if (typeof value === 'string') return value;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  return undefined;
};

const parseSheetRows = (value: unknown): SheetCellValue[][] | undefined => {
  const parsed = parseJsonMaybe(value);
  if (!Array.isArray(parsed)) return undefined;

  const rows: SheetCellValue[][] = [];
  for (const row of parsed) {
    const sourceRow = Array.isArray(row) ? row : [row];
    const normalizedRow: SheetCellValue[] = [];
    for (const cell of sourceRow) {
      const parsedCell = parseSheetCellValue(cell);
      if (parsedCell === undefined) {
        normalizedRow.push(String(cell ?? ''));
      } else {
        normalizedRow.push(parsedCell);
      }
    }
    rows.push(normalizedRow);
  }
  return rows.length ? rows : undefined;
};

const parseSheetUpdateMode = (value: unknown): SheetUpdateMode | undefined => {
  const parsed = parseString(value);
  if (!parsed) return undefined;
  if (parsed === 'set_cell' || parsed === 'set_range' || parsed === 'clear_range') return parsed;
  return undefined;
};

const parsePositiveInteger = (value: unknown): number | undefined => {
  const parsed = parseNumber(value);
  if (parsed === undefined) return undefined;
  if (!Number.isInteger(parsed) || parsed <= 0) return undefined;
  return parsed;
};

const parseRowInsertPosition = (value: unknown): RowInsertPosition | undefined => {
  const parsed = parseString(value)?.toLowerCase();
  if (!parsed) return undefined;
  if (parsed === 'above' || parsed === 'below') return parsed;
  return undefined;
};

const parseChartPlacement = (value: unknown): ChartPlacement | undefined => {
  const parsed = parseString(value)?.toLowerCase();
  if (!parsed) return undefined;
  if (parsed === 'new_sheet' || parsed === 'current_sheet') return parsed;
  return undefined;
};

const SHEET_RANGE_PATTERN =
  /^(?:'[^']+'!|[^!]+!)?[A-Za-z]{1,4}[1-9]\d*(?::[A-Za-z]{1,4}[1-9]\d*)?$/;

const normalizeTargetRange = (value?: string): string | undefined => {
  const parsed = parseString(value);
  if (!parsed) return undefined;
  if (!SHEET_RANGE_PATTERN.test(parsed)) {
    throw new Error(
      `Invalid targetRange "${parsed}". Use A1 notation like "B2", "A1:C10", or "'Sheet 1'!A1:B5".`
    );
  }
  return parsed;
};

const hasRangeSpan = (range: string): boolean => range.includes(':');

const cellValueToText = (value: SheetCellValue): string => {
  if (value === null) return '';
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  if (typeof value === 'number') return String(value);
  return String(value).replace(/\r?\n/g, ' ').replace(/\t/g, ' ').trim();
};

const rowsToTsv = (rows: SheetCellValue[][]): string =>
  rows.map(row => row.map(cell => cellValueToText(cell)).join('\t')).join('\n');

const normalizeSheetUrl = (raw?: string): string | undefined => {
  const candidate = parseString(raw);
  if (!candidate) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error(`Invalid sheetUrl "${candidate}".`);
  }
  if (parsed.hostname !== 'docs.google.com' || !parsed.pathname.includes('/spreadsheets/')) {
    throw new Error('sheetUrl must be a Google Sheets URL under docs.google.com/spreadsheets.');
  }
  return parsed.toString();
};

const isPromptAction = (action: GoogleSheetsGeminiAction): boolean => {
  return (
    action === 'ask_gemini' ||
    action === 'format_sheet' ||
    action === 'analyze_sheet' ||
    action === 'modify_sheet'
  );
};

const resolvePrompt = (action: GoogleSheetsGeminiAction, prompt?: string): string => {
  if (prompt) return prompt;
  if (action === 'analyze_sheet') {
    return 'Analyze this spreadsheet and summarize key trends, outliers, and recommended next actions.';
  }
  throw new Error(`prompt is required for ${action} action.`);
};

const describeDirectPlan = (input: NormalizedInput): string | undefined => {
  if (!input.updateMode || !input.targetRange) return undefined;
  if (input.updateMode === 'set_cell') {
    const value = input.updateValue === undefined ? '' : cellValueToText(input.updateValue);
    return `Set ${input.targetRange} to "${value}".`;
  }
  if (input.updateMode === 'set_range') {
    const rows = input.updateRows || [];
    const rowCount = rows.length;
    const colCount = rows[0]?.length || 0;
    return `Set range ${input.targetRange} with ${rowCount} row(s) and ${colCount} column(s).`;
  }
  return `Clear range ${input.targetRange}.`;
};

type NormalizedInput = Omit<GoogleSheetsGeminiToolInput, 'action'> & {
  action: GoogleSheetsGeminiAction;
  sheetUrl?: string;
  sheetWindowId?: string;
  geminiWindowId?: string;
  waitMs: number;
  waitForResponse: boolean;
  responseTimeoutMs: number;
  openSheetFirst: boolean;
  useBrowserActions: boolean;
  returnView: boolean;
  preferGemini: boolean;
  fallbackToDirectEdit: boolean;
  updateMode?: SheetUpdateMode;
  targetRange?: string;
  updateRows?: SheetCellValue[][];
  updateValue?: SheetCellValue;
  rowIndex?: number;
  rowCount: number;
  insertPosition: RowInsertPosition;
  appendAnchorCell: string;
  chartType?: string;
  chartTitle?: string;
  chartPlacement: ChartPlacement;
};

const normalizeInput = (raw: Record<string, unknown>): NormalizedInput => {
  const action = (parseString(raw.action) || 'open_sheet') as GoogleSheetsGeminiAction;
  const allowed: GoogleSheetsGeminiAction[] = [
    'open',
    'open_sheet',
    'enable_gemini',
    'update_sheet',
    'append_rows',
    'insert_rows',
    'delete_rows',
    'create_chart',
    'open_gemini',
    'switch_account',
    'ask_gemini',
    'format_sheet',
    'analyze_sheet',
    'modify_sheet',
  ];
  if (!allowed.includes(action)) {
    throw new Error(`Unsupported action "${action}".`);
  }

  const waitMs = parseNumber(raw.waitMs) ?? parseNumber(raw.wait_ms);
  const responseTimeoutMs =
    parseNumber(raw.responseTimeoutMs) ?? parseNumber(raw.response_timeout_ms);

  const fallbackWindowId =
    parseStringOrNumber(raw.windowId) ??
    parseStringOrNumber(raw.window_id) ??
    parseStringOrNumber(raw.tabId) ??
    parseStringOrNumber(raw.tab_id);
  const sheetWindowId =
    parseStringOrNumber(raw.sheetWindowId) ??
    parseStringOrNumber(raw.sheet_window_id) ??
    parseStringOrNumber(raw.sheetTabId) ??
    parseStringOrNumber(raw.sheet_tab_id) ??
    fallbackWindowId;
  const geminiWindowId =
    parseStringOrNumber(raw.geminiWindowId) ?? parseStringOrNumber(raw.gemini_window_id);

  const normalizedWaitMs = waitMs && waitMs >= 0 ? Math.min(waitMs, 10000) : DEFAULT_WAIT_MS;
  const normalizedResponseTimeoutMs =
    responseTimeoutMs && responseTimeoutMs >= 1000
      ? Math.min(responseTimeoutMs, 120000)
      : DEFAULT_RESPONSE_TIMEOUT_MS;

  const directEditRaw =
    (parseJsonMaybe(raw.directEdit) as Record<string, unknown> | undefined) ??
    (parseJsonMaybe(raw.direct_edit) as Record<string, unknown> | undefined);

  const inferredUpdateMode =
    parseSheetUpdateMode(raw.updateMode) ??
    parseSheetUpdateMode(raw.update_mode) ??
    parseSheetUpdateMode(raw.mode) ??
    parseSheetUpdateMode(directEditRaw?.mode) ??
    parseSheetUpdateMode(directEditRaw?.updateMode) ??
    parseSheetUpdateMode(directEditRaw?.update_mode);

  const targetRange = normalizeTargetRange(
    parseString(raw.targetRange) ??
      parseString(raw.target_range) ??
      parseString(raw.range) ??
      parseString(raw.startCell) ??
      parseString(raw.start_cell) ??
      parseString(raw.cell) ??
      parseString(directEditRaw?.targetRange) ??
      parseString(directEditRaw?.target_range) ??
      parseString(directEditRaw?.range) ??
      parseString(directEditRaw?.startCell) ??
      parseString(directEditRaw?.start_cell) ??
      parseString(directEditRaw?.cell)
  );

  const updateRows =
    parseSheetRows(raw.rows) ??
    parseSheetRows(raw.values) ??
    parseSheetRows(raw.updateRows) ??
    parseSheetRows(raw.update_rows) ??
    parseSheetRows(directEditRaw?.rows) ??
    parseSheetRows(directEditRaw?.values) ??
    parseSheetRows(directEditRaw?.updateRows) ??
    parseSheetRows(directEditRaw?.update_rows);

  const updateValue =
    parseSheetCellValue(raw.value) ??
    parseSheetCellValue(raw.cellValue) ??
    parseSheetCellValue(raw.cell_value) ??
    parseSheetCellValue(raw.updateValue) ??
    parseSheetCellValue(raw.update_value) ??
    parseSheetCellValue(directEditRaw?.value) ??
    parseSheetCellValue(directEditRaw?.cellValue) ??
    parseSheetCellValue(directEditRaw?.cell_value) ??
    parseSheetCellValue(directEditRaw?.updateValue) ??
    parseSheetCellValue(directEditRaw?.update_value);

  const updateMode =
    inferredUpdateMode ??
    (updateRows ? 'set_range' : updateValue !== undefined ? 'set_cell' : undefined);

  const rowIndex =
    parsePositiveInteger(raw.rowIndex) ??
    parsePositiveInteger(raw.row_index) ??
    parsePositiveInteger(raw.startRow) ??
    parsePositiveInteger(raw.start_row);
  const rowCount =
    parsePositiveInteger(raw.rowCount) ??
    parsePositiveInteger(raw.row_count) ??
    parsePositiveInteger(raw.count) ??
    1;
  const insertPosition =
    parseRowInsertPosition(raw.insertPosition) ??
    parseRowInsertPosition(raw.insert_position) ??
    parseRowInsertPosition(raw.position) ??
    'below';
  const appendAnchorCell =
    normalizeTargetRange(
      parseString(raw.appendAnchorCell) ??
        parseString(raw.append_anchor_cell) ??
        parseString(raw.anchorCell) ??
        parseString(raw.anchor_cell)
    ) || 'A1';
  const chartType = parseString(raw.chartType) ?? parseString(raw.chart_type);
  const chartTitle = parseString(raw.chartTitle) ?? parseString(raw.chart_title);
  const chartPlacement =
    parseChartPlacement(raw.chartPlacement) ??
    parseChartPlacement(raw.chart_placement) ??
    parseChartPlacement(raw.placement) ??
    'current_sheet';

  return {
    action,
    prompt: parseString(raw.prompt) ?? parseString(raw.request),
    sheetUrl: normalizeSheetUrl(parseString(raw.sheetUrl) ?? parseString(raw.sheet_url)),
    openSheetFirst: parseBoolean(raw.openSheetFirst) ?? parseBoolean(raw.open_sheet_first) ?? true,
    waitForResponse:
      parseBoolean(raw.waitForResponse) ?? parseBoolean(raw.wait_for_response) ?? true,
    responseTimeoutMs: normalizedResponseTimeoutMs,
    useBrowserActions:
      parseBoolean(raw.useBrowserActions) ?? parseBoolean(raw.use_browser_actions) ?? true,
    sheetWindowId,
    geminiWindowId,
    windowId: fallbackWindowId,
    preferGemini: parseBoolean(raw.preferGemini) ?? parseBoolean(raw.prefer_gemini) ?? true,
    fallbackToDirectEdit:
      parseBoolean(raw.fallbackToDirectEdit) ??
      parseBoolean(raw.fallback_to_direct_edit) ??
      parseBoolean(raw.allowDirectFallback) ??
      parseBoolean(raw.allow_direct_fallback) ??
      true,
    updateMode,
    targetRange,
    updateRows,
    updateValue,
    rowIndex,
    rowCount: Math.min(rowCount, 100),
    insertPosition,
    appendAnchorCell,
    chartType,
    chartTitle,
    chartPlacement,
    browserType: (parseString(raw.browserType) ??
      parseString(raw.browser_type)) as GoogleSheetsGeminiToolInput['browserType'],
    displayNumber: parseNumber(raw.displayNumber) ?? parseNumber(raw.display_number),
    waitMs: normalizedWaitMs,
    returnView: parseBoolean(raw.returnView) ?? parseBoolean(raw.return_view) ?? false,
  };
};

const navigateTo = async (
  url: string,
  input: NormalizedInput,
  reason: string,
  windowId?: string
): Promise<NavigationResult> => {
  const navResponse = await runTool({
    toolName: 'p1_browser',
    args: {
      action: 'navigate',
      url,
      ...(windowId ? { windowId } : {}),
      ...(input.browserType ? { browserType: input.browserType } : {}),
      ...(input.displayNumber !== undefined ? { displayNumber: input.displayNumber } : {}),
    },
    reason,
  });

  const navResult = unwrapToolResult(navResponse) || {};
  const nested = (navResult as any)?.result || {};
  const resolvedWindowId =
    parseStringOrNumber((navResult as any)?.windowId) ||
    parseStringOrNumber((navResult as any)?.tabId) ||
    parseStringOrNumber((nested as any)?.windowId) ||
    parseStringOrNumber((nested as any)?.tabId) ||
    windowId;
  if (!resolvedWindowId) {
    throw new Error('Browser windowId missing after navigation.');
  }

  return {
    windowId: resolvedWindowId,
    appId: parseString((navResult as any)?.appId) || parseString((nested as any)?.appId),
    url: parseString((navResult as any)?.url) || parseString((nested as any)?.url) || url,
    title: parseString((navResult as any)?.title) || parseString((nested as any)?.title),
    capturePath:
      parseString((navResult as any)?.capturePath) || parseString((nested as any)?.capturePath),
    screenshotPath:
      parseString((navResult as any)?.screenshotPath) ||
      parseString((nested as any)?.screenshotPath),
  };
};

const captureView = async (appId: string | undefined, reason: string): Promise<ViewSummary> => {
  if (!appId) return {};
  const response = await runTool({
    toolName: 'p1_desktop',
    args: { action: 'view', appId },
    reason,
  });
  const viewResult = unwrapToolResult(response) || {};
  const window = Array.isArray(viewResult.windows) ? viewResult.windows[0] : undefined;
  const vision = window?.vision || viewResult.vision || null;
  return {
    indexPath: vision?.indexPath,
    indexUri: vision?.indexUri,
    windowId: window?.windowId || viewResult.windowId,
  };
};

const parsePossiblyJson = (value: unknown): unknown => {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  if (!trimmed) return value;
  if (
    !(
      (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
      (trimmed.startsWith('[') && trimmed.endsWith(']'))
    )
  ) {
    return value;
  }
  try {
    return JSON.parse(trimmed);
  } catch {
    return value;
  }
};

const runSheetScript = async (
  windowId: string,
  code: string,
  reason: string,
  timeoutMs = 30000
): Promise<any> => {
  const response = await runTool({
    toolName: 'p1_browser',
    args: {
      action: 'execute_javascript',
      windowId,
      timeout: Math.min(timeoutMs, 60000),
      code,
    },
    reason,
    timeoutMs: Math.max(timeoutMs, 30000),
  });
  const result = unwrapToolResult(response) || {};
  const returnValue =
    (result as any).returnValue ??
    (result as any)?.structuredResponse?.result ??
    (result as any).result ??
    result;
  return parsePossiblyJson(returnValue);
};

const hasDirectEditPlan = (input: NormalizedInput): boolean =>
  Boolean(input.updateMode && input.targetRange);

const resolveDirectEditPlan = (
  input: NormalizedInput
): {
  mode: SheetUpdateMode;
  targetRange: string;
  rows?: SheetCellValue[][];
  value?: SheetCellValue;
} => {
  if (!input.updateMode || !input.targetRange) {
    throw new Error(
      'Direct sheet update requires updateMode and targetRange. Use action "update_sheet" or provide fallback fields for modify_sheet.'
    );
  }

  if (input.updateMode === 'set_cell') {
    if (hasRangeSpan(input.targetRange)) {
      throw new Error(`set_cell requires a single target cell, got range "${input.targetRange}".`);
    }
    if (input.updateValue === undefined) {
      throw new Error('set_cell requires value.');
    }
    return {
      mode: 'set_cell',
      targetRange: input.targetRange,
      value: input.updateValue,
    };
  }

  if (input.updateMode === 'set_range') {
    if (!input.updateRows || input.updateRows.length === 0) {
      throw new Error('set_range requires rows (or values) with at least one row.');
    }
    const width = input.updateRows[0]?.length ?? 0;
    if (width <= 0) {
      throw new Error('set_range requires rows with at least one column.');
    }
    return {
      mode: 'set_range',
      targetRange: input.targetRange,
      rows: input.updateRows,
    };
  }

  return {
    mode: 'clear_range',
    targetRange: input.targetRange,
  };
};

const buildSheetUrlWithRange = (sheetUrl: string, range: string): string => {
  const parsed = new URL(sheetUrl);
  const hash = parsed.hash.startsWith('#') ? parsed.hash.slice(1) : parsed.hash;
  const hashParams = new URLSearchParams(hash);
  const gid = hashParams.get('gid') || parsed.searchParams.get('gid') || '0';
  hashParams.set('gid', gid);
  hashParams.set('range', range);
  parsed.hash = hashParams.toString();
  return parsed.toString();
};

const selectSheetRange = async (
  windowId: string,
  range: string
): Promise<{ selected: boolean; method: string; value?: string; reason?: string }> => {
  const script = `(() => {
    const targetRange = ${JSON.stringify(range)};
    const nameBox = document.querySelector('#t-name-box');
    if (!(nameBox instanceof HTMLInputElement)) {
      return { selected: false, method: 'name_box_missing', reason: 'name_box_not_found' };
    }

    nameBox.focus();
    nameBox.select();
    nameBox.value = targetRange;
    nameBox.dispatchEvent(new Event('input', { bubbles: true }));
    nameBox.dispatchEvent(new Event('change', { bubbles: true }));

    const send = type =>
      nameBox.dispatchEvent(
        new KeyboardEvent(type, {
          key: 'Enter',
          code: 'Enter',
          which: 13,
          keyCode: 13,
          bubbles: true,
          cancelable: true,
        })
      );
    send('keydown');
    send('keypress');
    send('keyup');

    const grid = document.querySelector('[role="grid"]');
    if (grid instanceof HTMLElement) grid.focus();

    return { selected: true, method: 'name_box_enter', value: nameBox.value };
  })();`;

  const result = (await runSheetScript(
    windowId,
    script,
    `Select range ${range} in Google Sheets`,
    DIRECT_UPDATE_TIMEOUT_MS
  )) as { selected?: boolean; method?: string; value?: string; reason?: string } | undefined;

  return {
    selected: Boolean(result?.selected),
    method: result?.method || 'unknown',
    ...(result?.value ? { value: result.value } : {}),
    ...(result?.reason ? { reason: result.reason } : {}),
  };
};

const focusSheetFormulaBarInput = async (
  windowId: string
): Promise<{ focused: boolean; selector?: string }> => {
  const script = `(() => {
    const selectors = [
      '#t-formula-bar-input .cell-input[contenteditable="true"]',
      '#t-formula-bar-input [role="textbox"][contenteditable="true"]',
      '#t-formula-bar-input [contenteditable="true"]',
    ];
    for (const selector of selectors) {
      const target = document.querySelector(selector);
      if (target instanceof HTMLElement) {
        target.focus();
        return { focused: true, selector };
      }
    }
    return { focused: false };
  })();`;

  const result = (await runSheetScript(
    windowId,
    script,
    'Focus Google Sheets formula bar input',
    DIRECT_UPDATE_TIMEOUT_MS
  )) as { focused?: boolean; selector?: string } | undefined;

  return {
    focused: Boolean(result?.focused),
    ...(result?.selector ? { selector: result.selector } : {}),
  };
};

const pasteTsvIntoSheet = async (
  windowId: string,
  tsv: string
): Promise<{
  pasted: boolean;
  clipboardWrite: string;
  dispatchCount: number;
  targets: string[];
}> => {
  const script = `(() => {
    const payload = ${JSON.stringify(tsv)};
    const targets = [];

    const grid = document.querySelector('[role="grid"]');
    if (grid instanceof HTMLElement) {
      const firstCell = grid.querySelector('[role="gridcell"]');
      if (firstCell instanceof HTMLElement) {
        firstCell.click();
        firstCell.focus();
      } else {
        grid.click();
        grid.focus();
      }
    }

    let clipboardWrite = 'skipped';
    const tryClipboardWrite = async () => {
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(payload);
          clipboardWrite = 'copied';
        } else {
          clipboardWrite = 'unsupported';
        }
      } catch {
        clipboardWrite = 'failed';
      }
    };

    const dispatchPaste = () => {
      const eventTargets = [
        document.activeElement,
        document.querySelector('#t-formula-bar-input .cell-input[contenteditable="true"]'),
        document.querySelector('#t-formula-bar-input [contenteditable="true"]'),
        grid,
        document.body,
        document,
      ];

      let dispatchCount = 0;
      for (const target of eventTargets) {
        if (!(target instanceof EventTarget)) continue;
        const label =
          target === document
            ? 'document'
            : target === document.body
              ? 'body'
              : target instanceof Element
                ? target.tagName.toLowerCase()
                : 'event-target';
        targets.push(label);

        try {
          const transfer = typeof DataTransfer !== 'undefined' ? new DataTransfer() : null;
          if (transfer) transfer.setData('text/plain', payload);
          const event = new ClipboardEvent('paste', {
            clipboardData: transfer || undefined,
            bubbles: true,
            cancelable: true,
          });
          target.dispatchEvent(event);
          dispatchCount += 1;
        } catch {
          // Ignore and continue trying other targets.
        }
      }
      return dispatchCount;
    };

    return tryClipboardWrite().then(() => {
      const dispatchCount = dispatchPaste();
      return {
        pasted: dispatchCount > 0,
        clipboardWrite,
        dispatchCount,
        targets,
      };
    });
  })();`;

  const result = (await runSheetScript(
    windowId,
    script,
    'Paste tabular values into Google Sheets',
    DIRECT_UPDATE_TIMEOUT_MS
  )) as
    | {
        pasted?: boolean;
        clipboardWrite?: string;
        dispatchCount?: number;
        targets?: string[];
      }
    | undefined;

  return {
    pasted: Boolean(result?.pasted),
    clipboardWrite: parseString(result?.clipboardWrite) || 'unknown',
    dispatchCount:
      typeof result?.dispatchCount === 'number' && Number.isFinite(result.dispatchCount)
        ? result.dispatchCount
        : 0,
    targets: Array.isArray(result?.targets)
      ? result!.targets!.filter((entry): entry is string => typeof entry === 'string')
      : [],
  };
};

const clearSelectedSheetRange = async (
  windowId: string
): Promise<{ cleared: boolean; dispatchCount: number }> => {
  const script = `(() => {
    const targets = [document.activeElement, document.body, document];
    let dispatchCount = 0;
    for (const target of targets) {
      if (!(target instanceof EventTarget)) continue;
      const send = (key, code, keyCode) =>
        target.dispatchEvent(
          new KeyboardEvent('keydown', {
            key,
            code,
            which: keyCode,
            keyCode,
            bubbles: true,
            cancelable: true,
          })
        );
      send('Delete', 'Delete', 46);
      send('Backspace', 'Backspace', 8);
      dispatchCount += 2;
    }
    return { cleared: dispatchCount > 0, dispatchCount };
  })();`;

  const result = (await runSheetScript(
    windowId,
    script,
    'Clear selected range in Google Sheets',
    DIRECT_UPDATE_TIMEOUT_MS
  )) as { cleared?: boolean; dispatchCount?: number } | undefined;

  return {
    cleared: Boolean(result?.cleared),
    dispatchCount:
      typeof result?.dispatchCount === 'number' && Number.isFinite(result.dispatchCount)
        ? result.dispatchCount
        : 0,
  };
};

const clickSheetsMenuAction = async (
  windowId: string,
  menuLabels: string[],
  itemLabels: string[],
  reason: string
): Promise<{
  clicked: boolean;
  menuLabel?: string;
  itemLabel?: string;
  failure?: string;
  availableItems?: string[];
}> => {
  const script = `(async () => {
    const menuLabels = ${JSON.stringify(menuLabels.map(label => label.toLowerCase()))};
    const itemLabels = ${JSON.stringify(itemLabels.map(label => label.toLowerCase()))};
    const normalize = value => String(value || '').replace(/\\s+/g, ' ').trim().toLowerCase();
    const isVisible = element => {
      if (!(element instanceof HTMLElement)) return false;
      const style = window.getComputedStyle(element);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
      const rect = element.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };
    const getText = element =>
      normalize(
        element?.getAttribute?.('aria-label') ||
          element?.textContent ||
          element?.getAttribute?.('data-tooltip') ||
          ''
      );
    const clickElement = element => {
      if (!(element instanceof HTMLElement)) return false;
      element.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, view: window }));
      element.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, view: window }));
      element.click();
      return true;
    };
    const matchesLabel = (text, label) => {
      if (text === label || text.includes(label)) return true;
      const tokens = String(label)
        .split(/\\s+/)
        .map(token => token.trim())
        .filter(token => token.length >= 3);
      return tokens.length > 0 && tokens.every(token => text.includes(token));
    };
    const findByLabels = (elements, labels) =>
      elements.find(element => {
        if (!isVisible(element)) return false;
        const text = getText(element);
        return labels.some(label => matchesLabel(text, label));
      });

    const topMenuCandidates = Array.from(
      document.querySelectorAll(
        '[role="menubar"] [role="menuitem"], [role="menubar"] [role="button"], [aria-haspopup="true"]'
      )
    );
    const menuTarget = findByLabels(topMenuCandidates, menuLabels);
    if (!menuTarget) {
      return { clicked: false, failure: 'menu_not_found' };
    }
    const menuLabel = getText(menuTarget);
    clickElement(menuTarget);

    const deadline = Date.now() + 1800;
    const getMenuItems = () =>
      Array.from(
        document.querySelectorAll(
          '[role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], [role="option"]'
        )
      );
    const tryFindItem = () => findByLabels(getMenuItems(), itemLabels);

    let itemTarget = tryFindItem();
    while (!itemTarget && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 120));
      itemTarget = tryFindItem();
    }

    if (!itemTarget) {
      const availableItems = getMenuItems()
        .map(item => getText(item))
        .filter(Boolean)
        .slice(0, 40);
      return { clicked: false, menuLabel, failure: 'menu_item_not_found', availableItems };
    }
    const itemLabel = getText(itemTarget);
    clickElement(itemTarget);
    return { clicked: true, menuLabel, itemLabel };
  })();`;

  const result = (await runSheetScript(windowId, script, reason, DIRECT_UPDATE_TIMEOUT_MS)) as
    | {
        clicked?: boolean;
        menuLabel?: string;
        itemLabel?: string;
        failure?: string;
        availableItems?: unknown;
      }
    | undefined;

  return {
    clicked: Boolean(result?.clicked),
    ...(parseString(result?.menuLabel) ? { menuLabel: parseString(result?.menuLabel) } : {}),
    ...(parseString(result?.itemLabel) ? { itemLabel: parseString(result?.itemLabel) } : {}),
    ...(parseString(result?.failure) ? { failure: parseString(result?.failure) } : {}),
    ...(Array.isArray(result?.availableItems)
      ? {
          availableItems: result!.availableItems!.filter(
            (entry): entry is string => typeof entry === 'string' && entry.trim().length > 0
          ),
        }
      : {}),
  };
};

const moveSelectionToAppendRow = async (
  windowId: string
): Promise<{ moved: boolean; jumpDownDispatched: boolean; stepDownDispatched: boolean }> => {
  const script = `(() => {
    const target = document.activeElement instanceof EventTarget ? document.activeElement : document;
    const isMac = /mac/i.test(navigator.platform || '');
    const send = (key, code, keyCode, modifiers = {}) =>
      target.dispatchEvent(
        new KeyboardEvent('keydown', {
          key,
          code,
          which: keyCode,
          keyCode,
          bubbles: true,
          cancelable: true,
          ...modifiers,
        })
      );
    const jumpDownDispatched = send('ArrowDown', 'ArrowDown', 40, isMac ? { metaKey: true } : { ctrlKey: true });
    const stepDownDispatched = send('ArrowDown', 'ArrowDown', 40);
    return {
      moved: Boolean(jumpDownDispatched && stepDownDispatched),
      jumpDownDispatched: Boolean(jumpDownDispatched),
      stepDownDispatched: Boolean(stepDownDispatched),
    };
  })();`;

  const result = (await runSheetScript(
    windowId,
    script,
    'Move selection to next append row in Google Sheets',
    DIRECT_UPDATE_TIMEOUT_MS
  )) as { moved?: boolean; jumpDownDispatched?: boolean; stepDownDispatched?: boolean } | undefined;

  return {
    moved: Boolean(result?.moved),
    jumpDownDispatched: Boolean(result?.jumpDownDispatched),
    stepDownDispatched: Boolean(result?.stepDownDispatched),
  };
};

const selectSheetRowRange = async (
  windowId: string,
  rowIndex: number,
  rowCount: number
): Promise<{
  selected: boolean;
  method: string;
  value?: string;
  reason?: string;
  rowRange: string;
}> => {
  const start = Math.max(1, rowIndex);
  const end = Math.max(start, start + Math.max(1, rowCount) - 1);
  const rowRange = `${start}:${end}`;
  const selected = await selectSheetRange(windowId, rowRange);
  return {
    ...selected,
    rowRange,
  };
};

const insertRowsByMenu = async (
  windowId: string,
  rowIndex: number,
  rowCount: number,
  position: RowInsertPosition
): Promise<Record<string, unknown>> => {
  const selection = await selectSheetRowRange(windowId, rowIndex, rowCount);
  if (!selection.selected) {
    throw new Error(
      `Failed to select row range ${selection.rowRange} for insert_rows (${selection.reason || selection.method}).`
    );
  }

  const action = await clickSheetsMenuAction(
    windowId,
    ['insert'],
    position === 'above'
      ? ['insert row above', 'insert rows above', 'row above', 'rows above']
      : ['insert row below', 'insert rows below', 'row below', 'rows below'],
    `Insert ${rowCount} row(s) ${position} row ${rowIndex} in Google Sheets`
  );
  if (!action.clicked) {
    throw new Error(
      `Failed to insert rows via Sheets menu (${action.failure || 'menu_action_failed'}).`
    );
  }

  await sleep(260);
  const snapshot = await readSheetGridSnapshot(windowId, 8, 8);
  return {
    mode: 'insert_rows',
    rowIndex,
    rowCount,
    position,
    selection,
    menuAction: action,
    snapshot,
  };
};

const deleteRowsByMenu = async (
  windowId: string,
  rowIndex: number,
  rowCount: number
): Promise<Record<string, unknown>> => {
  const selection = await selectSheetRowRange(windowId, rowIndex, rowCount);
  if (!selection.selected) {
    throw new Error(
      `Failed to select row range ${selection.rowRange} for delete_rows (${selection.reason || selection.method}).`
    );
  }

  const action = await clickSheetsMenuAction(
    windowId,
    ['edit'],
    ['delete row', 'delete rows'],
    `Delete ${rowCount} row(s) starting at row ${rowIndex} in Google Sheets`
  );
  if (!action.clicked) {
    throw new Error(
      `Failed to delete rows via Sheets menu (${action.failure || 'menu_action_failed'}).`
    );
  }

  await sleep(260);
  const snapshot = await readSheetGridSnapshot(windowId, 8, 8);
  return {
    mode: 'delete_rows',
    rowIndex,
    rowCount,
    selection,
    menuAction: action,
    snapshot,
  };
};

const appendRowsAtAnchor = async (
  windowId: string,
  anchorCell: string,
  rows: SheetCellValue[][]
): Promise<Record<string, unknown>> => {
  if (!rows.length) {
    throw new Error('append_rows requires rows with at least one row.');
  }
  const selected = await selectSheetRange(windowId, anchorCell);
  if (!selected.selected) {
    throw new Error(
      `Failed to select append anchor "${anchorCell}" (${selected.reason || selected.method}).`
    );
  }
  await sleep(120);
  const moved = await moveSelectionToAppendRow(windowId);
  await sleep(120);

  const tsv = rowsToTsv(rows);
  const pasteResult = await pasteTsvIntoSheet(windowId, tsv);
  if (!pasteResult.pasted) {
    throw new Error(
      `Failed to append rows in Google Sheets (clipboard=${pasteResult.clipboardWrite}).`
    );
  }
  await sleep(260);
  const snapshot = await readSheetGridSnapshot(windowId, 8, 8);
  return {
    mode: 'append_rows',
    anchorCell,
    rowCount: rows.length,
    columnCount: rows[0]?.length || 0,
    selected,
    moved,
    pasteResult,
    snapshot,
  };
};

const createChartFromRange = async (
  windowId: string,
  range: string,
  chartType?: string,
  chartTitle?: string,
  chartPlacement: ChartPlacement = 'current_sheet'
): Promise<Record<string, unknown>> => {
  const selected = await selectSheetRange(windowId, range);
  if (!selected.selected) {
    throw new Error(
      `Failed to select chart range "${range}" (${selected.reason || selected.method}).`
    );
  }
  await sleep(150);

  const chartAction = await clickSheetsMenuAction(
    windowId,
    ['insert'],
    ['chart', 'insert chart'],
    `Create chart from range ${range} in Google Sheets`
  );
  if (!chartAction.clicked) {
    throw new Error(
      `Failed to create chart via Sheets menu (${chartAction.failure || 'menu_action_failed'}).`
    );
  }

  await sleep(500);
  const snapshot = await readSheetGridSnapshot(windowId, 6, 6);
  return {
    mode: 'create_chart',
    range,
    chartType,
    chartTitle,
    chartPlacement,
    selected,
    chartAction,
    snapshot,
  };
};

const readSheetGridSnapshot = async (
  windowId: string,
  maxRows = 8,
  maxCols = 6
): Promise<{ rows: string[][]; selectedCellLabel?: string }> => {
  const script = `(() => {
    const limitRows = ${Math.max(1, Math.min(maxRows, 20))};
    const limitCols = ${Math.max(1, Math.min(maxCols, 12))};
    const grid = document.querySelector('[role="grid"]');
    const selected = document.querySelector('[role="gridcell"][aria-selected="true"]');
    const selectedCellLabel =
      selected instanceof Element
        ? selected.getAttribute('aria-label') || selected.textContent || undefined
        : undefined;
    if (!(grid instanceof Element)) return { rows: [], selectedCellLabel };
    const rows = [];
    const rowNodes = Array.from(grid.querySelectorAll('[role="row"]')).slice(0, limitRows);
    for (const row of rowNodes) {
      const cells = Array.from(row.querySelectorAll('[role="gridcell"]'))
        .slice(0, limitCols)
        .map(cell => String(cell.textContent || '').trim());
      if (cells.length) rows.push(cells);
    }
    return { rows, selectedCellLabel };
  })();`;

  const result = (await runSheetScript(
    windowId,
    script,
    'Read Google Sheets grid snapshot',
    DIRECT_UPDATE_TIMEOUT_MS
  )) as { rows?: unknown; selectedCellLabel?: unknown } | undefined;

  const rows = Array.isArray(result?.rows)
    ? result!.rows!.reduce<string[][]>((acc, row) => {
        if (!Array.isArray(row)) return acc;
        acc.push(row.map(cell => String(cell ?? '').trim()));
        return acc;
      }, [])
    : [];

  return {
    rows,
    ...(parseString(result?.selectedCellLabel)
      ? { selectedCellLabel: parseString(result?.selectedCellLabel) }
      : {}),
  };
};

const applyDirectSheetUpdate = async (
  input: NormalizedInput,
  windowId: string
): Promise<Record<string, unknown>> => {
  const retry = async <T>(
    attempts: number,
    delayMs: number,
    fn: (attempt: number) => Promise<T>,
    isOk: (value: T) => boolean
  ): Promise<T> => {
    let last: T | undefined;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      const value = await fn(attempt);
      last = value;
      if (isOk(value)) return value;
      if (attempt < attempts) await sleep(delayMs);
    }
    return last as T;
  };

  const plan = resolveDirectEditPlan(input);
  const selected = await retry(
    3,
    220,
    async () => selectSheetRange(windowId, plan.targetRange),
    value => value.selected
  );
  if (!selected.selected) {
    throw new Error(
      `Failed to select range "${plan.targetRange}" in Google Sheets (${selected.reason || selected.method}).`
    );
  }
  await sleep(180);

  if (plan.mode === 'set_cell') {
    const focus = await retry(
      3,
      180,
      async () => focusSheetFormulaBarInput(windowId),
      value => value.focused
    );
    if (!focus.focused) {
      throw new Error('Failed to focus formula bar input for set_cell update.');
    }
    const typedValue = cellValueToText(plan.value as SheetCellValue);
    await runTool({
      toolName: 'p1_browser',
      args: {
        action: 'type_text',
        windowId,
        text: typedValue,
        clear_before_type: true,
        submit_command: true,
      },
      reason: `Set Google Sheets cell ${plan.targetRange}`,
      timeoutMs: DIRECT_UPDATE_TIMEOUT_MS,
    });
    await sleep(240);
    const snapshot = await readSheetGridSnapshot(windowId, 4, 4);
    return {
      mode: plan.mode,
      targetRange: plan.targetRange,
      value: plan.value,
      selected,
      snapshot,
    };
  }

  if (plan.mode === 'set_range') {
    const tsv = rowsToTsv(plan.rows || []);
    const pasteResult = await retry(
      2,
      180,
      async () => pasteTsvIntoSheet(windowId, tsv),
      value => value.pasted
    );
    if (!pasteResult.pasted) {
      throw new Error(
        `Failed to paste rows into range "${plan.targetRange}" in Google Sheets (clipboard=${pasteResult.clipboardWrite}).`
      );
    }
    await sleep(300);
    const snapshot = await readSheetGridSnapshot(windowId, 8, 8);
    return {
      mode: plan.mode,
      targetRange: plan.targetRange,
      rowCount: (plan.rows || []).length,
      columnCount: plan.rows?.[0]?.length || 0,
      selected,
      pasteResult,
      snapshot,
    };
  }

  const clearResult = await clearSelectedSheetRange(windowId);
  await sleep(220);
  const snapshot = await readSheetGridSnapshot(windowId, 6, 6);
  return {
    mode: plan.mode,
    targetRange: plan.targetRange,
    selected,
    clearResult,
    snapshot,
  };
};

const buildDirectEditGuidance = (): string =>
  'Use deterministic actions like "update_sheet" (set_cell/set_range/clear_range), "append_rows", "insert_rows", "delete_rows", or "create_chart" when available.';

const isLikelyGeminiAvailabilityError = (error: unknown): boolean => {
  const message = error instanceof Error ? error.message : String(error || '');
  const normalized = message.toLowerCase();
  return (
    normalized.includes('gemini') ||
    normalized.includes('google ai plus') ||
    normalized.includes('subscription') ||
    normalized.includes('not available') ||
    normalized.includes('activation') ||
    normalized.includes('refresh this page') ||
    normalized.includes('could not find gemini input') ||
    normalized.includes('failed to send prompt in the google sheets gemini panel')
  );
};

const openInSheetGeminiPanel = async (
  windowId: string
): Promise<{ clicked: boolean; alreadyOpen?: boolean; label?: string }> => {
  const script = `(() => {
    const normalize = value => String(value || '').replace(/\\s+/g, ' ').trim().toLowerCase();
    const isVisible = element => {
      if (!(element instanceof HTMLElement)) return false;
      const style = window.getComputedStyle(element);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
      const rect = element.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };

    const panel = document.querySelector('[role="complementary"]');
    const panelInput = panel?.querySelector(
      'textarea[aria-label*="Ask Gemini"], textarea[placeholder*="Ask Gemini"], textarea, [contenteditable="true"][aria-label*="Ask Gemini"], [contenteditable="true"]'
    );
    if (panelInput) {
      return { clicked: false, alreadyOpen: true, label: 'already-open' };
    }

    const selectorOrder = [
      'button[aria-label="Ask Gemini"]',
      '[role="button"][aria-label="Ask Gemini"]',
      'button[aria-label*="Ask Gemini"]',
      '[role="button"][aria-label*="Ask Gemini"]',
    ];

    let target = null;
    let selectorUsed = null;
    for (const selector of selectorOrder) {
      const found = Array.from(document.querySelectorAll(selector)).find(isVisible) || null;
      if (found) {
        target = found;
        selectorUsed = selector;
        break;
      }
    }

    if (!target || !selectorUsed) {
      const textCandidates = Array.from(
        document.querySelectorAll('button, [role="button"], [aria-label], [title]')
      ).filter(isVisible);
      const textMatch = textCandidates.find(element => {
        const label = normalize(
          element.getAttribute('aria-label') ||
            element.getAttribute('title') ||
            element.textContent ||
            ''
        );
        return label === 'ask gemini' || label.includes('summarize this data') || label === 'gemini';
      });
      if (!textMatch) return { clicked: false };
      const fallbackLabel =
        textMatch.getAttribute('aria-label') ||
        textMatch.getAttribute('title') ||
        (textMatch.textContent || '').trim() ||
        'Gemini';
      textMatch.click();
      return { clicked: true, label: fallbackLabel, selectorUsed: 'text-match-fallback' };
    }

    const label =
      target.getAttribute('aria-label') ||
      target.getAttribute('title') ||
      (target.textContent || '').trim() ||
      'Ask Gemini';
    target.click();
    return { clicked: true, label, selectorUsed };
  })();`;

  const result = (await runSheetScript(windowId, script, 'Open in-sheet Gemini panel')) as
    | { clicked?: boolean; alreadyOpen?: boolean; label?: string }
    | undefined;

  return {
    clicked: Boolean(result?.clicked),
    ...(result?.alreadyOpen ? { alreadyOpen: true } : {}),
    ...(result?.label ? { label: result.label } : {}),
  };
};

const inspectGeminiAvailability = async (windowId: string): Promise<GeminiAvailability> => {
  const script = `(() => {
    const normalize = value => String(value || '').replace(/\\s+/g, ' ').trim().toLowerCase();
    const isVisible = element => {
      if (!(element instanceof HTMLElement)) return false;
      const style = window.getComputedStyle(element);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
      const rect = element.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };

    const askGeminiSelectors = [
      'button[aria-label="Ask Gemini"]',
      '[role="button"][aria-label="Ask Gemini"]',
      'button[aria-label*="Ask Gemini"]',
      '[role="button"][aria-label*="Ask Gemini"]',
    ];
    const hasAskGeminiButton = askGeminiSelectors.some(selector =>
      Array.from(document.querySelectorAll(selector)).some(isVisible)
    );

    const panelInputSelectors = [
      '[role="complementary"] textarea[aria-label*="Ask Gemini"]',
      '[role="complementary"] textarea[placeholder*="Ask Gemini"]',
      '[role="complementary"] textarea',
      '[role="complementary"] [contenteditable="true"][aria-label*="Ask Gemini"]',
      '[role="complementary"] [contenteditable="true"]',
    ];
    const hasPanelInput = panelInputSelectors.some(selector =>
      Array.from(document.querySelectorAll(selector)).some(isVisible)
    );

    const refreshTarget = Array.from(
      document.querySelectorAll('a, button, [role="button"], [aria-label], [title]')
    )
      .filter(isVisible)
      .find(element => {
        const label = normalize(
          element.getAttribute('aria-label') ||
            element.getAttribute('title') ||
            element.textContent ||
            ''
        );
        return label.includes('already signed up') && label.includes('refresh this page');
      });

    return {
      hasAskGeminiButton,
      hasPanelInput,
      hasRefreshEnrollmentPrompt: Boolean(refreshTarget),
      refreshEnrollmentLabel:
        refreshTarget?.getAttribute('aria-label') ||
        refreshTarget?.getAttribute('title') ||
        (refreshTarget?.textContent || '').trim() ||
        undefined,
    };
  })();`;

  const result = (await runSheetScript(
    windowId,
    script,
    'Inspect Gemini availability in Google Sheets'
  )) as GeminiAvailability | undefined;

  return {
    hasAskGeminiButton: Boolean(result?.hasAskGeminiButton),
    hasPanelInput: Boolean(result?.hasPanelInput),
    hasRefreshEnrollmentPrompt: Boolean(result?.hasRefreshEnrollmentPrompt),
    ...(result?.refreshEnrollmentLabel
      ? { refreshEnrollmentLabel: result.refreshEnrollmentLabel }
      : {}),
  };
};

const clickGeminiEnrollmentRefreshPrompt = async (
  windowId: string
): Promise<{ clicked: boolean; label?: string }> => {
  const script = `(() => {
    const normalize = value => String(value || '').replace(/\\s+/g, ' ').trim().toLowerCase();
    const isVisible = element => {
      if (!(element instanceof HTMLElement)) return false;
      const style = window.getComputedStyle(element);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
      const rect = element.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };

    const candidates = Array.from(
      document.querySelectorAll('a, button, [role="button"], [aria-label], [title]')
    ).filter(isVisible);

    const target = candidates.find(element => {
      const label = normalize(
        element.getAttribute('aria-label') ||
          element.getAttribute('title') ||
          element.textContent ||
          ''
      );
      return label.includes('already signed up') && label.includes('refresh this page');
    });

    if (!target) return { clicked: false };

    const label =
      target.getAttribute('aria-label') ||
      target.getAttribute('title') ||
      (target.textContent || '').trim() ||
      'Already signed up? Refresh this page';

    target.click();
    return { clicked: true, label };
  })();`;

  const result = (await runSheetScript(
    windowId,
    script,
    'Click Gemini enrollment refresh prompt in Google Sheets'
  )) as { clicked?: boolean; label?: string } | undefined;

  return {
    clicked: Boolean(result?.clicked),
    ...(result?.label ? { label: result.label } : {}),
  };
};

const clickAskSomethingElse = async (
  windowId: string
): Promise<{ clicked: boolean; label?: string }> => {
  const script = `(() => {
    const normalize = value => String(value || '').replace(/\\s+/g, ' ').trim().toLowerCase();
    const isVisible = element => {
      if (!(element instanceof HTMLElement)) return false;
      const style = window.getComputedStyle(element);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
      const rect = element.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };

    const panel = document.querySelector('[role="complementary"]');
    if (!panel) return { clicked: false };

    const candidates = Array.from(panel.querySelectorAll('button, [role="button"]')).filter(isVisible);
    const target = candidates.find(element => {
      const label = normalize(
        element.getAttribute('aria-label') ||
          element.getAttribute('title') ||
          element.textContent ||
          ''
      );
      return label.includes('ask something else');
    });

    if (!target) return { clicked: false };

    const label =
      target.getAttribute('aria-label') ||
      target.getAttribute('title') ||
      (target.textContent || '').trim() ||
      'Ask something else';
    target.click();
    return { clicked: true, label };
  })();`;

  const result = (await runSheetScript(
    windowId,
    script,
    'Reset Gemini panel to ask something else'
  )) as { clicked?: boolean; label?: string } | undefined;

  return {
    clicked: Boolean(result?.clicked),
    ...(result?.label ? { label: result.label } : {}),
  };
};

const focusGeminiInput = async (
  windowId: string
): Promise<{ focused: boolean; kind?: string; placeholder?: string; selector?: string }> => {
  const script = `(() => {
    const isVisible = element => {
      if (!(element instanceof HTMLElement)) return false;
      const style = window.getComputedStyle(element);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
      const rect = element.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };

    const selectors = [
      '[role="complementary"] textarea[aria-label*="Ask Gemini"]',
      '[role="complementary"] textarea[placeholder*="Ask Gemini"]',
      '[role="complementary"] textarea',
      '[role="complementary"] [contenteditable="true"][aria-label*="Ask Gemini"]',
      '[role="complementary"] [contenteditable="true"]',
    ];

    let target = null;
    let selectorUsed = null;
    for (const selector of selectors) {
      const found = Array.from(document.querySelectorAll(selector)).find(isVisible) || null;
      if (found) {
        target = found;
        selectorUsed = selector;
        break;
      }
    }

    if (!target || !selectorUsed) return { focused: false };

    target.focus();
    return {
      focused: true,
      selector: selectorUsed,
      kind: target.tagName.toLowerCase(),
      placeholder:
        target.getAttribute('placeholder') ||
        target.getAttribute('aria-label') ||
        target.getAttribute('title') ||
        undefined,
    };
  })();`;

  const result = (await runSheetScript(windowId, script, 'Focus in-sheet Gemini input')) as
    | { focused?: boolean; kind?: string; placeholder?: string; selector?: string }
    | undefined;

  return {
    focused: Boolean(result?.focused),
    ...(result?.selector ? { selector: result.selector } : {}),
    ...(result?.kind ? { kind: result.kind } : {}),
    ...(result?.placeholder ? { placeholder: result.placeholder } : {}),
  };
};

const sendPromptToSheetGemini = async (
  input: NormalizedInput,
  windowId: string,
  prompt: string
): Promise<{ sent: boolean; method: string; selector?: string }> => {
  const focus = await focusGeminiInput(windowId);
  if (!focus.focused) {
    throw new Error(
      'Could not find Gemini input in Google Sheets. Gemini in Sheets requires a Google AI Plus-capable account/plan; verify your subscription and account access, then retry.'
    );
  }

  if (input.useBrowserActions) {
    try {
      await runTool({
        toolName: 'p1_browser',
        args: {
          action: 'type_text',
          windowId,
          text: prompt,
          clear_before_type: true,
          submit_command: true,
        },
        reason: 'Type prompt and press Enter in Google Sheets Gemini panel',
        timeoutMs: 90000,
      });

      return {
        sent: true,
        method: 'browser_type_text_enter',
        ...(focus.selector ? { selector: focus.selector } : {}),
      };
    } catch {
      // Fall through to JS-based fallback when browser typing is unavailable.
    }
  }

  const script = `(() => {
    const value = ${JSON.stringify(prompt)};
    const isVisible = element => {
      if (!(element instanceof HTMLElement)) return false;
      const style = window.getComputedStyle(element);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
      const rect = element.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };

    const selectors = [
      '[role="complementary"] textarea[aria-label*="Ask Gemini"]',
      '[role="complementary"] textarea[placeholder*="Ask Gemini"]',
      '[role="complementary"] textarea',
      '[role="complementary"] [contenteditable="true"][aria-label*="Ask Gemini"]',
      '[role="complementary"] [contenteditable="true"]',
    ];

    let target = null;
    let selectorUsed = null;
    for (const selector of selectors) {
      const found = Array.from(document.querySelectorAll(selector)).find(isVisible) || null;
      if (found) {
        target = found;
        selectorUsed = selector;
        break;
      }
    }

    if (!target || !selectorUsed) return { sent: false };

    const emitEnter = element => {
      element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }));
      element.dispatchEvent(new KeyboardEvent('keypress', { key: 'Enter', code: 'Enter', bubbles: true }));
      element.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', bubbles: true }));
    };

    const clickSendButton = () => {
      const sendCandidate = Array.from(
        document.querySelectorAll('[role="complementary"] button, [role="complementary"] [role="button"]')
      ).find(element => {
        if (!(element instanceof HTMLElement)) return false;
        const label = String(
          element.getAttribute('aria-label') ||
            element.getAttribute('title') ||
            element.textContent ||
            ''
        )
          .replace(/\\s+/g, ' ')
          .trim()
          .toLowerCase();
        return label.includes('send') || label.includes('submit');
      });
      if (sendCandidate instanceof HTMLElement) {
        sendCandidate.click();
        return true;
      }
      return false;
    };

    if (target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement) {
      target.focus();
      target.value = value;
      target.dispatchEvent(new Event('input', { bubbles: true }));
      target.dispatchEvent(new Event('change', { bubbles: true }));
      if (!clickSendButton()) emitEnter(target);
      return { sent: true, method: 'execute_javascript_input', selector: selectorUsed };
    }

    if (target instanceof HTMLElement) {
      target.focus();
      target.textContent = value;
      target.dispatchEvent(new InputEvent('input', { bubbles: true, data: value, inputType: 'insertText' }));
      if (!clickSendButton()) emitEnter(target);
      return { sent: true, method: 'execute_javascript_contenteditable', selector: selectorUsed };
    }

    return { sent: false };
  })();`;

  const result = (await runSheetScript(
    windowId,
    script,
    'Send prompt via in-sheet Gemini panel'
  )) as { sent?: boolean; method?: string; selector?: string } | undefined;

  if (!result?.sent) {
    throw new Error('Failed to send prompt in the Google Sheets Gemini panel.');
  }

  return {
    sent: true,
    method: result.method || 'execute_javascript',
    ...(result.selector ? { selector: result.selector } : {}),
  };
};

const readGeminiPanelText = async (windowId: string): Promise<string> => {
  const script = `(() => {
    const findPanel = () => {
      const direct = document.querySelector('[role="complementary"]');
      if (direct) return direct;
      const input =
        document.querySelector('textarea[aria-label*="Ask Gemini"]') ||
        document.querySelector('textarea[placeholder*="Ask Gemini"]') ||
        document.querySelector('[contenteditable="true"][aria-label*="Ask Gemini"]') ||
        document.querySelector('[contenteditable="true"]');
      if (!input) return null;
      return (
        input.closest('[role="complementary"]') ||
        input.closest('aside') ||
        input.closest('[role="region"]') ||
        input.parentElement
      );
    };

    const panel = findPanel();
    if (!panel) return '';
    const raw = String(panel.innerText || '').replace(/\u00a0/g, ' ');
    const text = raw.replace(/\n{3,}/g, '\n\n').trim();
    return text.length > 8000 ? text.slice(-8000) : text;
  })();`;

  const result = await runSheetScript(windowId, script, 'Read in-sheet Gemini panel text');
  return typeof result === 'string' ? result : '';
};

const extractGeminiResponse = (panelText: string, prompt: string): string | undefined => {
  const text = String(panelText || '').trim();
  if (!text) return undefined;
  const normalizedPrompt = String(prompt || '').trim();

  const rejectFragments = ['ask gemini', 'ask something else'];
  const meaningfulLines = text
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean)
    .filter(line => !rejectFragments.some(fragment => line.toLowerCase() === fragment))
    .filter(line => line.toLowerCase() !== 'missing value');

  if (meaningfulLines.length === 0) return undefined;

  if (normalizedPrompt) {
    const joined = meaningfulLines.join('\n');
    if (joined.includes(normalizedPrompt)) {
      const idx = joined.lastIndexOf(normalizedPrompt);
      const after = joined.slice(idx + normalizedPrompt.length).trim();
      if (after) return after;
    }
  }

  const combined = meaningfulLines.join('\n').trim();
  return combined || undefined;
};

const waitForGeminiPanelResponse = async (
  windowId: string,
  timeoutMs: number,
  baselineText = '',
  promptText = ''
): Promise<string | undefined> => {
  const deadline = Date.now() + Math.max(1000, timeoutMs);
  let latest = await readGeminiPanelText(windowId);
  const baseline = baselineText || latest;
  let previous = latest;
  let lastChangeAt = Date.now();

  while (Date.now() < deadline) {
    await sleep(RESPONSE_POLL_MS);
    latest = await readGeminiPanelText(windowId);

    if (latest !== previous) {
      previous = latest;
      lastChangeAt = Date.now();
      continue;
    }

    const stableMs = Date.now() - lastChangeAt;
    const changedFromBaseline = latest !== baseline;
    const grewFromBaseline = latest.length > baseline.length + 24;
    if (stableMs >= 2500 && (grewFromBaseline || changedFromBaseline)) {
      const extracted = extractGeminiResponse(latest, promptText);
      if (extracted) return extracted;
    }
  }

  return extractGeminiResponse(latest, promptText);
};

const buildGeminiPrompt = (
  action: GoogleSheetsGeminiAction,
  prompt: string,
  sheetUrl: string
): string => {
  void action;
  void sheetUrl;
  return prompt;
};

const run = async () => {
  const rawInput = resolveToolInput();
  const input = normalizeInput(rawInput);

  let sheetNav: NavigationResult | undefined;
  let activeNav: NavigationResult | undefined;
  let geminiResult: Record<string, unknown> | undefined;
  let geminiPrompt: string | undefined;
  let resolvedSheetUrl = input.sheetUrl;

  const readSheetWindowMetadata = async (
    windowId: string,
    reason: string
  ): Promise<{ sheetUrl: string; title?: string }> => {
    const pageMeta = (await runSheetScript(
      windowId,
      `(() => ({ url: location.href, title: document.title }))();`,
      reason
    )) as { url?: string; title?: string } | undefined;
    const pageUrl = parseString(pageMeta?.url);
    if (!pageUrl) {
      throw new Error(
        `Unable to read the current URL from sheet target "${windowId}". Pass sheetUrl explicitly.`
      );
    }
    let normalized: string | undefined;
    try {
      normalized = normalizeSheetUrl(pageUrl);
    } catch {
      throw new Error(
        `Target "${windowId}" is not currently on a Google Sheets URL. Provide a Sheets sheetUrl or target a Sheets tab/window.`
      );
    }
    if (!normalized) {
      throw new Error(
        `Unable to resolve a Google Sheets URL from target "${windowId}". Pass sheetUrl explicitly.`
      );
    }
    return {
      sheetUrl: normalized,
      title: parseString(pageMeta?.title),
    };
  };

  const requireSheetUrl = async (): Promise<string> => {
    if (resolvedSheetUrl) return resolvedSheetUrl;
    if (input.sheetWindowId) {
      const metadata = await readSheetWindowMetadata(
        input.sheetWindowId,
        'Resolve target Google Sheet URL from provided tab/window target'
      );
      resolvedSheetUrl = metadata.sheetUrl;
      return resolvedSheetUrl;
    }
    throw new Error(
      `sheetUrl is required for action "${input.action}" when no sheetWindowId/windowId/tabId target is provided.`
    );
  };

  const resolveSheetWindowOrNavigate = async (
    navigateReason: string
  ): Promise<NavigationResult> => {
    const targetSheetUrl = await requireSheetUrl();
    if (input.sheetWindowId) {
      const metadata = await readSheetWindowMetadata(
        input.sheetWindowId,
        'Read active sheet window metadata before deciding navigation'
      );
      resolvedSheetUrl = resolvedSheetUrl || metadata.sheetUrl;
      if (
        !targetSheetUrl ||
        normalizeSheetUrl(targetSheetUrl) === normalizeSheetUrl(metadata.sheetUrl)
      ) {
        return {
          windowId: input.sheetWindowId,
          url: metadata.sheetUrl,
          title: metadata.title,
        };
      }
    }
    return navigateTo(targetSheetUrl, input, navigateReason, input.sheetWindowId);
  };

  if (input.action === 'open') await runOpenAction();
  if (input.action === 'open_sheet') await runOpenSheetAction();
  if (input.action === 'enable_gemini') await runEnableGeminiAction();
  if (input.action === 'update_sheet') await runUpdateSheetAction();
  if (input.action === 'append_rows') await runAppendRowsAction();
  if (input.action === 'insert_rows') await runInsertRowsAction();
  if (input.action === 'delete_rows') await runDeleteRowsAction();
  if (input.action === 'create_chart') await runCreateChartAction();
  if (input.action === 'open_gemini') await runOpenGeminiAction();
  if (input.action === 'switch_account') await runSwitchAccountAction();
  if (input.action === 'ask_gemini') await runAskGeminiAction();
  if (input.action === 'format_sheet') await runFormatSheetAction();
  if (input.action === 'analyze_sheet') await runAnalyzeSheetAction();
  if (input.action === 'modify_sheet') await runModifySheetAction();

  if (input.action === 'open' || input.action === 'open_sheet') {
    const targetSheetUrl = await requireSheetUrl();
    if (input.sheetWindowId) {
      const metadata = await readSheetWindowMetadata(
        input.sheetWindowId,
        'Read active sheet metadata'
      );
      if (normalizeSheetUrl(targetSheetUrl) === normalizeSheetUrl(metadata.sheetUrl)) {
        activeNav = {
          windowId: input.sheetWindowId,
          url: metadata.sheetUrl,
          title: metadata.title,
        };
      } else {
        activeNav = await navigateTo(
          targetSheetUrl,
          input,
          'Open target Google Sheet',
          input.sheetWindowId
        );
      }
    } else {
      activeNav = await navigateTo(
        targetSheetUrl,
        input,
        'Open target Google Sheet',
        input.sheetWindowId
      );
    }
  } else if (input.action === 'enable_gemini') {
    const targetSheetUrl = await requireSheetUrl();
    sheetNav = await resolveSheetWindowOrNavigate(
      'Open target Google Sheet before enabling Gemini'
    );

    await sleep(600);
    const availabilityBefore = await inspectGeminiAvailability(sheetNav.windowId);
    let panel = await openInSheetGeminiPanel(sheetNav.windowId);
    await sleep(300);
    let availabilityAfterOpen = await inspectGeminiAvailability(sheetNav.windowId);
    let refreshClick:
      | {
          clicked: boolean;
          label?: string;
        }
      | undefined;
    let refreshed = false;

    if (
      (availabilityBefore.hasRefreshEnrollmentPrompt ||
        availabilityAfterOpen.hasRefreshEnrollmentPrompt) &&
      !availabilityAfterOpen.hasPanelInput
    ) {
      refreshClick = await clickGeminiEnrollmentRefreshPrompt(sheetNav.windowId);
      await sleep(500);

      sheetNav = await navigateTo(
        targetSheetUrl,
        input,
        'Refresh Google Sheet after Gemini enrollment update',
        sheetNav.windowId
      );
      refreshed = true;
      await sleep(700);
      panel = await openInSheetGeminiPanel(sheetNav.windowId);
      await sleep(300);
      availabilityAfterOpen = await inspectGeminiAvailability(sheetNav.windowId);
    }

    const geminiReady = Boolean(
      availabilityAfterOpen.hasPanelInput ||
      availabilityAfterOpen.hasAskGeminiButton ||
      panel.alreadyOpen ||
      panel.clicked
    );

    if (!geminiReady) {
      throw new Error(
        availabilityAfterOpen.hasRefreshEnrollmentPrompt ||
          availabilityBefore.hasRefreshEnrollmentPrompt
          ? 'Gemini enrollment appears pending. Click "Already signed up? Refresh this page." in Google Sheets (or run enable_gemini again). Gemini in Sheets also requires a Google AI Plus-capable account/plan.'
          : 'Gemini is not available in this Google Sheet/account yet. Gemini in Sheets requires a Google AI Plus-capable account/plan; verify your subscription and account access, then retry enable_gemini.'
      );
    }

    activeNav = sheetNav;
    geminiResult = {
      mode: 'gemini_enabled',
      ready: geminiReady,
      panelOpened: panel.clicked,
      panelAlreadyOpen: panel.alreadyOpen,
      panelLabel: panel.label,
      refreshed,
      refreshPromptClicked: refreshClick?.clicked,
      refreshPromptLabel: refreshClick?.label,
      availabilityBefore,
      availabilityAfterOpen,
    };
  } else if (input.action === 'update_sheet') {
    if (!hasDirectEditPlan(input)) {
      throw new Error(
        `action "update_sheet" requires direct edit fields (updateMode + targetRange). ${buildDirectEditGuidance()}`
      );
    }
    const targetSheetUrl = await requireSheetUrl();
    const directUrl = input.targetRange
      ? buildSheetUrlWithRange(targetSheetUrl, input.targetRange)
      : targetSheetUrl;
    if (input.sheetWindowId) {
      const metadata = await readSheetWindowMetadata(
        input.sheetWindowId,
        'Read active sheet metadata before direct updates'
      );
      if (normalizeSheetUrl(targetSheetUrl) === normalizeSheetUrl(metadata.sheetUrl)) {
        sheetNav = {
          windowId: input.sheetWindowId,
          url: metadata.sheetUrl,
          title: metadata.title,
        };
      } else {
        sheetNav = await navigateTo(
          directUrl,
          input,
          'Open target Google Sheet for direct updates',
          input.sheetWindowId
        );
      }
    } else {
      sheetNav = await navigateTo(
        directUrl,
        input,
        'Open target Google Sheet for direct updates',
        input.sheetWindowId
      );
    }
    await sleep(420);
    const directUpdate = await applyDirectSheetUpdate(input, sheetNav.windowId);
    geminiResult = {
      mode: 'direct_sheet_update',
      directUpdate,
    };
    activeNav = sheetNav;
  } else if (input.action === 'append_rows') {
    if (!input.updateRows || input.updateRows.length === 0) {
      throw new Error('action "append_rows" requires rows (or values) with at least one row.');
    }
    sheetNav = await resolveSheetWindowOrNavigate('Open target Google Sheet for append_rows');
    await sleep(360);
    const appendResult = await appendRowsAtAnchor(
      sheetNav.windowId,
      input.appendAnchorCell,
      input.updateRows
    );
    geminiResult = {
      mode: 'append_rows',
      appendResult,
    };
    activeNav = sheetNav;
  } else if (input.action === 'insert_rows') {
    const rowIndex = input.rowIndex;
    if (!rowIndex) {
      throw new Error('action "insert_rows" requires rowIndex (1-based).');
    }
    sheetNav = await resolveSheetWindowOrNavigate('Open target Google Sheet for insert_rows');
    await sleep(360);
    const insertResult = await insertRowsByMenu(
      sheetNav.windowId,
      rowIndex,
      input.rowCount,
      input.insertPosition
    );
    geminiResult = {
      mode: 'insert_rows',
      insertResult,
    };
    activeNav = sheetNav;
  } else if (input.action === 'delete_rows') {
    const rowIndex = input.rowIndex;
    if (!rowIndex) {
      throw new Error('action "delete_rows" requires rowIndex (1-based).');
    }
    sheetNav = await resolveSheetWindowOrNavigate('Open target Google Sheet for delete_rows');
    await sleep(360);
    const deleteResult = await deleteRowsByMenu(sheetNav.windowId, rowIndex, input.rowCount);
    geminiResult = {
      mode: 'delete_rows',
      deleteResult,
    };
    activeNav = sheetNav;
  } else if (input.action === 'create_chart') {
    if (!input.targetRange) {
      throw new Error('action "create_chart" requires targetRange in A1 notation.');
    }
    sheetNav = await resolveSheetWindowOrNavigate('Open target Google Sheet for create_chart');
    await sleep(360);
    const chartResult = await createChartFromRange(
      sheetNav.windowId,
      input.targetRange,
      input.chartType,
      input.chartTitle,
      input.chartPlacement
    );
    geminiResult = {
      mode: 'create_chart',
      chartResult,
    };
    activeNav = sheetNav;
  } else if (input.action === 'open_gemini') {
    if (input.sheetWindowId) {
      const metadata = await readSheetWindowMetadata(
        input.sheetWindowId,
        'Read active sheet window metadata'
      );
      resolvedSheetUrl = metadata.sheetUrl;
      sheetNav = {
        windowId: input.sheetWindowId,
        url: metadata.sheetUrl,
        title: metadata.title,
      };
    } else {
      const targetSheetUrl = await requireSheetUrl();
      sheetNav = await navigateTo(
        targetSheetUrl,
        input,
        'Open target Google Sheet for in-sheet Gemini',
        input.sheetWindowId
      );
    }
    await sleep(400);
    const panel = await openInSheetGeminiPanel(sheetNav.windowId);
    const panelText = await readGeminiPanelText(sheetNav.windowId);
    const extracted = extractGeminiResponse(panelText, input.prompt || '');
    activeNav = sheetNav;
    geminiResult = {
      opened: panel.clicked,
      panelLabel: panel.label,
      panelText,
      ...(extracted ? { response: extracted } : {}),
      mode: 'sheet_gemini_panel_opened',
    };
  } else if (input.action === 'switch_account') {
    const targetSheetUrl = await requireSheetUrl();
    const chooserUrl = `https://accounts.google.com/AccountChooser?continue=${encodeURIComponent(targetSheetUrl)}`;
    activeNav = await navigateTo(chooserUrl, input, 'Switch Google account for sheet');
  } else if (isPromptAction(input.action)) {
    const directPlanPrompt = describeDirectPlan(input);
    const prompt = resolvePrompt(input.action, input.prompt ?? directPlanPrompt);
    const targetSheetUrl = await requireSheetUrl();

    if (input.openSheetFirst || !input.sheetWindowId) {
      sheetNav = await navigateTo(
        targetSheetUrl,
        input,
        'Open target Google Sheet before Gemini request',
        input.sheetWindowId
      );
    } else {
      const metadata = await readSheetWindowMetadata(
        input.sheetWindowId,
        'Read active sheet metadata for Gemini request reuse'
      );
      if (normalizeSheetUrl(targetSheetUrl) === normalizeSheetUrl(metadata.sheetUrl)) {
        sheetNav = {
          windowId: input.sheetWindowId,
          url: metadata.sheetUrl,
          title: metadata.title,
        };
      } else {
        sheetNav = await navigateTo(
          targetSheetUrl,
          input,
          'Reuse target Google Sheet tab for Gemini request',
          input.sheetWindowId
        );
      }
    }

    const fallbackToDirectUpdate = async (
      sourceError: unknown,
      availabilityAfterOpen?: GeminiAvailability
    ): Promise<boolean> => {
      if (input.action !== 'modify_sheet' || !input.fallbackToDirectEdit) return false;
      if (!hasDirectEditPlan(input)) return false;
      if (!isLikelyGeminiAvailabilityError(sourceError)) return false;
      const directUpdate = await applyDirectSheetUpdate(input, sheetNav!.windowId);
      geminiResult = {
        mode: 'modify_sheet_direct_fallback',
        fallbackUsed: true,
        fallbackReason: sourceError instanceof Error ? sourceError.message : String(sourceError),
        availabilityAfterOpen,
        directUpdate,
      };
      return true;
    };

    if (input.action === 'modify_sheet' && !input.preferGemini && hasDirectEditPlan(input)) {
      const directUpdate = await applyDirectSheetUpdate(input, sheetNav.windowId);
      geminiResult = {
        mode: 'modify_sheet_direct_only',
        fallbackUsed: false,
        directUpdate,
      };
      activeNav = sheetNav;
      // Exit prompt branch early when direct update is explicitly preferred.
    } else {
      try {
        await sleep(500);
        const panel = await openInSheetGeminiPanel(sheetNav.windowId);
        await sleep(300);
        const availabilityAfterOpen = await inspectGeminiAvailability(sheetNav.windowId);
        if (
          !panel.alreadyOpen &&
          !panel.clicked &&
          availabilityAfterOpen.hasRefreshEnrollmentPrompt
        ) {
          throw new Error(
            'Gemini in Google Sheets needs activation first. Run action "enable_gemini" (or click "Already signed up? Refresh this page.") and then retry. Gemini in Sheets also requires a Google AI Plus-capable account/plan.'
          );
        }
        if (
          !panel.alreadyOpen &&
          !panel.clicked &&
          !availabilityAfterOpen.hasAskGeminiButton &&
          !availabilityAfterOpen.hasPanelInput
        ) {
          throw new Error(
            'Gemini UI is not available in this Google Sheet/account. Gemini in Sheets requires a Google AI Plus-capable account/plan; verify your subscription and account access, then retry.'
          );
        }
        const reset = await clickAskSomethingElse(sheetNav.windowId);
        await sleep(250);
        const beforeText = await readGeminiPanelText(sheetNav.windowId);

        geminiPrompt = buildGeminiPrompt(input.action, prompt, targetSheetUrl);
        const sent = await sendPromptToSheetGemini(input, sheetNav.windowId, geminiPrompt);
        const panelTextAfterSend = await readGeminiPanelText(sheetNav.windowId);

        const waitedResponse = input.waitForResponse
          ? await waitForGeminiPanelResponse(
              sheetNav.windowId,
              input.responseTimeoutMs,
              beforeText,
              geminiPrompt
            )
          : undefined;
        const response =
          waitedResponse ||
          (!input.waitForResponse && panelTextAfterSend && panelTextAfterSend !== beforeText
            ? panelTextAfterSend
            : undefined);

        geminiResult = {
          sent: sent.sent,
          method: sent.method,
          inputSelector: sent.selector,
          panelOpened: panel.clicked,
          panelAlreadyOpen: panel.alreadyOpen,
          panelLabel: panel.label,
          availabilityAfterOpen,
          resetClicked: reset.clicked,
          resetLabel: reset.label,
          panelTextAfterSend,
          ...(response ? { response } : {}),
        };
      } catch (error) {
        const fallbackUsed = await fallbackToDirectUpdate(error);
        if (!fallbackUsed) {
          const message = error instanceof Error ? error.message : String(error);
          if (input.action === 'modify_sheet') {
            throw new Error(`${message} ${buildDirectEditGuidance()}`.trim());
          }
          throw error;
        }
      }
      activeNav = sheetNav;
    }
  }

  if (!activeNav) {
    throw new Error(`No navigation result for action "${input.action}".`);
  }

  if (input.waitMs && !isPromptAction(input.action)) {
    await sleep(input.waitMs);
  }

  const view = input.returnView
    ? await captureView(activeNav.appId, 'Capture Google Sheets view')
    : undefined;

  const output: GoogleSheetsGeminiToolOutput = {
    success: true,
    action: input.action,
    prompt: input.prompt,
    geminiPrompt,
    sheetUrl: resolvedSheetUrl,
    sheetWindowId: sheetNav?.windowId || input.sheetWindowId || activeNav.windowId,
    geminiWindowId: sheetNav?.windowId || input.geminiWindowId || activeNav.windowId,
    url: activeNav.url,
    title: activeNav.title,
    windowId: activeNav.windowId,
    appId: activeNav.appId,
    capturePath: activeNav.capturePath,
    screenshotPath: activeNav.screenshotPath,
    view,
    data:
      isPromptAction(input.action) && geminiResult
        ? ({
            mode: (geminiResult as any).mode,
            sent: (geminiResult as any).sent,
            method: (geminiResult as any).method,
            response: (geminiResult as any).response,
            gemini: geminiResult,
          } as Record<string, unknown>)
        : ({
            mode:
              input.action === 'open' || input.action === 'open_sheet'
                ? 'sheet_opened'
                : input.action === 'enable_gemini'
                  ? 'gemini_enabled'
                  : input.action === 'update_sheet'
                    ? 'direct_sheet_update'
                    : input.action === 'append_rows'
                      ? 'append_rows'
                      : input.action === 'insert_rows'
                        ? 'insert_rows'
                        : input.action === 'delete_rows'
                          ? 'delete_rows'
                          : input.action === 'create_chart'
                            ? 'create_chart'
                            : input.action === 'open_gemini'
                              ? 'sheet_gemini_panel_opened'
                              : 'account_chooser_opened',
            ...(geminiResult ? { gemini: geminiResult } : {}),
          } as Record<string, unknown>),
  };

  console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
  process.exit(0);
};

run().catch(error => {
  console.error('[custom_web_google_sheets] Failed:', error);
  const output: GoogleSheetsGeminiToolOutput = {
    success: false,
    action: 'open_sheet',
    error: error instanceof Error ? error.message : String(error),
  };
  console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
  process.exit(1);
});
