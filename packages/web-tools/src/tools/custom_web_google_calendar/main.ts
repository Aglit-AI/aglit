#!/usr/bin/env -S npx ts-node
import type { GoogleCalendarToolInput, GoogleCalendarToolOutput } from './shared/action-tool-types';
import { resolveToolInput } from './shared/args';
import { runTool, sleep, unwrapToolResult, finalizeWebToolOutput } from './shared/runtime';
import { resolveTargetUrl } from './actions/resolve-target-url';
import { runOpenAction } from './actions/open';
import { runViewDayAction } from './actions/view-day';
import { runViewWeekAction } from './actions/view-week';
import { runViewMonthAction } from './actions/view-month';
import { runSearchEventsAction } from './actions/search-events';
import { runCreateEventAction } from './actions/create-event';
import { runSwitchAccountAction } from './actions/switch-account';

type GoogleCalendarAction = GoogleCalendarToolInput['action'];

type NavigationResult = {
  windowId: string;
  tabId?: number;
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

type ToolStepLog = {
  step: string;
  ok: boolean;
  detail?: Record<string, unknown> | string;
};

type DriveLinkHint = {
  href: string;
  text?: string;
};

type AttachmentAttempt = {
  strategy: string;
  clicks: Array<{ x: number; y: number }>;
  verify?: Record<string, unknown>;
  ok: boolean;
  error?: string;
};

type CreateEventAutomationResult = {
  requested: {
    title?: string;
    guestEmails: string[];
    descriptionIncluded: boolean;
    addGoogleMeet: boolean;
    addDriveAttachment: boolean;
    saveEvent: boolean;
    sendInvites: boolean;
  };
  steps: ToolStepLog[];
  warnings: string[];
  meetLinksBeforeSave: string[];
  driveLinksBeforeSave: DriveLinkHint[];
  driveAttachment: {
    attempted: boolean;
    pickerOpened: boolean;
    pickerIframeSrc?: string;
    pickerRect?: {
      left: number;
      top: number;
      right: number;
      bottom: number;
      width: number;
      height: number;
    };
    attempts: AttachmentAttempt[];
    attached: boolean;
  };
  saved?: boolean;
  sendInvitesAttempted: boolean;
  sentInvites: boolean;
  final?: Record<string, unknown>;
};

const DEFAULT_WAIT_MS = 1200;
const MAX_WAIT_MS = 10_000;
const MAX_SCRIPT_TIMEOUT_MS = 45_000;

const parseString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
};

const parseNumber = (value: unknown): number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === 'string') {
    const normalized = value.trim();
    if (!normalized) return undefined;
    const parsed = Number(normalized);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
};

const parseBoolean = (value: unknown): boolean | undefined => {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === 'true' || normalized === '1' || normalized === 'yes' || normalized === 'on')
      return true;
    if (normalized === 'false' || normalized === '0' || normalized === 'no' || normalized === 'off')
      return false;
  }
  return undefined;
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
  return value.map(entry => (typeof entry === 'string' ? entry.trim() : '')).filter(Boolean);
};

const splitListString = (value: string): string[] =>
  value
    .split(/[;,]/)
    .map(entry => entry.trim())
    .filter(Boolean);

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

const normalizeTabId = (value: unknown): number | undefined => {
  const parsed = parseNumber(value);
  if (parsed === undefined || !Number.isFinite(parsed)) return undefined;
  return Math.trunc(parsed);
};

const normalizeScriptResult = (value: any): any => {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  if (!trimmed) return value;
  try {
    return JSON.parse(trimmed);
  } catch {
    return value;
  }
};

type NormalizedInput = Omit<GoogleCalendarToolInput, 'action'> & {
  action: GoogleCalendarAction;
  accountIndex: number;
  waitMs: number;
  returnView: boolean;
  title?: string;
  description?: string;
  guestEmails: string[];
  addGoogleMeet: boolean;
  addDriveAttachment: boolean;
  saveEvent: boolean;
  sendInvites: boolean;
};

