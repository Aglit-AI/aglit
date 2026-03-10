#!/usr/bin/env -S npx ts-node
import * as fs from 'fs';
import * as path from 'path';

import type { GmailToolInput, GmailToolOutput } from './shared/action-tool-types';
import { resolveToolInput } from './shared/args';
import { runTool, sleep, unwrapToolResult, finalizeWebToolOutput } from './shared/runtime';
import { resolveTargetUrl } from './actions/resolve-target-url';
import { runOpenAction } from './actions/open';
import { runOpenInboxAction } from './actions/open-inbox';
import { runOpenSentAction } from './actions/open-sent';
import { runOpenDraftsAction } from './actions/open-drafts';
import { runOpenStarredAction } from './actions/open-starred';
import { runComposeAction } from './actions/compose';
import { runComposeEmailAction } from './actions/compose-email';
import { runSendEmailAction } from './actions/send-email';
import { runAttachFileAction } from './actions/attach-file';
import { runListMessagesAction } from './actions/list-messages';
import { runSearchAction } from './actions/search';
import { runSearchMessagesAction } from './actions/search-messages';
import { runReadThreadAction } from './actions/read-thread';
import { runDraftReplyAction } from './actions/draft-reply';
import { runSwitchAccountAction } from './actions/switch-account';
import { runGoogleLoginAssistAction } from './actions/google-login-assist';
import { runLoginWithEmailAction } from './actions/login-with-email';

type LegacyGmailAction = GmailToolInput['action'];
type GmailAction =
  | LegacyGmailAction
  | 'compose_email'
  | 'send_email'
  | 'attach_file'
  | 'list_messages'
  | 'search_messages'
  | 'read_thread'
  | 'draft_reply'
  | 'google_login_assist'
  | 'login_with_email';

type NavigationResult = {
  windowId: string;
  tabId?: string;
  appId?: string;
  url?: string;
  title?: string;
  capturePath?: string;
  screenshotPath?: string;
};

type ViewSummary = {
  indexPath?: string;
  indexUri?: string;
  windowId?: string;
};

type NormalizedInput = {
  action: GmailAction;
  query?: string;
  to?: string;
  recipients: string[];
  loginEmail?: string;
  subject?: string;
  body?: string;
  filePaths: string[];
  continueUrl?: string;
  accountIndex: number;
  windowId?: string;
  browserType?: GmailToolInput['browserType'];
  displayNumber?: number;
  waitMs: number;
  returnView: boolean;
};

type AttachmentResult = {
  filePath: string;
  fileName: string;
  selector: string;
  success: boolean;
  attempts?: Array<{
    selector: string;
    success: boolean;
    error?: string;
    verify?: any;
  }>;
  attachmentInputState?: any;
  beforeAttachmentState?: any;
  verify?: any;
  error?: string;
};

const DEFAULT_WAIT_MS = 1200;
const MAX_WAIT_MS = 10_000;
const MAX_ATTACH_VERIFY_ATTEMPTS = 16;

const GMAIL_FILE_INPUT_SELECTORS = [
  'div[role="dialog"] input[type="file"]',
  'input[type="file"][name="Filedata"]',
  'input[type="file"]',
];

const parseString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const parseIdentifier = (value: unknown): string | undefined => {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  return undefined;
};

const parseNumber = (value: unknown): number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Number(value.trim());
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
};

const parseBoolean = (value: unknown): boolean | undefined => {
  if (typeof value !== 'boolean') return undefined;
  return value;
};

const stringifyRecord = (value: Record<string, unknown>): Record<string, string> =>
  Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [
      key,
      typeof entry === 'string' ? entry : JSON.stringify(entry),
    ])
  );

const parseStringArray = (value: unknown): string[] => {
  if (!Array.isArray(value)) return [];
  return value
    .map(item => (typeof item === 'string' ? item.trim() : ''))
    .filter(item => item.length > 0);
};

const splitRecipients = (value: string): string[] =>
  value
    .split(/[;,]/)
    .map(item => item.trim())
    .filter(item => item.length > 0);

const dedupeCaseInsensitive = (values: string[]): string[] => {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    const key = value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(value);
  }
  return out;
};

const EMAIL_ADDRESS_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/i;

const looksLikeEmailAddress = (value: string): boolean => EMAIL_ADDRESS_PATTERN.test(value.trim());

const normalizeScriptResult = (value: any): any => {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return value;
    try {
      return JSON.parse(trimmed);
    } catch {
      return value;
    }
  }
  return value;
};

const extractToolTextPayload = (payload: any): string => {
  if (!payload) return '';
  if (typeof payload === 'string') return payload;
  const content = Array.isArray(payload?.content) ? payload.content : [];
  const texts = content
    .map((entry: any) => (entry?.type === 'text' ? String(entry.text || '') : ''))
    .filter(Boolean);
  if (texts.length > 0) return texts.join('\n');
  return '';
};

const normalizeFilePath = (value: string): string => {
  const trimmed = value.trim();
  if (!trimmed) return trimmed;
  if (trimmed === '~') return process.env.HOME || trimmed;
  if (trimmed.startsWith('~/')) {
    return path.join(process.env.HOME || '', trimmed.slice(2));
  }
  if (path.isAbsolute(trimmed)) return trimmed;
  const cwdCandidate = path.resolve(process.cwd(), trimmed);
  if (fs.existsSync(cwdCandidate)) return cwdCandidate;
  return trimmed;
};

