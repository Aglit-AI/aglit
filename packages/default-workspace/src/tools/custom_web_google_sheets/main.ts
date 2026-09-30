#!/usr/bin/env -S npx ts-node
import { type GoogleBrowserNavigateRequest } from '../shared/google-browser-navigation';
import * as fs from 'node:fs';
import { buildEvidenceWorkbook, parseEvidenceWorkbookInput } from './evidence-workbook';
import { auditEvidenceDelivery } from './evidence-delivery';
import { auditConvertedEvidence } from './evidence-conversion';
import * as os from 'node:os';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import {
  finalizeWebToolOutput,
  resetWebToolRuntimeState,
  resolveToolInput,
  runTool,
  sleep,
  unwrapToolResult,
} from '../web-sdk';
import { GENERATED_ACTION_HANDLERS } from './actions/generated';
import {
  browserCall,
  clickElementByText,
  executeScript,
  resolveNavigationOverrides,
  resolveTargetFromInput,
  toTabId,
} from './actions/generated/runtime';
import {
  buildGoogleTokenFailureResult,
  buildOauthRequiredResult,
  buildScopeMissingResult,
  resolveGoogleAccessToken,
  type GoogleWorkspaceActionResult,
} from '../shared/google-workspace-api';
import { recoverGoogleWorkspaceOauth } from '../shared/google-workspace-oauth-recovery';
import { resolveSheetShareType, resolveSignedInRequesterEmail } from './sharing';

const TOOL_ID = 'custom_web_google_sheets';
const APP_ID = 'google_sheets';
const CUSTOM_INSERT_IMAGE_ACTION = 'custom_web_google_sheets.insert_image';
const CUSTOM_SHARE_SHEET_ACTION = 'custom_web_google_sheets.share_sheet';
const CUSTOM_IMPORT_WORKBOOK_ACTION = 'custom_web_google_sheets.import_workbook';
const ACTION_ALIASES: Record<string, string> = {
  create_sheet: 'sheets.spreadsheets.create',
  update_sheet: 'sheets.spreadsheets.batchUpdate',
  batch_update: 'sheets.spreadsheets.batchUpdate',
  get_spreadsheet: 'sheets.spreadsheets.get',
  get_sheet_metadata: 'sheets.spreadsheets.developerMetadata.get',
  search_sheet_metadata: 'sheets.spreadsheets.developerMetadata.search',
  get_sheet: 'sheets.spreadsheets.get',
  get_sheet_by_data_filter: 'sheets.spreadsheets.getByDataFilter',
  copy_sheet: 'sheets.spreadsheets.sheets.copyTo',
  append_values: 'sheets.spreadsheets.values.append',
  clear_values: 'sheets.spreadsheets.values.batchClear',
  clear_values_by_data_filter: 'sheets.spreadsheets.values.batchClearByDataFilter',
  get_values: 'sheets.spreadsheets.values.get',
  get_values_by_data_filter: 'sheets.spreadsheets.values.batchGetByDataFilter',
  batch_update_values: 'sheets.spreadsheets.values.batchUpdate',
  batch_update_values_by_data_filter: 'sheets.spreadsheets.values.batchUpdateByDataFilter',
  clear_value_range: 'sheets.spreadsheets.values.clear',
  get_value_range: 'sheets.spreadsheets.values.get',
  update_values: 'sheets.spreadsheets.values.update',
  insert_image: CUSTOM_INSERT_IMAGE_ACTION,
  insert_image_in_cell: CUSTOM_INSERT_IMAGE_ACTION,
  share_sheet: CUSTOM_SHARE_SHEET_ACTION,
  build_evidence_workbook: 'custom_web_google_sheets.build_evidence_workbook',
  create_evidence_sheet: 'custom_web_google_sheets.create_evidence_sheet',
  import_workbook: CUSTOM_IMPORT_WORKBOOK_ACTION,
  convert_workbook_to_sheet: CUSTOM_IMPORT_WORKBOOK_ACTION,
  share_spreadsheet: CUSTOM_SHARE_SHEET_ACTION,
  set_sharing: CUSTOM_SHARE_SHEET_ACTION,
  set_permissions: CUSTOM_SHARE_SHEET_ACTION,
  make_public: CUSTOM_SHARE_SHEET_ACTION,
  sheet_batch_update: 'sheets.spreadsheets.batchUpdate',
  sheet_create: 'sheets.spreadsheets.create',
  'spreadsheets.batchUpdate': 'sheets.spreadsheets.batchUpdate',
  'spreadsheets.create': 'sheets.spreadsheets.create',
  create_spreadsheet: 'sheets.spreadsheets.create',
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
  'spreadsheets.values.batchUpdate': 'sheets.spreadsheets.values.batchUpdate',
  sheet_values_batch_update_by_data_filter: 'sheets.spreadsheets.values.batchUpdateByDataFilter',
  sheet_values_clear: 'sheets.spreadsheets.values.clear',
  sheet_values_get: 'sheets.spreadsheets.values.get',
  sheet_values_update: 'sheets.spreadsheets.values.update',
  'spreadsheets.values.update': 'sheets.spreadsheets.values.update',
  sheet_insert_image: CUSTOM_INSERT_IMAGE_ACTION,
  sheet_insert_image_in_cell: CUSTOM_INSERT_IMAGE_ACTION,
  insert_evidence_image: CUSTOM_INSERT_IMAGE_ACTION,
  spreadsheet_share: CUSTOM_SHARE_SHEET_ACTION,
};

const DRIVE_UPLOAD_SCOPES = ['https://www.googleapis.com/auth/drive.file'];
const DRIVE_PERMISSION_SCOPES = ['https://www.googleapis.com/auth/drive.file'];
const SHEETS_WRITE_SCOPES = ['https://www.googleapis.com/auth/spreadsheets'];
const SHEETS_VERIFY_SCOPES = ['https://www.googleapis.com/auth/spreadsheets.readonly'];
const DEFAULT_IMAGE_COLUMN_WIDTH_PX = 340;
const DEFAULT_IMAGE_ROW_HEIGHT_PX = 240;
const IMAGE_CELL_PADDING_PX = 16;
const INSERT_IMAGE_LOCK_ROOT = path.join(
  process.env.TMPDIR || '/tmp',
  'aglit-google-sheets-insert-image-locks'
);
const INSERT_IMAGE_LOCK_WAIT_MS = 240_000;
const INSERT_IMAGE_LOCK_POLL_MS = 250;
const INSERT_IMAGE_LOCK_STALE_MS = 10 * 60_000;

const isObjectRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const toNonEmptyString = (value: unknown): string => {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : '';
};

