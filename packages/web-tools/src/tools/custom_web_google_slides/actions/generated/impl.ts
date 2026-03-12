import {
  accountChooserUrl,
  attachFiles,
  browserCall,
  buildFailureResult,
  buildSuccessResult,
  normalizeAccountIndex,
  parseWaitMs,
  readPageInfo,
  readString,
  readStringArray,
  resolveNavigationOverrides,
  resolveTargetFromInput,
  runSimpleNavigation,
  toNonEmptyString,
  typeIntoSelectors,
} from './runtime';
import { runTool, sleep, unwrapToolResult } from '../../../../web-sdk';
import { maybeResolveGoogleAuthUx } from '../../../shared/google-auth-ux';
import type { GeneratedActionContext, GeneratedActionResult } from './types';

const APP_ID = 'google_slides';

const SLIDES_HOME_URL = (accountIndex: number): string =>
  `https://docs.google.com/presentation/u/${accountIndex}/`;

const SLIDES_CREATE_URL = (accountIndex: number): string =>
  `https://docs.google.com/presentation/create?usp=slides_home&authuser=${accountIndex}`;

const toAbsoluteUrl = (raw?: string): string | undefined => {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (/^https?:\/\//i.test(trimmed) || /^data:/i.test(trimmed) || /^about:/i.test(trimmed)) {
    return trimmed;
  }
  return undefined;
};

const parsePresentationId = (value?: string): string | undefined => {
  if (!value) return undefined;
  const direct = value.trim();
  if (/^[a-zA-Z0-9_-]{20,}$/.test(direct)) return direct;
  const match = direct.match(/\/presentation\/d\/([a-zA-Z0-9_-]+)/);
  return match?.[1];
};

const toExportFormat = (raw?: string): { format: string; extension: string } => {
  const normalized = (raw || '').trim().toLowerCase();
  switch (normalized) {
    case 'pdf':
      return { format: 'pdf', extension: 'pdf' };
    case 'txt':
    case 'text':
      return { format: 'txt', extension: 'txt' };
    case 'pptx':
    default:
      return { format: 'pptx', extension: 'pptx' };
  }
};

const buildExportUrl = (presentationId: string, format: string): string =>
  `https://docs.google.com/presentation/d/${encodeURIComponent(presentationId)}/export/${encodeURIComponent(format)}`;