const normalizeInput = (raw: Record<string, unknown>): NormalizedInput => {
  const action = (parseString(raw.action) || 'open') as GmailAction;
  const allowed: GmailAction[] = [
    'open',
    'open_inbox',
    'open_sent',
    'open_drafts',
    'open_starred',
    'compose',
    'compose_email',
    'send_email',
    'attach_file',
    'list_messages',
    'search',
    'search_messages',
    'read_thread',
    'draft_reply',
    'switch_account',
    'google_login_assist',
    'login_with_email',
  ];
  if (!allowed.includes(action)) {
    throw new Error(`Unsupported action "${action}".`);
  }

  const recipients = dedupeCaseInsensitive([
    ...parseStringArray((raw as any).recipients),
    ...splitRecipients(parseString((raw as any).to) || ''),
    ...splitRecipients(parseString((raw as any).recipient) || ''),
    ...splitRecipients(parseString((raw as any).email) || ''),
  ]);

  const filePaths = dedupeCaseInsensitive(
    [
      ...parseStringArray((raw as any).filePaths),
      parseString((raw as any).filePath),
      parseString((raw as any).attachmentPath),
    ].filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
  );

  const waitMs = parseNumber(raw.waitMs);
  const accountIndex = parseNumber((raw as any).accountIndex);

  return {
    action,
    query: parseString((raw as any).query),
    to: parseString((raw as any).to) || parseString((raw as any).recipient),
    recipients,
    loginEmail:
      parseString((raw as any).loginEmail) ||
      parseString((raw as any).emailAddress) ||
      parseString((raw as any).email) ||
      parseString((raw as any).identifier),
    subject: parseString((raw as any).subject),
    body: parseString((raw as any).body),
    filePaths,
    continueUrl: parseString((raw as any).continueUrl),
    accountIndex: Number.isFinite(accountIndex) ? (accountIndex as number) : 0,
    windowId: parseIdentifier((raw as any).windowId),
    browserType: parseString((raw as any).browserType) as GmailToolInput['browserType'] | undefined,
    displayNumber: parseNumber((raw as any).displayNumber),
    waitMs: waitMs !== undefined && waitMs >= 0 ? Math.min(waitMs, MAX_WAIT_MS) : DEFAULT_WAIT_MS,
    returnView: parseBoolean((raw as any).returnView) ?? false,
  };
};

const buildBaseUrl = (accountIndex: number): string =>
  `https://mail.google.com/mail/u/${accountIndex}`;

const runBrowserScript = async (
  windowId: string,
  code: string,
  reason: string,
  timeoutMs: number = 20_000
): Promise<any> => {
  const response = await runTool({
    toolName: 'p1_browser',
    args: { action: 'execute_javascript', windowId, code, timeout: timeoutMs },
    reason,
    timeoutMs: Math.max(30_000, timeoutMs + 5000),
  });
  const result = unwrapToolResult(response);
  return normalizeScriptResult(
    (result as any)?.returnValue ??
      (result as any)?.structuredResponse?.result ??
      (result as any)?.result ??
      result
  );
};

const navigateTo = async (
  url: string,
  input: NormalizedInput,
  reason: string
): Promise<NavigationResult> => {
  const response = await runTool({
    toolName: 'p1_browser',
    args: {
      action: 'navigate',
      url,
      ...(input.windowId ? { windowId: input.windowId } : {}),
      ...(input.browserType ? { browserType: input.browserType } : {}),
      ...(input.displayNumber !== undefined ? { displayNumber: input.displayNumber } : {}),
    },
    reason,
  });

  const navResult = unwrapToolResult(response) || {};
  const resolvedNavWindowId =
    parseIdentifier(navResult.windowId) || parseIdentifier(navResult.tabId);
  const windowId = resolvedNavWindowId || input.windowId;
  if (!windowId) {
    throw new Error('Browser windowId missing after navigation.');
  }

  return {
    windowId,
    tabId: parseIdentifier(navResult.tabId) || resolvedNavWindowId || windowId,
    appId: navResult.appId,
    url: navResult.url || url,
    title: navResult.title,
    capturePath: navResult.capturePath,
    screenshotPath: navResult.screenshotPath,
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
    windowId: parseIdentifier(window?.windowId) || parseIdentifier(viewResult.windowId),
  };
};

const maskEmailForLogs = (value?: string): string => {
  if (!value) return '';
  const trimmed = value.trim();
  if (!trimmed) return '';
  const [localPart, domain = ''] = trimmed.split('@');
  if (!domain) return `${trimmed.slice(0, 2)}***`;
  const localMask =
    localPart.length <= 2 ? `${localPart.slice(0, 1)}*` : `${localPart.slice(0, 2)}***`;
  return `${localMask}@${domain}`;
};

const readWindowContext = async (windowId: string): Promise<{ url?: string; title?: string }> =>
  (await runBrowserScript(
    windowId,
    `(() => ({ url: String(location.href || ''), title: String(document.title || '') }))()`,
    'Read current browser window context',
    10_000
  )) || {};