const pickString = (...values: unknown[]): string => {
  for (const value of values) {
    const text = toNonEmptyString(value);
    if (text) return text;
  }
  return '';
};

const resolveNestedBody = (input: Record<string, unknown>): Record<string, unknown> =>
  isObjectRecord(input.body) ? input.body : {};

const resolveNestedPathParams = (input: Record<string, unknown>): Record<string, unknown> =>
  isObjectRecord(input.pathParams) ? input.pathParams : {};

const resolveSpreadsheetId = (input: Record<string, unknown>): string => {
  const pathParams = resolveNestedPathParams(input);
  const direct = pickString(input.spreadsheetId, pathParams.spreadsheetId);
  if (direct) return direct;

  const url = pickString(input.url, resolveNestedBody(input).url);
  const match = url.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  return match?.[1] ?? '';
};

const resolveSpreadsheetUrl = (input: Record<string, unknown>): string => {
  const body = resolveNestedBody(input);
  return pickString(input.url, body.url);
};

const resolveRange = (input: Record<string, unknown>): string => {
  const pathParams = resolveNestedPathParams(input);
  const body = resolveNestedBody(input);
  return pickString(input.range, pathParams.range, body.range, input.cell, body.cell);
};

const resolveImagePath = (input: Record<string, unknown>): string => {
  const body = resolveNestedBody(input);
  return pickString(
    input.imagePath,
    input.screenshotPath,
    input.filePath,
    body.imagePath,
    body.screenshotPath,
    body.filePath
  );
};

const resolveImageName = (input: Record<string, unknown>, fallbackPath: string): string => {
  const body = resolveNestedBody(input);
  const explicit = pickString(input.imageName, body.imageName);
  if (explicit) return explicit;
  const basename = fallbackPath ? path.basename(fallbackPath) : '';
  if (basename) return basename;
  return `sheet-image-${Date.now()}.png`;
};

const normalizeDrivePermissionRole = (value: unknown): 'reader' | 'commenter' | 'writer' => {
  const normalized = toNonEmptyString(value).toLowerCase();
  if (normalized === 'writer' || normalized === 'editor') return 'writer';
  if (normalized === 'commenter' || normalized === 'comment') return 'commenter';
  return 'reader';
};

const resolveBooleanInput = (...values: unknown[]): boolean | undefined => {
  for (const value of values) {
    if (typeof value === 'boolean') return value;
    if (typeof value === 'string') {
      const normalized = value.trim().toLowerCase();
      if (normalized === 'true' || normalized === '1' || normalized === 'yes') return true;
      if (normalized === 'false' || normalized === '0' || normalized === 'no') return false;
    }
  }
  return undefined;
};

const createSpreadsheetPermission = async (params: {
  accessToken: string;
  spreadsheetId: string;
  role: 'reader' | 'commenter' | 'writer';
  type: 'anyone' | 'user' | 'group' | 'domain';
  allowFileDiscovery: boolean;
  emailAddress?: string;
  domain?: string;
  sendNotificationEmail?: boolean;
  emailMessage?: string;
}): Promise<Record<string, unknown>> => {
  const query = new URLSearchParams({
    supportsAllDrives: 'true',
    fields: 'id,type,role,emailAddress',
  });
  if (
    typeof params.sendNotificationEmail === 'boolean' &&
    (params.type === 'user' || params.type === 'group')
  ) {
    query.set('sendNotificationEmail', String(params.sendNotificationEmail));
  }
  if (toNonEmptyString(params.emailMessage)) {
    query.set('emailMessage', toNonEmptyString(params.emailMessage));
  }

  const payload: Record<string, unknown> = {
    role: params.role,
    type: params.type,
  };
  if (params.type === 'anyone' || params.type === 'domain') {
    payload.allowFileDiscovery = params.allowFileDiscovery;
  }
  if (params.type === 'user' || params.type === 'group') {
    if (!toNonEmptyString(params.emailAddress)) {
      throw new Error(`share_sheet requires emailAddress when type is ${params.type}.`);
    }
    payload.emailAddress = toNonEmptyString(params.emailAddress);
  }
  if (params.type === 'domain') {
    if (!toNonEmptyString(params.domain)) {
      throw new Error('share_sheet requires domain when type is domain.');
    }
    payload.domain = toNonEmptyString(params.domain);
  }

  const response = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(params.spreadsheetId)}/permissions?${query.toString()}`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${params.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(8_000),
    }
  );

  const responsePayload = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    throw new Error(
      `Google Drive spreadsheet sharing failed (${response.status}): ${JSON.stringify(responsePayload).slice(0, 500)}`
    );
  }

  return responsePayload;
};

const detectMimeType = (filePath: string): string => {
  const extension = path.extname(filePath).toLowerCase();
  switch (extension) {
    case '.png':
      return 'image/png';
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.gif':
      return 'image/gif';
    case '.webp':
      return 'image/webp';
    case '.svg':
      return 'image/svg+xml';
    default:
      return 'application/octet-stream';
  }
};

const resolvePositiveInteger = (...values: unknown[]): number | undefined => {
  for (const value of values) {
    const parsed =
      typeof value === 'number' && Number.isFinite(value)
        ? value
        : typeof value === 'string' && value.trim().length > 0
          ? Number(value)
          : Number.NaN;
    if (Number.isFinite(parsed) && parsed > 0) {
      return Math.trunc(parsed);
    }
  }
  return undefined;
};

const upscaleThumbnailUrl = (url: string): string => {
  if (!url) return '';
  return url.replace(/=s\d+(?:-[a-z]+)?$/i, '=s1200');
};

const buildDriveGoogleusercontentUrl = (fileId: string): string =>
  fileId ? `https://lh3.googleusercontent.com/d/${encodeURIComponent(fileId)}=w1600` : '';

