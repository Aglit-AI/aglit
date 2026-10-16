import fs from 'node:fs';
import { XMLParser } from 'fast-xml-parser';

import { maybeResolveGoogleAuthUx } from '../../../shared/google-auth-ux';
import { resolveGoogleAccessTokenWithRecovery } from '../../../shared/google-workspace-oauth-recovery';
import { runTool, sleep, unwrapToolResult } from '../../../web-sdk';
import {
  markdownToAglitEmailText,
  renderAglitTaskEmail,
} from '../../shared/email-presentation/task-email-template.js';
import {
  buildStringEmailTemplate,
  readNativeEmailTemplateFile,
  resolveFileEmailTemplate,
} from '../email-template-input';
import {
  gmailOpenUniqueThreadScript,
  gmailSearchEvidenceScript,
  gmailThreadEvidenceScript,
  isStableGmailSearchEvidence,
} from '../history-evidence';
import {
  accountChooserUrl,
  browserCall,
  buildFailureResult,
  buildSuccessResult,
  captureRenderedResult,
  clickElementByText,
  executeScript,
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
  typeText,
} from './runtime';
import type { GeneratedActionContext, GeneratedActionResult } from './types';

const APP_ID = 'gmail';
const GMAIL_SEND_SCOPE = 'https://www.googleapis.com/auth/gmail.send';
const GMAIL_SETTINGS_SCOPE = 'https://www.googleapis.com/auth/gmail.settings.basic';
const GMAIL_UI_PROOF_HOST = 'mail.google.com';
const DEFAULT_GMAIL_API_TIMEOUT_MS = 30_000;

const buildBaseUrl = (accountIndex: number): string =>
  `https://mail.google.com/mail/u/${accountIndex}/`;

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

const toBase64Url = (value: string): string =>
  Buffer.from(value, 'utf8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');

const wrapBase64 = (value: string): string => value.replace(/(.{1,76})/g, '$1\r\n').trim();

const quoteMimeParameter = (value: string): string =>
  `"${String(value || '').replace(/["\\]/g, '\\$&')}"`;

const guessMimeType = (fileName: string, explicit?: string): string => {
  const provided = toNonEmptyString(explicit);
  if (provided) return provided;
  const lower = String(fileName || '').toLowerCase();
  if (lower.endsWith('.pdf')) return 'application/pdf';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.csv')) return 'text/csv';
  if (lower.endsWith('.txt') || lower.endsWith('.md')) return 'text/plain';
  if (lower.endsWith('.json')) return 'application/json';
  if (lower.endsWith('.zip')) return 'application/zip';
  return 'application/octet-stream';
};

type GmailApiAttachment = {
  name: string;
  mimeType: string;
  base64: string;
};