const submitLoginEmail = async (windowId: string, loginEmail: string) =>
  await runBrowserScript(
    windowId,
    `(() => {
      const email = ${JSON.stringify(loginEmail)};
      const normalize = value => String(value || '').replace(/\\s+/g, ' ').trim();
      const visible = el => {
        if (!(el instanceof HTMLElement)) return false;
        const styles = getComputedStyle(el);
        const rect = el.getBoundingClientRect();
        return (
          styles.display !== 'none' &&
          styles.visibility !== 'hidden' &&
          rect.width > 0 &&
          rect.height > 0 &&
          !el.hasAttribute('disabled') &&
          !el.hasAttribute('aria-disabled')
        );
      };
      const findVisible = selectors => {
        for (const selector of selectors) {
          let nodes = [];
          try {
            nodes = Array.from(document.querySelectorAll(selector));
          } catch {
            nodes = [];
          }
          for (const node of nodes) {
            if (node instanceof HTMLInputElement && visible(node) && !node.readOnly) {
              return { element: node, selector };
            }
          }
        }
        return null;
      };
      const emailSelectors = [
        'input[type="email"]',
        'input#identifierId',
        'input[name="identifier"]',
        'input[autocomplete="username"]',
        'input[name*="email" i]',
        'input[id*="email" i]',
        'input[aria-label*="email" i]',
        'input[aria-label*="phone" i]',
        'input[type="text"]'
      ];
      const field = findVisible(emailSelectors);
      if (!field || !field.element) {
        return {
          ok: false,
          reason: 'email_field_not_found',
          url: String(location.href || ''),
          title: String(document.title || '')
        };
      }
      const input = field.element;
      const setNativeValue = (el, value) => {
        const proto = Object.getPrototypeOf(el);
        const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
        if (setter) setter.call(el, value);
        else el.value = value;
      };
      input.focus();
      setNativeValue(input, email);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      input.dispatchEvent(new Event('blur', { bubbles: true }));

      const lowerText = value => normalize(value).toLowerCase();
      const clickCandidate = selectors => {
        for (const selector of selectors) {
          let nodes = [];
          try {
            nodes = Array.from(document.querySelectorAll(selector));
          } catch {
            nodes = [];
          }
          for (const node of nodes) {
            if (!(node instanceof HTMLElement) || !visible(node)) continue;
            const label = lowerText(
              node.getAttribute('aria-label') || node.textContent || node.getAttribute('value') || ''
            );
            if (
              label.includes('next') ||
              label.includes('continue') ||
              label.includes('sign in') ||
              label.includes('log in') ||
              label.includes('submit')
            ) {
              node.click();
              return { clicked: true, selector, label };
            }
          }
        }
        return { clicked: false };
      };

      const primaryClick = clickCandidate([
        '#identifierNext button',
        '#identifierNext div[role="button"]',
        'button[type="submit"]',
        'input[type="submit"]',
        'button[aria-label*="next" i]',
        'button[aria-label*="continue" i]',
        'button',
        'div[role="button"]'
      ]);

      let submitMethod = 'button_click';
      if (!primaryClick.clicked) {
        const form = input.closest('form');
        if (form instanceof HTMLFormElement) {
          if (typeof form.requestSubmit === 'function') {
            form.requestSubmit();
          } else {
            form.submit();
          }
          submitMethod = 'form_submit';
        } else {
          input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }));
          input.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', bubbles: true }));
          submitMethod = 'enter_key';
        }
      }

      return {
        ok: true,
        emailFieldSelector: field.selector,
        submitMethod,
        clickedSelector: primaryClick.selector || null,
        clickedLabel: primaryClick.label || null,
        url: String(location.href || ''),
        title: String(document.title || '')
      };
    })()`,
    'Fill login email field and submit',
    20_000
  );

const inspectLoginProgress = async (windowId: string) =>
  await runBrowserScript(
    windowId,
    `(() => {
      const normalize = value => String(value || '').replace(/\\s+/g, ' ').trim();
      const visible = el => {
        if (!(el instanceof HTMLElement)) return false;
        const styles = getComputedStyle(el);
        const rect = el.getBoundingClientRect();
        return styles.display !== 'none' && styles.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
      };
      const passwordVisible = Array.from(document.querySelectorAll('input[type="password"]')).some(visible);
      const emailVisible = Array.from(
        document.querySelectorAll(
          'input[type="email"], input#identifierId, input[name="identifier"], input[autocomplete="username"], input[name*="email" i], input[id*="email" i]'
        )
      ).some(visible);
      const errorCandidates = Array.from(
        document.querySelectorAll('[role="alert"], [aria-live="assertive"], [aria-live="polite"], .o6cuMc, .LXRPh')
      )
        .filter(visible)
        .map(node => normalize(node.textContent || ''))
        .filter(Boolean);
      const errorText = errorCandidates.find(text =>
        /enter a valid email|couldn\\'?t find|could not find|try again|invalid|wrong/i.test(text)
      );
      const stage = passwordVisible
        ? 'password_step'
        : errorText
          ? 'email_error'
          : emailVisible
            ? 'email_step'
            : 'next_step';
      return {
        stage,
        passwordVisible,
        emailVisible,
        errorText: errorText || null,
        url: String(location.href || ''),
        title: String(document.title || '')
      };
    })()`,
    'Inspect login step progress',
    12_000
  );

