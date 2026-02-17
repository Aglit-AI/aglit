/**
 * Real browser-action E2E for seeded Gmail + Google Calendar skills,
 * plus an optional COS skill smoke check.
 *
 * Run with:
 *   npx tsx packages/desktop-app/api/src/services/skills/skills-gmail-calendar-cos-send-message.e2e.test.ts
 *
 * Optional COS case:
 *   AGLIT_E2E_COS_SKILL_ID=seed_custom_web_<your_cos_skill> \
 *   npx tsx packages/desktop-app/api/src/services/skills/skills-gmail-calendar-cos-send-message.e2e.test.ts
 */

import { TestHarness } from '@aglit-ai/testing';

type GlobalSkillRecord = {
  id: string;
  name: string;
  website?: string;
  actions: Array<{ name: string }>;
};

type SkillsListResponse = {
  success: boolean;
  skills: GlobalSkillRecord[];
};

type ToolCall = {
  success: boolean;
  response: string;
  error?: string;
  rawResult?: any;
};

type CaseResult = {
  name: string;
  passed: boolean;
  details: string;
  extra?: Record<string, unknown>;
};

const harness = new TestHarness({ port: '49217' });
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const BRIAN_EMAIL = (process.env.AGLIT_E2E_BRIAN_EMAIL || 'allen@aglit.ai').trim();
const ONLY_CASE = (process.env.AGLIT_E2E_ONLY || '').trim().toLowerCase();

const requestJson = async <T>(baseUrl: string, path: string, init?: RequestInit): Promise<T> => {
  const response = await fetch(`${baseUrl}${path}`, {
    ...init,
    headers: {
      'content-type': 'application/json',
      ...(init?.headers || {}),
    },
  });

  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(`HTTP ${response.status} ${path}: ${text}`);
  }

  return (await response.json()) as T;
};

const parseToolJson = (text: string): any => {
  const raw = String(text || '').trim();
  if (!raw) return null;
  const marker = '\n\n[Tool Execution ID:';
  const payload = raw.includes(marker) ? raw.slice(0, raw.indexOf(marker)).trim() : raw;
  try {
    return JSON.parse(payload);
  } catch {
    return raw;
  }
};

const toolResultValue = (tool: ToolCall): any => {
  const parsed = parseToolJson(tool.response || '');
  if (parsed && typeof parsed === 'object' && 'result' in parsed) {
    return parsed.result;
  }
  return parsed;
};

const extractWindowId = (tool: ToolCall): string | null => {
  const fromMeta = tool.rawResult?._meta?.windowId;
  if (typeof fromMeta === 'string' && fromMeta.trim()) {
    return fromMeta.trim();
  }

  const parsed = parseToolJson(tool.response || '');
  const fromParsed = parsed?.windowId;
  if (typeof fromParsed === 'string' && fromParsed.trim()) {
    return fromParsed.trim();
  }

  return null;
};

const assertSkillHasActions = (
  skill: GlobalSkillRecord,
  expectedActionNames: string[],
  label: string
): void => {
  const actionSet = new Set((skill.actions || []).map(action => action.name));
  const missing = expectedActionNames.filter(name => !actionSet.has(name));
  if (missing.length > 0) {
    throw new Error(`${label} missing expected actions: ${missing.join(', ')}`);
  }
};

const executeJavascript = async (windowId: string, code: string): Promise<any> => {
  const result = (await harness.executeTool(
    'p1_browser' as any,
    {
      action: 'execute_javascript',
      windowId,
      timeout: 120000,
      code,
    } as any,
    'root-agent',
    {
      sessionId: null,
      timeout: 150000,
      reason: 'Skills real browser E2E',
    }
  )) as ToolCall;

  if (!result.success) {
    throw new Error(result.error || result.response || 'execute_javascript failed');
  }

  return toolResultValue(result);
};

const clickSelector = async (
  windowId: string,
  selector: string
): Promise<{ ok: boolean; selector: string; error?: string }> => {
  const result = (await harness.executeTool(
    'p1_browser' as any,
    {
      action: 'click',
      windowId,
      selector,
      visibleOnly: true,
      matchIndex: 0,
      timeout: 15000,
    } as any,
    'root-agent',
    {
      sessionId: null,
      timeout: 20000,
      reason: `Click selector: ${selector}`,
    }
  )) as ToolCall;

  if (result.success) {
    return { ok: true, selector };
  }

  return {
    ok: false,
    selector,
    error: result.error || result.response || 'click failed',
  };
};