const normalizeInput = (raw: Record<string, unknown>): NormalizedInput => {
  const action = (parseString(raw.action) || 'open') as GoogleCalendarAction;
  const allowed: GoogleCalendarAction[] = [
    'open',
    'view_day',
    'view_week',
    'view_month',
    'search_events',
    'create_event',
    'switch_account',
  ];
  if (!allowed.includes(action)) {
    throw new Error(`Unsupported action "${action}".`);
  }

  const waitMs = parseNumber(raw.waitMs);
  const accountIndex = parseNumber(raw.accountIndex);
  const title = parseString((raw as any).title) || parseString((raw as any).eventTitle);
  const description = parseString((raw as any).description) || parseString((raw as any).notes);

  const guestEmails = dedupeCaseInsensitive([
    ...parseStringArray((raw as any).guestEmails),
    ...parseStringArray((raw as any).guests),
    ...splitListString(parseString((raw as any).guestEmailsCsv) || ''),
    ...splitListString(parseString((raw as any).guestsCsv) || ''),
    ...splitListString(parseString((raw as any).guests) || ''),
    ...splitListString(parseString((raw as any).guestEmail) || ''),
    ...splitListString(parseString((raw as any).guest) || ''),
    ...splitListString(parseString((raw as any).to) || ''),
  ]);

  const addGoogleMeet =
    parseBoolean((raw as any).addGoogleMeet) ?? parseBoolean((raw as any).addMeet) ?? false;
  const addDriveAttachment =
    parseBoolean((raw as any).addDriveAttachment) ??
    parseBoolean((raw as any).addAttachment) ??
    false;
  const saveEventOverride = parseBoolean((raw as any).saveEvent);
  const sendInvitesOverride = parseBoolean((raw as any).sendInvites);
  const hasCreateInputs =
    Boolean(title) ||
    Boolean(description) ||
    guestEmails.length > 0 ||
    addGoogleMeet ||
    addDriveAttachment;
  const saveEvent = saveEventOverride ?? hasCreateInputs;
  const sendInvites = sendInvitesOverride ?? guestEmails.length > 0;

  return {
    action,
    query: parseString(raw.query),
    accountIndex: accountIndex !== undefined ? accountIndex : 0,
    windowId: parseString(raw.windowId),
    browserType: parseString(raw.browserType) as GoogleCalendarToolInput['browserType'],
    displayNumber: parseNumber(raw.displayNumber),
    waitMs: waitMs !== undefined && waitMs >= 0 ? Math.min(waitMs, MAX_WAIT_MS) : DEFAULT_WAIT_MS,
    returnView: parseBoolean(raw.returnView) ?? false,
    title,
    description,
    guestEmails,
    addGoogleMeet,
    addDriveAttachment,
    saveEvent,
    sendInvites,
  };
};

const buildBaseUrl = (accountIndex: number): string =>
  `https://calendar.google.com/calendar/u/${accountIndex}/r`;

