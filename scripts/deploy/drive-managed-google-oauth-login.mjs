#!/usr/bin/env node

import crypto from 'node:crypto';
import {createRequire} from 'node:module';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const args = process.argv.slice(2);

const readOption = (name, fallback = '') => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] ?? fallback : fallback;
};

const hasFlag = name => args.includes(name);

const usage = () => `Usage:
  drive-managed-google-oauth-login.mjs --email <email> --scopes <scope[,scope...]> [--window-id <id>] [--tab-id <id>]

Options:
  --email <email>             Google account to sign in with.
  --website <website>         p1_passwords website key. Defaults to google.
  --scopes <scope[,scope...]> OAuth scopes to request.
  --api-base <url>            Desktop local API base. Defaults to http://127.0.0.1:49117.
  --employee-id <id>             Agent used for tool execution. Defaults to root-agent.
  --session-id <id>           Tool session id. Defaults to managed-google-oauth-login.
  --window-id <id>            Reuse a browser window id.
  --tab-id <id>               Reuse a browser tab id.
  --logout-google             Visit Google logout before opening OAuth.
  --json                      Print JSON only.
`;

if (hasFlag('--help')) {
  console.log(usage());
  process.exit(0);
}

const email = readOption('--email').trim().toLowerCase();
const website = readOption('--website', 'google').trim();
const apiBase = readOption('--api-base', 'http://127.0.0.1:49117').replace(/\/+$/, '');
const employeeId = readOption('--employee-id', 'root-agent').trim();
const sessionId = readOption('--session-id', 'managed-google-oauth-login').trim();
let windowId = readOption('--window-id').trim() || undefined;
const tabIdRaw = readOption('--tab-id').trim();
let tabId = tabIdRaw ? Number(tabIdRaw) : undefined;
const logoutGoogle = hasFlag('--logout-google');
const jsonOnly = hasFlag('--json');
const scopes = readOption('--scopes')
  .split(',')
  .map(scope => scope.trim())
  .filter(Boolean);

if (!email || !email.includes('@')) {
  throw new Error('--email is required.');
}

if (scopes.length === 0) {
  throw new Error('--scopes is required.');
}

const userData =
  process.env.AGLIT_USER_DATA_PATH ||
  (process.platform === 'darwin'
    ? path.join(os.homedir(), 'Library', 'Application Support', 'Aglit AI')
    : process.platform === 'win32'
      ? path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'Aglit AI')
      : path.join(os.homedir(), '.config', 'Aglit AI'));

const ipcConfigPath =
  process.env.AGLIT_SDK_IPC_CONFIG_PATH || path.join(userData, 'ipc', 'sdk-ipc.json');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const httpGetJson = url =>
  new Promise((resolve, reject) => {
    http
      .get(url, response => {
        let body = '';
        response.on('data', chunk => {
          body += chunk;
        });
        response.on('end', () => {
          try {
            resolve(JSON.parse(body));
          } catch (error) {
            reject(new Error(`Expected JSON from ${url}: ${body.slice(0, 500)}`));
          }
        });
      })
      .on('error', reject);
  });

class IpcClient {
  constructor(configPath) {
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    this.config = config;
    this.socket = net.createConnection(config.endpoint);
    this.socket.setEncoding('utf8');
    this.buffer = '';
    this.pending = new Map();
    this.ready = new Promise((resolve, reject) => {
      this.resolveReady = resolve;
      this.rejectReady = reject;
    });
    this.socket.on('connect', () => {
      this.socket.write(`${JSON.stringify({ type: 'handshake', token: config.token })}\n`);
    });
    this.socket.on('data', chunk => this.handleData(chunk));
    this.socket.on('error', error => this.rejectReady(error));
  }