const navigate = async (url: string, windowId?: string): Promise<{ windowId: string }> => {
  const result = (await harness.executeTool(
    'p1_browser' as any,
    {
      action: 'navigate',
      url,
      ...(windowId ? { windowId } : {}),
    } as any,
    'root-agent',
    {
      sessionId: null,
      timeout: 150000,
      reason: `Navigate to ${url}`,
    }
  )) as ToolCall;

  if (!result.success) {
    throw new Error(result.error || result.response || `navigate failed: ${url}`);
  }

  const resolvedWindowId = extractWindowId(result);
  if (!resolvedWindowId) {
    throw new Error(`navigate missing windowId: ${url}`);
  }

  return { windowId: resolvedWindowId };
};

const runGmailBrowserCase = async (): Promise<CaseResult> => {
  const caseName = 'gmail_live_search_open_send';
  const subject = `Aglit Gmail E2E ${Date.now()}`;

  try {
    const nav = await navigate('https://mail.google.com/mail/u/0/#inbox');
    const windowId = nav.windowId;

    await sleep(2200);

    const preflight = await executeJavascript(
      windowId,
      `(() => {
        const url = String(location.href || '');
        const title = String(document.title || '');
        const bodyText = String(document.body?.innerText || '').toLowerCase();
        const isSignin = url.includes('accounts.google.com') || bodyText.includes('sign in') || bodyText.includes('choose an account');
        const hasSearch = !!document.querySelector('input[aria-label*="Search mail"], input[name="q"]');
        return { url, title, isSignin, hasSearch };
      })()`
    );

    if (preflight?.isSignin) {
      return {
        name: caseName,
        passed: false,
        details: 'Blocked: Google sign-in required for Gmail',
        extra: { preflight },
      };
    }

    const search = await executeJavascript(
      windowId,
      `(() => {
        const input = document.querySelector('input[aria-label*="Search mail"], input[name="q"]');
        if (!(input instanceof HTMLInputElement)) return { ok: false, reason: 'search_not_found' };
        input.focus();
        input.value = 'in:inbox newer_than:30d';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }));
        input.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', bubbles: true }));
        return { ok: true };
      })()`
    );

    await sleep(2400);

    const composeOpen = await executeJavascript(
      windowId,
      `(() => {
        const compose = document.querySelector('[gh="cm"]');
        if (!(compose instanceof HTMLElement)) return { ok: false, reason: 'compose_not_found' };
        compose.click();
        return { ok: true };
      })()`
    );

    await sleep(1500);

    const composeFill = await executeJavascript(
      windowId,
      `(() => {
        const to =
          document.querySelector('input[aria-label^="To recipients"]') ||
          document.querySelector('input[peoplekit-id]') ||
          document.querySelector('div[aria-label^="To"] input');
        const subj = document.querySelector('input[name="subjectbox"], input[aria-label="Subject"]');
        const body =
          document.querySelector('div[contenteditable="true"][aria-label*="Message Body"]') ||
          document.querySelector('div[role="textbox"][aria-label*="Message Body"]');

        if (!(to instanceof HTMLInputElement)) return { ok: false, reason: 'to_not_found' };
        if (!(subj instanceof HTMLInputElement)) return { ok: false, reason: 'subject_not_found' };
        if (!(body instanceof HTMLElement)) return { ok: false, reason: 'body_not_found' };

        to.focus();
        to.value = ${JSON.stringify(BRIAN_EMAIL)};
        to.dispatchEvent(new Event('input', { bubbles: true }));
        to.dispatchEvent(new Event('change', { bubbles: true }));

        subj.focus();
        subj.value = ${JSON.stringify(subject)};
        subj.dispatchEvent(new Event('input', { bubbles: true }));
        subj.dispatchEvent(new Event('change', { bubbles: true }));

        body.focus();
        body.textContent = 'Automated Gmail E2E message. Please ignore.';
        body.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: body.textContent || '' }));

        return { ok: true };
      })()`
    );

    await sleep(1200);

    await sleep(800);

    const recipientOptionSelectors = [
      `[role="option"][data-hovercard-id*="${BRIAN_EMAIL}"]`,
      `[role="option"][email*="${BRIAN_EMAIL}"]`,
      '[role="option"]',
    ];

    let recipientPick: { ok: boolean; selector?: string; errors?: string[] } = { ok: false };
    const recipientErrors: string[] = [];

    for (const selector of recipientOptionSelectors) {
      const clickResult = await clickSelector(windowId, selector);
      if (clickResult.ok) {
        recipientPick = { ok: true, selector };
        break;
      }
      recipientErrors.push(`${selector}: ${clickResult.error || 'failed'}`);
    }

    if (!recipientPick.ok) {
      recipientPick = { ok: false, errors: recipientErrors };
    }

    await sleep(700);

    const recipientResolved = await executeJavascript(
      windowId,
      `(() => {
        const toInput = document.querySelector('input[aria-label^="To recipients"],input[peoplekit-id],div[aria-label^="To"] input');
        const unresolvedValue = toInput instanceof HTMLInputElement ? String(toInput.value || '').trim() : '';

        const dialogs = Array.from(document.querySelectorAll('div[role="dialog"]')).filter(el => {
          if (!(el instanceof HTMLElement)) return false;
          return el.offsetHeight > 0 && el.offsetWidth > 0;
        });
        const dialog = dialogs.length > 0 ? dialogs[dialogs.length - 1] : document;

        const chipNodes = Array.from(dialog.querySelectorAll('[email],[data-hovercard-id],span[email]'));
        const chipTexts = chipNodes
          .map(el => String(el.textContent || '') + ' ' + String(el.getAttribute('email') || '') + ' ' + String(el.getAttribute('data-hovercard-id') || ''))
          .map(text => text.trim())
          .filter(Boolean);
        const brianMatches = chipTexts.filter(text => text.toLowerCase().includes(${JSON.stringify(BRIAN_EMAIL.toLowerCase())}));

        return {
          resolved: unresolvedValue.length === 0,
          unresolvedValue,
          brianRecipientCount: brianMatches.length,
        };
      })()`
    );

    const sendSelectors = [
      'div[role="button"][aria-label^="Send"]',
      'button[aria-label^="Send"]',
      'div[data-tooltip*="Send"]',
      'div[role="button"][data-tooltip*="Send"]',
    ];

    let send: { ok: boolean; method?: string; selector?: string; errors?: string[] } = {
      ok: false,
    };
    const sendErrors: string[] = [];

    for (const selector of sendSelectors) {
      const clickResult = await clickSelector(windowId, selector);
      if (clickResult.ok) {
        send = { ok: true, method: 'click_selector', selector };
        break;
      }
      sendErrors.push(`${selector}: ${clickResult.error || 'failed'}`);
    }

    if (!send.ok) {
      send = { ok: false, method: 'click_selector', errors: sendErrors };
    }

    await sleep(1400);

    const postSendStatus = await executeJavascript(
      windowId,
      `(() => {
        const text = String(document.body?.innerText || '').toLowerCase();
        return {
          messageSentToast: text.includes('message sent'),
          recipientMissing: text.includes('please specify at least one recipient'),
          invalidRecipient: text.includes('invalid') && text.includes('recipient'),
        };
      })()`
    );

    let sendRetry: { ok: boolean; selector?: string; error?: string } | null = null;
    if (send.ok && !postSendStatus?.messageSentToast && !postSendStatus?.recipientMissing) {
      sendRetry = await clickSelector(windowId, 'div[role="button"][aria-label^="Send"]');
      await sleep(1200);
    }

    await navigate('https://mail.google.com/mail/u/0/#inbox', windowId);
    await sleep(1800);

    const sentSearch = await executeJavascript(
      windowId,
      `(() => {
        const input = document.querySelector('input[aria-label*="Search mail"], input[name="q"]');
        if (!(input instanceof HTMLInputElement)) return { ok: false, reason: 'search_not_found' };
        input.focus();
        input.value = 'in:sent \"${subject.replace(/"/g, '\\"')}\"';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }));
        input.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', bubbles: true }));
        return { ok: true };
      })()`
    );

    await sleep(2000);

    const sentCheck = await executeJavascript(
      windowId,
      `(() => {
        const text = String(document.body?.innerText || '');
        const lowered = text.toLowerCase();
        return {
          found: text.includes(${JSON.stringify(subject)}),
          noResults: lowered.includes('no results found'),
          subject: ${JSON.stringify(subject)},
        };
      })()`
    );

    const passed = Boolean(
      search?.ok &&
      composeOpen?.ok &&
      composeFill?.ok &&
      recipientPick?.ok &&
      send?.ok &&
      postSendStatus?.messageSentToast &&
      sentSearch?.ok &&
      sentCheck?.found &&
      !sentCheck?.noResults
    );

    return {
      name: caseName,
      passed,
      details: passed
        ? 'Searched inbox, opened an email, and verified sent email in Sent folder'
        : 'Gmail browser flow failed',
      extra: {
        subject,
        search,
        composeOpen,
        composeFill,
        recipientPick,
        recipientResolved,
        send,
        postSendStatus,
        sendRetry,
        sentSearch,
        sentCheck,
      },
    };
  } catch (error) {
    return {
      name: caseName,
      passed: false,
      details: error instanceof Error ? error.message : String(error),
    };
  }
};