export const runToolAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  const runtime = { runTool, sleep, unwrapToolResult };
  let target = resolveTargetFromInput(context.input);
  const reasonPrefix = `${context.toolId}:${context.action}`;
  const waitMs = parseWaitMs(context.input, 1_000, 10_000);
  const navOverrides = resolveNavigationOverrides(context.input);
  const accountIndex = normalizeAccountIndex(context.input);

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
      appName: 'Google Slides',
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

  const providedPresentationUrl = toAbsoluteUrl(
    readString(context.input, ['presentationUrl', 'slideUrl', 'url', 'targetUrl'])
  );

  if (context.action === 'view_presentation') {
    const opened = await navigate(providedPresentationUrl || SLIDES_HOME_URL(accountIndex), {
      accountIndex,
      presentationUrl: providedPresentationUrl || '',
    });
    const authIntervention = await maybeAuthIntervention(
      opened,
      toNonEmptyString(opened.url) || providedPresentationUrl || SLIDES_HOME_URL(accountIndex)
    );
    if (authIntervention) return authIntervention;
    return opened;
  }

  if (context.action === 'create_presentation') {
    const created = await navigate(SLIDES_CREATE_URL(accountIndex), { accountIndex });
    const authIntervention = await maybeAuthIntervention(
      created,
      toNonEmptyString(created.url) || SLIDES_CREATE_URL(accountIndex)
    );
    if (authIntervention) return authIntervention;
    const initialText = readString(context.input, ['text', 'body', 'content', 'prompt']);
    if (!initialText) return created;

    const typed = await typeIntoSelectors(
      runtime,
      target,
      [
        'div[contenteditable="true"]',
        'div[role="textbox"]',
        'textarea',
        'body',
      ],
      initialText,
      `${reasonPrefix}: type initial text`,
      false,
      false
    );

    return buildSuccessResult(context, APP_ID, target, {
      ...created,
      data: {
        ...(created.data || {}),
        typed: typed.typed,
        selector: typed.selector,
        chars: initialText.length,
      },
      ...(typed.typed
        ? {}
        : {
            needsUserAction: true,
            reason: 'slides_input_not_found',
            debugHint: 'Presentation opened, but automatic typing could not find an editable node.',
          }),
    });
  }

  if (context.action === 'update_presentation') {
    const content = readString(context.input, ['text', 'body', 'content', 'prompt']);
    if (!content) {
      return buildFailureResult(
        context,
        APP_ID,
        target,
        'text/body/content/prompt is required for update_presentation.'
      );
    }

    const opened = await navigate(providedPresentationUrl || SLIDES_CREATE_URL(accountIndex), {
      accountIndex,
      presentationUrl: providedPresentationUrl || '',
    });
    const authIntervention = await maybeAuthIntervention(
      opened,
      toNonEmptyString(opened.url) || providedPresentationUrl || SLIDES_CREATE_URL(accountIndex)
    );
    if (authIntervention) return authIntervention;

    const typed = await typeIntoSelectors(
      runtime,
      target,
      [
        'div[contenteditable="true"]',
        'div[role="textbox"]',
        'textarea',
        'body',
      ],
      content,
      `${reasonPrefix}: update slide text`,
      false,
      false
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
        typed: typed.typed,
        selector: typed.selector,
        chars: content.length,
      },
      ...(typed.typed
        ? {}
        : {
            needsUserAction: true,
            reason: 'slides_input_not_found',
            debugHint: 'Presentation opened, but automatic typing could not find an editable node.',
          }),
    });
  }

  if (context.action === 'upload_presentation') {
    const files = readStringArray(
      context.input,
      ['filePaths', 'files', 'attachments'],
      ['filePath', 'attachmentPath']
    );
    if (files.length === 0) {
      return buildFailureResult(
        context,
        APP_ID,
        target,
        'filePath or filePaths is required for upload_presentation.'
      );
    }

    if (target.tabId === undefined) {
      const opened = await navigate(SLIDES_HOME_URL(accountIndex), { accountIndex });
      const authIntervention = await maybeAuthIntervention(
        opened,
        toNonEmptyString(opened.url) || SLIDES_HOME_URL(accountIndex)
      );
      if (authIntervention) return authIntervention;
    }

    const uploaded = await attachFiles(runtime, target, files, 'input[type="file"]', reasonPrefix);
    const page = await readPageInfo(runtime, target, reasonPrefix).catch(
      (): { url?: string; title?: string } => ({})
    );

    return buildSuccessResult(context, APP_ID, target, {
      url: page.url,
      title: page.title,
      data: {
        requestedFiles: files,
        uploadedFiles: uploaded,
      },
      ...(uploaded.length === files.length
        ? {}
        : {
            needsUserAction: true,
            reason: 'partial_upload',
            debugHint: 'Some files may not have uploaded. Verify in Google Slides UI.',
          }),
    });
  }

  if (context.action === 'download_presentation') {
    const formatInfo = toExportFormat(readString(context.input, ['format']));
    const explicitPresentationId = parsePresentationId(
      readString(context.input, ['presentationId', 'slideDeckId'])
    );

    const page = await readPageInfo(runtime, target, reasonPrefix).catch(
      (): { url?: string; title?: string } => ({})
    );
    const sourcePresentationUrl = providedPresentationUrl || toNonEmptyString(page.url);
    const presentationId = explicitPresentationId || parsePresentationId(sourcePresentationUrl);

    if (!presentationId) {
      return buildFailureResult(
        context,
        APP_ID,
        target,
        'presentationId or presentationUrl is required for download_presentation.'
      );
    }

    const downloadUrl = buildExportUrl(presentationId, formatInfo.format);
    const fileName =
      readString(context.input, ['fileName']) || `${presentationId}.${formatInfo.extension}`;

    const downloadResult = await browserCall(
      runtime,
      'download_file',
      {
        ...(target.tabId !== undefined ? { tabId: target.tabId } : {}),
        url: downloadUrl,
        file_name: fileName,
      },
      `${reasonPrefix}: download presentation`,
      90_000
    );

    return buildSuccessResult(context, APP_ID, target, {
      url: sourcePresentationUrl,
      title: page.title,
      data: {
        presentationId,
        format: formatInfo.format,
        fileName,
        downloadUrl,
        downloadResult,
      },
    });
  }

  if (context.action === 'switch_account') {
    return await navigate(accountChooserUrl(SLIDES_HOME_URL(accountIndex)), { accountIndex });
  }

  return buildFailureResult(context, APP_ID, target, `Unsupported action "${context.action}".`);
};