const uploadImageToDrive = async (params: {
  accessToken: string;
  filePath: string;
  fileName: string;
}): Promise<{
  fileId: string;
  imageUrl: string;
  webViewLink: string;
  thumbnailLink: string;
}> => {
  if (!fs.existsSync(params.filePath)) {
    throw new Error(`Image file does not exist: ${params.filePath}`);
  }

  const mimeType = detectMimeType(params.filePath);
  const fileBuffer = fs.readFileSync(params.filePath);
  const boundary = `aglit-boundary-${Date.now().toString(36)}`;
  const metadata = {
    name: params.fileName,
    mimeType,
  };

  const body = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n`,
      'utf8'
    ),
    Buffer.from(`--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`, 'utf8'),
    fileBuffer,
    Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8'),
  ]);

  const uploadResponse = await fetch(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,webViewLink',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${params.accessToken}`,
        'Content-Type': `multipart/related; boundary=${boundary}`,
      },
      body,
    }
  );

  const uploadPayload = (await uploadResponse.json().catch(() => ({}))) as Record<string, unknown>;
  const fileId = toNonEmptyString(uploadPayload.id);
  if (!uploadResponse.ok || !fileId) {
    throw new Error(
      `Google Drive image upload failed (${uploadResponse.status}): ${JSON.stringify(uploadPayload).slice(0, 500)}`
    );
  }

  const permissionResponse = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}/permissions?supportsAllDrives=true`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${params.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        role: 'reader',
        type: 'anyone',
      }),
    }
  );

  if (!permissionResponse.ok && permissionResponse.status !== 409) {
    const permissionPayload = await permissionResponse.text();
    throw new Error(
      `Google Drive sharing failed (${permissionResponse.status}): ${permissionPayload.slice(0, 500)}`
    );
  }

  const metadataResponse = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?fields=id,thumbnailLink,webViewLink`,
    {
      headers: {
        Authorization: `Bearer ${params.accessToken}`,
      },
    }
  );

  const metadataPayload = (await metadataResponse.json().catch(() => ({}))) as Record<
    string,
    unknown
  >;
  const thumbnailLink = upscaleThumbnailUrl(pickString(metadataPayload.thumbnailLink));
  if (!metadataResponse.ok || !thumbnailLink) {
    throw new Error(
      `Google Drive image metadata lookup failed (${metadataResponse.status}): ${JSON.stringify(metadataPayload).slice(0, 500)}`
    );
  }

  return {
    fileId,
    imageUrl: buildDriveGoogleusercontentUrl(fileId),
    webViewLink: pickString(metadataPayload.webViewLink, uploadPayload.webViewLink),
    thumbnailLink,
  };
};

const parseA1RangeTarget = (
  range: string
): { sheetName?: string; rowIndex: number; columnIndex: number } | null => {
  const trimmed = toNonEmptyString(range);
  if (!trimmed) return null;
  const [rawSheetName, rawCell] = trimmed.includes('!')
    ? trimmed.split(/!(.+)/, 2)
    : [undefined, trimmed];
  const cellRef = toNonEmptyString(rawCell).split(':')[0];
  const match = cellRef.match(/^([A-Za-z]+)(\d+)$/);
  if (!match) return null;
  const [, columnLetters, rowDigits] = match;
  let columnIndex = 0;
  const normalizedLetters = columnLetters.toUpperCase();
  for (const letter of normalizedLetters) {
    columnIndex = columnIndex * 26 + (letter.charCodeAt(0) - 64);
  }
  return {
    sheetName: rawSheetName ? rawSheetName.replace(/^'+|'+$/g, '') : undefined,
    rowIndex: Math.max(0, Number(rowDigits) - 1),
    columnIndex: Math.max(0, columnIndex - 1),
  };
};

const readSheetTargetForRange = async (params: {
  accessToken: string;
  spreadsheetId: string;
  range: string;
}): Promise<{ sheetId: number; sheetTitle: string }> => {
  const rangeTarget = parseA1RangeTarget(params.range);
  const response = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(params.spreadsheetId)}?fields=sheets(properties(sheetId,title,index))`,
    {
      headers: {
        Authorization: `Bearer ${params.accessToken}`,
      },
    }
  );
  const payload = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    throw new Error(
      `Google Sheets metadata lookup failed (${response.status}): ${JSON.stringify(payload).slice(0, 500)}`
    );
  }
  const sheets = Array.isArray(payload.sheets) ? payload.sheets : [];
  const candidates = sheets.filter(isObjectRecord) as Array<Record<string, unknown>>;
  const matchedSheet =
    (rangeTarget?.sheetName
      ? candidates.find(sheet => {
          const properties = isObjectRecord(sheet.properties)
            ? (sheet.properties as Record<string, unknown>)
            : {};
          return pickString(properties.title) === rangeTarget.sheetName;
        })
      : undefined) || candidates[0];
  const properties = isObjectRecord(matchedSheet?.properties)
    ? (matchedSheet.properties as Record<string, unknown>)
    : {};
  const sheetId = Number(properties.sheetId);
  const sheetTitle = pickString(properties.title);
  if (!Number.isFinite(sheetId)) {
    throw new Error(`Could not resolve a Google Sheets sheetId for range ${params.range}.`);
  }
  return {
    sheetId,
    sheetTitle,
  };
};

const resizeSheetImageCell = async (params: {
  accessToken: string;
  spreadsheetId: string;
  sheetId: number;
  rowIndex: number;
  columnIndex: number;
  columnWidthPx: number;
  rowHeightPx: number;
}): Promise<void> => {
  const response = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(params.spreadsheetId)}:batchUpdate`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${params.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        requests: [
          {
            updateDimensionProperties: {
              range: {
                sheetId: params.sheetId,
                dimension: 'COLUMNS',
                startIndex: params.columnIndex,
                endIndex: params.columnIndex + 1,
              },
              properties: {
                pixelSize: params.columnWidthPx,
              },
              fields: 'pixelSize',
            },
          },
          {
            updateDimensionProperties: {
              range: {
                sheetId: params.sheetId,
                dimension: 'ROWS',
                startIndex: params.rowIndex,
                endIndex: params.rowIndex + 1,
              },
              properties: {
                pixelSize: params.rowHeightPx,
              },
              fields: 'pixelSize',
            },
          },
        ],
      }),
    }
  );
  if (!response.ok) {
    const payload = await response.text();
    throw new Error(
      `Google Sheets resize batchUpdate failed (${response.status}): ${payload.slice(0, 500)}`
    );
  }
};