  handleData(chunk) {
    this.buffer += chunk;
    let newlineIndex;
    while ((newlineIndex = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, newlineIndex).trim();
      this.buffer = this.buffer.slice(newlineIndex + 1);
      if (!line) {
        continue;
      }
      const message = JSON.parse(line);
      if (message.type === 'handshake') {
        if (message.ok) {
          this.resolveReady();
        } else {
          this.rejectReady(new Error(message.error || 'IPC handshake failed'));
        }
        continue;
      }
      const pending = this.pending.get(String(message.id));
      if (!pending) {
        continue;
      }
      this.pending.delete(String(message.id));
      clearTimeout(pending.timer);
      if (message.ok === false) {
        pending.reject(new Error(message.error || 'IPC request failed'));
      } else {
        pending.resolve(message.result);
      }
    }
  }

  async call(request, timeoutMs = 120_000) {
    await this.ready;
    const id = crypto.randomUUID();
    this.socket.write(`${JSON.stringify({ id, request })}\n`);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`IPC timeout after ${timeoutMs}ms`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
    });
  }

  close() {
    this.socket.destroy();
  }
}

const toolText = response =>
  Array.isArray(response?.result?.content)
    ? response.result.content.map(chunk => chunk.text || '').join('\n')
    : '';

const toolMeta = response => ({...response?.result?._meta,...response?.result?.structuredContent});

const parseCredentialText = text => {
  const firstLine = String(text || '').split('\n')[0]?.trim() || '';
  if (!firstLine.startsWith('{')) {
    return {};
  }
  try {
    return JSON.parse(firstLine);
  } catch {
    return {};
  }
};

const findBrowserTarget = value => {
  if (!value || typeof value !== 'object') {
    return {};
  }
  const candidates = [
    value,
    value.result,
    value._meta,
    value._meta?.result,
    value._meta?.structuredResponse,
    value._meta?.structuredResponse?.result,
    value.result?._meta,
    value.result?._meta?.result,
    value.result?._meta?.structuredResponse,
    value.result?._meta?.structuredResponse?.result,
  ].filter(Boolean);

  for (const candidate of candidates) {
    const nextWindowId =
      typeof candidate.windowId === 'string' && candidate.windowId.trim()
        ? candidate.windowId.trim()
        : undefined;
    const nextTabId =
      Number.isFinite(candidate.tabId)
        ? Number(candidate.tabId)
        : Number.isFinite(Number(candidate.tabId))
          ? Number(candidate.tabId)
          : undefined;
    if (nextWindowId || Number.isFinite(nextTabId)) {
      return { windowId: nextWindowId, tabId: nextTabId };
    }
  }
  return {};
};

const rememberBrowserTarget = response => {
  const target = findBrowserTarget(response);
  if (target.windowId) {
    windowId = target.windowId;
  }
  if (Number.isFinite(target.tabId)) {
    tabId = target.tabId;
  }
};

const makeToolCaller = client => {
 const raw = async (name, toolArgs, reason, timeoutMs = 120_000) => {
  const body = {
    jsonrpc: '2.0',
    id: `tool-${Date.now()}-${Math.random().toString(16).slice(2)}`,
    params: {
      name,
      arguments: {
        ...toolArgs,
        x_aglit_ai_tool_reason: reason,
      },
    },
    context: {
      employeeId,
      sessionId,
      ...(windowId ? { windowId } : {}),
      ...(Number.isFinite(tabId) ? { tabId } : {}),
    },
    _meta: {
      sessionId,
      stream: false,
    },
  };
  const response = await client.call(
    { method: 'POST', path: `/agents/${encodeURIComponent(employeeId)}/tools/execute`, body },
    timeoutMs
  );
  if (response?.result?.isError) {
    throw new Error(`Tool ${name} failed: ${toolText(response).slice(0, 800)}`);
  }
  if (name === 'p1_codex_browser') {
    rememberBrowserTarget(response);
  }
  return response;
 };
 return async (name, args, reason, timeoutMs = 120_000) => {
  if (name !== 'p1_codex_browser') return raw(name,args,reason,timeoutMs);
  const sdk = createRequire(import.meta.url)('../../packages/sdk/dist');
  const adapted = await sdk.adaptNativeControl({toolName:name,args,reason,employeeId,sessionId,timeoutMs},
    request => raw(request.toolName,request.args,request.reason,timeoutMs), sdk.unwrapNativeControlResult);
  const result = sdk.unwrapNativeControlResult(adapted);
  const response = {result};
  rememberBrowserTarget(response);
  return response;
 };
};