const normalizeComparableText = (value: string | undefined): string =>
  String(value || '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

const quoteGmailSearchValue = (value: string): string => {
  const normalized = String(value || '')
    .replace(/["]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return normalized.includes(' ') ? `"${normalized}"` : normalized;
};

export const buildGmailProofSearchQueryForTest = (params: {
  to?: string;
  subject?: string;
}): string => {
  const queryParts = ['in:sent', 'newer_than:2d'];
  const firstRecipient = params.to
    ?.split(',')
    .map(entry => entry.trim())
    .find(Boolean);
  const normalizedSubject = toNonEmptyString(params.subject);
  if (firstRecipient) {
    queryParts.push(`to:${quoteGmailSearchValue(firstRecipient)}`);
  }
  if (normalizedSubject) {
    queryParts.push(`subject:${quoteGmailSearchValue(normalizedSubject)}`);
  }
  return queryParts.join(' ');
};

const readApiAttachments = (
  files: string[]
): { attachments: GmailApiAttachment[]; missing: string[] } => {
  const attachments: GmailApiAttachment[] = [];
  const missing: string[] = [];
  for (const filePath of files) {
    if (!fs.existsSync(filePath)) {
      missing.push(filePath);
      continue;
    }
    const fileName = basename(filePath);
    attachments.push({
      name: fileName,
      mimeType: guessMimeType(fileName),
      base64: wrapBase64(fs.readFileSync(filePath).toString('base64')),
    });
  }
  return { attachments, missing };
};

export const buildGmailApiRawMessageForTest = (params: {
  to: string;
  fromEmail?: string;
  senderName?: string;
  subject?: string;
  textBody: string;
  htmlBody: string;
  attachments?: GmailApiAttachment[];
}): string => {
  const boundary = `aglit-gmail-${Math.random().toString(36).slice(2, 10)}`;
  const sender = readGmailSender({
    ...(params.fromEmail !== undefined ? { from_email: params.fromEmail } : {}),
    ...(params.senderName !== undefined ? { sender_name: params.senderName } : {}),
  });
  const alternativeBoundary = `aglit-gmail-alt-${Math.random().toString(36).slice(2, 10)}`;
  const hasAttachments = Array.isArray(params.attachments) && params.attachments.length > 0;
  const mimeLines = [
    ...(sender.fromEmail
      ? [
          `From: ${sender.senderName ? `=?UTF-8?B?${Buffer.from(sender.senderName).toString('base64')}?= ` : ''}<${sender.fromEmail}>`,
          `Reply-To: ${sender.fromEmail}`,
        ]
      : []),
    `To: ${params.to}`,
    `Subject: ${params.subject || ''}`,
    'MIME-Version: 1.0',
    `Content-Type: ${hasAttachments ? 'multipart/mixed' : 'multipart/alternative'}; boundary="${boundary}"`,
    '',
  ];

  if (hasAttachments) {
    mimeLines.push(
      `--${boundary}`,
      `Content-Type: multipart/alternative; boundary="${alternativeBoundary}"`,
      '',
      `--${alternativeBoundary}`,
      'Content-Type: text/plain; charset="UTF-8"',
      'Content-Transfer-Encoding: 7bit',
      '',
      params.textBody || ' ',
      '',
      `--${alternativeBoundary}`,
      'Content-Type: text/html; charset="UTF-8"',
      'Content-Transfer-Encoding: 7bit',
      '',
      params.htmlBody || escapeHtml(params.textBody || ' ').replace(/\r?\n/g, '<br>'),
      '',
      `--${alternativeBoundary}--`,
      ''
    );

    for (const attachment of params.attachments || []) {
      mimeLines.push(
        `--${boundary}`,
        `Content-Type: ${attachment.mimeType}; name=${quoteMimeParameter(attachment.name)}`,
        'Content-Transfer-Encoding: base64',
        `Content-Disposition: attachment; filename=${quoteMimeParameter(attachment.name)}`,
        '',
        attachment.base64,
        ''
      );
    }
  } else {
    mimeLines.push(
      `--${boundary}`,
      'Content-Type: text/plain; charset="UTF-8"',
      'Content-Transfer-Encoding: 7bit',
      '',
      params.textBody || ' ',
      '',
      `--${boundary}`,
      'Content-Type: text/html; charset="UTF-8"',
      'Content-Transfer-Encoding: 7bit',
      '',
      params.htmlBody || escapeHtml(params.textBody || ' ').replace(/\r?\n/g, '<br>'),
      ''
    );
  }

  mimeLines.push(`--${boundary}--`, '');
  return mimeLines.join('\r\n');
};

export function readGmailSender(input: Record<string, unknown>): {
  fromEmail?: string;
  senderName?: string;
} {
  if (input.from_email === undefined && input.sender_name === undefined) return {};
  if (
    typeof input.from_email !== 'string' ||
    /[\r\n\x00]/.test(input.from_email) ||
    !/^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?\.[A-Za-z]{2,}$/.test(
      input.from_email
    )
  )
    throw new Error('from_email must be a valid single email address.');
  if (
    input.sender_name !== undefined &&
    (typeof input.sender_name !== 'string' ||
      !input.sender_name.trim() ||
      input.sender_name.length > 120 ||
      /[\r\n\x00]/.test(input.sender_name))
  )
    throw new Error('sender_name must be a nonempty display name without line breaks.');
  return {
    fromEmail: input.from_email.toLowerCase(),
    ...(typeof input.sender_name === 'string' ? { senderName: input.sender_name.trim() } : {}),
  };
}

export async function verifyGmailSenderAlias(
  accessToken: string,
  fromEmail: string,
  request: typeof fetch = fetch
): Promise<void> {
  const response = await request(
    `https://gmail.googleapis.com/gmail/v1/users/me/settings/sendAs/${encodeURIComponent(fromEmail)}`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(DEFAULT_GMAIL_API_TIMEOUT_MS),
    }
  );
  const alias = (await response.json().catch(() => null)) as {
    sendAsEmail?: string;
    verificationStatus?: string;
    isPrimary?: boolean;
  } | null;
  if (
    !response.ok ||
    alias?.sendAsEmail?.toLowerCase() !== fromEmail.toLowerCase() ||
    (alias.isPrimary !== true && alias.verificationStatus !== 'accepted')
  )
    throw new Error(
      `Gmail Send-as address ${fromEmail} is not verified. Verify this alias in the connected Gmail account; a group alias is not a login account. No email was sent.`
    );
}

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

  const payload = await executeScript(
    runtime,
    target,
    script,
    `${reasonPrefix}: list messages`,
    10000
  ).catch(() => ({}));

  const messages = Array.isArray(payload?.messages) ? payload.messages : [];
  return messages.filter((entry: any) => entry && typeof entry === 'object');
};

const findProofMessageWithRetries = async (params: {
  runtime: { runTool: any; sleep: any; unwrapToolResult: any };
  target: { tabId?: string | number; appId?: string };
  reasonPrefix: string;
  normalizedSubject: string;
  attempts?: number;
  delayMs?: number;
}): Promise<{
  messages: Array<Record<string, string>>;
  proofMatch: Record<string, string> | null;
}> => {
  const attempts = Math.max(1, params.attempts ?? 4);
  const delayMs = Math.max(0, params.delayMs ?? 1_000);
  let lastMessages: Array<Record<string, string>> = [];

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const messages = await listMessagesFromDom(
      params.runtime,
      params.target,
      params.reasonPrefix
    ).catch(() => []);
    lastMessages = messages;
    const proofMatch =
      messages.find(entry => {
        const entrySubject = normalizeComparableText(String(entry.subject || ''));
        if (params.normalizedSubject) {
          return entrySubject.includes(params.normalizedSubject);
        }
        return true;
      }) ?? null;
    if (proofMatch) {
      return { messages, proofMatch };
    }
    if (attempt < attempts - 1 && delayMs > 0) {
      await sleep(delayMs);
    }
  }

  return { messages: lastMessages, proofMatch: null };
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
  if (html) {
    const bodyNodes = new XMLParser({
      preserveOrder: true, ignoreAttributes: false, attributeNamePrefix: '',
      parseTagValue: false, trimValues: false, htmlEntities: true,
      ignoreDeclaration: true, ignorePiTags: true,
      unpairedTags: ['br', 'hr', 'img', 'input', 'meta', 'link', 'wbr'],
    }).parse(html);
    const payload = await executeScript(
      runtime,
      target,
      `(() => {
        const bodyNodes = ${JSON.stringify(bodyNodes)};
        const selectors = [
          'div[aria-label="Message Body"][contenteditable="true"]',
          'div[aria-label*="message body" i][contenteditable="true"]',
        ];
        const visible = node => {
          const rect = node.getBoundingClientRect();
          const style = window.getComputedStyle(node);
          return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
        };
        for (const selector of selectors) {
          const nodes = Array.from(document.querySelectorAll(selector)).filter(visible);
          if (nodes.length !== 1) continue;
          const node = nodes[0];
          if (!(node instanceof HTMLElement)) continue;
          const content = document.createDocumentFragment();
          const allowedTags = new Set(['div','p','span','b','strong','i','em','u','s','a','br','hr','ul','ol','li','table','tbody','thead','tr','td','th','h1','h2','h3','h4','blockquote','pre','code','img']);
          const append = (parent, entries) => {
            for (const entry of entries) {
              if (entry['#text'] !== undefined) { parent.appendChild(document.createTextNode(String(entry['#text']))); continue; }
              const tag = Object.keys(entry).find(key => key !== ':@');
              if (!tag) continue;
              if (['head','script','style','iframe','object','embed'].includes(tag.toLowerCase())) continue;
              if (!allowedTags.has(tag.toLowerCase())) { append(parent, entry[tag] || []); continue; }
              const element = document.createElement(tag);
              for (const [name, value] of Object.entries(entry[':@'] || {})) {
                const key = name.toLowerCase();
                const text = String(value);
                if (key === 'href' && /^(https?:|mailto:|#)/i.test(text.trim())) element.setAttribute('href', text);
                else if (key === 'src' && tag.toLowerCase() === 'img' && /^https?:/i.test(text.trim())) element.setAttribute('src', text);
                else if (['title','alt','width','height','colspan','rowspan','align'].includes(key)) element.setAttribute(key, text);
                else if (key === 'style' && !/url\\s*\\(|expression\\s*\\(|@import|behavior\\s*:/i.test(text)) element.setAttribute('style', text);
              }
              append(element, entry[tag] || []);
              parent.appendChild(element);
            }
          };
          append(content, bodyNodes);
          const expectedLinks = Array.from(content.querySelectorAll('a[href]')).map(a => a.getAttribute('href'));
          const expectedText = String(content.textContent || '').replace(/\\s+/g, ' ').trim();
          node.focus();
          const selection = window.getSelection();
          if (!selection) return { applied: false, selector };
          const range = document.createRange();
          range.selectNodeContents(node);
          selection.removeAllRanges();
          selection.addRange(range);
          node.replaceChildren(content);
          const inserted = true;
          node.dispatchEvent(new Event('input', { bubbles: true }));
          const actualLinks = Array.from(node.querySelectorAll('a[href]')).map(a => a.getAttribute('href'));
          const actualText = String(node.textContent || '').replace(/\\s+/g, ' ').trim();
          return { applied: inserted && actualText === expectedText && expectedLinks.every(href => actualLinks.includes(href)), selector, mode: 'html' };
        }
        return { applied: false };
      })()`,
      `${reasonPrefix}: apply and verify rich body`,
      12_000
    ).catch(() => ({ applied: false }));
    return { applied: payload?.applied === true, selector: payload?.selector, mode: 'html' };
  }
  const typed = await typeIntoSelectors(
    runtime,
    target,
    ['div[aria-label="Message Body"][contenteditable="true"]', 'div[aria-label*="message body" i][contenteditable="true"]'],
    plainText,
    `${reasonPrefix}: type body`,
    false,
    true
  );
  return { applied: typed.typed, selector: typed.selector, mode: 'text' };

};