const runCalendarBrowserCase = async (): Promise<CaseResult> => {
  const caseName = 'google_calendar_create_invite';
  const eventTitle = `Roadmap Review (Aglit E2E ${Date.now()})`;

  try {
    const nav = await navigate('https://calendar.google.com/calendar/u/0/r');
    const windowId = nav.windowId;

    await sleep(2600);

    const preflight = await executeJavascript(
      windowId,
      `(() => {
        const url = String(location.href || '');
        const title = String(document.title || '');
        const bodyText = String(document.body?.innerText || '').toLowerCase();
        const isSignin = url.includes('accounts.google.com') || bodyText.includes('sign in') || bodyText.includes('choose an account');
        return { url, title, isSignin };
      })()`
    );

    if (preflight?.isSignin) {
      return {
        name: caseName,
        passed: false,
        details: 'Blocked: Google sign-in required for Calendar',
        extra: { preflight },
      };
    }

    const openCreate = await executeJavascript(
      windowId,
      `(() => {
        const create = Array.from(document.querySelectorAll('button,div[role="button"]')).find(el => {
          const text = String(el.getAttribute('aria-label') || el.textContent || '').toLowerCase();
          return text.includes('create');
        });
        if (!(create instanceof HTMLElement)) return { ok: false, reason: 'create_button_not_found' };
        create.click();
        return { ok: true };
      })()`
    );

    await sleep(900);

    const pickEvent = await executeJavascript(
      windowId,
      `(() => {
        const item = Array.from(document.querySelectorAll('[role="menuitem"]')).find(el => /^event$/i.test(String(el.textContent || '').trim()));
        if (!(item instanceof HTMLElement)) return { ok: false, reason: 'event_menu_item_not_found' };
        item.click();
        return { ok: true };
      })()`
    );

    await sleep(1500);

    const fill = await executeJavascript(
      windowId,
      `(() => {
        const title = document.querySelector('input[aria-label*="Add title"], input[placeholder*="Add title"], input[aria-label*="Title"]');
        const guests = document.querySelector('input[aria-label*="Add guests"], input[placeholder*="Add guests"], input[aria-label*="Guests"]');

        if (!(title instanceof HTMLInputElement)) return { ok: false, reason: 'title_input_not_found' };
        if (!(guests instanceof HTMLInputElement)) return { ok: false, reason: 'guests_input_not_found' };

        title.focus();
        title.value = ${JSON.stringify(eventTitle)};
        title.dispatchEvent(new Event('input', { bubbles: true }));
        title.dispatchEvent(new Event('change', { bubbles: true }));

        guests.focus();
        guests.value = ${JSON.stringify(BRIAN_EMAIL)};
        guests.dispatchEvent(new Event('input', { bubbles: true }));
        guests.dispatchEvent(new Event('change', { bubbles: true }));
        guests.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }));
        guests.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', bubbles: true }));

        return { ok: true };
      })()`
    );

    const guestOptionSelectors = [
      `[role="option"][data-hovercard-id*="${BRIAN_EMAIL}"]`,
      `[role="option"][email*="${BRIAN_EMAIL}"]`,
      '[role="option"]',
      '[role="menuitem"]',
    ];

    let pickGuest: { ok: boolean; selector?: string; errors?: string[] } = { ok: false };
    const guestErrors: string[] = [];

    for (const selector of guestOptionSelectors) {
      const clickResult = await clickSelector(windowId, selector);
      if (clickResult.ok) {
        pickGuest = { ok: true, selector };
        break;
      }
      guestErrors.push(`${selector}: ${clickResult.error || 'failed'}`);
    }

    if (!pickGuest.ok) {
      pickGuest = { ok: false, errors: guestErrors };
    }

    await sleep(1000);

    const saveSelectors = [
      'button[jsname="x8hlje"]',
      'button[aria-label="Save"]',
      'div[role="button"][aria-label="Save"]',
    ];
    let save: { ok: boolean; selector?: string; errors?: string[] } = { ok: false };
    const saveErrors: string[] = [];
    for (const selector of saveSelectors) {
      const clickResult = await clickSelector(windowId, selector);
      if (clickResult.ok) {
        save = { ok: true, selector };
        break;
      }
      saveErrors.push(`${selector}: ${clickResult.error || 'failed'}`);
    }
    if (!save.ok) {
      save = { ok: false, errors: saveErrors };
    }

    await sleep(2400);

    const createdCheck = await executeJavascript(
      windowId,
      `(() => {
        const text = String(document.body?.innerText || '');
        const statusLines = Array.from(document.querySelectorAll('[role="status"], [aria-live]'))
          .map(el => String(el.textContent || '').trim())
          .filter(Boolean);
        const statusBlob = statusLines.join(' ').toLowerCase();
        return {
          eventSaved:
            statusBlob.includes('event saved') ||
            statusBlob.includes('event created') ||
            statusBlob.includes('added to the event') ||
            statusBlob.includes('invitation sent') ||
            text.toLowerCase().includes('event saved') ||
            text.toLowerCase().includes('event created') ||
            text.toLowerCase().includes('added to the event') ||
            text.toLowerCase().includes('invitation sent'),
          noGuestWarning:
            statusBlob.includes('no guests added to the event') ||
            text.toLowerCase().includes('no guests added to the event'),
          eventTitle: ${JSON.stringify(eventTitle)},
          statusLines: statusLines.slice(0, 10),
        };
      })()`
    );

    const passed = Boolean(
      openCreate?.ok &&
      pickEvent?.ok &&
      fill?.ok &&
      pickGuest?.ok &&
      save?.ok &&
      createdCheck?.eventSaved &&
      !createdCheck?.noGuestWarning
    );

    return {
      name: caseName,
      passed,
      details: passed
        ? 'Created a Calendar event and invited Brian Laus'
        : 'Calendar browser flow failed',
      extra: {
        eventTitle,
        guestEmail: BRIAN_EMAIL,
        openCreate,
        pickEvent,
        fill,
        pickGuest,
        save,
        createdCheck,
      },
    };
  } catch (error) {
    return {
      name: caseName,
      passed: false,
      details: error instanceof Error ? error.message : String(error),
    };
  }
};