const ensureComposeOpen = async (windowId: string) =>
  await runBrowserScript(
    windowId,
    `(async () => {
      const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
      const visible = el => {
        if (!(el instanceof HTMLElement)) return false;
        const styles = getComputedStyle(el);
        const rect = el.getBoundingClientRect();
        return styles.display !== 'none' && styles.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
      };
      const findVisible = (selectors, root) => {
        const scope = root || document;
        for (const selector of selectors) {
          try {
            const element = scope.querySelector(selector);
            if (element && visible(element)) return { element, selector };
          } catch {}
        }
        return null;
      };
      const selectors = {
        to: ['input[aria-label^="To recipients"]', 'input[name="to"]', 'input[peoplekit-id]', 'div[aria-label^="To"] input'],
        subject: ['input[name="subjectbox"]', 'input[aria-label="Subject"]', 'input[placeholder*="Subject" i]'],
        body: ['div[aria-label="Message Body"]', 'div[role="textbox"][aria-label*="Message Body" i]', 'div[contenteditable="true"][aria-label*="Message Body" i]', 'div[contenteditable="true"][role="textbox"]'],
        send: ['div[role="button"][aria-label^="Send"]', 'button[aria-label^="Send"]', 'div[data-tooltip*="Send" i]'],
        file: ['input[type="file"]']
      };
      const resolveComposeRoot = () => {
        const dialogs = Array.from(document.querySelectorAll('div[role="dialog"]')).filter(visible).reverse();
        for (const dialog of dialogs) {
          if (findVisible(selectors.to, dialog) || findVisible(selectors.subject, dialog) || findVisible(selectors.body, dialog)) {
            return dialog;
          }
        }
        return null;
      };
      let openedCompose = false;
      let root = resolveComposeRoot();
      if (!root) {
        const composeButton = findVisible(
          ['[gh="cm"]', 'div[role="button"][gh="cm"]', 'div[role="button"][aria-label*="Compose" i]', 'button[aria-label*="Compose" i]'],
          document
        );
        if (composeButton && composeButton.element instanceof HTMLElement) {
          composeButton.element.click();
          openedCompose = true;
        }
      }
      if (!root) {
        for (let i = 0; i < 16; i += 1) {
          await delay(250);
          root = resolveComposeRoot();
          if (root) break;
        }
      }
      const to = findVisible(selectors.to, root || undefined);
      const subject = findVisible(selectors.subject, root || undefined);
      const body = findVisible(selectors.body, root || undefined);
      const send = findVisible(selectors.send, root || undefined);
      const file =
        findVisible(selectors.file, root || undefined) || findVisible(selectors.file, document);
      return {
        ok: Boolean(root || to || subject || body),
        openedCompose,
        selectors: {
          to: to?.selector || null,
          subject: subject?.selector || null,
          body: body?.selector || null,
          send: send?.selector || null,
          file: file?.selector || 'input[type="file"]'
        },
        url: String(location.href || ''),
        title: String(document.title || '')
      };
    })()`,
    'Ensure Gmail compose panel is open',
    20_000
  );

const ensureAttachmentInputReady = async (windowId: string) =>
  await runBrowserScript(
    windowId,
    `(async () => {
      const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
      const visible = el => {
        if (!(el instanceof HTMLElement)) return false;
        const styles = getComputedStyle(el);
        const rect = el.getBoundingClientRect();
        return styles.display !== 'none' && styles.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
      };
      const findVisible = (selectors, root) => {
        const scope = root || document;
        for (const selector of selectors) {
          let elements = [];
          try {
            elements = Array.from(scope.querySelectorAll(selector));
          } catch {
            elements = [];
          }
          for (const element of elements) {
            if (visible(element)) return { element, selector };
          }
        }
        return null;
      };
      const resolveComposeRoot = () => {
        const dialogs = Array.from(document.querySelectorAll('div[role="dialog"]'))
          .filter(visible)
          .reverse();
        for (const dialog of dialogs) {
          const hasBody = dialog.querySelector('div[aria-label="Message Body"], div[contenteditable="true"]');
          const hasTo = dialog.querySelector('input[aria-label^="To"], input[name="to"], input[peoplekit-id]');
          if (hasBody || hasTo) return dialog;
        }
        return null;
      };

      let composeRoot = resolveComposeRoot();
      const countFileInputs = root => {
        const scope = root || document;
        try {
          return scope.querySelectorAll('input[type="file"]').length;
        } catch {
          return 0;
        }
      };

      let composeInputCount = countFileInputs(composeRoot || undefined);
      const preDocumentInputCount = countFileInputs(document);
      let clickedAttachButton = false;
      let attachButtonSelector = null;

      if (composeInputCount === 0) {
        const attach = findVisible(
          [
            'div[role="button"][aria-label*="Attach files" i]',
            'button[aria-label*="Attach files" i]',
            '[command="Files"]',
            '[data-tooltip*="Attach files" i]'
          ],
          composeRoot || undefined
        );
        if (attach && attach.element instanceof HTMLElement) {
          attach.element.click();
          clickedAttachButton = true;
          attachButtonSelector = attach.selector;
        }
      }

      for (let i = 0; i < 10; i += 1) {
        composeRoot = resolveComposeRoot();
        composeInputCount = countFileInputs(composeRoot || undefined);
        if (composeInputCount > 0) break;
        await delay(250);
      }

      const postDocumentInputCount = countFileInputs(document);
      return {
        ok: composeInputCount > 0 || postDocumentInputCount > 0,
        clickedAttachButton,
        attachButtonSelector,
        composeInputCount,
        preDocumentInputCount,
        postDocumentInputCount,
        selectors: [
          ...(composeInputCount > 0 ? ['div[role="dialog"] input[type="file"]'] : []),
          'input[type="file"][name="Filedata"]',
          'input[type="file"]'
        ]
      };
    })()`,
    'Ensure Gmail attachment input is ready',
    16_000
  );