const readRenderedCellState = async (params: {
  accessToken: string;
  spreadsheetId: string;
  range: string;
}): Promise<{
  importFunctionsExternalUrlAccessAllowed: boolean;
  formulaValue: string;
  errorMessage: string;
}> => {
  const response = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(params.spreadsheetId)}?ranges=${encodeURIComponent(params.range)}&includeGridData=true`,
    {
      headers: {
        Authorization: `Bearer ${params.accessToken}`,
      },
    }
  );
  const payload = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    throw new Error(
      `Google Sheets render verification failed (${response.status}): ${JSON.stringify(payload).slice(0, 500)}`
    );
  }

  const properties = isObjectRecord(payload.properties)
    ? (payload.properties as Record<string, unknown>)
    : {};
  const sheets = Array.isArray(payload.sheets) ? payload.sheets : [];
  const sheet = sheets.find(isObjectRecord) as Record<string, unknown> | undefined;
  const data = Array.isArray(sheet?.data) ? sheet?.data : [];
  const grid = data.find(isObjectRecord) as Record<string, unknown> | undefined;
  const rowData = Array.isArray(grid?.rowData) ? grid?.rowData : [];
  const row = rowData.find(isObjectRecord) as Record<string, unknown> | undefined;
  const values = Array.isArray(row?.values) ? row?.values : [];
  const cell = values.find(isObjectRecord) as Record<string, unknown> | undefined;
  const userEnteredValue = isObjectRecord(cell?.userEnteredValue)
    ? (cell?.userEnteredValue as Record<string, unknown>)
    : {};
  const effectiveValue = isObjectRecord(cell?.effectiveValue)
    ? (cell?.effectiveValue as Record<string, unknown>)
    : {};
  const errorValue = isObjectRecord(effectiveValue.errorValue)
    ? (effectiveValue.errorValue as Record<string, unknown>)
    : {};

  return {
    importFunctionsExternalUrlAccessAllowed:
      properties.importFunctionsExternalUrlAccessAllowed === true,
    formulaValue: pickString(userEnteredValue.formulaValue),
    errorMessage: pickString(errorValue.message),
  };
};

const maybeAllowSheetsExternalDataAccess = async (tabId: string | number | undefined) => {
  if (tabId === undefined) {
    return { clicked: false, screenshotPath: '' };
  }

  const runtime = { runTool, sleep, unwrapToolResult };
  let clicked = false;

  const locatePrompt = async () =>
    executeScript(
      runtime,
      { tabId },
      `(() => {
        const normalize = (value) => String(value || '').replace(/\\s+/g, ' ').trim().toLowerCase();
        const isVisible = (el) => {
          try {
            const rect = el.getBoundingClientRect();
            const style = window.getComputedStyle(el);
            return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
          } catch {
            return true;
          }
        };
        const candidates = Array.from(
          document.querySelectorAll(
            'button, a, [role="button"], [role="link"], [aria-label], [title], div, span'
          )
        );
        const scored = candidates
          .filter(node => node instanceof HTMLElement && isVisible(node))
          .map(node => {
            const text = normalize(
              node.innerText ||
              node.textContent ||
              node.getAttribute('aria-label') ||
              node.getAttribute('title')
            );
            if (!text || !text.includes('allow access')) {
              return null;
            }
            const rect = node.getBoundingClientRect();
            const exact = text === 'allow access' || text.endsWith('allow access');
            return {
              text,
              exact,
              x: Math.round(rect.left + rect.width / 2),
              y: Math.round(rect.top + rect.height / 2),
              viewportWidth: Math.max(window.innerWidth || 0, document.documentElement?.clientWidth || 0),
              viewportHeight: Math.max(window.innerHeight || 0, document.documentElement?.clientHeight || 0),
            };
          })
          .filter(Boolean)
          .sort((a, b) => {
            if (a.exact !== b.exact) {
              return a.exact ? -1 : 1;
            }
            return a.text.length - b.text.length;
          });
        const match = scored[0];
        if (!match) {
          return { found: false };
        }
        return { found: true, ...match };
      })()`,
      'custom_web_google_sheets: locate allow access prompt',
      8_000
    ).catch(() => ({ found: false }));

  for (let attempt = 0; attempt < 8; attempt += 1) {
    const located = await locatePrompt();
    const result = located?.found
      ? await browserCall(
          runtime,
          'click',
          {
            tabId,
            x: located.x,
            y: located.y,
            screenshotWidth: located.viewportWidth,
            screenshotHeight: located.viewportHeight,
            clickType: 'left',
          },
          'custom_web_google_sheets: click allow access prompt',
          20_000
        )
          .then(() => ({ clicked: true }))
          .catch(() => ({ clicked: false }))
      : await clickElementByText(
          runtime,
          { tabId },
          ['Allow access'],
          'custom_web_google_sheets: allow external image access'
        ).catch(() => ({ clicked: false }));

    if (result.clicked) {
      clicked = true;
      await sleep(3_000);
      const promptAfterClick = await locatePrompt();
      if (!promptAfterClick?.found) {
        break;
      }
    }

    await sleep(1_500);
  }

  const viewResult = await browserCall(
    runtime,
    'view',
    { tabId },
    'custom_web_google_sheets: verify rendered image state',
    45_000
  ).catch(() => ({}));

  return {
    clicked,
    screenshotPath: pickString(viewResult?.capturePath, viewResult?.screenshotPath),
  };
};

const buildRangeFocusedSheetUrl = (
  spreadsheetId: string,
  range: string,
  baseUrl?: string
): string => {
  const fallback = `https://docs.google.com/spreadsheets/d/${encodeURIComponent(spreadsheetId)}/edit`;
  const url = new URL(baseUrl || fallback);
  const rawHash = url.hash.startsWith('#') ? url.hash.slice(1) : '';
  const params = new URLSearchParams(rawHash);
  params.set('range', range);
  url.hash = params.toString();
  return url.toString();
};

const sanitizeLockSegment = (value: string): string =>
  value.replace(/[^a-zA-Z0-9._-]/g, '_') || 'spreadsheet';

const acquireInsertImageLock = async (spreadsheetId: string): Promise<string> => {
  fs.mkdirSync(INSERT_IMAGE_LOCK_ROOT, { recursive: true });
  const lockPath = path.join(INSERT_IMAGE_LOCK_ROOT, sanitizeLockSegment(spreadsheetId));
  const deadline = Date.now() + INSERT_IMAGE_LOCK_WAIT_MS;

  while (true) {
    try {
      fs.mkdirSync(lockPath);
      fs.writeFileSync(
        path.join(lockPath, 'owner.json'),
        JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() }),
        'utf8'
      );
      return lockPath;
    } catch (error) {
      const nodeError = error as NodeJS.ErrnoException;
      if (nodeError?.code !== 'EEXIST') {
        throw error;
      }

      try {
        const stats = fs.statSync(lockPath);
        if (Date.now() - stats.mtimeMs > INSERT_IMAGE_LOCK_STALE_MS) {
          fs.rmSync(lockPath, { recursive: true, force: true });
          continue;
        }
      } catch {
        continue;
      }

      if (Date.now() >= deadline) {
        throw new Error(
          `Timed out waiting for another Google Sheets image insertion to finish for spreadsheet ${spreadsheetId}.`
        );
      }

      await sleep(INSERT_IMAGE_LOCK_POLL_MS);
    }
  }
};

const releaseInsertImageLock = (lockPath: string): void => {
  try {
    fs.rmSync(lockPath, { recursive: true, force: true });
  } catch {
    // Best effort cleanup.
  }
};

