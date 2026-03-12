import {
  accountChooserUrl,
  browserCall,
  buildFailureResult,
  buildSuccessResult,
  clickElementByText,
  normalizeAccountIndex,
  parseWaitMs,
  readPageInfo,
  readString,
  readStringArray,
  resolveNavigationOverrides,
  resolveTargetFromInput,
  runSimpleNavigation,
  executeScript,
  toNonEmptyString,
  typeIntoSelectors,
} from './runtime';
import { runTool, sleep, unwrapToolResult } from '../../../../web-sdk';
import { maybeResolveGoogleAuthUx } from '../../../shared/google-auth-ux';
import type { GeneratedActionContext, GeneratedActionResult } from './types';

const APP_ID = 'gmail';

const buildBaseUrl = (accountIndex: number): string => `https://mail.google.com/mail/u/${accountIndex}/`;

const buildMailboxUrl = (accountIndex: number, mailbox: string): string =>
  `${buildBaseUrl(accountIndex)}#${mailbox}`;

const buildComposeUrl = (
  accountIndex: number,
  to: string | undefined,
  subject: string | undefined,
  body: string | undefined
): string => {
  const base = new URL(buildBaseUrl(accountIndex));
  base.searchParams.set('view', 'cm');
  base.searchParams.set('fs', '1');
  base.searchParams.set('tf', '1');
  if (to) base.searchParams.set('to', to);
  if (subject) base.searchParams.set('su', subject);
  if (body) base.searchParams.set('body', body);
  return base.toString();
};

const buildSearchUrl = (accountIndex: number, query: string): string =>
  `${buildBaseUrl(accountIndex)}#search/${encodeURIComponent(query)}`;

const listMessagesFromDom = async (
  runtime: { runTool: any; sleep: any; unwrapToolResult: any },
  target: { tabId?: string | number; appId?: string },
  reasonPrefix: string
): Promise<Array<Record<string, string>>> => {
  const script = `(() => {
    const normalize = value => String(value || '').replace(/\\s+/g, ' ').trim();
    const rows = Array.from(document.querySelectorAll('tr.zA, tr[role="row"]')).slice(0, 20);
    const out = [];
    for (const row of rows) {
      const sender = normalize(row.querySelector('.yX.xY .yP, .yX.xY span[email], span[email], .yW span')?.textContent || '');
      const subject = normalize(row.querySelector('.bog, .y6 span[id]')?.textContent || '');
      const snippet = normalize(row.querySelector('.y2')?.textContent || '');
      const aria = normalize(row.getAttribute('aria-label') || '');
      if (!subject && !aria) continue;
      out.push({ sender, subject: subject || aria, snippet });
      if (out.length >= 10) break;
    }
    return { messages: out };
  })()`;

  const payload = await executeScript(runtime, target, script, `${reasonPrefix}: list messages`, 10000)
    .catch(() => ({}));

  const messages = Array.isArray(payload?.messages) ? payload.messages : [];
  return messages.filter((entry: any) => entry && typeof entry === 'object');
};

const basename = (filePath: string): string => {
  const normalized = String(filePath || '').replace(/\\/g, '/');
  const parts = normalized.split('/');
  return parts[parts.length - 1] || normalized;
};

const readAttachmentUiState = async (
  runtime: { runTool: any; sleep: any; unwrapToolResult: any },
  target: { tabId?: string | number; appId?: string },
  reasonPrefix: string
): Promise<{ attachmentNodes: number; fileNames: string[] }> => {
  const payload = await executeScript(
    runtime,
    target,
    `(() => {
      const normalize = (value) => String(value || '').replace(/\\s+/g, ' ').trim();
      const nodes = Array.from(
        document.querySelectorAll(
          '[aria-label*="attachment" i], [aria-label*="remove attachment" i], [download_url], .aQH, .aZo, .aV3'
        )
      );
      const fileNames = nodes
        .map((node) =>
          normalize(
            node.getAttribute('download_url') ||
              node.getAttribute('data-tooltip') ||
              node.getAttribute('aria-label') ||
              node.textContent ||
              ''
          )
        )
        .filter(Boolean);
      return { attachmentNodes: nodes.length, fileNames };
    })()`,
    `${reasonPrefix}: attachment ui state`,
    10_000
  ).catch(() => ({}));

  return {
    attachmentNodes:
      typeof payload?.attachmentNodes === 'number' && Number.isFinite(payload.attachmentNodes)
        ? payload.attachmentNodes
        : 0,
    fileNames: Array.isArray(payload?.fileNames)
      ? payload.fileNames.filter((value: unknown) => typeof value === 'string')
      : [],
  };
};