const fillDraftFields = async (
  windowId: string,
  fields: { recipients: string[]; subject?: string; body?: string }
) =>
  await runBrowserScript(
    windowId,
    `(() => {
      const visible = el => {
        if (!(el instanceof HTMLElement)) return false;
        const styles = getComputedStyle(el);
        const rect = el.getBoundingClientRect();
        return styles.display !== 'none' && styles.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
      };
      const findVisible = selectors => {
        for (const selector of selectors) {
          try {
            const element = document.querySelector(selector);
            if (element && visible(element)) return element;
          } catch {}
        }
        return null;
      };
      const recipients = ${JSON.stringify(fields.recipients)};
      const subjectText = ${JSON.stringify(fields.subject || '')};
      const bodyText = ${JSON.stringify(fields.body || '')};
      const toInput = findVisible(['input[aria-label^="To recipients"]', 'input[name="to"]', 'input[peoplekit-id]', 'div[aria-label^="To"] input']);
      const subjectInput = findVisible(['input[name="subjectbox"]', 'input[aria-label="Subject"]', 'input[placeholder*="Subject" i]']);
      const bodyInput = findVisible(['div[aria-label="Message Body"]', 'div[role="textbox"][aria-label*="Message Body" i]', 'div[contenteditable="true"][aria-label*="Message Body" i]', 'div[contenteditable="true"][role="textbox"]']);

      const setInputValue = (el, value) => {
        if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) return;
        const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
        if (setter) setter.call(el, value);
        else el.value = value;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      };

      if (recipients.length > 0 && (toInput instanceof HTMLInputElement || toInput instanceof HTMLTextAreaElement)) {
        for (const recipientRaw of recipients) {
          const recipient = String(recipientRaw || '').trim();
          if (!recipient) continue;
          toInput.focus();
          setInputValue(toInput, recipient);
          toInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }));
          toInput.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', bubbles: true }));
        }
      }

      if (subjectText && subjectInput instanceof HTMLInputElement) {
        subjectInput.focus();
        setInputValue(subjectInput, subjectText);
      }

      if (bodyText && bodyInput instanceof HTMLElement) {
        bodyInput.focus();
        if (bodyInput instanceof HTMLInputElement || bodyInput instanceof HTMLTextAreaElement) {
          setInputValue(bodyInput, bodyText);
        } else {
          bodyInput.textContent = '';
          if (document.execCommand) {
            document.execCommand('insertText', false, bodyText);
          }
          if (!String(bodyInput.textContent || '').trim()) {
            bodyInput.textContent = bodyText;
          }
          bodyInput.dispatchEvent(new Event('input', { bubbles: true }));
          bodyInput.dispatchEvent(new Event('change', { bubbles: true }));
        }
      }

      const unresolvedToValue =
        toInput instanceof HTMLInputElement || toInput instanceof HTMLTextAreaElement
          ? String(toInput.value || '').trim()
          : '';
      const chipCount = document.querySelectorAll('[email], [data-hovercard-id], span[email]').length;

      return {
        ok: true,
        hasToInput: Boolean(toInput),
        hasSubjectInput: Boolean(subjectInput),
        hasBodyInput: Boolean(bodyInput),
        recipientCountRequested: recipients.length,
        unresolvedToValue,
        recipientChipCount: chipCount
      };
    })()`,
    'Fill Gmail draft fields',
    20_000
  );

const readAttachmentState = async (windowId: string): Promise<any> =>
  await runBrowserScript(
    windowId,
    `(() => {
      const fileNames = Array.from(
        document.querySelectorAll(
          '[download_url], [aria-label*="attachment" i], [aria-label*="remove attachment" i], .aV3, .aZo'
        )
      )
        .map(node => String(node.textContent || '').replace(/\\s+/g, ' ').trim())
        .filter(Boolean)
        .slice(0, 20);
      const attachmentNodes = document.querySelectorAll(
        '[aria-label*="attachment" i], [aria-label*="remove attachment" i], [download_url], .aQH, .aZo, .aV3'
      ).length;
      return { attachmentNodes, fileNames };
    })()`,
    'Read Gmail attachment UI state',
    10_000
  );

const verifyAttachment = async (
  windowId: string,
  fileName: string,
  baseline?: { attachmentNodes?: number }
): Promise<any> => {
  const lowerName = fileName.toLowerCase();
  const baselineNodes =
    baseline && typeof baseline.attachmentNodes === 'number' ? baseline.attachmentNodes : 0;
  let latest: any = null;
  for (let i = 0; i < MAX_ATTACH_VERIFY_ATTEMPTS; i += 1) {
    latest = await runBrowserScript(
      windowId,
      `(() => {
        const text = String(document.body?.innerText || '').toLowerCase();
        const fileName = ${JSON.stringify(lowerName)};
        const baselineNodes = ${JSON.stringify(baselineNodes)};
        const fileInputs = Array.from(document.querySelectorAll('input[type="file"]'));
        const selectedFiles = [];
        const selectedCount = fileInputs.reduce((count, el) => {
          try {
            const files = el.files;
            if (files && files.length > 0) {
              for (const file of Array.from(files)) {
                selectedFiles.push(String(file?.name || ''));
              }
            }
            return count + (files ? files.length : 0);
          } catch {
            return count;
          }
        }, 0);
        const attachmentElements = Array.from(
          document.querySelectorAll(
            '[aria-label*="attachment" i], [aria-label*="remove attachment" i], [download_url], .aQH, .aZo, .aV3'
          )
        );
        const attachmentNodes = attachmentElements.length;
        const attachmentFileNames = attachmentElements
          .map(node => String(node.textContent || '').replace(/\\s+/g, ' ').trim())
          .filter(Boolean)
          .slice(0, 20);
        const matchedBySelectedInput = selectedFiles.some(
          name => String(name || '').toLowerCase() === fileName
        );
        const matchedByAttachmentName = attachmentFileNames.some(name =>
          String(name || '').toLowerCase().includes(fileName)
        );
        const matchedByText = text.includes(fileName);
        const matchedByCountIncrease = attachmentNodes > baselineNodes;
        return {
          attached:
            matchedBySelectedInput ||
            matchedByAttachmentName ||
            matchedByText ||
            (selectedCount > 0 && attachmentNodes > 0) ||
            matchedByCountIncrease,
          selectedCount,
          selectedFiles,
          attachmentNodes,
          attachmentFileNames,
          matchedBySelectedInput,
          matchedByAttachmentName,
          matchedByText,
          matchedByCountIncrease,
          baselineNodes
        };
      })()`,
      'Verify Gmail attachment appears in the draft',
      12_000
    );
    if (latest?.attached) return latest;
    await sleep(500);
  }
  return latest || { attached: false, selectedCount: 0, attachmentNodes: baselineNodes };
};