const handleInsertImageAction = async (
  rawInput: Record<string, unknown>
): Promise<Record<string, unknown>> => {
  const spreadsheetId = resolveSpreadsheetId(rawInput);
  const range = resolveRange(rawInput);
  if (!spreadsheetId) {
    throw new Error('insert_image requires spreadsheetId (or a Google Sheets URL).');
  }
  if (!range) {
    throw new Error('insert_image requires a target range.');
  }

  const localImagePath = resolveImagePath(rawInput);
  if (!localImagePath) {
    throw new Error(
      'insert_image requires a local imagePath/screenshotPath/filePath. External imageUrl insertion is no longer supported.'
    );
  }

  const imageBody = resolveNestedBody(rawInput);
  if (imageBody.allowAnyoneWithLink !== true) {
    throw new Error(
      'This action makes the image anyone-readable. For private proof, embed images in an .xlsx and call import_workbook. Set allowAnyoneWithLink=true only if public access is authorized.'
    );
  }

  const lockPath = await acquireInsertImageLock(spreadsheetId);

  try {
    let imageUrl = '';
    let driveFileId = '';
    let driveWebViewLink = '';

    const token = await resolveGoogleAccessToken({
      input: rawInput,
      requiredScopes: DRIVE_UPLOAD_SCOPES,
    });
    if (!token.ok) {
      return buildGoogleTokenFailureResult({
        action: CUSTOM_INSERT_IMAGE_ACTION,
        appId: APP_ID,
        token,
        requiredScopes: DRIVE_UPLOAD_SCOPES,
        preferredEmail: pickString(rawInput.userEmail),
      });
    }

    const upload = await uploadImageToDrive({
      accessToken: token.accessToken,
      filePath: localImagePath,
      fileName: resolveImageName(rawInput, localImagePath),
    });
    imageUrl = upload.imageUrl;
    driveFileId = upload.fileId;
    driveWebViewLink = upload.webViewLink;
    const imageUrlCandidates = [upload.imageUrl, upload.thumbnailLink].filter(Boolean);

    const writableSheetsToken = await resolveGoogleAccessToken({
      input: rawInput,
      requiredScopes: SHEETS_WRITE_SCOPES,
    });
    if (!writableSheetsToken.ok) {
      throw new Error(writableSheetsToken.message);
    }

    const rangeTarget = parseA1RangeTarget(range);
    if (!rangeTarget) {
      throw new Error(`insert_image requires an A1-style target cell range. Received: ${range}`);
    }

    const sheetTarget = await readSheetTargetForRange({
      accessToken: writableSheetsToken.accessToken,
      spreadsheetId,
      range,
    });
    const columnWidthPx =
      resolvePositiveInteger(
        rawInput.columnWidthPx,
        rawInput.imageColumnWidthPx,
        resolveNestedBody(rawInput).columnWidthPx
      ) ?? DEFAULT_IMAGE_COLUMN_WIDTH_PX;
    const rowHeightPx =
      resolvePositiveInteger(
        rawInput.rowHeightPx,
        rawInput.imageRowHeightPx,
        resolveNestedBody(rawInput).rowHeightPx
      ) ?? DEFAULT_IMAGE_ROW_HEIGHT_PX;
    const formulaWidthPx = Math.max(
      32,
      resolvePositiveInteger(rawInput.imageWidthPx, resolveNestedBody(rawInput).imageWidthPx) ??
        columnWidthPx - IMAGE_CELL_PADDING_PX
    );
    const formulaHeightPx = Math.max(
      32,
      resolvePositiveInteger(rawInput.imageHeightPx, resolveNestedBody(rawInput).imageHeightPx) ??
        rowHeightPx - IMAGE_CELL_PADDING_PX
    );

    await resizeSheetImageCell({
      accessToken: writableSheetsToken.accessToken,
      spreadsheetId,
      sheetId: sheetTarget.sheetId,
      rowIndex: rangeTarget.rowIndex,
      columnIndex: rangeTarget.columnIndex,
      columnWidthPx,
      rowHeightPx,
    });
    const getHandler = GENERATED_ACTION_HANDLERS['sheets.spreadsheets.get'];
    const getResult = await getHandler({
      toolId: TOOL_ID,
      action: 'sheets.spreadsheets.get',
      input: {
        action: 'sheets.spreadsheets.get',
        pathParams: { spreadsheetId },
      },
    });
    const getData = isObjectRecord((getResult as Record<string, unknown>).data)
      ? ((getResult as Record<string, unknown>).data as Record<string, unknown>)
      : {};
    const initialBrowserResult = isObjectRecord(getData.browserResult)
      ? (getData.browserResult as Record<string, unknown>)
      : {};
    const inputPathParams = resolveNestedPathParams(rawInput);
    const inputQuery = isObjectRecord(rawInput.query) ? rawInput.query : {};
    const updateHandler = GENERATED_ACTION_HANDLERS['sheets.spreadsheets.values.update'];
    let updateResult: Record<string, unknown> | null = null;
    let updateData: Record<string, unknown> = {};
    let browserResult: Record<string, unknown> = {};
    let formula = '';
    let verification = {
      importFunctionsExternalUrlAccessAllowed: false,
      formulaValue: '',
      errorMessage: '',
    };
    const verifyToken = await resolveGoogleAccessToken({
      input: rawInput,
      requiredScopes: SHEETS_VERIFY_SCOPES,
    });
    if (!verifyToken.ok) {
      throw new Error(verifyToken.message);
    }
    let accessResult = { clicked: false, screenshotPath: '' };
    let lastRenderError = '';

    for (const candidateUrl of imageUrlCandidates) {
      formula = `=IMAGE("${candidateUrl.replace(/"/g, '""')}",4,${formulaHeightPx},${formulaWidthPx})`;
      const candidateUpdate = await updateHandler({
        toolId: TOOL_ID,
        action: 'sheets.spreadsheets.values.update',
        input: {
          ...rawInput,
          action: 'sheets.spreadsheets.values.update',
          openLiveView: true,
          pathParams: {
            ...inputPathParams,
            spreadsheetId,
            range,
          },
          query: {
            ...inputQuery,
            valueInputOption: 'USER_ENTERED',
          },
          body: {
            range,
            majorDimension: 'ROWS',
            values: [[formula]],
          },
        },
      });
      updateResult = candidateUpdate as Record<string, unknown>;
      updateData = isObjectRecord(updateResult.data)
        ? (updateResult.data as Record<string, unknown>)
        : {};
      browserResult = isObjectRecord(updateData.browserResult)
        ? (updateData.browserResult as Record<string, unknown>)
        : {};
      const resolvedTabId = toTabId(browserResult.tabId) ?? toTabId(initialBrowserResult.tabId);
      const liveSheetUrl = buildRangeFocusedSheetUrl(
        spreadsheetId,
        range,
        pickString(browserResult.url, initialBrowserResult.url)
      );
      if (resolvedTabId !== undefined) {
        const navigateRequest = {
          action: 'navigate',
          tabId: resolvedTabId,
          url: liveSheetUrl,
          openInBackground: true,
        } satisfies GoogleBrowserNavigateRequest;
        await browserCall(
          { runTool, sleep, unwrapToolResult },
          navigateRequest.action,
          navigateRequest,
          'custom_web_google_sheets: focus target range before verifying image',
          45_000
        ).catch(() => ({}));
        await sleep(1_200);
        accessResult = await maybeAllowSheetsExternalDataAccess(resolvedTabId);
      }

      await sleep(accessResult.clicked ? 2_000 : 1_000);
      verification = await readRenderedCellState({
        accessToken: verifyToken.accessToken,
        spreadsheetId,
        range,
      });

      for (let attempt = 0; attempt < 3; attempt += 1) {
        if (
          !verification.errorMessage ||
          !/allow access|external url/i.test(verification.errorMessage) ||
          resolvedTabId === undefined
        ) {
          break;
        }
        await sleep(1_500);
        const retryAccessResult = await maybeAllowSheetsExternalDataAccess(resolvedTabId);
        accessResult = {
          clicked: accessResult.clicked || retryAccessResult.clicked,
          screenshotPath: pickString(retryAccessResult.screenshotPath, accessResult.screenshotPath),
        };
        await sleep(2_000);
        verification = await readRenderedCellState({
          accessToken: verifyToken.accessToken,
          spreadsheetId,
          range,
        });
      }

      if (verification.formulaValue === formula && !verification.errorMessage) {
        imageUrl = candidateUrl;
        break;
      }

      lastRenderError =
        verification.errorMessage ||
        `Google Sheets did not retain the expected image formula in ${range}.`;
    }

    if (!updateResult) {
      throw new Error('Google Sheets image insertion did not produce an update result.');
    }
    if (verification.formulaValue !== formula) {
      throw new Error(`Google Sheets did not retain the expected image formula in ${range}.`);
    }
    if (verification.errorMessage) {
      throw new Error(`Google Sheets did not render the image in ${range}: ${lastRenderError}`);
    }

    const mergedData = {
      ...updateData,
      ...(accessResult.clicked ? { externalDataAccessAllowed: true } : {}),
      ...(accessResult.screenshotPath ? { screenshotPath: accessResult.screenshotPath } : {}),
      importFunctionsExternalUrlAccessAllowed: verification.importFunctionsExternalUrlAccessAllowed,
    };

    return {
      ...(updateResult as Record<string, unknown>),
      success: true,
      appId: APP_ID,
      data: {
        ...mergedData,
        spreadsheetId,
        range,
        imageFormula: formula,
        imageUrl,
        driveFileId,
        driveWebViewLink,
        sourceImagePath: localImagePath,
        insertionMode: 'image_formula',
        columnWidthPx,
        rowHeightPx,
        imageWidthPx: formulaWidthPx,
        imageHeightPx: formulaHeightPx,
      },
    };
  } finally {
    releaseInsertImageLock(lockPath);
  }
};