const inspectPage = async tool => {
  const script = `(() => {
    const controls = [...document.querySelectorAll('input,button,div[role=button],div[role=link],a')]
      .slice(0, 120)
      .map((element, index) => {
        const rect = element.getBoundingClientRect();
        return {
          index,
          tag: element.tagName,
          type: element.getAttribute('type'),
          name: element.getAttribute('name'),
          id: element.id,
          role: element.getAttribute('role'),
          aria: element.getAttribute('aria-label'),
          text: (element.innerText || element.value || element.getAttribute('data-email') || '').trim().slice(0, 160),
          x: Math.round(rect.left + rect.width / 2),
          y: Math.round(rect.top + rect.height / 2),
          viewportWidth: Math.max(window.innerWidth || 0, document.documentElement?.clientWidth || 0),
          viewportHeight: Math.max(window.innerHeight || 0, document.documentElement?.clientHeight || 0),
          visible: rect.width > 0 && rect.height > 0,
        };
      });
    return {
      url: location.href,
      title: document.title,
      body: document.body.innerText.slice(0, 2500),
      lower: document.body.innerText.toLowerCase(),
      controls,
    };
  })()`;
  const response = await tool(
    'p1_codex_browser',
    { action: 'execute_javascript', windowId, tabId, code: script },
    'Inspect Google OAuth page for Miki login'
  );
  const meta = toolMeta(response);
  return meta.returnValue || meta.structuredResponse?.result || meta;
};

const clickVisibleText = async (tool, labels) => {
  const page = await inspectPage(tool);
  const lowerLabels = labels.map(label => label.toLowerCase());
  const target = page.controls?.find(control => {
    const text = String(control.text || control.aria || '').trim().toLowerCase();
    return control.visible && lowerLabels.some(label => text.includes(label));
  });
  if (!target || !Number.isFinite(target.x) || !Number.isFinite(target.y)) {
    return {
      ok: false,
      visibleControls: page.controls
        ?.filter(control => control.visible)
        .map(control => String(control.text || control.aria || '').trim())
        .filter(Boolean)
      .slice(0, 30),
    };
  }
  const clickedByDom = await tool(
    'p1_codex_browser',
    {
      action: 'execute_javascript',
      windowId,
      tabId,
      code: `(() => {
        const labels = ${JSON.stringify(lowerLabels)};
        const controls = [...document.querySelectorAll('input,button,div[role=button],div[role=link],a')];
        const target = controls.find(element => {
          const rect = element.getBoundingClientRect();
          const visible = rect.width > 0 && rect.height > 0;
          const text = String(element.innerText || element.value || element.getAttribute('aria-label') || element.getAttribute('data-email') || '').trim().toLowerCase();
          return visible && labels.some(label => text.includes(label));
        });
        if (!target) return { ok: false };
        target.scrollIntoView({ block: 'center', inline: 'center' });
        target.click();
        return { ok: true, text: String(target.innerText || target.value || target.getAttribute('aria-label') || '').trim() };
      })()`,
    },
    `Click Google OAuth control by DOM: ${labels.join(' / ')}`
  );
  const domMeta = toolMeta(clickedByDom);
  const domResult = domMeta.returnValue || domMeta.structuredResponse?.result || domMeta;
  if (domResult?.ok) {
    return { ok: true, label: domResult.text || target.text || target.aria || labels[0] };
  }

  const clickY = Math.max(1, Math.min(target.y, Math.max(1, target.viewportHeight - 1)));
  const clickX = Math.max(1, Math.min(target.x, Math.max(1, target.viewportWidth - 1)));
  await tool(
    'p1_codex_browser',
    {
      action: 'click',
      windowId,
      tabId,
      x: clickX,
      y: clickY,
      screenshotWidth: target.viewportWidth,
      screenshotHeight: target.viewportHeight,
      clickType: 'left',
    },
    `Click Google OAuth control: ${labels.join(' / ')}`
  );
  return { ok: true, label: target.text || target.aria || labels[0] };
};

