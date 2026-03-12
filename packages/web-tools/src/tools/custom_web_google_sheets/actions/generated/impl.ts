import {
  accountChooserUrl,
  buildFailureResult,
  buildSuccessResult,
  normalizeAccountIndex,
  parseWaitMs,
  readPageInfo,
  readString,
  resolveNavigationOverrides,
  resolveTargetFromInput,
  runSimpleNavigation,
  toNonEmptyString,
  typeIntoSelectors,
  executeScript,
} from './runtime';
import { runTool, sleep, unwrapToolResult } from '../../../../web-sdk';
import { maybeResolveGoogleAuthUx } from '../../../shared/google-auth-ux';
import type { GeneratedActionContext, GeneratedActionResult } from './types';

const APP_ID = 'google_sheets';
const SHEETS_HOME = 'https://docs.google.com/spreadsheets/';
const GEMINI_URL = 'https://gemini.google.com/app';

const toSheetUrl = (raw?: string): string | undefined => {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (/^https?:\/\//i.test(trimmed) || /^data:/i.test(trimmed) || /^about:/i.test(trimmed)) {
    return trimmed;
  }
  return undefined;
};

const parseRows = (value: unknown): Array<Array<string | number | boolean | null>> => {
  if (!Array.isArray(value)) return [];
  const rows: Array<Array<string | number | boolean | null>> = [];
  for (const row of value) {
    if (Array.isArray(row)) {
      rows.push(
        row.map(entry => {
          if (entry === null) return null;
          if (typeof entry === 'string' || typeof entry === 'number' || typeof entry === 'boolean') {
            return entry;
          }
          return String(entry ?? '');
        })
      );
      continue;
    }
    rows.push([String(row ?? '')]);
  }
  return rows;
};

const rowsToTsv = (rows: Array<Array<string | number | boolean | null>>): string =>
  rows
    .map(row =>
      row
        .map(cell => {
          if (cell === null) return '';
          return String(cell);
        })
        .join('\t')
    )
    .join('\n');

const withRangeHash = (url: string, targetRange: string): string => {
  const [base] = url.split('#');
  return `${base}#range=${encodeURIComponent(targetRange)}`;
};

const buildSheetEditText = (context: GeneratedActionContext): string => {
  const mode = readString(context.input, ['updateMode']);
  const value = context.input.value;
  const rows = parseRows(context.input.rows);

  if (mode === 'set_cell') {
    if (value === undefined || value === null) return '';
    return String(value);
  }

  if (mode === 'set_range') {
    if (rows.length === 0) return '';
    return rowsToTsv(rows);
  }

  if (context.action === 'append_rows' || context.action === 'insert_rows') {
    if (rows.length > 0) return rowsToTsv(rows);
  }

  if (typeof value === 'string' && value.trim()) return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);

  return readString(context.input, ['prompt', 'request']) || '';
};

