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
  executeScript,
} from './runtime';
import { runTool, sleep, unwrapToolResult } from '../../../../web-sdk';
import { maybeResolveGoogleAuthUx } from '../../../shared/google-auth-ux';
import type { GeneratedActionContext, GeneratedActionResult } from './types';

const APP_ID = 'google_docs';

const DOCS_HOME_URL = (accountIndex: number): string =>
  `https://docs.google.com/document/u/${accountIndex}/`;

const DOC_CREATE_URL = (accountIndex: number): string =>
  `https://docs.google.com/document/create?usp=docs_home&authuser=${accountIndex}`;

const toAbsoluteUrl = (raw?: string): string | undefined => {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (/^https?:\/\//i.test(trimmed) || /^data:/i.test(trimmed) || /^about:/i.test(trimmed)) {
    return trimmed;
  }
  return undefined;
};

const parseDocId = (value?: string): string | undefined => {
  if (!value) return undefined;
  const direct = value.trim();
  if (/^[a-zA-Z0-9_-]{20,}$/.test(direct)) return direct;
  const match = direct.match(/\/document\/d\/([a-zA-Z0-9_-]+)/);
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
    case 'odt':
      return { format: 'odt', extension: 'odt' };
    case 'docx':
    default:
      return { format: 'docx', extension: 'docx' };
  }
};

const buildExportUrl = (docId: string, format: string): string =>
  `https://docs.google.com/document/d/${encodeURIComponent(docId)}/export?format=${encodeURIComponent(format)}`;

const readDocTypingEvidence = async (
  runtime: { runTool: any; sleep: any; unwrapToolResult: any },
  target: { tabId?: string | number; appId?: string },
  token?: string
): Promise<{
  titleValue: string;
  titleHasToken: boolean;
  bodyHasToken: boolean;
  kixHasToken: boolean;
  frameHasToken: boolean;
}> => {
  const payload = await executeScript(
    runtime,
    target,
    `(() => {
      const token = ${JSON.stringify(token || '')};
      const titleInput = document.querySelector('input.docs-title-input');
      const titleValue =
        titleInput instanceof HTMLInputElement ? String(titleInput.value || '') : '';
      const bodyText = String(document.body?.innerText || '');
      const kixText = Array.from(
        document.querySelectorAll('.kix-appview-editor, .kix-wordhtmlgenerator-word-node')
      )
        .map(node => String(node.textContent || ''))
        .join(' ');
      const iframe = document.querySelector('iframe.docs-texteventtarget-iframe');
      const frameDoc =
        iframe instanceof HTMLIFrameElement && iframe.contentDocument ? iframe.contentDocument : null;
      const frameText = frameDoc
        ? String(frameDoc.body?.innerText || '') + ' ' + String(frameDoc.documentElement?.innerHTML || '')
        : '';
      const titleHasToken = token ? titleValue.includes(token) : false;
      const bodyHasToken = token ? bodyText.includes(token) : false;
      const kixHasToken = token ? kixText.includes(token) : false;
      const frameHasToken = token ? frameText.includes(token) : false;
      return {
        titleValue,
        titleHasToken,
        bodyHasToken,
        kixHasToken,
        frameHasToken,
      };
    })()`,
    'custom_web_google_docs:typing evidence',
    12_000
  ).catch(() => ({}));

  return {
    titleValue: typeof payload?.titleValue === 'string' ? payload.titleValue : '',
    titleHasToken: payload?.titleHasToken === true,
    bodyHasToken: payload?.bodyHasToken === true,
    kixHasToken: payload?.kixHasToken === true,
    frameHasToken: payload?.frameHasToken === true,
  };
};