const attachFileToDraft = async (
  windowId: string,
  filePathInput: string,
  selector?: string | null
): Promise<AttachmentResult> => {
  const filePath = normalizeFilePath(filePathInput);
  const fileName = path.basename(filePath);
  const chosenSelector = selector && selector.trim().length > 0 ? selector : 'input[type="file"]';

  if (!fs.existsSync(filePath)) {
    return {
      filePath,
      fileName,
      selector: chosenSelector,
      success: false,
      error: `Attachment file not found: ${filePath}`,
    };
  }

  const attachmentInputState = await ensureAttachmentInputReady(windowId);
  const beforeAttachmentState = await readAttachmentState(windowId);
  const selectors = dedupeCaseInsensitive(
    [
      chosenSelector,
      ...(Array.isArray(attachmentInputState?.selectors) ? attachmentInputState.selectors : []),
      ...GMAIL_FILE_INPUT_SELECTORS,
    ].filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
  );

  const attempts: Array<{
    selector: string;
    success: boolean;
    error?: string;
    verify?: any;
  }> = [];
  for (const candidate of selectors) {
    const response = await runTool({
      toolName: 'p1_browser',
      args: { action: 'select_file', windowId, selector: candidate, filePath },
      reason: `Attach file in Gmail draft (${fileName})`,
      timeoutMs: 60_000,
    });

    const rawResult = (response as any)?.data?.result ?? (response as any)?.result ?? null;
    const parsedResult = unwrapToolResult(response) || {};
    const textPayload = extractToolTextPayload(rawResult) || extractToolTextPayload(parsedResult);
    const errorText =
      parseString((parsedResult as any)?.error) ||
      parseString((rawResult as any)?.error) ||
      textPayload ||
      undefined;
    const errored =
      rawResult?.isError === true ||
      rawResult?.is_error === true ||
      parsedResult?.isError === true ||
      parsedResult?.is_error === true ||
      Boolean(errorText && /^\s*❌/u.test(errorText));

    if (errored) {
      attempts.push({
        selector: candidate,
        success: false,
        error: errorText || 'select_file failed',
      });
      continue;
    }

    const verify = await verifyAttachment(windowId, fileName, beforeAttachmentState);
    if (verify?.attached) {
      attempts.push({ selector: candidate, success: true, verify });
      return {
        filePath,
        fileName,
        selector: candidate,
        success: true,
        verify,
        attempts,
        attachmentInputState,
        beforeAttachmentState,
      };
    }

    attempts.push({
      selector: candidate,
      success: false,
      verify,
      error: `Attachment not detected after upload: ${fileName}`,
    });
  }

  const firstFailure = attempts.find(item => !item.success);
  return {
    filePath,
    fileName,
    selector: chosenSelector,
    success: false,
    attempts,
    attachmentInputState,
    beforeAttachmentState,
    error: firstFailure?.error || `Attachment not detected after upload: ${fileName}`,
  };
};

const clickSendInDraft = async (windowId: string) =>
  await runBrowserScript(
    windowId,
    `(() => {
      const visible = el => {
        if (!(el instanceof HTMLElement)) return false;
        const styles = getComputedStyle(el);
        const rect = el.getBoundingClientRect();
        return styles.display !== 'none' && styles.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
      };
      const selectors = [
        'div[role="button"][aria-label^="Send"]',
        'button[aria-label^="Send"]',
        'div[data-tooltip*="Send" i]',
        'div[role="button"][data-tooltip*="Send" i]'
      ];
      for (const selector of selectors) {
        try {
          const button = document.querySelector(selector);
          if (button instanceof HTMLElement && visible(button)) {
            button.click();
            return { clicked: true, selector };
          }
        } catch {}
      }
      return { clicked: false, error: 'Send button not found' };
    })()`,
    'Click Gmail send button',
    12_000
  );

const checkSendStatus = async (windowId: string) =>
  await runBrowserScript(
    windowId,
    `(() => {
      const text = String(document.body?.innerText || '').toLowerCase();
      return {
        messageSentToast: text.includes('message sent'),
        recipientMissing: text.includes('please specify at least one recipient'),
        invalidRecipient: text.includes('invalid') && text.includes('recipient')
      };
    })()`,
    'Check Gmail send status',
    12_000
  );

const readVisibleMessageRows = async (windowId: string, limit: number = 8) =>
  await runBrowserScript(
    windowId,
    `(() => {
      const visible = el => {
        if (!(el instanceof HTMLElement)) return false;
        const styles = getComputedStyle(el);
        const rect = el.getBoundingClientRect();
        return styles.display !== 'none' && styles.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
      };
      const rows = Array.from(document.querySelectorAll('tr.zA, tr[role="row"]'))
        .filter(visible)
        .slice(0, ${Math.max(1, Math.min(limit, 20))});
      const messages = rows.map(row => {
        const sender =
          row.querySelector('span[email], span.yX')?.textContent ||
          row.querySelector('div.yW span')?.textContent ||
          '';
        const subject =
          row.querySelector('span.bog, span.y6')?.textContent ||
          row.querySelector('span[data-thread-id]')?.textContent ||
          '';
        const timestamp =
          row.querySelector('td.xW span, span.xW')?.textContent ||
          row.querySelector('td.xY span')?.textContent ||
          '';
        return {
          sender: String(sender || '').trim(),
          subject: String(subject || '').trim(),
          timestamp: String(timestamp || '').trim(),
          snippet: String(row.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 320)
        };
      });
      return { ok: true, count: messages.length, messages };
    })()`,
    'Read visible Gmail message rows',
    14_000
  );