const waitForAttachmentEvidence = async (
  runtime: { runTool: any; sleep: any; unwrapToolResult: any },
  target: { tabId?: string | number; appId?: string },
  reasonPrefix: string,
  fileName: string,
  baselineNodes: number
): Promise<boolean> => {
  const needle = fileName.trim().toLowerCase();
  if (!needle) return false;

  for (let attempt = 0; attempt < 16; attempt += 1) {
    const state = await readAttachmentUiState(runtime, target, reasonPrefix);
    const foundByName = state.fileNames.some(name => name.toLowerCase().includes(needle));
    const foundByCount = state.attachmentNodes > baselineNodes;
    if (foundByName || foundByCount) return true;
    await runtime.sleep(300);
  }

  return false;
};

const attachFilesWithVerification = async (
  runtime: { runTool: any; sleep: any; unwrapToolResult: any },
  target: { tabId?: string | number; appId?: string },
  files: string[],
  reasonPrefix: string
): Promise<{ uploadedFiles: string[]; failedFiles: string[] }> => {
  const uploadedFiles: string[] = [];
  const failedFiles: string[] = [];

  for (const filePath of files) {
    const fileName = basename(filePath);
    const baseline = await readAttachmentUiState(runtime, target, reasonPrefix);
    let selected = false;

    for (const selector of [
      'div[role="dialog"] input[type="file"]',
      'input[type="file"][name="Filedata"]',
      'input[type="file"]',
    ]) {
      try {
        await browserCall(
          runtime,
          'select_file',
          {
            ...(target.tabId !== undefined ? { tabId: target.tabId } : {}),
            selector,
            filePath,
          },
          `${reasonPrefix}: attach ${fileName}`,
          45_000
        );
        selected = true;
        break;
      } catch {
        // Try next selector.
      }
    }

    if (!selected) {
      failedFiles.push(filePath);
      continue;
    }

    const verified = await waitForAttachmentEvidence(
      runtime,
      target,
      reasonPrefix,
      fileName,
      baseline.attachmentNodes
    );
    if (verified) {
      uploadedFiles.push(filePath);
    } else {
      failedFiles.push(filePath);
    }
  }

  return { uploadedFiles, failedFiles };
};