const handleShareSheetAction = async (
  rawInput: Record<string, unknown>
): Promise<Record<string, unknown>> => {
  const spreadsheetId = resolveSpreadsheetId(rawInput);
  if (!spreadsheetId) {
    throw new Error('share_sheet requires spreadsheetId (or a Google Sheets URL).');
  }

  const body = resolveNestedBody(rawInput);
  const role = normalizeDrivePermissionRole(rawInput.role ?? body.role);
  const emailAddress = pickString(rawInput.emailAddress, body.emailAddress);
  const requestedType = pickString(rawInput.type, body.type);
  const type = resolveSheetShareType(requestedType, emailAddress);
  const allowFileDiscovery =
    resolveBooleanInput(
      rawInput.allowFileDiscovery,
      body.allowFileDiscovery,
      rawInput.discoverable,
      body.discoverable
    ) ?? false;
  const domain = pickString(rawInput.domain, body.domain);
  const sendNotificationEmail = resolveBooleanInput(
    rawInput.sendNotificationEmail,
    body.sendNotificationEmail
  );
  const emailMessage = pickString(rawInput.emailMessage, body.emailMessage);

  const token = await resolveGoogleAccessToken({
    input: rawInput,
    requiredScopes: DRIVE_PERMISSION_SCOPES,
  });
  if (!token.ok) {
    return buildGoogleTokenFailureResult({
      action: CUSTOM_SHARE_SHEET_ACTION,
      appId: APP_ID,
      token,
      requiredScopes: DRIVE_PERMISSION_SCOPES,
      preferredEmail: pickString(rawInput.userEmail),
    });
  }

  const permission = await createSpreadsheetPermission({
    accessToken: token.accessToken,
    spreadsheetId,
    role,
    type,
    allowFileDiscovery,
    emailAddress,
    domain,
    sendNotificationEmail,
    emailMessage,
  });

  const getHandler = GENERATED_ACTION_HANDLERS['sheets.spreadsheets.get'];
  const getResult = await getHandler({
    toolId: TOOL_ID,
    action: 'sheets.spreadsheets.get',
    input: {
      action: 'sheets.spreadsheets.get',
      pathParams: { spreadsheetId },
    },
  });
  const getData = isObjectRecord((getResult as Record<string, unknown>).data)
    ? ((getResult as Record<string, unknown>).data as Record<string, unknown>)
    : {};
  const browserResult = isObjectRecord(getData.browserResult)
    ? (getData.browserResult as Record<string, unknown>)
    : {};

  return {
    success: true,
    action: CUSTOM_SHARE_SHEET_ACTION,
    status: 200,
    appId: APP_ID,
    data: {
      spreadsheetId,
      spreadsheetUrl: pickString(resolveSpreadsheetUrl(rawInput), browserResult.url),
      permissionId: pickString(permission.id),
      permissionType: type,
      permissionRole: role,
      allowFileDiscovery,
      emailAddress,
      domain,
      accountEmail: token.accountEmail,
      browserResult,
      permission,
    },
  };
};

const parseAction = (input: Record<string, unknown>): string => {
  const value = input.action;
  return typeof value === 'string' ? value.trim() : '';
};