let lastAction: GmailAction = 'open';

const run = async () => {
  const rawInput = resolveToolInput();
  const input = normalizeInput(rawInput);
  lastAction = input.action;
  const startedAt = Date.now();
  const logs: string[] = [];
  const data: Record<string, unknown> = {};
  logs.push(`Action: ${input.action}`);
  logs.push(`Account index: ${input.accountIndex}`);

  const baseUrl = buildBaseUrl(input.accountIndex);
  const loginContinueUrl = input.continueUrl || `${baseUrl}/#inbox`;
  const targetUrl = resolveTargetUrl(input, baseUrl);
  if (input.action === 'login_with_email') {
    if (!input.loginEmail) {
      throw new Error('loginEmail/emailAddress is required for login_with_email action.');
    }
    if (!looksLikeEmailAddress(input.loginEmail)) {
      throw new Error('loginEmail must be a valid email address.');
    }
  }

  let nav: NavigationResult;
  if (input.action === 'login_with_email' && input.windowId) {
    const context = await readWindowContext(input.windowId);
    nav = {
      windowId: input.windowId,
      url: context.url,
      title: context.title,
    };
    logs.push(`Using existing login window ${input.windowId}.`);
  } else {
    nav = await navigateTo(targetUrl, input, 'Open Gmail');
    logs.push(`Navigated to ${nav.url || targetUrl}`);
  }

  if (input.waitMs > 0) {
    await sleep(input.waitMs);
  }
  if (input.action === 'open') await runOpenAction();
  if (input.action === 'open_inbox') await runOpenInboxAction();
  if (input.action === 'open_sent') await runOpenSentAction();
  if (input.action === 'open_drafts') await runOpenDraftsAction();
  if (input.action === 'open_starred') await runOpenStarredAction();
  if (input.action === 'compose') await runComposeAction();
  if (input.action === 'compose_email') await runComposeEmailAction();
  if (input.action === 'send_email') await runSendEmailAction();
  if (input.action === 'attach_file') await runAttachFileAction();
  if (input.action === 'list_messages') await runListMessagesAction();
  if (input.action === 'search') await runSearchAction();
  if (input.action === 'search_messages') await runSearchMessagesAction();
  if (input.action === 'read_thread') await runReadThreadAction();
  if (input.action === 'draft_reply') await runDraftReplyAction();
  if (input.action === 'switch_account') await runSwitchAccountAction();
  if (input.action === 'google_login_assist') await runGoogleLoginAssistAction();
  if (input.action === 'login_with_email') await runLoginWithEmailAction();

  if (
    input.action === 'compose' ||
    input.action === 'compose_email' ||
    input.action === 'send_email' ||
    input.action === 'attach_file' ||
    input.action === 'draft_reply'
  ) {
    const composeState = await ensureComposeOpen(nav.windowId);
    data.composeState = composeState;
    logs.push(composeState?.ok ? 'Compose panel available.' : 'Compose panel not found.');
    if (!composeState?.ok) {
      throw new Error('Unable to locate Gmail compose panel.');
    }

    const recipients =
      input.recipients.length > 0 ? input.recipients : input.to ? splitRecipients(input.to) : [];
    const nonEmailRecipients = recipients.filter(recipient => !looksLikeEmailAddress(recipient));
    if (nonEmailRecipients.length > 0) {
      data.recipientHints = {
        nonEmailRecipients,
        hint: 'Prefer full email addresses in recipients/to for reliable Gmail chip resolution.',
      };
      logs.push(
        `Recipient hint: values look like names instead of emails (${nonEmailRecipients
          .slice(0, 3)
          .join(', ')}). Prefer full email addresses.`
      );
    }
    const shouldFill =
      recipients.length > 0 || Boolean(input.subject) || Boolean(input.body) || Boolean(input.to);
    if (shouldFill) {
      const fillResult = await fillDraftFields(nav.windowId, {
        recipients,
        subject: input.subject,
        body: input.body,
      });
      data.fillResult = fillResult;
      logs.push(
        `Filled draft fields (recipients=${recipients.length}, subject=${Boolean(
          input.subject
        )}, body=${Boolean(input.body)}).`
      );
    } else {
      logs.push('No draft fields requested for fill.');
    }

    if (input.filePaths.length > 0 || input.action === 'attach_file') {
      if (input.filePaths.length === 0) {
        throw new Error('filePath or filePaths is required for attach_file action.');
      }
      const selector =
        typeof composeState?.selectors?.file === 'string'
          ? composeState.selectors.file
          : 'input[type="file"]';
      const attachments: AttachmentResult[] = [];
      for (const filePath of input.filePaths) {
        const attached = await attachFileToDraft(nav.windowId, filePath, selector);
        attachments.push(attached);
        if (attached.attachmentInputState) {
          logs.push(
            `Attachment input ready (composeInputs=${Number(attached.attachmentInputState?.composeInputCount || 0)}, documentInputs=${Number(attached.attachmentInputState?.postDocumentInputCount || 0)}, clickedAttachButton=${Boolean(attached.attachmentInputState?.clickedAttachButton)}).`
          );
        }
        if (attached.beforeAttachmentState) {
          logs.push(
            `Attachment baseline (nodes=${Number(attached.beforeAttachmentState?.attachmentNodes || 0)}, names=${Array.isArray(attached.beforeAttachmentState?.fileNames) ? attached.beforeAttachmentState.fileNames.length : 0}).`
          );
        }
        if (Array.isArray(attached.attempts)) {
          for (const attempt of attached.attempts) {
            logs.push(
              attempt.success
                ? `Attachment selector succeeded: ${attempt.selector} (matchedByName=${Boolean(attempt.verify?.matchedByAttachmentName)}, matchedByInput=${Boolean(attempt.verify?.matchedBySelectedInput)}, matchedByText=${Boolean(attempt.verify?.matchedByText)}, matchedByCount=${Boolean(attempt.verify?.matchedByCountIncrease)}).`
                : `Attachment selector failed: ${attempt.selector} (${attempt.error || 'unknown'})`
            );
          }
        }
        logs.push(
          attached.success
            ? `Attached ${attached.fileName}.`
            : `Attachment failed for ${attached.fileName}: ${attached.error || 'unknown'}`
        );
      }
      data.attachments = attachments;
      const firstFailure = attachments.find(item => !item.success);
      if (firstFailure) {
        throw new Error(firstFailure.error || `Attachment failed: ${firstFailure.fileName}`);
      }
    }

    if (input.action === 'send_email') {
      const sendClick = await clickSendInDraft(nav.windowId);
      data.sendClick = sendClick;
      if (!sendClick?.clicked) {
        throw new Error(sendClick?.error || 'Send button not found');
      }
      logs.push(`Clicked send button (${sendClick.selector || 'unknown selector'}).`);

      await sleep(1600);
      const sendStatus = await checkSendStatus(nav.windowId);
      data.sendStatus = sendStatus;
      logs.push(sendStatus?.messageSentToast ? 'Message sent toast found.' : 'No send toast yet.');
      if (sendStatus?.recipientMissing) {
        throw new Error('Gmail reported missing recipient.');
      }
      if (sendStatus?.invalidRecipient) {
        throw new Error('Gmail reported an invalid recipient.');
      }
    }
  }

  if (
    input.action === 'list_messages' ||
    input.action === 'search_messages' ||
    input.action === 'read_thread'
  ) {
    const list = await readVisibleMessageRows(nav.windowId, 10);
    data.messages = list?.messages || [];
    logs.push(`Captured ${Number(list?.count || 0)} visible message rows.`);
  }

  if (
    input.action === 'login_with_email' ||
    (input.action === 'google_login_assist' && input.loginEmail)
  ) {
    const loginEmail = input.loginEmail;
    if (!loginEmail) {
      throw new Error('loginEmail/emailAddress is required for login email assist.');
    }
    if (!looksLikeEmailAddress(loginEmail)) {
      throw new Error('loginEmail must be a valid email address.');
    }

    const emailMasked = maskEmailForLogs(loginEmail);
    logs.push(`Submitting login email ${emailMasked}.`);
    const loginSubmit = await submitLoginEmail(nav.windowId, loginEmail);
    data.loginSubmit = {
      ...loginSubmit,
      emailMasked,
      emailValue: undefined,
    };
    if (!loginSubmit?.ok) {
      throw new Error('Unable to find a visible email field in the current login window.');
    }

    await sleep(Math.max(700, Math.min(input.waitMs || DEFAULT_WAIT_MS, 3500)));
    const loginProgress = await inspectLoginProgress(nav.windowId);
    data.loginProgress = loginProgress;
    data.loginAssist = {
      status:
        loginProgress?.stage === 'password_step'
          ? 'email_submitted_password_step'
          : 'email_submitted',
      stage: loginProgress?.stage || 'unknown',
      emailMasked,
      continueUrl: loginContinueUrl,
      needsUserAction: true,
      ready: loginProgress?.stage === 'password_step' || loginProgress?.stage === 'next_step',
      reason:
        loginProgress?.stage === 'email_error'
          ? loginProgress?.errorText || 'Email step reported an error'
          : 'Complete password/2FA to finish login',
    };
    logs.push(
      `Login progress stage: ${String(loginProgress?.stage || 'unknown')}${
        loginProgress?.errorText ? ` (${loginProgress.errorText})` : ''
      }.`
    );
    if (loginProgress?.stage === 'email_error') {
      throw new Error(loginProgress?.errorText || 'Login email step failed.');
    }
  } else if (input.action === 'google_login_assist') {
    data.loginAssist = {
      status: 'google_account_chooser_opened',
      continueUrl: loginContinueUrl,
      needsUserAction: true,
    };
    logs.push('Opened Google account chooser for Gmail login assist.');
  }

  const view = input.returnView ? await captureView(nav.appId, 'Capture Gmail view') : undefined;
  data.elapsedMs = Date.now() - startedAt;
  logs.push(`Completed action in ${Number(data.elapsedMs || 0)}ms.`);
  const outputData: Record<string, unknown> = {
    ...data,
    logs: logs.join('\n'),
    windowId: nav.windowId,
    tabId: nav.tabId || nav.windowId,
  };

  const output: GmailToolOutput & { data?: Record<string, string>; debugHint?: string } = {
    success: true,
    action: input.action,
    query: input.query,
    accountIndex: input.accountIndex,
    url: nav.url,
    title: nav.title,
    windowId: nav.windowId,
    appId: nav.appId,
    capturePath: nav.capturePath,
    screenshotPath: nav.screenshotPath,
    view,
    data: stringifyRecord(outputData),
    debugHint:
      'Reuse this windowId for retries; prefer exact recipient email and absolute filePath for attachments.',
  };

  console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
  process.exit(0);
};

run().catch(error => {
  console.error('[custom_web_gmail] Failed:', error);
  const output: GmailToolOutput = {
    success: false,
    action: lastAction,
    error: error instanceof Error ? error.message : String(error),
    data: {
      logs: error instanceof Error ? error.message : String(error),
    },
  };
  console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
  process.exitCode = 1;
});