const escapeHtml = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\"/g, '&quot;')
    .replace(/'/g, '&#39;');

const htmlToPlainText = (html: string): string =>
  String(html || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");

type BodyRun = {
  text: string;
  bold: boolean;
  italic: boolean;
  linkUrl: string;
  newline: boolean;
};

const parseBodyRuns = (value: unknown): BodyRun[] => {
  if (!Array.isArray(value)) return [];
  const runs: BodyRun[] = [];
  for (const entry of value) {
    const item = entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : {};
    const text = typeof item.text === 'string' ? item.text : '';
    const linkUrl = typeof item.linkUrl === 'string' ? item.linkUrl.trim() : '';
    runs.push({
      text,
      bold: item.bold === true,
      italic: item.italic === true,
      linkUrl: /^https?:\/\//i.test(linkUrl) ? linkUrl : '',
      newline: item.newline === true,
    });
  }
  return runs;
};

const renderBodyRuns = (runs: BodyRun[]): { html: string; plainText: string } => {
  let html = '';
  let plainText = '';
  for (const run of runs) {
    let segmentHtml = escapeHtml(run.text || '');
    if (run.bold) segmentHtml = `<b>${segmentHtml}</b>`;
    if (run.italic) segmentHtml = `<i>${segmentHtml}</i>`;
    if (run.linkUrl) segmentHtml = `<a href="${escapeHtml(run.linkUrl)}">${segmentHtml}</a>`;
    html += segmentHtml;
    plainText += run.text || '';
    if (run.newline) {
      html += '<br>';
      plainText += '\n';
    }
  }
  return { html, plainText };
};

const setComposeBodyHtml = async (
  runtime: { runTool: any; sleep: any; unwrapToolResult: any },
  target: { tabId?: string | number; appId?: string },
  html: string,
  plainText: string,
  reasonPrefix: string
): Promise<{ applied: boolean; selector?: string; mode?: 'html' | 'text' }> => {
  const payload = await executeScript(
    runtime,
    target,
    `(() => {
      const selectors = [
        'div[aria-label="Message Body"][contenteditable="true"]',
        'div[aria-label*="message body" i][contenteditable="true"]',
        'div[role="textbox"][contenteditable="true"]',
        'div[contenteditable="true"]',
      ];
      const isVisible = (el) => {
        try {
          const rect = el.getBoundingClientRect();
          const style = window.getComputedStyle(el);
          return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
        } catch {
          return true;
        }
      };
      const html = ${JSON.stringify(html)};
      const plainText = ${JSON.stringify(plainText)};
      for (const selector of selectors) {
        const nodes = Array.from(document.querySelectorAll(selector));
        const node = nodes[nodes.length - 1];
        if (!(node instanceof HTMLElement) || !isVisible(node)) continue;
        try { node.focus(); } catch {}
        const insertWithExecCommand = () => {
          try {
            const selected = document.execCommand('selectAll', false);
            const deleted = document.execCommand('delete', false);
            const inserted = document.execCommand('insertHTML', false, html);
            return Boolean(selected || deleted || inserted);
          } catch {
            return false;
          }
        };
        const insertAsPlainText = () => {
          try {
            const plain = String(plainText || '');
            if (!plain) return false;
            const selected = document.execCommand('selectAll', false);
            const deleted = document.execCommand('delete', false);
            const inserted = document.execCommand('insertText', false, plain);
            return Boolean(selected || deleted || inserted);
          } catch {
            return false;
          }
        };
        const insertedHtml = insertWithExecCommand();
        const insertedText = insertedHtml ? false : insertAsPlainText();
        if (!insertedHtml && !insertedText) {
          return { applied: false, selector };
        }
        node.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertFromPaste' }));
        node.dispatchEvent(new Event('change', { bubbles: true }));
        return {
          applied: true,
          selector,
          mode: insertedHtml ? 'html' : 'text',
        };
      }
      return { applied: false };
    })()`,
    `${reasonPrefix}: set rich body`,
    12_000
  ).catch(() => ({}));

  return {
    applied: payload?.applied === true,
    selector: typeof payload?.selector === 'string' ? payload.selector : undefined,
    mode:
      payload?.mode === 'html' || payload?.mode === 'text'
        ? (payload.mode as 'html' | 'text')
        : undefined,
  };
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
      appName: 'Gmail',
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

  const recipients = readStringArray(context.input, ['recipients'], ['to', 'recipient', 'email']);
  const to = recipients.length > 0 ? recipients.join(', ') : readString(context.input, ['to', 'recipient']);
  const subject = readString(context.input, ['subject']);
  const bodyHtmlInput = readString(context.input, ['bodyHtml']);
  const bodyTextInput = readString(context.input, ['bodyText']);
  const bodyRuns = parseBodyRuns(context.input.bodyRuns);
  const renderedBodyRuns = bodyRuns.length > 0 ? renderBodyRuns(bodyRuns) : undefined;
  const attachmentFiles = readStringArray(
    context.input,
    ['filePaths', 'attachments', 'imagePaths'],
    ['filePath', 'attachmentPath', 'imagePath']
  );
  const fallbackBodyTextForTyping = bodyHtmlInput
    ? bodyTextInput || htmlToPlainText(bodyHtmlInput)
    : renderedBodyRuns
      ? renderedBodyRuns.plainText
      : bodyTextInput || '';

  if (context.action === 'view_inbox') {
    const opened = await navigate(buildMailboxUrl(accountIndex, 'inbox'), { accountIndex });
    const authIntervention = await maybeAuthIntervention(
      opened,
      buildMailboxUrl(accountIndex, 'inbox')
    );
    if (authIntervention) return authIntervention;
    return opened;
  }

  if (context.action === 'view_sent') {
    const opened = await navigate(buildMailboxUrl(accountIndex, 'sent'), { accountIndex });
    const authIntervention = await maybeAuthIntervention(
      opened,
      buildMailboxUrl(accountIndex, 'sent')
    );
    if (authIntervention) return authIntervention;
    return opened;
  }

  if (context.action === 'view_drafts') {
    const opened = await navigate(buildMailboxUrl(accountIndex, 'drafts'), { accountIndex });
    const authIntervention = await maybeAuthIntervention(
      opened,
      buildMailboxUrl(accountIndex, 'drafts')
    );
    if (authIntervention) return authIntervention;
    return opened;
  }

  if (context.action === 'view_starred') {
    const opened = await navigate(buildMailboxUrl(accountIndex, 'starred'), { accountIndex });
    const authIntervention = await maybeAuthIntervention(
      opened,
      buildMailboxUrl(accountIndex, 'starred')
    );
    if (authIntervention) return authIntervention;
    return opened;
  }

  if (
    context.action === 'compose' ||
    context.action === 'compose_email' ||
    context.action === 'send_email'
  ) {
    let composeBodyHtml = '';
    let composeBodyText = '';
    let bodyInputMode: 'body_html' | 'body_runs' | 'body_text' | 'none' = 'none';
    if (bodyHtmlInput) {
      composeBodyHtml = bodyHtmlInput;
      composeBodyText = bodyTextInput || htmlToPlainText(bodyHtmlInput);
      bodyInputMode = 'body_html';
    } else if (renderedBodyRuns) {
      composeBodyHtml = renderedBodyRuns.html;
      composeBodyText = renderedBodyRuns.plainText;
      bodyInputMode = 'body_runs';
    } else if (bodyTextInput) {
      composeBodyHtml = escapeHtml(bodyTextInput).replace(/\r?\n/g, '<br>');
      composeBodyText = bodyTextInput;
      bodyInputMode = 'body_text';
    }

    const allFiles = Array.from(new Set(attachmentFiles));
    const url = buildComposeUrl(accountIndex, to, subject, undefined);
    const result = await navigate(url, {
      accountIndex,
      to,
      subject,
      bodyPresent: Boolean(composeBodyHtml || composeBodyText),
      attachmentCount: allFiles.length,
    });
    const authIntervention = await maybeAuthIntervention(
      result,
      toNonEmptyString(result.url) || url
    );
    if (authIntervention) return authIntervention;

    let richBodyApplied = false;
    let bodySelector: string | undefined;
    let bodyMode: 'html' | 'text' | 'typed' | undefined;
    if (composeBodyHtml || composeBodyText) {
      const applied = await setComposeBodyHtml(
        runtime,
        target,
        composeBodyHtml,
        composeBodyText,
        reasonPrefix
      );
      if (applied.applied) {
        richBodyApplied = true;
        bodySelector = applied.selector;
        bodyMode = applied.mode;
      } else {
        const typed = await typeIntoSelectors(
          runtime,
          target,
          [
            'div[aria-label="Message Body"][contenteditable="true"]',
            'div[aria-label*="message body" i][contenteditable="true"]',
            'div[role="textbox"]',
            'div[contenteditable="true"]',
          ],
          composeBodyText || fallbackBodyTextForTyping,
          `${reasonPrefix}: type email body`,
          false,
          false
        );
        richBodyApplied = typed.typed;
        bodySelector = typed.selector;
        bodyMode = typed.typed ? 'typed' : undefined;
      }
    }

    let uploadedFiles: string[] = [];
    let failedFiles: string[] = [];
    if (allFiles.length > 0) {
      const attachmentResult = await attachFilesWithVerification(runtime, target, allFiles, reasonPrefix);
      uploadedFiles = attachmentResult.uploadedFiles;
      failedFiles = attachmentResult.failedFiles;
    }

    const autoSend = context.input.autoSend === true || context.input.sendNow === true;
    let sendClicked = false;
    if (context.action === 'send_email' && autoSend) {
      const click = await clickElementByText(runtime, target, ['send', 'send ‪(⌘↵)‬', 'send (ctrl+enter)'], reasonPrefix);
      sendClicked = click.clicked;
    }

    if (context.action === 'send_email' && !autoSend) {
      return buildSuccessResult(context, APP_ID, target, {
        ...result,
        needsUserAction: true,
        reason: 'confirm_send',
        debugHint: 'Draft prepared with body formatting and attachments. Confirm send in Gmail UI.',
        data: {
          ...(result.data || {}),
          draftPrepared: true,
          richBodyApplied,
          bodySelector,
          bodyMode,
          bodyInputMode,
          attachmentCount: allFiles.length,
          uploadedFiles,
          failedFiles,
          autoSend: false,
        },
      });
    }

    return buildSuccessResult(context, APP_ID, target, {
      ...result,
      data: {
        ...(result.data || {}),
        richBodyApplied,
        bodySelector,
        bodyMode,
        bodyInputMode,
        attachmentCount: allFiles.length,
        uploadedFiles,
        failedFiles,
        autoSend,
        sendClicked,
      },
      ...(context.action === 'send_email' && autoSend && !sendClicked
        ? {
            needsUserAction: true,
            reason: 'send_button_not_found',
            debugHint: 'Could not click Send automatically. Review the draft and send manually.',
          }
        : failedFiles.length > 0
          ? {
              needsUserAction: true,
              reason: 'partial_attachment_upload',
              debugHint: 'Draft created, but some attachments could not be verified in Gmail UI.',
            }
        : {}),
    });
  }

  if (context.action === 'attach_file') {
    const files = readStringArray(context.input, ['filePaths', 'attachments'], ['filePath', 'attachmentPath']);
    if (files.length === 0) {
      return buildFailureResult(context, APP_ID, target, 'filePath or filePaths is required for attach_file action.');
    }

    if (target.tabId === undefined) {
      const opened = await navigate(
        buildComposeUrl(accountIndex, to, subject, fallbackBodyTextForTyping || undefined),
        {
          accountIndex,
        }
      );
      const authIntervention = await maybeAuthIntervention(
        opened,
        toNonEmptyString(opened.url) ||
          buildComposeUrl(accountIndex, to, subject, fallbackBodyTextForTyping || undefined)
      );
      if (authIntervention) return authIntervention;
      target = {
        tabId: opened.tabId,
        appId: opened.appId,
      };
    }

    const uploaded = await attachFilesWithVerification(runtime, target, files, reasonPrefix);
    const page = await readPageInfo(runtime, target, reasonPrefix).catch(
      (): { url?: string; title?: string } => ({})
    );

    return buildSuccessResult(context, APP_ID, target, {
      url: page.url,
      title: page.title,
      data: {
        requestedFiles: files,
        uploadedFiles: uploaded.uploadedFiles,
        failedFiles: uploaded.failedFiles,
      },
      ...(uploaded.failedFiles.length === 0
        ? {}
        : {
            needsUserAction: true,
            reason: 'partial_attachment_upload',
            debugHint: 'Some files may not have uploaded. Verify attachment chips in Gmail.',
          }),
    });
  }

  if (context.action === 'search' || context.action === 'search_messages' || context.action === 'read_thread' || context.action === 'draft_reply') {
    const query = readString(context.input, ['query']);
    if (!query) {
      return buildFailureResult(
        context,
        APP_ID,
        target,
        `query is required for ${context.action} action.`
      );
    }

    const result = await navigate(buildSearchUrl(accountIndex, query), { query, accountIndex });
    const authIntervention = await maybeAuthIntervention(
      result,
      toNonEmptyString(result.url) || buildSearchUrl(accountIndex, query)
    );
    if (authIntervention) return authIntervention;

    if (context.action === 'draft_reply' && fallbackBodyTextForTyping) {
      const clicked = await typeIntoSelectors(
        runtime,
        target,
        ['div[aria-label*="reply" i]', 'div[role="textbox"]', 'div[contenteditable="true"]'],
        fallbackBodyTextForTyping,
        `${reasonPrefix}: draft reply`,
        false,
        false
      );
      return buildSuccessResult(context, APP_ID, target, {
        ...result,
        data: {
          ...(result.data || {}),
          replyDrafted: clicked.typed,
          selector: clicked.selector,
        },
      });
    }

    return result;
  }

  if (context.action === 'list_messages') {
    const opened = await navigate(buildMailboxUrl(accountIndex, 'inbox'), { accountIndex });
    const authIntervention = await maybeAuthIntervention(
      opened,
      buildMailboxUrl(accountIndex, 'inbox')
    );
    if (authIntervention) return authIntervention;
    const messages = await listMessagesFromDom(runtime, target, reasonPrefix);
    return buildSuccessResult(context, APP_ID, target, {
      ...opened,
      data: {
        ...(opened.data || {}),
        messages,
        count: messages.length,
      },
    });
  }

  if (context.action === 'switch_account') {
    return await navigate(accountChooserUrl(buildMailboxUrl(accountIndex, 'inbox')));
  }

  if (context.action === 'google_login_assist') {
    const continueUrl = readString(context.input, ['continueUrl']) || buildMailboxUrl(accountIndex, 'inbox');
    return await navigate(accountChooserUrl(continueUrl), { continueUrl });
  }

  return buildFailureResult(context, APP_ID, target, `Unsupported action "${context.action}".`);
};