const runCosCase = async (
  cosSkillId: string,
  skillsById: Map<string, GlobalSkillRecord>
): Promise<CaseResult> => {
  const skill = skillsById.get(cosSkillId);
  if (!skill) {
    return {
      name: 'cos_open_case',
      passed: false,
      details: `AGLIT_E2E_COS_SKILL_ID not found in /skills: ${cosSkillId}`,
    };
  }

  const website = (skill.website || '').trim();
  if (!website) {
    return {
      name: 'cos_open_case',
      passed: false,
      details: `COS skill has no website for live navigation: ${skill.id}`,
    };
  }

  try {
    const targetUrl = /^https?:\/\//i.test(website) ? website : `https://${website}`;
    const nav = await navigate(targetUrl);
    await sleep(2000);

    const check = await executeJavascript(
      nav.windowId,
      `(() => {
        const href = String(location.href || '');
        return { href };
      })()`
    );

    const normalizedWebsite = website.replace(/^https?:\/\//i, '');
    const passed =
      typeof check?.href === 'string' &&
      (check.href.includes(normalizedWebsite) || check.href.includes(new URL(targetUrl).hostname));

    return {
      name: 'cos_open_case',
      passed,
      details: passed
        ? `Opened COS skill website: ${targetUrl}`
        : `COS navigation did not land on expected domain: ${targetUrl}`,
      extra: { skillId: skill.id, website: skill.website, href: check?.href },
    };
  } catch (error) {
    return {
      name: 'cos_open_case',
      passed: false,
      details: error instanceof Error ? error.message : String(error),
    };
  }
};

const safeCleanup = async (): Promise<void> => {
  await Promise.race([harness.cleanup().catch(() => undefined), sleep(5000)]);
};

const runCaseWithRetry = async (
  fn: () => Promise<CaseResult>,
  maxAttempts = 2
): Promise<CaseResult> => {
  let last: CaseResult | null = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const result = await fn();
    if (result.passed) {
      return {
        ...result,
        extra: {
          ...(result.extra || {}),
          attempts: attempt,
        },
      };
    }

    last = result;
    const timedOut = /timed out/i.test(result.details);
    if (!timedOut || attempt === maxAttempts) {
      return {
        ...result,
        extra: {
          ...(result.extra || {}),
          attempts: attempt,
        },
      };
    }

    await sleep(1200);
  }

  return (
    last || {
      name: 'unknown_case',
      passed: false,
      details: 'Case did not execute',
    }
  );
};