const restoreDocTitle = async (
  runtime: { runTool: any; sleep: any; unwrapToolResult: any },
  target: { tabId?: string | number; appId?: string },
  titleValue: string
): Promise<boolean> => {
  const payload = await executeScript(
    runtime,
    target,
    `(() => {
      const nextTitle = ${JSON.stringify(titleValue)};
      const titleInput = document.querySelector('input.docs-title-input');
      if (!(titleInput instanceof HTMLInputElement)) return { restored: false };
      titleInput.focus();
      titleInput.value = nextTitle;
      titleInput.dispatchEvent(new Event('input', { bubbles: true }));
      titleInput.dispatchEvent(new Event('change', { bubbles: true }));
      titleInput.blur();
      return { restored: true };
    })()`,
    'custom_web_google_docs:restore title',
    8_000
  ).catch(() => ({}));

  return payload?.restored === true;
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
      appName: 'Google Docs',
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

  const providedDocUrl = toAbsoluteUrl(
    readString(context.input, ['docUrl', 'documentUrl', 'url', 'targetUrl'])
  );

  if (context.action === 'view_doc') {
    const opened = await navigate(providedDocUrl || DOCS_HOME_URL(accountIndex), {
      accountIndex,
      docUrl: providedDocUrl || '',
    });
    const authIntervention = await maybeAuthIntervention(
      opened,
      toNonEmptyString(opened.url) || providedDocUrl || DOCS_HOME_URL(accountIndex)
    );
    if (authIntervention) return authIntervention;
    return opened;
  }

  if (context.action === 'create_doc') {
    const created = await navigate(DOC_CREATE_URL(accountIndex), { accountIndex });
    const authIntervention = await maybeAuthIntervention(
      created,
      toNonEmptyString(created.url) || DOC_CREATE_URL(accountIndex)
    );
    if (authIntervention) return authIntervention;
    const initialText = readString(context.input, ['text', 'body', 'content', 'prompt']);
    if (!initialText) return created;

    const beforeTyping = await readDocTypingEvidence(runtime, target);
    const typed = await typeIntoSelectors(
      runtime,
      target,
      [
        'div.kix-appview-editor',
        'div[role="textbox"]',
        'div[contenteditable="true"]',
        'body',
      ],
      initialText,
      `${reasonPrefix}: type initial text`,
      false,
      false
    );
    await sleep(800);
    const afterTyping = await readDocTypingEvidence(runtime, target, initialText);
    const bodyVerified =
      afterTyping.bodyHasToken || afterTyping.kixHasToken || afterTyping.frameHasToken;
    const titleOnlyWrite = afterTyping.titleHasToken && !bodyVerified;
    const titleRestored =
      titleOnlyWrite && beforeTyping.titleValue
        ? await restoreDocTitle(runtime, target, beforeTyping.titleValue)
        : false;
    const typedInBody = typed.typed && bodyVerified;

    return buildSuccessResult(context, APP_ID, target, {
      ...created,
      data: {
        ...(created.data || {}),
        typed: typedInBody,
        selector: typed.selector,
        chars: initialText.length,
        bodyVerified,
        titleOnlyWrite,
        titleRestored,
      },
      ...(typedInBody
        ? {}
        : {
            needsUserAction: true,
            reason: 'doc_body_input_not_verified',
            debugHint:
              'Document opened, but automated typing did not land in document body text. Please type in the body manually.',
          }),
    });
  }

  if (context.action === 'update_doc') {
    const content = readString(context.input, ['text', 'body', 'content', 'prompt']);
    if (!content) {
      return buildFailureResult(context, APP_ID, target, 'text/body/content/prompt is required for update_doc.');
    }

    const opened = await navigate(providedDocUrl || DOC_CREATE_URL(accountIndex), {
      accountIndex,
      docUrl: providedDocUrl || '',
    });
    const authIntervention = await maybeAuthIntervention(
      opened,
      toNonEmptyString(opened.url) || providedDocUrl || DOC_CREATE_URL(accountIndex)
    );
    if (authIntervention) return authIntervention;

    const beforeTyping = await readDocTypingEvidence(runtime, target);
    const typed = await typeIntoSelectors(
      runtime,
      target,
      [
        'div.kix-appview-editor',
        'div[role="textbox"]',
        'div[contenteditable="true"]',
        'body',
      ],
      content,
      `${reasonPrefix}: update doc text`,
      false,
      false
    );
    await sleep(800);
    const afterTyping = await readDocTypingEvidence(runtime, target, content);
    const bodyVerified =
      afterTyping.bodyHasToken || afterTyping.kixHasToken || afterTyping.frameHasToken;
    const titleOnlyWrite = afterTyping.titleHasToken && !bodyVerified;
    const titleRestored =
      titleOnlyWrite && beforeTyping.titleValue
        ? await restoreDocTitle(runtime, target, beforeTyping.titleValue)
        : false;
    const typedInBody = typed.typed && bodyVerified;

    const page = await readPageInfo(runtime, target, reasonPrefix).catch(
      (): { url?: string; title?: string } => ({})
    );

    return buildSuccessResult(context, APP_ID, target, {
      ...opened,
      url: page.url || opened.url,
      title: page.title || opened.title,
      data: {
        ...(opened.data || {}),
        typed: typedInBody,
        selector: typed.selector,
        chars: content.length,
        bodyVerified,
        titleOnlyWrite,
        titleRestored,
      },
      ...(typedInBody
        ? {}
        : {
            needsUserAction: true,
            reason: 'doc_body_input_not_verified',
            debugHint:
              'Document opened, but automated typing did not land in document body text. Please type in the body manually.',
          }),
    });
  }

  if (context.action === 'upload_doc') {
    const files = readStringArray(
      context.input,
      ['filePaths', 'files', 'attachments'],
      ['filePath', 'attachmentPath']
    );
    if (files.length === 0) {
      return buildFailureResult(context, APP_ID, target, 'filePath or filePaths is required for upload_doc.');
    }

    if (target.tabId === undefined) {
      const opened = await navigate(DOCS_HOME_URL(accountIndex), { accountIndex });
      const authIntervention = await maybeAuthIntervention(
        opened,
        toNonEmptyString(opened.url) || DOCS_HOME_URL(accountIndex)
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
            debugHint: 'Some files may not have uploaded. Verify in Google Docs UI.',
          }),
    });
  }

  if (context.action === 'download_doc') {
    const formatInfo = toExportFormat(readString(context.input, ['format']));
    const explicitDocId = parseDocId(readString(context.input, ['docId', 'documentId']));

    const page = await readPageInfo(runtime, target, reasonPrefix).catch(
      (): { url?: string; title?: string } => ({})
    );
    const sourceDocUrl = providedDocUrl || toNonEmptyString(page.url);
    const docId = explicitDocId || parseDocId(sourceDocUrl);

    if (!docId) {
      return buildFailureResult(context, APP_ID, target, 'docId or docUrl is required for download_doc.');
    }

    const downloadUrl = buildExportUrl(docId, formatInfo.format);
    const fileName = readString(context.input, ['fileName']) || `${docId}.${formatInfo.extension}`;

    const downloadResult = await browserCall(
      runtime,
      'download_file',
      {
        ...(target.tabId !== undefined ? { tabId: target.tabId } : {}),
        url: downloadUrl,
        file_name: fileName,
      },
      `${reasonPrefix}: download document`,
      90_000
    );

    return buildSuccessResult(context, APP_ID, target, {
      url: sourceDocUrl,
      title: page.title,
      data: {
        docId,
        format: formatInfo.format,
        fileName,
        downloadUrl,
        downloadResult,
      },
    });
  }

  if (context.action === 'switch_account') {
    return await navigate(accountChooserUrl(DOCS_HOME_URL(accountIndex)), { accountIndex });
  }

  return buildFailureResult(context, APP_ID, target, `Unsupported action "${context.action}".`);
};