const waitFor = async (tool, predicate, label, timeoutMs = 45_000) => {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    last = await inspectPage(tool);
    if (predicate(last)) {
      return last;
    }
    await sleep(1500);
  }
  throw new Error(
    `Timed out waiting for ${label}. Last page: ${last?.title || ''} ${last?.url || ''} ${String(
      last?.body || ''
    ).slice(0, 500)}`
  );
};

const typeText = async (tool, selector, text, submit, reason) => {
  await tool(
    'p1_codex_browser',
    {
      action: 'type_text',
      windowId,
      tabId,
      selector,
      text,
      clear_before_type: true,
      submit,
    },
    reason
  );
};

const main = async () => {
  const client = new IpcClient(ipcConfigPath);
  const tool = makeToolCaller(client);
  const steps = [];

  const credentialResponse = await tool(
    'p1_passwords',
    { website, username: email },
    `Retrieve ${email} credential from managed device store`
  );
  const credentialMeta = toolMeta(credentialResponse);
  const credentialText = parseCredentialText(toolText(credentialResponse));
  const password = credentialMeta.password || credentialMeta.result?.password || credentialText.password;
  const credentialOk =
    credentialMeta.success === true ||
    credentialMeta.result?.success === true ||
    credentialText.success === true;
  if (!credentialOk || !password) {
    throw new Error(`Credential for ${email} was not available from p1_passwords.`);
  }
  steps.push({ step: 'credential_lookup', ok: true, username: email });

  if (logoutGoogle) {
    await tool(
      'p1_codex_browser',
      {
        action: 'navigate',
        url: 'https://accounts.google.com/Logout?continue=https%3A%2F%2Faccounts.google.com%2F',
        runtime: 'chrome',
        browserType: 'chrome',
        windowId,
        tabId,
        openInBackground: false,
        background: false,
        active: true,
        timeout_ms: 60_000,
      },
      'Logout existing Google browser account before Miki OAuth'
    );
    steps.push({ step: 'google_logout', ok: true });
    await sleep(4000);
  }

  const scopeParam = encodeURIComponent(scopes.join(','));
  const auth = await httpGetJson(`${apiBase}/oauth/google/auth-url?scopes=${scopeParam}`);
  if (!auth.authUrl) {
    throw new Error('Desktop runtime did not return a Google OAuth URL.');
  }
  await tool(
    'p1_codex_browser',
    {
      action: 'navigate',
      url: auth.authUrl,
      runtime: 'chrome',
      browserType: 'chrome',
      windowId,
      tabId,
      openInBackground: false,
      background: false,
      active: true,
      timeout_ms: 60_000,
    },
    `Open Google OAuth URL for ${email}`
  );
  steps.push({ step: 'oauth_url_opened', ok: true });

  let page = await waitFor(
    tool,
    current => /sign in|choose an account|email|couldn.t sign|verify/i.test(current.body || current.title || ''),
    'Google sign-in page'
  );

  if ((page.body || '').includes('allen@aglit.ai')) {
    const clicked = await clickVisibleText(tool, ['Use another account']);
    steps.push({ step: 'use_another_account', ok: Boolean(clicked.ok) });
    await sleep(2000);
    page = await inspectPage(tool);
  }

  if (/couldn.t sign|captcha|unusual traffic/i.test(page.lower || '')) {
    throw new Error(`Google blocked sign-in before email entry: ${page.body.slice(0, 700)}`);
  }
  if (/2-step|verify it.s you|verification code|passkey|captcha/i.test(page.lower || '')) {
    throw new Error(`Google requires external verification before email entry: ${page.body.slice(0, 700)}`);
  }

  if (
    (page.lower || '').includes('email or phone') ||
    page.controls?.some(control => control.name === 'identifier' || control.type === 'email')
  ) {
    await typeText(
      tool,
      'input[type="email"], input[name="identifier"]',
      email,
      true,
      `Enter Google email for ${email}`
    );
    steps.push({ step: 'email_submitted', ok: true });
  }

  page = await waitFor(
    tool,
    current => /password|couldn.t sign|verify|2-step|captcha|welcome|choose an account|continue/i.test(
      current.body || current.title || ''
    ),
    'password or consent page',
    60_000
  );

  if (/couldn.t sign|captcha|unusual traffic/i.test(page.lower || '')) {
    throw new Error(`Google blocked sign-in after email entry: ${page.body.slice(0, 900)}`);
  }

  if (
    (page.lower || '').includes('enter your password') ||
    page.controls?.some(control => control.name === 'Passwd' || control.type === 'password')
  ) {
    await typeText(
      tool,
      'input[type="password"], input[name="Passwd"]',
      password,
      true,
      `Enter Google password for ${email}`
    );
    steps.push({ step: 'password_submitted', ok: true });
  }

  for (let attempt = 0; attempt < 14; attempt += 1) {
    await sleep(2500);
    page = await inspectPage(tool);
    const lower = page.lower || '';
    if ((page.url || '').includes('/oauth/google/callback') || (page.url || '').startsWith(apiBase)) {
      break;
    }
    if (/2-step|verify it.s you|verification code|passkey|captcha|couldn.t sign|unusual traffic/i.test(lower)) {
      throw new Error(`Google requires external verification or blocked login: ${page.body.slice(0, 1000)}`);
    }
    if (lower.includes('advanced')) {
      const clicked = await clickVisibleText(tool, ['Advanced']);
      steps.push({ step: 'advanced_clicked', ok: Boolean(clicked.ok) });
      continue;
    }
    if (lower.includes('go to aglit') || lower.includes('continue to aglit')) {
      const clicked = await clickVisibleText(tool, ['Go to Aglit', 'Continue to Aglit']);
      steps.push({ step: 'unverified_app_continue', ok: Boolean(clicked.ok) });
      continue;
    }
    const hasCheckboxes = page.controls?.some(
      control =>
        control.type === 'checkbox' ||
        String(control.aria || '').toLowerCase().includes('select all') ||
        String(control.text || '').toLowerCase().includes('select all')
    );
    if (hasCheckboxes) {
      await tool(
        'p1_codex_browser',
        {
          action: 'execute_javascript',
          windowId,
          tabId,
          code: `[...document.querySelectorAll('input[type=checkbox]')].forEach(element => { if (!element.checked) element.click(); }); 'checked';`,
        },
        'Check Google OAuth permission boxes'
      );
      steps.push({ step: 'permission_checkboxes_checked', ok: true });
      continue;
    }
    if (/continue|allow|next/.test(lower)) {
      const clicked = await clickVisibleText(tool, ['Continue', 'Allow', 'Next']);
      steps.push({ step: 'continue_clicked', ok: Boolean(clicked.ok) });
    }
  }

  await sleep(3000);
  const finalPage = await inspectPage(tool);
  client.close();
  return {
    ok: true,
    email,
    steps,
    finalPage: {
      title: finalPage.title,
      url: String(finalPage.url || '').slice(0, 220),
      body: String(finalPage.body || '').slice(0, 1200),
      hasMikiEmail: String(finalPage.body || '').includes(email),
      hasDemoaglitEmail: String(finalPage.body || '').includes('allen@aglit.ai'),
    },
  };
};

main()
  .then(result => {
    console.log(JSON.stringify(result, null, 2));
  })
  .catch(error => {
    const result = { ok: false, error: error instanceof Error ? error.message : String(error) };
    if (jsonOnly) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.error(JSON.stringify(result, null, 2));
    }
    process.exit(1);
  });