async function main(): Promise<void> {
  const available = await harness.ensureServerAvailable({ throwOnFailure: true });
  if (!available) {
    throw new Error('Desktop API server is unavailable');
  }

  const skillsResponse = await requestJson<SkillsListResponse>(harness.baseUrl, '/skills');
  const skills = skillsResponse.skills || [];
  const byId = new Map(skills.map(skill => [skill.id, skill]));

  const gmailSkill = byId.get('seed_custom_web_gmail');
  const calendarSkill = byId.get('seed_custom_web_google_calendar');

  if (!gmailSkill) {
    throw new Error('Seeded Gmail skill not found: seed_custom_web_gmail');
  }
  if (!calendarSkill) {
    throw new Error('Seeded Google Calendar skill not found: seed_custom_web_google_calendar');
  }

  assertSkillHasActions(
    gmailSkill,
    ['list_messages', 'search_messages', 'compose_email', 'send_email'],
    'Gmail'
  );

  assertSkillHasActions(
    calendarSkill,
    ['list_events', 'create_event', 'invite_attendees', 'send_invite'],
    'Google Calendar'
  );

  const results: CaseResult[] = [];

  if (!ONLY_CASE || ONLY_CASE === 'gmail' || ONLY_CASE === 'all') {
    results.push(await runCaseWithRetry(runGmailBrowserCase));
  }

  if (!ONLY_CASE || ONLY_CASE === 'calendar' || ONLY_CASE === 'all') {
    results.push(await runCaseWithRetry(runCalendarBrowserCase));
  }

  const cosSkillId = (process.env.AGLIT_E2E_COS_SKILL_ID || '').trim();
  if (!ONLY_CASE || ONLY_CASE === 'cos' || ONLY_CASE === 'all') {
    if (cosSkillId) {
      results.push(await runCosCase(cosSkillId, byId));
    } else {
      results.push({
        name: 'cos_open_case',
        passed: true,
        details: 'Skipped (set AGLIT_E2E_COS_SKILL_ID to run COS website check).',
      });
    }
  }

  const failed = results.filter(result => !result.passed);

  console.log(
    JSON.stringify(
      {
        success: failed.length === 0,
        gmailSkillId: gmailSkill.id,
        calendarSkillId: calendarSkill.id,
        cosSkillId: cosSkillId || null,
        results,
      },
      null,
      2
    )
  );

  if (failed.length > 0) {
    process.exit(1);
  }
}

main()
  .catch(async error => {
    console.error(
      JSON.stringify(
        {
          success: false,
          error: error instanceof Error ? error.message : String(error),
        },
        null,
        2
      )
    );
    await safeCleanup();
    process.exit(1);
  })
  .finally(async () => {
    await safeCleanup();
  });