const shareNewSheetWithRequester = async (
  result: Record<string, unknown>,
  rawInput: Record<string, unknown>
): Promise<Record<string, unknown>> => {
  if (result.success !== true) return result;
  const requesterEmail = resolveSignedInRequesterEmail();
  if (!requesterEmail) return result;

  const data = isObjectRecord(result.data) ? result.data : {};
  const api = isObjectRecord(data.api) ? data.api : {};
  const response = isObjectRecord(api.response) ? api.response : {};
  const meta = isObjectRecord(api.meta) ? api.meta : {};
  const spreadsheetId = pickString(data.spreadsheetId, response.spreadsheetId);
  const creatorEmail = pickString(meta.accountEmail).toLowerCase();
  let requesterSharing: Record<string, unknown>;

  if (!spreadsheetId || !creatorEmail) {
    requesterSharing = {
      status: 'needs_attention',
      requesterEmail,
      message: 'The new sheet was created, but its owner or ID was unavailable for sharing.',
    };
  } else if (creatorEmail === requesterEmail) {
    requesterSharing = { status: 'owner', requesterEmail };
  } else {
    try {
      const token = await resolveGoogleAccessToken({
        input: { ...rawInput, userEmail: creatorEmail },
        requiredScopes: DRIVE_PERMISSION_SCOPES,
      });
      if (!token.ok) throw new Error(token.message);
      if (token.accountEmail.toLowerCase() !== creatorEmail) {
        throw new Error('Google Drive authorization belongs to a different account.');
      }
      const permission = await createSpreadsheetPermission({
        accessToken: token.accessToken,
        spreadsheetId,
        role: 'reader',
        type: 'user',
        allowFileDiscovery: false,
        emailAddress: requesterEmail,
        sendNotificationEmail: false,
      });
      requesterSharing = {
        status: 'shared',
        requesterEmail,
        permissionId: pickString(permission.id),
      };
    } catch (error) {
      requesterSharing = {
        status: 'needs_attention',
        requesterEmail,
        message:
          error instanceof Error ? error.message : 'Google Drive sharing could not be completed.',
      };
    }
  }

  return { ...result, data: { ...data, requesterSharing } };
};