export function buildGmailTemplateBodies(
  input: Record<string, unknown>,
  subject?: string
): { html: string; text: string } | null {
  if (input.email_template === undefined) return null;
  const value = input.email_template;
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('email_template must be an object.');
  const t = value as Record<string, unknown>;
  if (t.id === undefined) return buildStringEmailTemplate(input);
  const allowed = new Set([
    'id',
    'body_markdown',
    'agent_name',
    'headline',
    'audit_url',
    'workspace_url',
    'reply_to_email',
    'follow_up_suggestions',
    'shared_demo_account',
  ]);
  for (const key of Object.keys(t))
    if (!allowed.has(key)) throw new Error(`Unknown email_template field: ${key}`);
  if (input.action !== 'send_email')
    throw new Error('email_template is supported only for send_email.');
  if (['body', 'bodyText', 'bodyHtml', 'bodyRuns'].some(key => input[key] !== undefined))
    throw new Error('email_template cannot be combined with other body inputs.');
  if (
    t.id !== 'aglit_task_update' ||
    typeof t.body_markdown !== 'string' ||
    !t.body_markdown.trim()
  )
    throw new Error('email_template requires id aglit_task_update and nonempty body_markdown.');
  const limits: Record<string, number> = { agent_name: 120, headline: 160, reply_to_email: 320 };
  for (const [key, max] of Object.entries(limits))
    if (t[key] !== undefined && (typeof t[key] !== 'string' || (t[key] as string).length > max))
      throw new Error(`Invalid email_template ${key}.`);
  for (const key of ['audit_url', 'workspace_url']) {
    if (t[key] === undefined) continue;
    if (typeof t[key] !== 'string') throw new Error(`Invalid email_template ${key}.`);
    let url: URL;
    try {
      url = new URL(t[key] as string);
    } catch {
      throw new Error(`Invalid email_template ${key}.`);
    }
    if (url.protocol !== 'https:' || url.username || url.password)
      throw new Error(`email_template ${key} must be an HTTPS URL without credentials.`);
  }
  if (
    t.reply_to_email !== undefined &&
    !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(t.reply_to_email as string)
  )
    throw new Error('Invalid email_template reply_to_email.');
  if (t.shared_demo_account !== undefined && typeof t.shared_demo_account !== 'boolean')
    throw new Error('Invalid email_template shared_demo_account.');
  if (
    t.follow_up_suggestions !== undefined &&
    (!Array.isArray(t.follow_up_suggestions) ||
      t.follow_up_suggestions.length > 4 ||
      t.follow_up_suggestions.some(p => typeof p !== 'string' || !p.trim() || p.length > 500))
  )
    throw new Error('Invalid email_template follow_up_suggestions.');
  const suggestions = t.follow_up_suggestions as string[] | undefined;
  const text = [
    markdownToAglitEmailText(t.body_markdown),
    t.audit_url && `View progress: ${t.audit_url}`,
    t.workspace_url && `View workspace: ${t.workspace_url}`,
    suggestions?.length && `Try asking next:\n${suggestions.join('\n')}`,
  ]
    .filter(Boolean)
    .join('\n\n');
  return {
    text,
    html: renderAglitTaskEmail(t.body_markdown, {
      subject,
      agentName: t.agent_name as string | undefined,
      headline: t.headline as string | undefined,
      auditUrl: t.audit_url as string | undefined,
      auditLabel: 'View progress',
      workspaceUrl: t.workspace_url as string | undefined,
      replyToEmail: t.reply_to_email as string | undefined,
      followUpSuggestions: suggestions,
      sharedDemoAccount: t.shared_demo_account as boolean | undefined,
    }),
  };
}