const navigateTo = async (
  url: string,
  input: NormalizedInput,
  reason: string
): Promise<NavigationResult> => {
  const navResponse = await runTool({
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

  const navResult = unwrapToolResult(navResponse) || {};
  const windowId = navResult.windowId || input.windowId;
  if (!windowId) {
    throw new Error('Browser windowId missing after navigation.');
  }

  return {
    windowId,
    tabId: normalizeTabId(navResult.tabId ?? navResult.windowId),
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
    windowId: window?.windowId || viewResult.windowId,
  };
};

const runBrowserScript = async (
  windowId: string,
  tabId: number | undefined,
  code: string,
  reason: string,
  timeoutMs: number = 20_000
): Promise<any> => {
  const response = await runTool({
    toolName: 'p1_browser',
    args: {
      action: 'execute_javascript',
      windowId,
      ...(tabId !== undefined ? { tabId } : {}),
      code,
      timeout: Math.min(timeoutMs, MAX_SCRIPT_TIMEOUT_MS),
    },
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

const browserClick = async (
  windowId: string,
  tabId: number | undefined,
  clickArgs: { selector?: string; x?: number; y?: number },
  reason: string
): Promise<any> => {
  const response = await runTool({
    toolName: 'p1_browser',
    args: {
      action: 'click',
      windowId,
      ...(tabId !== undefined ? { tabId } : {}),
      ...(clickArgs.selector ? { selector: clickArgs.selector } : {}),
      ...(typeof clickArgs.x === 'number' ? { x: clickArgs.x } : {}),
      ...(typeof clickArgs.y === 'number' ? { y: clickArgs.y } : {}),
    },
    reason,
  });
  return unwrapToolResult(response) || {};
};

const collectMeetLinks = async (windowId: string, tabId: number | undefined): Promise<string[]> => {
  const result = await runBrowserScript(
    windowId,
    tabId,
    `(() => {
      return Array.from(document.querySelectorAll('a[href*="meet.google.com"]'))
        .map(link => String(link.href || '').trim())
        .filter(Boolean)
        .slice(0, 6);
    })()`,
    'Collect Google Meet links'
  );
  return Array.isArray(result)
    ? result.filter(
        (entry: unknown): entry is string => typeof entry === 'string' && Boolean(entry)
      )
    : [];
};

const collectDriveLinks = async (
  windowId: string,
  tabId: number | undefined
): Promise<DriveLinkHint[]> => {
  const result = await runBrowserScript(
    windowId,
    tabId,
    `(() => {
      const normalize = value => String(value || '').replace(/\\s+/g, ' ').trim();
      return Array.from(
        document.querySelectorAll('a[href*="drive.google.com"], a[href*="docs.google.com"], a[href*="googleusercontent.com"]')
      )
        .map(link => ({
          href: String(link.href || '').trim(),
          text: normalize(link.textContent || '').slice(0, 160)
        }))
        .filter(item => Boolean(item.href))
        .slice(0, 8);
    })()`,
    'Collect Google Drive attachment links'
  );
  if (!Array.isArray(result)) return [];
  return result.reduce<DriveLinkHint[]>((acc, entry) => {
    if (!entry || typeof entry !== 'object') return acc;
    const href = parseString((entry as any).href);
    if (!href) return acc;
    acc.push({
      href,
      text: parseString((entry as any).text),
    });
    return acc;
  }, []);
};

const attemptAddDriveAttachment = async (
  windowId: string,
  tabId: number | undefined,
  stepLogs: ToolStepLog[],
  warnings: string[]
): Promise<CreateEventAutomationResult['driveAttachment']> => {
  const result: CreateEventAutomationResult['driveAttachment'] = {
    attempted: true,
    pickerOpened: false,
    attempts: [],
    attached: false,
  };

  const openPicker = await runBrowserScript(
    windowId,
    tabId,
    `(() => {
      const button = document.querySelector(
        'button[aria-label="Add a Google Drive attachment"], button[aria-label*="Drive attachment" i]'
      );
      if (!(button instanceof HTMLElement)) {
        return { clicked: false, reason: 'attachment_button_not_found', href: location.href };
      }
      button.click();
      return { clicked: true, href: location.href };
    })()`,
    'Open calendar drive attachment picker'
  );
  stepLogs.push({
    step: 'open_drive_attachment_picker',
    ok: Boolean(openPicker?.clicked),
    detail: openPicker && typeof openPicker === 'object' ? openPicker : String(openPicker),
  });

  if (!openPicker?.clicked) {
    warnings.push('Attachment button was not found in the event editor.');
    return result;
  }

  await sleep(700);

  const pickerState = await runBrowserScript(
    windowId,
    tabId,
    `(() => {
      const frame = Array.from(document.querySelectorAll('iframe')).find(iframe =>
        String(iframe.getAttribute('src') || '').includes('docs.google.com/picker')
      );
      if (!(frame instanceof HTMLIFrameElement)) {
        return { iframeFound: false };
      }
      const rect = frame.getBoundingClientRect();
      return {
        iframeFound: true,
        iframeSrc: String(frame.src || ''),
        rect: {
          left: rect.left,
          top: rect.top,
          right: rect.right,
          bottom: rect.bottom,
          width: rect.width,
          height: rect.height
        }
      };
    })()`,
    'Capture drive picker iframe geometry'
  );

  if (!pickerState?.iframeFound || !pickerState?.rect) {
    warnings.push('Drive picker iframe did not open after clicking attachment.');
    stepLogs.push({
      step: 'drive_picker_iframe_detected',
      ok: false,
      detail: pickerState && typeof pickerState === 'object' ? pickerState : String(pickerState),
    });
    return result;
  }

  result.pickerOpened = true;
  result.pickerIframeSrc = parseString(pickerState.iframeSrc);
  result.pickerRect = {
    left: Number(pickerState.rect.left || 0),
    top: Number(pickerState.rect.top || 0),
    right: Number(pickerState.rect.right || 0),
    bottom: Number(pickerState.rect.bottom || 0),
    width: Number(pickerState.rect.width || 0),
    height: Number(pickerState.rect.height || 0),
  };
  stepLogs.push({
    step: 'drive_picker_iframe_detected',
    ok: true,
    detail: { iframeSrc: result.pickerIframeSrc, rect: result.pickerRect },
  });

  const rect = result.pickerRect;
  const clamp = (value: number, min: number, max: number): number =>
    Math.max(min, Math.min(max, value));
  const rowX = Math.round(
    clamp(rect.left + Math.max(220, rect.width * 0.38), rect.left + 140, rect.right - 160)
  );
  const rowYPrimary = Math.round(
    clamp(rect.top + Math.max(180, rect.height * 0.35), rect.top + 120, rect.bottom - 140)
  );
  const insertX = Math.round(
    clamp(rect.right - Math.max(88, rect.width * 0.1), rect.left + 220, rect.right - 40)
  );
  const insertY = Math.round(
    clamp(rect.bottom - Math.max(34, rect.height * 0.08), rect.top + 80, rect.bottom - 16)
  );
  const leftNavX = Math.round(
    clamp(rect.left + Math.max(92, rect.width * 0.12), rect.left + 36, rect.left + 180)
  );
  const leftNavRecentY = Math.round(
    clamp(rect.top + Math.max(122, rect.height * 0.22), rect.top + 80, rect.bottom - 220)
  );

  const strategies: Array<{ name: string; points: Array<{ x: number; y: number }> }> = [
    {
      name: 'recent_first_item',
      points: [
        { x: leftNavX, y: leftNavRecentY },
        { x: rowX, y: rowYPrimary },
        { x: insertX, y: insertY },
      ],
    },
  ];

  for (const strategy of strategies) {
    const attempt: AttachmentAttempt = {
      strategy: strategy.name,
      clicks: [...strategy.points],
      ok: false,
    };
    try {
      for (const point of strategy.points) {
        await browserClick(
          windowId,
          tabId,
          { x: point.x, y: point.y },
          `Drive attachment picker click (${strategy.name})`
        );
        await sleep(150);
      }
      await sleep(650);
      const verify = await runBrowserScript(
        windowId,
        tabId,
        `(() => {
          const links = Array.from(
            document.querySelectorAll('a[href*="drive.google.com"], a[href*="docs.google.com"], a[href*="googleusercontent.com"]')
          )
            .map(link => ({
              href: String(link.href || '').trim(),
              text: String(link.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 120)
            }))
            .filter(item => Boolean(item.href))
            .slice(0, 8);
          const pickerStillOpen = Array.from(document.querySelectorAll('iframe')).some(iframe => {
            const src = String(iframe.getAttribute('src') || '');
            const rect = iframe.getBoundingClientRect();
            return src.includes('docs.google.com/picker') && rect.width > 0 && rect.height > 0;
          });
          return { links, pickerStillOpen };
        })()`,
        `Verify drive attachment strategy (${strategy.name})`
      );
      attempt.verify =
        verify && typeof verify === 'object' ? (verify as Record<string, unknown>) : undefined;
      const links = Array.isArray(verify?.links) ? verify.links : [];
      attempt.ok = links.length > 0;
      result.attempts.push(attempt);
      if (attempt.ok) {
        result.attached = true;
        stepLogs.push({
          step: `drive_attachment_strategy_${strategy.name}`,
          ok: true,
          detail: { links: links.slice(0, 4) },
        });
        break;
      }
      stepLogs.push({
        step: `drive_attachment_strategy_${strategy.name}`,
        ok: false,
        detail: verify && typeof verify === 'object' ? verify : { verify },
      });
    } catch (error) {
      attempt.error = error instanceof Error ? error.message : String(error);
      result.attempts.push(attempt);
      stepLogs.push({
        step: `drive_attachment_strategy_${strategy.name}`,
        ok: false,
        detail: { error: attempt.error },
      });
    }
  }

  if (!result.attached) {
    warnings.push(
      'Drive picker opened, but no attachment was confirmed. The picker is cross-origin and may require manual selection.'
    );
  }

  return result;
};

const runCreateEventAutomation = async (
  input: NormalizedInput,
  nav: NavigationResult,
  logs: string[]
): Promise<CreateEventAutomationResult> => {
  const steps: ToolStepLog[] = [];
  const warnings: string[] = [];
  const windowId = nav.windowId;
  const tabId = nav.tabId;

  const result: CreateEventAutomationResult = {
    requested: {
      title: input.title,
      guestEmails: [...input.guestEmails],
      descriptionIncluded: Boolean(input.description),
      addGoogleMeet: input.addGoogleMeet,
      addDriveAttachment: input.addDriveAttachment,
      saveEvent: input.saveEvent,
      sendInvites: input.sendInvites,
    },
    steps,
    warnings,
    meetLinksBeforeSave: [],
    driveLinksBeforeSave: [],
    driveAttachment: {
      attempted: false,
      pickerOpened: false,
      attempts: [],
      attached: false,
    },
    sendInvitesAttempted: false,
    sentInvites: false,
  };
  const confirmedGuests: string[] = [];
  const nonEmailGuests = input.guestEmails.filter(guest => !looksLikeEmailAddress(guest));
  if (nonEmailGuests.length > 0) {
    const preview = nonEmailGuests.slice(0, 3);
    warnings.push(
      `Guest values look like names instead of emails (${preview.join(
        ', '
      )}). Prefer guestEmails with full email addresses for reliability.`
    );
    steps.push({
      step: 'guest_email_format_hint',
      ok: false,
      detail: {
        nonEmailGuests,
        hint: 'Prefer guestEmails with full addresses like allen@aglit.ai.',
      },
    });
  }

  if (tabId !== undefined) {
    steps.push({
      step: 'target_tab',
      ok: true,
      detail: { tabId, mode: 'background_default' },
    });
  } else {
    warnings.push('Calendar tabId missing; browser may execute against the active tab.');
  }

  if (input.title) {
    const titleResult = await runBrowserScript(
      windowId,
      tabId,
      `(() => {
        const target = ${JSON.stringify(input.title)};
        const selectors = ['#xTiIn', 'input[aria-label="Title"]', 'input[placeholder="Add title"]'];
        for (const selector of selectors) {
          const node = document.querySelector(selector);
          if (!(node instanceof HTMLInputElement)) continue;
          node.focus();
          node.value = target;
          node.dispatchEvent(new Event('input', { bubbles: true }));
          node.dispatchEvent(new Event('change', { bubbles: true }));
          return { set: true, selector, valueLength: target.length };
        }
        const active = document.activeElement;
        if (active instanceof HTMLInputElement) {
          active.focus();
          active.value = target;
          active.dispatchEvent(new Event('input', { bubbles: true }));
          active.dispatchEvent(new Event('change', { bubbles: true }));
          return { set: true, selector: 'activeElement', valueLength: target.length };
        }
        return { set: false, reason: 'title_field_not_found' };
      })()`,
      'Set calendar event title'
    );
    const ok = Boolean(titleResult?.set);
    steps.push({
      step: 'set_title',
      ok,
      detail: titleResult && typeof titleResult === 'object' ? titleResult : String(titleResult),
    });
    if (!ok) {
      warnings.push('Title field was not found automatically.');
    }
  }

  if (input.description) {
    const descriptionResult = await runBrowserScript(
      windowId,
      tabId,
      `(() => {
        const normalize = value => String(value || '').replace(/\\s+/g, ' ').trim();
        const target = ${JSON.stringify(input.description)};
        const selectors = [
          'div[aria-label="Description"]',
          'div[role="textbox"][aria-label*="Description" i]',
          'textarea[aria-label*="Description" i]'
        ];
        for (const selector of selectors) {
          const element = document.querySelector(selector);
          if (!element) continue;
          if (element instanceof HTMLTextAreaElement) {
            element.focus();
            element.value = target;
            element.dispatchEvent(new Event('input', { bubbles: true }));
            element.dispatchEvent(new Event('change', { bubbles: true }));
            return { set: true, selector, mode: 'textarea' };
          }
          if (element instanceof HTMLElement) {
            element.focus();
            if (element.isContentEditable) {
              element.textContent = target;
              element.dispatchEvent(new InputEvent('input', { bubbles: true, data: target, inputType: 'insertText' }));
              return { set: true, selector, mode: 'contenteditable' };
            }
            const editableChild = element.querySelector('[contenteditable="true"]');
            if (editableChild instanceof HTMLElement) {
              editableChild.focus();
              editableChild.textContent = target;
              editableChild.dispatchEvent(new InputEvent('input', { bubbles: true, data: target, inputType: 'insertText' }));
              return { set: true, selector: selector + ' [contenteditable]', mode: 'nested_contenteditable' };
            }
          }
        }
        const hasDescription = normalize(document.body?.innerText || '').toLowerCase().includes(target.toLowerCase());
        return { set: false, hasDescription };
      })()`,
      'Set calendar event description'
    );
    const ok = Boolean(descriptionResult?.set);
    steps.push({
      step: 'set_description',
      ok,
      detail:
        descriptionResult && typeof descriptionResult === 'object'
          ? descriptionResult
          : String(descriptionResult),
    });
    if (!ok) {
      warnings.push('Description field was not updated automatically.');
    }
  }

  if (input.guestEmails.length > 0) {
    for (const email of input.guestEmails) {
      const submitGuest = await runBrowserScript(
        windowId,
        tabId,
        `(() => {
          const target = ${JSON.stringify(email)};
          const normalizedTarget = target.toLowerCase();
          const inputSelectors = [
            'input[aria-label="Guests"]',
            'input[placeholder="Add guests"]',
            'input[role="combobox"][placeholder*="guest" i]',
            'input[aria-label*="guest" i]'
          ];
          let input = null;
          for (const selector of inputSelectors) {
            const node = document.querySelector(selector);
            if (node instanceof HTMLInputElement) {
              input = node;
              break;
            }
          }
          if (!(input instanceof HTMLInputElement) && document.activeElement instanceof HTMLInputElement) {
            input = document.activeElement;
          }
          if (!(input instanceof HTMLInputElement)) {
            return { submitted: false, reason: 'guest_input_not_found' };
          }
          input.focus();
          input.value = target;
          input.dispatchEvent(new Event('input', { bubbles: true }));
          input.dispatchEvent(new Event('change', { bubbles: true }));
          const options = Array.from(document.querySelectorAll('[role="option"], [role="menuitem"], [data-email]'));
          const matchingOption = options.find(option => {
            const text = (
              String(option.textContent || '') +
              ' ' +
              String(option.getAttribute('aria-label') || '') +
              ' ' +
              String(option.getAttribute('data-email') || '')
            )
              .toLowerCase()
              .trim();
            return text.includes(normalizedTarget);
          });
          if (matchingOption instanceof HTMLElement) {
            matchingOption.click();
            return {
              submitted: true,
              via: 'option_click',
              optionText: String(matchingOption.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 140)
            };
          }
          input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }));
          input.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', bubbles: true }));
          return { submitted: true, via: 'enter_key', valueAfter: input.value || '' };
        })()`,
        `Submit guest chip (${email})`
      );
      await sleep(350);
      const verifyGuest = await runBrowserScript(
        windowId,
        tabId,
        `(() => {
          const target = ${JSON.stringify(email.toLowerCase())};
          const normalize = value => String(value || '').replace(/\\s+/g, ' ').trim();
          const matches = Array.from(document.querySelectorAll('[role="treeitem"], [data-email], [aria-label], span, div'))
            .map(node => ({
              role: node.getAttribute('role') || '',
              aria: normalize(node.getAttribute('aria-label') || ''),
              text: normalize(node.textContent || '').slice(0, 180)
            }))
            .filter(entry => (entry.aria + ' ' + entry.text).toLowerCase().includes(target))
            .slice(0, 8);
          return { added: matches.length > 0, matches };
        })()`,
        `Verify guest chip (${email})`
      );
      const guestAdded = Boolean(verifyGuest?.added);
      if (guestAdded) {
        confirmedGuests.push(email);
      }
      steps.push({
        step: `add_guest_${email}`,
        ok: guestAdded,
        detail: {
          submitGuest,
          verifyGuest,
        },
      });
      if (!guestAdded) {
        warnings.push(
          looksLikeEmailAddress(email)
            ? `Guest "${email}" may not have been added.`
            : `Guest "${email}" may not have been added. Prefer a full email address in guestEmails (for example: allen@aglit.ai).`
        );
      }
    }
  }

  if (input.addGoogleMeet) {
    const meetClick = await runBrowserScript(
      windowId,
      tabId,
      `(() => {
        const button = document.querySelector('#xAddRtcSel, button[aria-label*="Google Meet" i]');
        if (!(button instanceof HTMLElement)) {
          return { clicked: false, reason: 'meet_button_not_found' };
        }
        button.click();
        return { clicked: true, text: String(button.textContent || '').trim() };
      })()`,
      'Add Google Meet to event'
    );
    await sleep(700);
    result.meetLinksBeforeSave = await collectMeetLinks(windowId, tabId);
    const meetOk = Boolean(meetClick?.clicked) && result.meetLinksBeforeSave.length > 0;
    steps.push({
      step: 'add_google_meet',
      ok: meetOk,
      detail: {
        meetClick,
        meetLinks: result.meetLinksBeforeSave,
      },
    });
    if (!meetOk) {
      warnings.push('Google Meet link was not confirmed before save.');
    }
  }

  if (input.addDriveAttachment) {
    result.driveAttachment = await attemptAddDriveAttachment(windowId, tabId, steps, warnings);
    result.driveLinksBeforeSave = await collectDriveLinks(windowId, tabId);
    if (!result.driveAttachment.attached && result.driveLinksBeforeSave.length === 0) {
      warnings.push('No Drive attachment links were detected before save.');
    }
  }

  if (input.saveEvent) {
    const saveResult = await runBrowserScript(
      windowId,
      tabId,
      `(() => {
        const button = document.querySelector('#xSaveBu, button[aria-label="Save"]');
        if (!(button instanceof HTMLElement)) {
          return { clicked: false, reason: 'save_button_not_found', href: location.href };
        }
        button.click();
        return { clicked: true, href: location.href };
      })()`,
      'Save calendar event'
    );
    steps.push({
      step: 'save_event',
      ok: Boolean(saveResult?.clicked),
      detail: saveResult && typeof saveResult === 'object' ? saveResult : String(saveResult),
    });

    await sleep(700);

    if (input.sendInvites && confirmedGuests.length > 0) {
      result.sendInvitesAttempted = true;
      const sendResult = await runBrowserScript(
        windowId,
        tabId,
        `(() => {
          const buttons = Array.from(document.querySelectorAll('button, [role="button"]'));
          const send = buttons.find(button => {
            const text = (
              String(button.textContent || '') + ' ' + String(button.getAttribute('aria-label') || '')
            )
              .toLowerCase()
              .trim();
            return (
              text === 'send' ||
              text.includes('send invitation') ||
              text.includes('send and notify')
            );
          });
          if (!(send instanceof HTMLElement)) {
            return { clicked: false, reason: 'send_dialog_not_found', href: location.href };
          }
          send.click();
          return {
            clicked: true,
            label: String(send.textContent || send.getAttribute('aria-label') || '').trim(),
            href: location.href
          };
        })()`,
        'Send calendar invites'
      );
      result.sentInvites = Boolean(sendResult?.clicked);
      steps.push({
        step: 'send_invites',
        ok: result.sentInvites,
        detail: sendResult && typeof sendResult === 'object' ? sendResult : String(sendResult),
      });
      if (!result.sentInvites) {
        warnings.push(
          'Send-invites dialog was not detected. Calendar may have auto-sent invites or stayed in editor.'
        );
      }
      await sleep(700);
    } else if (input.sendInvites && input.guestEmails.length > 0 && confirmedGuests.length === 0) {
      warnings.push(
        'Skipping send-invites step because no guest chips were confirmed in the editor.'
      );
    }

    result.final = (await runBrowserScript(
      windowId,
      tabId,
      `(() => {
        const normalize = value => String(value || '').replace(/\\s+/g, ' ').trim();
        const toasts = Array.from(document.querySelectorAll('[role="alert"], [aria-live]'))
          .map(node => normalize(node.textContent || ''))
          .filter(Boolean)
          .slice(0, 10);
        const meetLinks = Array.from(document.querySelectorAll('a[href*="meet.google.com"]'))
          .map(link => String(link.href || '').trim())
          .filter(Boolean)
          .slice(0, 6);
        const driveLinks = Array.from(
          document.querySelectorAll('a[href*="drive.google.com"], a[href*="docs.google.com"], a[href*="googleusercontent.com"]')
        )
          .map(link => ({
            href: String(link.href || '').trim(),
            text: normalize(link.textContent || '').slice(0, 160)
          }))
          .filter(item => Boolean(item.href))
          .slice(0, 8);
        return {
          href: String(location.href || ''),
          title: String(document.title || ''),
          stillEventEdit: String(location.href || '').includes('/eventedit'),
          toasts,
          meetLinks,
          driveLinks
        };
      })()`,
      'Capture post-save calendar state'
    )) as Record<string, unknown>;

    const stillEventEdit = Boolean((result.final as any)?.stillEventEdit);
    const toastSummary = Array.isArray((result.final as any)?.toasts)
      ? ((result.final as any).toasts as unknown[])
          .filter(entry => typeof entry === 'string')
          .map(entry => entry.toLowerCase())
      : [];
    const savedToastDetected = toastSummary.some(entry => entry.includes('event saved'));
    result.saved = !stillEventEdit || savedToastDetected;
    if (!result.saved) {
      warnings.push(
        'Event may not have been saved. Calendar remained on eventedit without an "Event saved" toast.'
      );
    }
  } else {
    result.final = {
      href: nav.url,
      title: nav.title,
      stillEventEdit: Boolean(nav.url && nav.url.includes('/eventedit')),
    };
  }

  logs.push(
    `Create-event automation complete (saved=${String(result.saved)}, meet_links=${
      result.meetLinksBeforeSave.length
    }, drive_links=${result.driveLinksBeforeSave.length}, warnings=${result.warnings.length}).`
  );

  return result;
};

let lastAction: GoogleCalendarAction = 'open';

const run = async () => {
  const startedAt = Date.now();
  const rawInput = resolveToolInput();
  const input = normalizeInput(rawInput);
  lastAction = input.action;
  const logs: string[] = [];
  logs.push(`Action: ${input.action}`);
  if (input.query) logs.push(`Query: ${input.query}`);
  const targetUrl = resolveTargetUrl(input, buildBaseUrl);

  const nav = await navigateTo(targetUrl, input, 'Open Google Calendar');
  logs.push(
    `Navigated to ${nav.url || targetUrl} (windowId=${nav.windowId}, tabId=${String(nav.tabId)})`
  );

  if (input.waitMs) {
    await sleep(input.waitMs);
    logs.push(`Waited ${input.waitMs}ms for page settle.`);
  }
  if (input.action === 'open') await runOpenAction();
  if (input.action === 'view_day') await runViewDayAction();
  if (input.action === 'view_week') await runViewWeekAction();
  if (input.action === 'view_month') await runViewMonthAction();
  if (input.action === 'search_events') await runSearchEventsAction();
  if (input.action === 'switch_account') await runSwitchAccountAction();

  const data: Record<string, unknown> = {
    logs,
    actionUrl: nav.url || targetUrl,
    windowId: nav.windowId,
    tabId: nav.tabId !== undefined ? String(nav.tabId) : undefined,
  };

  if (input.action === 'create_event') {
    const hasAutomationInput =
      Boolean(input.title) ||
      Boolean(input.description) ||
      input.guestEmails.length > 0 ||
      input.addGoogleMeet ||
      input.addDriveAttachment ||
      input.saveEvent;
    const createEventData = await runCreateEventAction(hasAutomationInput, () =>
      runCreateEventAutomation(input, nav, logs)
    );
    if (createEventData) {
      Object.assign(data, createEventData);
    } else {
      logs.push('No create-event automation inputs provided; opened event editor only.');
    }
  }

  const view = input.returnView
    ? await captureView(nav.appId, 'Capture Google Calendar view')
    : undefined;
  data.elapsedMs = Date.now() - startedAt;
  logs.push(`Completed action in ${String(data.elapsedMs)}ms.`);

  const outputData: Record<string, unknown> = {
    ...data,
    logs: logs.join('\n'),
    windowId: nav.windowId,
    actionUrl: nav.url || targetUrl,
  };

  const output: GoogleCalendarToolOutput & {
    tabId?: string;
    data?: Record<string, string>;
    debugHint?: string;
  } = {
    success: true,
    action: input.action,
    query: input.query,
    accountIndex: input.accountIndex,
    url: nav.url,
    title: nav.title,
    windowId: nav.windowId,
    tabId: nav.tabId !== undefined ? String(nav.tabId) : undefined,
    appId: nav.appId,
    capturePath: nav.capturePath,
    screenshotPath: nav.screenshotPath,
    view,
    data: stringifyRecord(outputData),
    debugHint:
      'Prefer `data.createEvent.steps` diagnostics for reliability; treat page HTML/DOM dumps as hints, not final truth. For guests, prefer `guestEmails` with full email addresses.',
  };

  console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
  process.exit(0);
};

run().catch(error => {
  console.error('[custom_web_google_calendar] Failed:', error);
  const output: GoogleCalendarToolOutput = {
    success: false,
    action: lastAction,
    error: error instanceof Error ? error.message : String(error),
  };
  console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
  process.exitCode = 1;
});