const importWorkbook = async (
  rawInput: Record<string, unknown>
): Promise<Record<string, unknown>> => {
  const body = resolveNestedBody(rawInput);
  const filePath = pickString(rawInput.filePath, body.filePath);
  if (!filePath || !path.isAbsolute(filePath) || path.extname(filePath).toLowerCase() !== '.xlsx') {
    throw new Error('import_workbook requires an absolute .xlsx filePath.');
  }
  const stats = fs.statSync(filePath);
  if (!stats.isFile() || stats.size > 5 * 1024 * 1024) {
    throw new Error('import_workbook requires an .xlsx file under 5 MB.');
  }
  const token = await resolveGoogleAccessToken({
    input: rawInput,
    requiredScopes: DRIVE_UPLOAD_SCOPES,
  });
  if (!token.ok) {
    if (token.reason === 'google_account_selection_required') {
      return {
        success: false,
        action: CUSTOM_IMPORT_WORKBOOK_ACTION,
        appId: APP_ID,
        reason: token.reason,
        error: token.message,
        data: token.details,
      };
    }
    return token.reason === 'google_scope_missing'
      ? buildScopeMissingResult({
          action: CUSTOM_IMPORT_WORKBOOK_ACTION,
          appId: APP_ID,
          message: token.message,
          requiredScopes: DRIVE_UPLOAD_SCOPES,
          tokenScopes: Array.isArray(token.details?.tokenScopes)
            ? (token.details.tokenScopes as string[])
            : [],
          preferredEmail: pickString(rawInput.userEmail),
        })
      : buildOauthRequiredResult({
          action: CUSTOM_IMPORT_WORKBOOK_ACTION,
          appId: APP_ID,
          message: token.message,
          requiredScopes: DRIVE_UPLOAD_SCOPES,
          preferredEmail: pickString(rawInput.userEmail),
          details: token.details,
        });
  }

  const sourceMimeType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  const boundary = `aglit-workbook-${Date.now().toString(36)}`;
  const metadata = {
    name: pickString(rawInput.title, body.title) || path.basename(filePath, '.xlsx'),
    mimeType: 'application/vnd.google-apps.spreadsheet',
  };
  const payload = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n`,
      'utf8'
    ),
    Buffer.from(`--${boundary}\r\nContent-Type: ${sourceMimeType}\r\n\r\n`, 'utf8'),
    fs.readFileSync(filePath),
    Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8'),
  ]);
  const response = await fetch(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,mimeType,webViewLink',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token.accessToken}`,
        'Content-Type': `multipart/related; boundary=${boundary}`,
      },
      body: payload,
      signal: AbortSignal.timeout(20_000),
    }
  ).catch(error => {
    throw new Error(
      `Workbook upload outcome is unknown (${error instanceof Error ? error.name : 'network error'}). Check Google Drive for the requested title before retrying; the local workbook is preserved.`
    );
  });
  const result = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  const spreadsheetId = pickString(result.id);
  if (!response.ok || !spreadsheetId || result.mimeType !== metadata.mimeType) {
    throw new Error(
      `Google Sheets import failed (${response.status}): ${JSON.stringify(result).slice(0, 300)}`
    );
  }
  const url = `https://docs.google.com/spreadsheets/d/${encodeURIComponent(spreadsheetId)}/edit`;
  return shareNewSheetWithRequester(
    {
      success: true,
      action: CUSTOM_IMPORT_WORKBOOK_ACTION,
      appId: APP_ID,
      status: response.status,
      url,
      data: {
        spreadsheetId,
        title: metadata.name,
        api: {
          response: { spreadsheetId },
          meta: { accountEmail: token.accountEmail },
        },
      },
    },
    rawInput
  );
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
    if (
      canonicalAction === 'custom_web_google_sheets.build_evidence_workbook' ||
      canonicalAction === 'custom_web_google_sheets.create_evidence_sheet'
    ) {
      const evidence = parseEvidenceWorkbookInput(resolveNestedBody(rawInput));
      const workbook = buildEvidenceWorkbook(evidence);
      if (canonicalAction.endsWith('.build_evidence_workbook')) {
        emitAndExit({ success: true, action, canonicalAction, data: workbook });
        return;
      }
      try {
        const importInput = {
          ...rawInput,
          body: { ...resolveNestedBody(rawInput), filePath: workbook.filePath },
        };
        const initialResult = (await importWorkbook(importInput)) as GoogleWorkspaceActionResult;
        // Authorization recovery is a separate visible browser step, not a hidden multi-minute
        // login flow nested inside an upload with a shorter outer execution deadline.
        const imported = initialResult;
        let deliveryAudit: Record<string, unknown> | undefined;
        if (imported.success) {
          const importedData = isObjectRecord(imported.data) ? imported.data : {};
          const spreadsheetId = pickString(importedData.spreadsheetId);
          const sharing = isObjectRecord(importedData.requesterSharing) ? importedData.requesterSharing : {};
          try {
            const readResult = await GENERATED_ACTION_HANDLERS['sheets.spreadsheets.values.get']({
              toolId: TOOL_ID,
              action: 'sheets.spreadsheets.values.get',
              input: {
                ...rawInput,
                action: 'sheets.spreadsheets.values.get',
                pathParams: { spreadsheetId, range: 'Evidence!A5:O105' },
                query: { valueRenderOption: 'FORMATTED_VALUE' },
              },
            });
            const readRecord = readResult as Record<string, unknown>;
            if (readRecord.success !== true) throw new Error('Uploaded Sheet could not be read back.');
            const readData = isObjectRecord(readRecord.data) ? readRecord.data : {};
            const api = isObjectRecord(readData.api) ? readData.api : {};
            const response = isObjectRecord(api.response) ? api.response : {};
            deliveryAudit = { ...auditEvidenceDelivery(evidence, readData.values ?? response.values, sharing.status, workbook.imageCount) };
            try {
              const token = await resolveGoogleAccessToken({ input: rawInput, requiredScopes: DRIVE_UPLOAD_SCOPES });
              if (!token.ok) throw new Error('Converted proof audit needs Google export access');
              const exported = await fetch(
                `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(spreadsheetId)}/export?mimeType=${encodeURIComponent('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')}`,
                { headers: { Authorization: `Bearer ${token.accessToken}` }, signal: AbortSignal.timeout(15_000) }
              );
              if (!exported.ok || !exported.body) throw new Error(`Converted workbook export failed (${exported.status})`);
              const chunks: Uint8Array[] = [];
              let size = 0;
              const reader = exported.body.getReader();
              try {
                for (;;) {
                  const chunk = await reader.read();
                  if (chunk.done) break;
                  size += chunk.value.byteLength;
                  if (size > 10 * 1024 * 1024) throw new Error('Converted workbook exceeds 10 MiB');
                  chunks.push(chunk.value);
                }
              } finally { await reader.cancel().catch(() => undefined); }
              const convertedBytes = Buffer.concat(chunks);
              const conversion = auditConvertedEvidence(evidence, convertedBytes);
              const convertedWorkbookPath = path.join(os.tmpdir(), `aglit-converted-evidence-${randomUUID()}.xlsx`);
              fs.writeFileSync(convertedWorkbookPath, convertedBytes, { mode: 0o600, flag: 'wx' });
              deliveryAudit = { ...deliveryAudit, ...conversion, convertedWorkbookPath,
                readyForRenderReview: deliveryAudit.readyForRenderReview === true && conversion.convertedProofsVerified };
            } catch (error) {
              deliveryAudit = { ...deliveryAudit, convertedProofsVerified: false,
                conversionError: error instanceof Error ? error.message : String(error) };
            }
          } catch (error) {
            deliveryAudit = { readyForRenderReview: false, error: error instanceof Error ? error.message : String(error) };
          }
        }
        emitAndExit({
          ...imported,
          action,
          canonicalAction,
          localWorkbook: workbook,
          ...(deliveryAudit ? {
            response: { deliveryAudit },
            continuationHint: deliveryAudit.readyForRenderReview === true
              ? deliveryAudit.convertedProofsVerified === true
                ? 'Uploaded ledger and requester access are verified. Google export retained every original screenshot byte-for-byte at its matching proof row. Review portal observations and original proof once as they arrive, then open this Sheet once at the proof column to confirm readable layout and image rendering. Do not walk every row/image in the browser or repeat API/sharing audits. Deliver this URL after that visual check.'
                : 'Uploaded rows and access are verified. Converted image retention was not verified; review representative rendered proof per portal and exceptional outcomes once on this existing Sheet, then deliver. Do not repeat ledger/sharing checks or upload another copy.'
              : 'The Sheet was created. Resolve only deliveryAudit discrepancies on this existing Sheet; do not redo portal lookups or upload another copy.',
          } : {}),
          ...(imported.success
            ? {}
            : {
                recovery:
                  'Complete Google authorization using the returned OAuth URL, then import_workbook with localWorkbook.filePath. Do not redo portal lookups.',
              }),
        });
      } catch (error) {
        emitAndExit({
          success: false,
          action,
          canonicalAction,
          localWorkbook: workbook,
          error: error instanceof Error ? error.message : String(error),
          recovery:
            'Local evidence workbook is complete. Recover Google authentication, then import_workbook using this filePath; do not redo portal lookups.',
        });
      }
      return;
    }
    if (canonicalAction === CUSTOM_INSERT_IMAGE_ACTION) {
      const output = await handleInsertImageAction(rawInput);
      emitAndExit({
        ...(output as Record<string, unknown>),
        action,
        canonicalAction,
      });
      return;
    }
    if (canonicalAction === CUSTOM_SHARE_SHEET_ACTION) {
      const output = await handleShareSheetAction(rawInput);
      emitAndExit({
        ...(output as Record<string, unknown>),
        action,
        canonicalAction,
      });
      return;
    }
    if (canonicalAction === CUSTOM_IMPORT_WORKBOOK_ACTION) {
      const initialResult = (await importWorkbook(rawInput)) as GoogleWorkspaceActionResult;
      const recovery = await recoverGoogleWorkspaceOauth({
        input: rawInput,
        runtime: { runTool, sleep, unwrapToolResult },
        target: resolveTargetFromInput(rawInput),
        navOverrides: resolveNavigationOverrides(rawInput),
        reasonPrefix: `${TOOL_ID}:${canonicalAction}`,
        initialResult,
        retryApiAction: () => importWorkbook(rawInput) as Promise<GoogleWorkspaceActionResult>,
      });
      const output = recovery.apiResult;
      const data = isObjectRecord(output.data) ? output.data : {};
      emitAndExit({
        ...output,
        action,
        canonicalAction,
        ...(recovery.attempted && !recovery.recovered
          ? {
              data: {
                ...data,
                oauthAutoOpened: recovery.oauthViewStarted === true,
                oauthTabId: recovery.oauthTabId,
                agentRecoverableOauth: true,
              },
            }
          : {}),
        ...(!output.success
          ? {
              localWorkbook: {
                filePath: pickString(rawInput.filePath, resolveNestedBody(rawInput).filePath),
              },
              recovery:
                'Complete authorization in the returned OAuth tab, then import this saved workbook. Do not redo portal lookups.',
            }
          : {}),
      });
      return;
    }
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

    const result =
      canonicalAction === 'sheets.spreadsheets.create'
        ? await shareNewSheetWithRequester(data as Record<string, unknown>, rawInput)
        : (data as Record<string, unknown>);
    const output = {
      ...result,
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
      appId: APP_ID,
    });
  }
};

void main();