const runToolActionWithoutProof = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  const runtime = { runTool, sleep, unwrapToolResult };
  let target = resolveTargetFromInput(context.input);
  let templateBody: { html: string; text: string } | null;
  let sender: ReturnType<typeof readGmailSender>;
  try {
    sender = readGmailSender(context.input);
    if (
      sender.fromEmail &&
      (context.action !== 'send_email' ||
        (context.input.autoSend !== true && context.input.sendNow !== true))
    ) {
      throw new Error(
        'from_email requires send_email with autoSend=true so the verified API sender is used.'
      );
    }
  } catch (error) {
    return buildFailureResult(
      context,
      APP_ID,
      target,
      error instanceof Error ? error.message : 'Invalid sender.',
      { reason: 'invalid_sender' }
    );
  }
  try {
    const requestedTemplate = context.input.email_template;
    templateBody =
      requestedTemplate &&
      typeof requestedTemplate === 'object' &&
      !Array.isArray(requestedTemplate) &&
      (requestedTemplate as Record<string, unknown>).file_path !== undefined
        ? await resolveFileEmailTemplate(context.input, filePath =>
            readNativeEmailTemplateFile(filePath, { runTool, unwrapToolResult })
          )
        : buildGmailTemplateBodies(context.input, readString(context.input, ['subject']));
  } catch (error) {
    return buildFailureResult(
      context,
      APP_ID,
      target,
      error instanceof Error ? error.message : 'Invalid email template.',
      { reason: 'invalid_email_template' }
    );
  }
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
  const to =
    recipients.length > 0 ? recipients.join(', ') : readString(context.input, ['to', 'recipient']);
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
    let bodyInputMode: 'email_template' | 'body_html' | 'body_runs' | 'body_text' | 'none' = 'none';
    if (templateBody) {
      composeBodyHtml = templateBody.html;
      composeBodyText = templateBody.text;
      bodyInputMode = 'email_template';
    } else if (bodyHtmlInput) {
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

    if (
      context.action === 'send_email' &&
      (context.input.autoSend === true || context.input.sendNow === true)
    ) {
      const { token, failure } = await resolveGoogleAccessTokenWithRecovery({
        input: context.input,
        requiredScopes: [GMAIL_SEND_SCOPE, ...(sender.fromEmail ? [GMAIL_SETTINGS_SCOPE] : [])],
        runtime,
        target,
        navOverrides,
        reasonPrefix,
        appId: APP_ID,
        action: context.action,
      });
      if (!token.ok) {
        return buildFailureResult(context, APP_ID, target, token.message, {
          reason: failure?.reason ?? token.reason,
          needsUserAction: failure?.needsUserAction ?? token.needsUserAction,
          data:
            failure?.data && typeof failure.data === 'object' && !Array.isArray(failure.data)
              ? failure.data
              : token.details,
        });
      }

      if (!to) {
        return buildFailureResult(
          context,
          APP_ID,
          target,
          'to or recipients is required for send_email action.'
        );
      }

      if (sender.fromEmail) {
        try {
          await verifyGmailSenderAlias(token.accessToken, sender.fromEmail);
        } catch (error) {
          return buildFailureResult(
            context,
            APP_ID,
            target,
            error instanceof Error ? error.message : 'Gmail sender verification failed.',
            { reason: 'gmail_sender_alias_not_verified', needsUserAction: true }
          );
        }
      }

      const { attachments, missing } = readApiAttachments(allFiles);
      if (missing.length > 0) {
        return buildFailureResult(
          context,
          APP_ID,
          target,
          'One or more attachment file paths could not be read.',
          {
            reason: 'attachment_file_missing',
            needsUserAction: true,
            data: {
              requestedFiles: allFiles,
              missingFiles: missing,
            },
          }
        );
      }

      const htmlBody =
        composeBodyHtml || escapeHtml(composeBodyText || '').replace(/\r?\n/g, '<br>');
      const textBody =
        composeBodyText ||
        fallbackBodyTextForTyping ||
        htmlToPlainText(composeBodyHtml || '') ||
        '';
      const rawMime = buildGmailApiRawMessageForTest({
        to,
        ...sender,
        subject,
        textBody,
        htmlBody,
        attachments,
      });

      let sendResponse: Response;
      let sendPayload: any = null;
      try {
        sendResponse = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token.accessToken}`,
            'Content-Type': 'application/json; charset=utf-8',
          },
          body: JSON.stringify({
            raw: toBase64Url(rawMime),
          }),
          signal: AbortSignal.timeout(DEFAULT_GMAIL_API_TIMEOUT_MS),
        });
        sendPayload = await sendResponse.json().catch(() => null);
      } catch (error) {
        return buildFailureResult(
          context,
          APP_ID,
          target,
          error instanceof Error ? error.message : 'Gmail API send failed.',
          {
            reason: 'gmail_api_network_error',
            data: {
              executionMode: 'gmail_api',
            },
          }
        );
      }

      if (!sendResponse.ok) {
        const apiError =
          toNonEmptyString(sendPayload?.error?.message) ||
          toNonEmptyString(sendPayload?.error_description) ||
          `Gmail API send failed (${sendResponse.status}).`;
        return buildFailureResult(context, APP_ID, target, apiError, {
          reason: 'gmail_api_request_failed',
          data: {
            executionMode: 'gmail_api',
            status: sendResponse.status,
            response: sendPayload,
          },
        });
      }

      const proofQuery = buildGmailProofSearchQueryForTest({ to, subject });
      const proofStep = await runSimpleNavigation(
        context,
        runtime,
        target,
        APP_ID,
        buildSearchUrl(accountIndex, proofQuery),
        reasonPrefix,
        navOverrides,
        waitMs,
        {
          executionMode: 'gmail_api',
          proofMode: 'sent_search',
          proofQuery,
        }
      );
      target = proofStep.target;

      const proofAuth = await maybeResolveGoogleAuthUx({
        runtime,
        target,
        reasonPrefix,
        appName: 'Gmail',
        continueUrl: buildSearchUrl(accountIndex, proofQuery),
        openOauthWhenLoginRequired: false,
      });
      const normalizedSubject = normalizeComparableText(subject);
      const proofSearch = proofAuth
        ? { messages: [] as Array<Record<string, string>>, proofMatch: null }
        : await findProofMessageWithRetries({
            runtime,
            target,
            reasonPrefix,
            normalizedSubject,
          });
      const messages = proofSearch.messages;
      const proofMatch = proofSearch.proofMatch;

      return buildSuccessResult(context, APP_ID, target, {
        ...proofStep.result,
        // The API accepted this message. Recovery must inspect that delivery, never send again.
        continuationHint:
          'The email has already been sent. Verify its Gmail message/thread IDs in Sent; do not resend.',
        browserFallbackHint:
          'Read the existing Sent search or message only. Do not click Send, create another draft, or repeat send_email.',
        ...(proofAuth
          ? {
              needsUserAction: true,
              reason: 'gmail_sent_proof_login_required',
              debugHint:
                proofAuth.debugHint ||
                'Email was sent through Gmail API, but Gmail UI login is required to show proof in the browser.',
            }
          : !proofMatch
            ? {
                needsUserAction: true,
                reason: 'gmail_sent_proof_not_verified',
                debugHint:
                  'Email was sent through Gmail API, but Gmail UI did not surface the sent message yet. The browser is left on the sent-mail search for manual confirmation.',
              }
            : {}),
        data: {
          ...(proofStep.result.data || {}),
          executionMode: 'gmail_api',
          ...(templateBody ? { emailTemplate: 'aglit_task_update' } : {}),
          ...(sender.fromEmail
            ? {
                fromEmail: sender.fromEmail,
                replyToEmail: sender.fromEmail,
                senderName: sender.senderName,
              }
            : {}),
          to,
          subject: subject || '',
          bodyPresent: Boolean(textBody || htmlBody),
          attachmentCount: attachments.length,
          uploadedFiles: allFiles,
          failedFiles: [],
          autoSend: true,
          sendClicked: false,
          gmailApi: {
            messageId: toNonEmptyString(sendPayload?.id) || null,
            threadId: toNonEmptyString(sendPayload?.threadId) || null,
            labelIds: Array.isArray(sendPayload?.labelIds) ? sendPayload.labelIds : [],
            tokenSource: token.source,
            tokenScopes: token.scopes,
            accountEmail: token.accountEmail,
          },
          proof: {
            host: GMAIL_UI_PROOF_HOST,
            query: proofQuery,
            resultCount: messages.length,
            verified: Boolean(proofMatch) && !proofAuth,
            matchedSubject: proofMatch ? String(proofMatch.subject || '') : null,
            messages,
            ...(proofAuth?.data ? { authUx: proofAuth.data } : {}),
          },
        },
      });
    }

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
        richBodyApplied = applied.mode === 'html';
        bodySelector = applied.selector;
        bodyMode = applied.mode;
      } else if (composeBodyHtml) {
        return buildFailureResult(context, APP_ID, target,
          'Gmail draft formatting and resource links could not be verified; the draft remains unsent.',
          { reason: 'gmail_rich_body_not_applied', needsUserAction: true });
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
        richBodyApplied = false;
        bodySelector = typed.selector;
        bodyMode = typed.typed ? 'typed' : undefined;
      }
    }

    if (templateBody && !richBodyApplied) {
      return buildFailureResult(
        context,
        APP_ID,
        target,
        'The templated body could not be verified in the Gmail draft.',
        {
          reason: 'gmail_draft_body_not_applied',
          needsUserAction: true,
        }
      );
    }

    let uploadedFiles: string[] = [];
    let failedFiles: string[] = [];
    if (allFiles.length > 0) {
      const attachmentResult = await attachFilesWithVerification(
        runtime,
        target,
        allFiles,
        reasonPrefix
      );
      uploadedFiles = attachmentResult.uploadedFiles;
      failedFiles = attachmentResult.failedFiles;
    }

    return buildSuccessResult(context, APP_ID, target, {
      ...result,
      data: {
        ...(result.data || {}),
        ...(templateBody ? { emailTemplate: 'aglit_task_update' } : {}),
        richBodyApplied,
        bodySelector,
        bodyMode,
        bodyInputMode,
        attachmentCount: allFiles.length,
        uploadedFiles,
        failedFiles,
        autoSend: false,
        sendClicked: false,
      },
      ...(context.action === 'send_email'
        ? {
            needsUserAction: true,
            reason: 'confirm_send',
            debugHint: 'Review the prepared Gmail draft and send when ready.',
          }
        : {}),
      ...(failedFiles.length > 0
        ? {
            needsUserAction: true,
            reason: 'partial_attachment_upload',
            debugHint: 'Draft created, but some attachments could not be verified in Gmail UI.',
          }
        : {}),
    });
  }

  if (context.action === 'attach_file') {
    const files = readStringArray(
      context.input,
      ['filePaths', 'attachments'],
      ['filePath', 'attachmentPath']
    );
    if (files.length === 0) {
      return buildFailureResult(
        context,
        APP_ID,
        target,
        'filePath or filePaths is required for attach_file action.'
      );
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

  if (
    context.action === 'search' ||
    context.action === 'search_messages' ||
    context.action === 'read_thread' ||
    context.action === 'draft_reply'
  ) {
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

    if (context.action !== 'draft_reply') {
      let evidence: any = { verified: false, empty: false, hasMore: false, messages: [] };
      let previousEvidence: any;
      let stableEvidence = false;
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const observed = await executeScript(
          runtime,
          target,
          gmailSearchEvidenceScript(query, accountIndex),
          `${reasonPrefix}: read search evidence`,
          10000
        ).catch(() => undefined);
        if (
          observed &&
          Array.isArray(observed.messages) &&
          typeof observed.verified === 'boolean'
        ) {
          evidence = observed;
          stableEvidence = isStableGmailSearchEvidence(previousEvidence, evidence);
          previousEvidence = evidence;
        } else {
          previousEvidence = undefined;
          stableEvidence = false;
        }
        if (stableEvidence) break;
        if (attempt < 3) await runtime.sleep(400);
      }
      if (!stableEvidence) {
        evidence = { ...evidence, verified: false, empty: false, messages: [] };
        return buildSuccessResult(context, APP_ID, target, {
          ...result,
          needsUserAction: true,
          reason: 'history_unverified',
          debugHint:
            'Search navigation is not mailbox evidence. Read the loaded Gmail surface or retry after it loads; do not infer no prior email.',
          data: { ...(result.data || {}), searchEvidence: evidence },
        });
      }
      if (context.action === 'read_thread' && evidence.messages.length === 1 && !evidence.hasMore) {
        const selected = evidence.messages[0];
        const opened = await executeScript(
          runtime,
          target,
          gmailOpenUniqueThreadScript(selected.subject),
          `${reasonPrefix}: open unique conversation`,
          10000
        ).catch(() => ({ clicked: false }));
        let threadEvidence: any = { verified: false, hasMore: false, messages: [] };
        if (opened?.clicked) {
          for (let attempt = 0; attempt < 4; attempt += 1) {
            const observed = await executeScript(
              runtime,
              target,
              gmailThreadEvidenceScript(
                selected.subject,
                selected.threadId || '',
                query,
                accountIndex
              ),
              `${reasonPrefix}: read conversation evidence`,
              10000
            ).catch(() => threadEvidence);
            if (
              observed &&
              Array.isArray(observed.messages) &&
              typeof observed.verified === 'boolean'
            )
              threadEvidence = observed;
            if (threadEvidence?.verified) break;
            if (attempt < 3) await runtime.sleep(400);
          }
        }
        return buildSuccessResult(context, APP_ID, target, {
          ...result,
          ...(threadEvidence.verified
            ? {}
            : { needsUserAction: true, reason: 'thread_unverified' }),
          data: { ...(result.data || {}), searchEvidence: evidence, threadEvidence },
        });
      }
      return buildSuccessResult(context, APP_ID, target, {
        ...result,
        ...(context.action === 'read_thread'
          ? {
              needsUserAction: true,
              reason: evidence.empty ? 'thread_not_found' : 'thread_selection_required',
              debugHint: 'Refine the query to one conversation; no arbitrary thread was opened.',
            }
          : {}),
        data: { ...(result.data || {}), searchEvidence: evidence },
      });
    }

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

  return buildFailureResult(context, APP_ID, target, `Unsupported action "${context.action}".`);
};

export const runToolAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  const result = await runToolActionWithoutProof(context);
  return captureRenderedResult(
    { runTool, sleep, unwrapToolResult },
    resolveTargetFromInput({ tabId: result.tabId }),
    result as Parameters<typeof captureRenderedResult>[2]
  );
};