export const runToolAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  const runtime = { runTool, sleep, unwrapToolResult };
  let target = resolveTargetFromInput(context.input);
  const reasonPrefix = `${context.toolId}:${context.action}`;
  const waitMs = parseWaitMs(context.input, 1_000, 10_000);
  const navOverrides = resolveNavigationOverrides(context.input);
  const accountIndex = normalizeAccountIndex(context.input);

  const requestedSheetUrl = toSheetUrl(
    readString(context.input, ['sheetUrl']) || readString(context.input, ['url'])
  );
  const defaultSheetUrl = `https://docs.google.com/spreadsheets/u/${accountIndex}/`;
  const sheetUrl = requestedSheetUrl || defaultSheetUrl;

  const navigate = async (url: string, data?: Record<string, unknown>) => {
    const step = await runSimpleNavigation(
      context,
      runtime,
      target,
      APP_ID,
      url,
      reasonPrefix,
      navOverrides,
      waitMs,
      data
    );
    target = step.target;
    return step.result;
  };
  const maybeAuthIntervention = async (
    opened: GeneratedActionResult,
    continueUrl?: string
  ): Promise<GeneratedActionResult | null> => {
    const authUx = await maybeResolveGoogleAuthUx({
      runtime,
      target,
      reasonPrefix,
      appName: 'Google Sheets',
      continueUrl,
      openOauthWhenLoginRequired: true,
    });
    if (!authUx) return null;
    return buildSuccessResult(context, APP_ID, target, {
      ...opened,
      needsUserAction: true,
      reason: authUx.reason,
      debugHint: authUx.debugHint,
      data: {
        ...(opened.data || {}),
        ...(authUx.data || {}),
      },
    });
  };

  if (context.action === 'view_sheets_home') {
    const opened = await navigate(defaultSheetUrl, { accountIndex });
    const authIntervention = await maybeAuthIntervention(
      opened,
      toNonEmptyString(opened.url) || defaultSheetUrl
    );
    if (authIntervention) return authIntervention;
    return opened;
  }

  if (context.action === 'view_sheet') {
    const opened = await navigate(sheetUrl, { sheetUrl });
    const authIntervention = await maybeAuthIntervention(
      opened,
      toNonEmptyString(opened.url) || sheetUrl
    );
    if (authIntervention) return authIntervention;
    return opened;
  }

  if (context.action === 'switch_account') {
    return await navigate(accountChooserUrl(defaultSheetUrl));
  }

  if (context.action === 'view_gemini' || context.action === 'enable_gemini') {
    const opened = await navigate(GEMINI_URL, {
      openedFor: context.action,
      sheetUrl,
    });
    const authIntervention = await maybeAuthIntervention(
      opened,
      toNonEmptyString(opened.url) || GEMINI_URL
    );
    if (authIntervention) return authIntervention;
    return opened;
  }

  if (
    context.action === 'ask_gemini' ||
    context.action === 'analyze_sheet' ||
    context.action === 'format_sheet' ||
    context.action === 'modify_sheet'
  ) {
    const prompt =
      readString(context.input, ['prompt', 'request']) ||
      (context.action === 'analyze_sheet'
        ? 'Analyze this Google Sheet and summarize trends, anomalies, and next actions.'
        : undefined);

    if (!prompt) {
      return buildFailureResult(context, APP_ID, target, `prompt is required for ${context.action}.`);
    }

    const opened = await navigate(GEMINI_URL, {
      sheetUrl,
      prompt,
    });
    const authIntervention = await maybeAuthIntervention(
      opened,
      toNonEmptyString(opened.url) || GEMINI_URL
    );
    if (authIntervention) return authIntervention;

    const contextualPrompt = sheetUrl
      ? `${prompt}\n\nGoogle Sheet URL: ${sheetUrl}`
      : prompt;

    const typed = await typeIntoSelectors(
      runtime,
      target,
      ['textarea', 'div[contenteditable="true"]', 'rich-textarea div[contenteditable="true"]'],
      contextualPrompt,
      `${reasonPrefix}: ask gemini`,
      true,
      false
    );

    await sleep(2_500);

    const responseText = await executeScript(
      runtime,
      target,
      `(() => {
        const selectors = ['message-content', '[data-response-id]', 'article', 'main'];
        const normalize = (value) => String(value || '').replace(/\\s+/g, ' ').trim();
        for (const selector of selectors) {
          const nodes = Array.from(document.querySelectorAll(selector));
          const node = nodes[nodes.length - 1];
          if (!node) continue;
          const text = normalize(node.textContent || '');
          if (text) return { text };
        }
        const body = normalize(document.body?.innerText || '');
        return { text: body.slice(0, 2000) };
      })()`,
      `${reasonPrefix}: extract gemini response`,
      10_000
    ).catch(() => ({}));

    return buildSuccessResult(context, APP_ID, target, {
      ...opened,
      data: {
        ...(opened.data || {}),
        querySubmitted: typed.typed,
        inputSelector: typed.selector,
        responseFound: Boolean(toNonEmptyString(responseText?.text)),
        responseText: toNonEmptyString(responseText?.text) || '',
      },
    });
  }

  if (
    context.action === 'update_sheet' ||
    context.action === 'append_rows' ||
    context.action === 'insert_rows' ||
    context.action === 'delete_rows' ||
    context.action === 'create_chart'
  ) {
    if (context.action === 'delete_rows' || context.action === 'create_chart') {
      const opened = await navigate(sheetUrl, { sheetUrl });
      const authIntervention = await maybeAuthIntervention(
        opened,
        toNonEmptyString(opened.url) || sheetUrl
      );
      if (authIntervention) return authIntervention;
      return buildSuccessResult(context, APP_ID, target, {
        ...opened,
        needsUserAction: true,
        reason: 'manual_ui_step_required',
        debugHint: `${context.action} requires a manual UI step in this minimal implementation.`,
        data: {
          ...(opened.data || {}),
          supported: false,
        },
      });
    }

    const targetRange =
      readString(context.input, ['targetRange']) ||
      readString(context.input, ['appendAnchorCell']) ||
      'A1';

    const editText = buildSheetEditText(context);
    if (!editText && context.action !== 'insert_rows') {
      return buildFailureResult(
        context,
        APP_ID,
        target,
        `No editable payload found for ${context.action}. Provide value/rows/prompt.`
      );
    }

    const opened = await navigate(withRangeHash(sheetUrl, targetRange), {
      sheetUrl,
      targetRange,
      mode: context.action,
    });
    const authIntervention = await maybeAuthIntervention(
      opened,
      toNonEmptyString(opened.url) || sheetUrl
    );
    if (authIntervention) return authIntervention;

    if (context.action === 'insert_rows') {
      return buildSuccessResult(context, APP_ID, target, {
        ...opened,
        needsUserAction: true,
        reason: 'manual_ui_step_required',
        debugHint: 'insert_rows currently opens the target range; insert action requires manual confirmation.',
      });
    }

    const typed = await typeIntoSelectors(
      runtime,
      target,
      ['div[role="grid"]', 'div.waffle-grid-container', 'body'],
      editText,
      `${reasonPrefix}: edit sheet`,
      true,
      true
    );

    const page = await readPageInfo(runtime, target, reasonPrefix).catch(
      (): { url?: string; title?: string } => ({})
    );

    return buildSuccessResult(context, APP_ID, target, {
      ...opened,
      url: page.url || opened.url,
      title: page.title || opened.title,
      data: {
        ...(opened.data || {}),
        edited: typed.typed,
        selector: typed.selector,
        targetRange,
        chars: editText.length,
      },
      ...(typed.typed
        ? {}
        : {
            needsUserAction: true,
            reason: 'sheet_input_not_found',
            debugHint: 'Opened target sheet/range but could not focus editable grid automatically.',
          }),
    });
  }

  return buildFailureResult(context, APP_ID, target, `Unsupported action "${context.action}".`);
};
