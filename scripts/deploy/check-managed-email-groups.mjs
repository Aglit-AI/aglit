#!/usr/bin/env node

import { execFileSync, execSync } from 'child_process';
import { createHash } from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const MANAGED_DEVICE_REGISTRY_PATH = path.join(
  REPO_ROOT,
  'packages',
  'public-api',
  'src',
  'worker',
  'managed-device-registry.json'
);
const GENERATED_WORKSPACES_PATH = path.join(
  REPO_ROOT,
  'packages',
  'public-api',
  'src',
  'worker',
  'generated-enterprise-workspaces.json'
);
const ENTERPRISE_WORKSPACES_DIR = path.join(
  REPO_ROOT,
  'packages',
  'enterprise-workspace',
  'src',
  'workspaces'
);

const DEFAULT_REQUIRED_MEMBER = 'allen@aglit.ai';
const DEFAULT_EMAIL_DOMAIN = 'aglit.ai';
const REQUIRED_SETTINGS_SCOPE = 'https://www.googleapis.com/auth/apps.groups.settings';
const REQUIRED_DIRECTORY_SCOPES = [
  'https://www.googleapis.com/auth/admin.directory.group.readonly',
  'https://www.googleapis.com/auth/admin.directory.group.member.readonly',
];
const REQUIRED_SCOPES = [...REQUIRED_DIRECTORY_SCOPES, REQUIRED_SETTINGS_SCOPE];

const args = process.argv.slice(2);
const hasFlag = flag => args.includes(flag);
const getArgValue = flag => {
  const index = args.indexOf(flag);
  if (index < 0) return null;
  const value = args[index + 1];
  return value && !value.startsWith('--') ? value : null;
};

const jsonOutput = hasFlag('--json');
const checkMode = (
  getArgValue('--mode') ||
  process.env.AGLIT_MANAGED_EMAIL_GROUP_CHECK_MODE ||
  'delivery'
)
  .trim()
  .toLowerCase();
const strictAuth = hasFlag('--strict-auth') || process.env.AGLIT_MANAGED_EMAIL_GROUP_STRICT === '1';
const requiredMember = (
  getArgValue('--required-member') ||
  process.env.AGLIT_MANAGED_EMAIL_GROUP_REQUIRED_MEMBER ||
  DEFAULT_REQUIRED_MEMBER
)
  .trim()
  .toLowerCase();
const emailDomain = (
  getArgValue('--email-domain') ||
  process.env.AGLIT_MANAGED_EMAIL_GROUP_DOMAIN ||
  DEFAULT_EMAIL_DOMAIN
)
  .trim()
  .toLowerCase();
const managedDeviceId = getArgValue('--managed-device');
const managedHostId = getArgValue('--managed-host');
const managedOs = getArgValue('--os');
const managedTags = (getArgValue('--tags') || '')
  .split(',')
  .map(value => value.trim())
  .filter(Boolean);
const deliveryTimeoutMs = Number.parseInt(
  process.env.AGLIT_EMAIL_GROUP_SMOKE_TIMEOUT_MS || '120000',
  10
);
const deliveryPollMs = Number.parseInt(
  process.env.AGLIT_EMAIL_GROUP_SMOKE_POLL_MS || '10000',
  10
);

const log = (...parts) => {
  if (!jsonOutput) {
    console.log(...parts);
  }
};
const warn = (...parts) => {
  if (!jsonOutput) {
    console.warn(...parts);
  }
};

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function normalizeTags(rawTags) {
  return Array.isArray(rawTags)
    ? rawTags.map(value => String(value || '').trim()).filter(Boolean)
    : [];
}

function toEmailLocalPart(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '.')
    .replace(/^\.+|\.+$/g, '')
    .replace(/\.+/g, '.');
}

function walkFiles(rootDir, predicate, files = []) {
  if (!fs.existsSync(rootDir)) {
    return files;
  }
  for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
    const fullPath = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(fullPath, predicate, files);
    } else if (predicate(fullPath)) {
      files.push(fullPath);
    }
  }
  return files;
}

function extractStringLiteral(text, propertyName) {
  const pattern = new RegExp(`${propertyName}:\\s*['"]([^'"]+)['"]`);
  return text.match(pattern)?.[1] || null;
}

function buildPinnedWorkspaceId(workspaceSlug, companyId, explicitWorkspaceId = '') {
  const normalizedExplicitWorkspaceId = explicitWorkspaceId.trim();
  if (normalizedExplicitWorkspaceId) {
    return normalizedExplicitWorkspaceId;
  }
  return createHash('sha256')
    .update(`enterprise-workspace:${workspaceSlug.trim().toLowerCase()}:${companyId.trim().toLowerCase()}`)
    .digest('hex')
    .slice(0, 32);
}

function extractPinnedWorkspaceId(text) {
  const match = text.match(
    /workspaceId:\s*buildPinnedWorkspaceId\(\s*['"]([^'"]+)['"]\s*,\s*['"]([^'"]+)['"](?:\s*,\s*['"]([0-9a-f]{32})['"])?/s
  );
  if (!match) {
    return null;
  }
  return buildPinnedWorkspaceId(match[1], match[2], match[3] || '');
}

function collectWorkspaceEmailManifests() {
  const manifests = new Map();
  const generatedWorkspaces = fs.existsSync(GENERATED_WORKSPACES_PATH)
    ? readJson(GENERATED_WORKSPACES_PATH).workspaces || []
    : [];
  const generatedBySlug = new Map(
    Object.values(generatedWorkspaces)
      .filter(workspace => workspace?.slug)
      .map(workspace => [workspace.slug, workspace])
  );
  const manifestFiles = walkFiles(
    ENTERPRISE_WORKSPACES_DIR,
    filePath => path.basename(filePath) === 'manifest.ts'
  );

  for (const manifestPath of manifestFiles) {
    const text = fs.readFileSync(manifestPath, 'utf8');
    if (!text.includes('withDefaultEnterpriseAgentEmailTasks')) {
      continue;
    }

    const slug = extractStringLiteral(text, 'slug') || path.basename(path.dirname(manifestPath));
    const generatedWorkspace = generatedBySlug.get(slug);
    const workspaceId =
      extractPinnedWorkspaceId(text) ||
      extractStringLiteral(text, 'workspaceId') ||
      generatedWorkspace?.workspaceId;
    const primaryAssistantName = extractStringLiteral(text, 'primaryAssistantName');
    const companyId = extractStringLiteral(text, 'companyId');
    const companyName = extractStringLiteral(text, 'companyName') || companyId;

    if (!workspaceId || !primaryAssistantName || !companyId) {
      continue;
    }

    manifests.set(workspaceId, {
      workspaceId,
      slug,
      companyId,
      companyName,
      primaryAssistantName,
      source: path.relative(REPO_ROOT, manifestPath),
    });
  }

  if (generatedWorkspaces.length > 0) {
    for (const workspace of Object.values(generatedWorkspaces)) {
      const hasGeneratedEmailTrigger = (workspace.bootstrapResources?.tasks || []).some(task =>
        String(task?.id || '').endsWith('-email-trigger')
      );
      if (!hasGeneratedEmailTrigger || manifests.has(workspace.workspaceId)) {
        continue;
      }
      manifests.set(workspace.workspaceId, {
        workspaceId: workspace.workspaceId,
        slug: workspace.slug,
        companyId: workspace.companyId,
        companyName: workspace.companyName,
        primaryAssistantName: workspace.primaryAssistantName,
        source: path.relative(REPO_ROOT, GENERATED_WORKSPACES_PATH),
      });
    }
  }

  return manifests;
}

function readTargetDevices() {
  const registry = readJson(MANAGED_DEVICE_REGISTRY_PATH);
  if (!Array.isArray(registry)) {
    throw new Error(`Managed device registry must be an array: ${MANAGED_DEVICE_REGISTRY_PATH}`);
  }

  let devices = registry.filter(
    device => device?.rolloutEnabled === true && device?.emailTaskTriggers?.enabled === true
  );
  if (managedOs) {
    devices = devices.filter(device => device.platform === managedOs);
  }
  if (managedDeviceId) {
    devices = devices.filter(device => device.deviceId === managedDeviceId);
  }
  if (managedHostId) {
    devices = devices.filter(
      device => device.dns === managedHostId || device.hostId === managedHostId
    );
  }
  if (managedTags.length > 0) {
    devices = devices.filter(device => {
      const tags = normalizeTags(device.tags);
      return managedTags.every(tag => tags.includes(tag));
    });
  }
  return devices;
}

function collectExpectedGroups() {
  const manifests = collectWorkspaceEmailManifests();
  const devices = readTargetDevices();
  const groups = new Map();
  const skippedWorkspaces = [];

  for (const device of devices) {
    for (const workspace of device.workspaces || []) {
      const manifest =
        manifests.get(workspace.workspaceId) ||
        (workspace.primaryAssistantName
          ? {
              workspaceId: workspace.workspaceId,
              slug: workspace.slug,
              companyId: workspace.companyId,
              companyName: workspace.companyName,
              primaryAssistantName: workspace.primaryAssistantName,
              source: path.relative(REPO_ROOT, MANAGED_DEVICE_REGISTRY_PATH),
            }
          : null);
      if (!manifest) {
        skippedWorkspaces.push({
          deviceId: device.deviceId,
          deviceName: device.deviceName,
          workspaceId: workspace.workspaceId,
          slug: workspace.slug,
          reason: 'no default enterprise email trigger manifest',
        });
        continue;
      }
      if (manifest.companyId === 'aglit.ai' && manifest.primaryAssistantName === 'Lucas') {
        skippedWorkspaces.push({
          deviceId: device.deviceId,
          deviceName: device.deviceName,
          workspaceId: workspace.workspaceId,
          slug: workspace.slug,
          reason: 'internal Aglit workspace has no primary assistant email trigger',
        });
        continue;
      }
      const localPart = toEmailLocalPart(manifest.primaryAssistantName);
      if (!localPart) {
        skippedWorkspaces.push({
          deviceId: device.deviceId,
          deviceName: device.deviceName,
          workspaceId: workspace.workspaceId,
          slug: workspace.slug,
          reason: 'primary assistant name does not produce an email local part',
        });
        continue;
      }
      const email = `${localPart}@${emailDomain}`;
      const existing = groups.get(email) || {
        email,
        requiredMember,
        primaryAssistantName: manifest.primaryAssistantName,
        companyId: manifest.companyId,
        companyName: manifest.companyName,
        source: manifest.source,
        devices: [],
      };
      existing.devices.push({
        deviceId: device.deviceId,
        deviceName: device.deviceName,
        workspaceId: workspace.workspaceId,
        workspaceSlug: workspace.slug || manifest.slug,
      });
      groups.set(email, existing);
    }
  }

  return {
    groups: Array.from(groups.values()).sort((a, b) => a.email.localeCompare(b.email)),
    skippedWorkspaces,
    deviceCount: devices.length,
  };
}

function runTokenCommand(command) {
  const output = execSync(command, {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    shell: true,
  }).trim();
  return output || null;
}

function resolveAccessToken({ envTokenNames, envCommandNames, useGcloudFallback = false }) {
  const envToken = envTokenNames.map(name => process.env[name]).find(value => value?.trim());
  if (envToken?.trim()) {
    return { token: envToken.trim(), source: 'env' };
  }

  const tokenCommand = envCommandNames.map(name => process.env[name]).find(value => value?.trim()) || '';
  if (tokenCommand.trim()) {
    const token = runTokenCommand(tokenCommand);
    if (token) {
      return { token, source: 'token command' };
    }
  }

  if (!useGcloudFallback) {
    return null;
  }

  const gcloudCandidates = [
    ['gcloud', ['auth', 'application-default', 'print-access-token']],
    ['gcloud', ['auth', 'print-access-token']],
  ];
  for (const [command, commandArgs] of gcloudCandidates) {
    try {
      const token = execFileSync(command, commandArgs, {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
      if (token) {
        return { token, source: `${command} ${commandArgs.join(' ')}` };
      }
    } catch {
      // Try the next token source.
    }
  }

  return null;
}

function resolveAdminAccessToken() {
  return resolveAccessToken({
    envTokenNames: ['AGLIT_GOOGLE_ADMIN_ACCESS_TOKEN', 'GOOGLE_ADMIN_ACCESS_TOKEN'],
    envCommandNames: ['AGLIT_GOOGLE_ADMIN_TOKEN_COMMAND', 'GOOGLE_ADMIN_TOKEN_COMMAND'],
    useGcloudFallback: true,
  });
}

function resolveGmailSendAccessToken() {
  return resolveAccessToken({
    envTokenNames: [
      'AGLIT_EMAIL_GROUP_SMOKE_SEND_ACCESS_TOKEN',
      'AGLIT_EMAIL_GROUP_SMOKE_ACCESS_TOKEN',
    ],
    envCommandNames: [
      'AGLIT_EMAIL_GROUP_SMOKE_SEND_TOKEN_COMMAND',
      'AGLIT_EMAIL_GROUP_SMOKE_TOKEN_COMMAND',
    ],
  });
}

function resolveGmailInboxAccessToken() {
  return resolveAccessToken({
    envTokenNames: [
      'AGLIT_EMAIL_GROUP_SMOKE_INBOX_ACCESS_TOKEN',
      'AGLIT_EMAIL_GROUP_SMOKE_ACCESS_TOKEN',
    ],
    envCommandNames: [
      'AGLIT_EMAIL_GROUP_SMOKE_INBOX_TOKEN_COMMAND',
      'AGLIT_EMAIL_GROUP_SMOKE_TOKEN_COMMAND',
    ],
  });
}

async function readApiJson(url, token) {
  const response = await fetch(url, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
    },
  });
  const text = await response.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = { raw: text };
  }
  return { ok: response.ok, status: response.status, body };
}

function base64UrlEncode(value) {
  return Buffer.from(value)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function decodeBase64Url(value) {
  if (!value) {
    return '';
  }
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  return Buffer.from(normalized, 'base64').toString('utf8');
}

function extractPayloadText(payload) {
  if (!payload || typeof payload !== 'object') {
    return '';
  }
  const mimeType = String(payload.mimeType || '');
  const data = payload.body?.data;
  if (data && (mimeType.startsWith('text/plain') || mimeType.startsWith('text/html'))) {
    return decodeBase64Url(data);
  }
  return (payload.parts || []).map(part => extractPayloadText(part)).join('\n');
}

function extractHeaders(payload) {
  const headers = {};
  for (const header of payload?.headers || []) {
    if (header?.name) {
      headers[String(header.name).toLowerCase()] = String(header.value || '');
    }
  }
  return headers;
}

async function gmailJson(url, token, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {}),
    },
  });
  const text = await response.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = { raw: text };
  }
  return { ok: response.ok, status: response.status, body };
}

async function gmailProfile(token) {
  return gmailJson('https://gmail.googleapis.com/gmail/v1/users/me/profile', token);
}

async function sendGmailProbe({ token, to, subject, body }) {
  const raw = [
    `To: ${to}`,
    `Subject: ${subject}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'X-Aglit-Managed-Email-Group-Smoke: 1',
    '',
    body,
  ].join('\r\n');
  return gmailJson('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', token, {
    method: 'POST',
    body: JSON.stringify({ raw: base64UrlEncode(raw) }),
  });
}

async function searchGmailMessages({ token, query }) {
  const url = new URL('https://gmail.googleapis.com/gmail/v1/users/me/messages');
  url.searchParams.set('q', query);
  url.searchParams.set('maxResults', '100');
  return gmailJson(url.toString(), token);
}

async function readGmailMessage({ token, messageId }) {
  const url = new URL(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${messageId}`);
  url.searchParams.set('format', 'full');
  return gmailJson(url.toString(), token);
}

async function pollForDeliveredProbes({ token, probes }) {
  const deadline = Date.now() + Math.max(deliveryTimeoutMs, deliveryPollMs);
  const found = new Map();
  const query = `subject:${probes[0]?.runId || ''}`;

  while (Date.now() <= deadline && found.size < probes.length) {
    const search = await searchGmailMessages({ token, query });
    const searchAuthError = authErrorMessage(search);
    if (searchAuthError) {
      return { status: 'auth_error', error: searchAuthError, found };
    }
    if (!search.ok) {
      return {
        status: 'error',
        error: `Gmail search failed: HTTP ${search.status} ${search.body?.error?.message || ''}`.trim(),
        found,
      };
    }

    for (const message of search.body?.messages || []) {
      const full = await readGmailMessage({ token, messageId: message.id });
      if (!full.ok) {
        continue;
      }
      const headers = extractHeaders(full.body?.payload);
      const text = `${headers.subject || ''}\n${extractPayloadText(full.body?.payload)}`;
      for (const probe of probes) {
        if (!found.has(probe.token) && text.includes(probe.token)) {
          found.set(probe.token, {
            messageId: message.id,
            subject: headers.subject || '',
            from: headers.from || '',
            to: headers.to || '',
            date: headers.date || '',
          });
        }
      }
    }

    if (found.size >= probes.length) {
      break;
    }
    await new Promise(resolve => setTimeout(resolve, deliveryPollMs));
  }

  return { status: 'done', found };
}

function authErrorMessage(result) {
  if (![401, 403].includes(result.status)) {
    return null;
  }
  return (
    result.body?.error?.message ||
    result.body?.error_description ||
    `Google API returned HTTP ${result.status}`
  );
}

async function verifyGroup(group, token) {
  const encodedGroup = encodeURIComponent(group.email);
  const checks = [];
  const failures = [];
  const warnings = [];

  const directoryGroup = await readApiJson(
    `https://admin.googleapis.com/admin/directory/v1/groups/${encodedGroup}`,
    token
  );
  const groupAuthError = authErrorMessage(directoryGroup);
  if (groupAuthError) {
    return {
      ...group,
      status: 'auth_error',
      checks,
      failures,
      warnings: [groupAuthError],
    };
  }
  if (directoryGroup.status === 404) {
    failures.push(`Google Group does not exist: ${group.email}`);
  } else if (!directoryGroup.ok) {
    failures.push(
      `Could not read Google Group ${group.email}: HTTP ${directoryGroup.status} ${directoryGroup.body?.error?.message || ''}`.trim()
    );
  } else {
    checks.push('group exists');
  }

  const members = await readApiJson(
    `https://admin.googleapis.com/admin/directory/v1/groups/${encodedGroup}/members?includeDerivedMembership=false&maxResults=200`,
    token
  );
  const membersAuthError = authErrorMessage(members);
  if (membersAuthError) {
    return {
      ...group,
      status: 'auth_error',
      checks,
      failures,
      warnings: [membersAuthError],
    };
  }
  if (!members.ok) {
    failures.push(
      `Could not read members for ${group.email}: HTTP ${members.status} ${members.body?.error?.message || ''}`.trim()
    );
  } else {
    const memberEmails = (members.body?.members || [])
      .map(member => String(member.email || '').trim().toLowerCase())
      .filter(Boolean);
    if (!memberEmails.includes(group.requiredMember)) {
      failures.push(`${group.requiredMember} is not a direct member of ${group.email}`);
    } else {
      checks.push(`${group.requiredMember} is a member`);
    }
  }

  const settings = await readApiJson(`https://www.googleapis.com/groups/v1/groups/${encodedGroup}`, token);
  const settingsAuthError = authErrorMessage(settings);
  if (settingsAuthError) {
    warnings.push(`Could not verify group settings for ${group.email}: ${settingsAuthError}`);
  } else if (!settings.ok) {
    failures.push(
      `Could not read settings for ${group.email}: HTTP ${settings.status} ${settings.body?.error?.message || ''}`.trim()
    );
  } else {
    const allowExternalMembers = String(settings.body?.allowExternalMembers || '').toLowerCase();
    const whoCanPostMessage = String(settings.body?.whoCanPostMessage || '');
    if (allowExternalMembers !== 'true') {
      failures.push(`${group.email} does not allow external members`);
    } else {
      checks.push('external members allowed');
    }
    if (whoCanPostMessage !== 'ANYONE_CAN_POST') {
      failures.push(`${group.email} does not allow external senders to post`);
    } else {
      checks.push('external senders can post');
    }
  }

  return {
    ...group,
    status: failures.length > 0 ? 'failed' : 'passed',
    checks,
    failures,
    warnings,
  };
}

async function runDeliverySmoke(expected) {
  const sendTokenInfo = resolveGmailSendAccessToken();
  const inboxTokenInfo = resolveGmailInboxAccessToken();
  if (!sendTokenInfo || !inboxTokenInfo) {
    warn('Gmail delivery-smoke tokens were not available.');
    warn('Set AGLIT_EMAIL_GROUP_SMOKE_SEND_TOKEN_COMMAND and AGLIT_EMAIL_GROUP_SMOKE_INBOX_TOKEN_COMMAND.');
    warn('Required Gmail scopes: gmail.send for sender, gmail.readonly or gmail.modify for demo mailbox.');
    return {
      status: 'auth_skipped',
      reason: 'missing Gmail delivery-smoke token command or access token',
      ...expected,
    };
  }

  const [senderProfile, inboxProfile] = await Promise.all([
    gmailProfile(sendTokenInfo.token),
    gmailProfile(inboxTokenInfo.token),
  ]);
  const senderAuthError = authErrorMessage(senderProfile);
  const inboxAuthError = authErrorMessage(inboxProfile);
  if (senderAuthError || inboxAuthError) {
    return {
      status: 'auth_skipped',
      reason: senderAuthError || inboxAuthError,
      tokenSources: {
        sender: sendTokenInfo.source,
        inbox: inboxTokenInfo.source,
      },
      ...expected,
    };
  }
  if (!senderProfile.ok || !inboxProfile.ok) {
    return {
      status: 'auth_skipped',
      reason: 'Gmail profile check failed',
      tokenSources: {
        sender: sendTokenInfo.source,
        inbox: inboxTokenInfo.source,
      },
      ...expected,
    };
  }

  const senderEmail = String(senderProfile.body?.emailAddress || '').trim().toLowerCase();
  const inboxEmail = String(inboxProfile.body?.emailAddress || '').trim().toLowerCase();
  const runId = `aglit-email-group-smoke-${new Date()
    .toISOString()
    .replace(/[:.]/g, '-')}`;
  const probes = expected.groups.map(group => {
    const localPart = group.email.split('@')[0];
    const token = `${runId}-${localPart}`;
    return {
      ...group,
      runId,
      token,
      subject: `Aglit managed email group smoke ${runId} ${localPart}`,
      body: [
        'Aglit managed email group delivery smoke.',
        `Probe: ${token}`,
        `Expected group: ${group.email}`,
        `Expected monitored mailbox: ${requiredMember}`,
        'No action is needed for this probe.',
      ].join('\n'),
    };
  });

  const results = [];
  for (const probe of probes) {
    const sendResult = await sendGmailProbe({
      token: sendTokenInfo.token,
      to: probe.email,
      subject: probe.subject,
      body: probe.body,
    });
    const sendAuthError = authErrorMessage(sendResult);
    if (sendAuthError) {
      return {
        status: 'auth_skipped',
        reason: sendAuthError,
        tokenSources: {
          sender: sendTokenInfo.source,
          inbox: inboxTokenInfo.source,
        },
        ...expected,
      };
    }
    results.push({
      email: probe.email,
      primaryAssistantName: probe.primaryAssistantName,
      token: probe.token,
      sent: sendResult.ok,
      sendStatus: sendResult.status,
      failures: sendResult.ok
        ? []
        : [
            `Gmail send failed for ${probe.email}: HTTP ${sendResult.status} ${
              sendResult.body?.error?.message || ''
            }`.trim(),
          ],
      delivered: false,
    });
  }

  const sendFailures = results.flatMap(result => result.failures);
  if (sendFailures.length === 0) {
    const delivered = await pollForDeliveredProbes({
      token: inboxTokenInfo.token,
      probes,
    });
    if (delivered.status === 'auth_error') {
      return {
        status: 'auth_skipped',
        reason: delivered.error,
        tokenSources: {
          sender: sendTokenInfo.source,
          inbox: inboxTokenInfo.source,
        },
        ...expected,
        results,
      };
    }
    if (delivered.status === 'error') {
      results.push({
        email: requiredMember,
        primaryAssistantName: 'monitored mailbox',
        sent: false,
        delivered: false,
        failures: [delivered.error],
      });
    }
    for (const result of results) {
      const match = delivered.found.get(result.token);
      if (match) {
        result.delivered = true;
        result.delivery = match;
      } else if (result.sent) {
        result.failures.push(`${requiredMember} did not receive probe for ${result.email}`);
      }
    }
  }

  const failures = results.flatMap(result =>
    result.failures.map(failure => ({ group: result.email, failure }))
  );
  return {
    status: failures.length > 0 ? 'failed' : 'passed',
    mode: 'delivery',
    senderEmail,
    inboxEmail,
    tokenSources: {
      sender: sendTokenInfo.source,
      inbox: inboxTokenInfo.source,
    },
    runId,
    ...expected,
    results,
    failures,
  };
}

function printAuthHelp() {
  warn('Google Admin API token was not available or did not have the required scopes.');
  warn('Set AGLIT_GOOGLE_ADMIN_ACCESS_TOKEN, or set AGLIT_GOOGLE_ADMIN_TOKEN_COMMAND.');
  warn(`Required scopes: ${REQUIRED_SCOPES.join(', ')}`);
}

function printDeliveryResult(result) {
  if (jsonOutput) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  if (result.status === 'auth_skipped') {
    warn(`[managed-email-groups] Delivery smoke skipped: ${result.reason || 'missing auth'}`);
    return;
  }
  for (const entry of result.results || []) {
    const marker = entry.delivered ? 'PASS' : 'FAIL';
    log(`[managed-email-groups] ${marker} ${entry.email}`);
    for (const failure of entry.failures || []) {
      warn(`  - ${failure}`);
    }
  }
}

async function main() {
  const expected = collectExpectedGroups();
  if (expected.groups.length === 0) {
    const result = {
      status: 'skipped',
      reason: 'no managed enterprise primary assistant email groups expected for selected devices',
      ...expected,
    };
    if (jsonOutput) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      log('[managed-email-groups] No expected groups for selected managed devices.');
    }
    return;
  }

  log(
    `[managed-email-groups] Checking ${expected.groups.length} primary assistant group(s) across ${expected.deviceCount} managed device(s).`
  );
  if (!['delivery', 'settings', 'both'].includes(checkMode)) {
    throw new Error(`Unsupported managed email group check mode: ${checkMode}`);
  }

  if (checkMode === 'delivery' || checkMode === 'both') {
    const deliveryResult = await runDeliverySmoke(expected);
    printDeliveryResult(deliveryResult);
    if (deliveryResult.status === 'failed') {
      process.exitCode = 1;
      return;
    }
    if (deliveryResult.status === 'passed' || checkMode === 'delivery') {
      process.exitCode = deliveryResult.status === 'auth_skipped' && strictAuth ? 1 : 0;
      return;
    }
  }

  const tokenInfo = resolveAdminAccessToken();
  if (!tokenInfo) {
    printAuthHelp();
    const result = { status: 'auth_skipped', ...expected };
    if (jsonOutput) {
      console.log(JSON.stringify(result, null, 2));
    }
    process.exitCode = strictAuth ? 1 : 0;
    return;
  }

  const results = [];
  for (const group of expected.groups) {
    results.push(await verifyGroup(group, tokenInfo.token));
  }

  const authErrors = results.filter(result => result.status === 'auth_error');
  if (authErrors.length > 0) {
    printAuthHelp();
    const result = {
      status: 'auth_skipped',
      tokenSource: tokenInfo.source,
      ...expected,
      results,
    };
    if (jsonOutput) {
      console.log(JSON.stringify(result, null, 2));
    }
    process.exitCode = strictAuth ? 1 : 0;
    return;
  }

  const failures = results.flatMap(result => result.failures.map(failure => ({ group: result.email, failure })));
  const warnings = results.flatMap(result => result.warnings.map(warning => ({ group: result.email, warning })));
  const finalStatus = failures.length > 0 ? 'failed' : 'passed';

  if (jsonOutput) {
    console.log(
      JSON.stringify(
        {
          status: finalStatus,
          tokenSource: tokenInfo.source,
          ...expected,
          results,
          failures,
          warnings,
        },
        null,
        2
      )
    );
  } else {
    for (const result of results) {
      const marker = result.status === 'passed' ? 'PASS' : 'FAIL';
      log(`[managed-email-groups] ${marker} ${result.email} (${result.primaryAssistantName})`);
      for (const failure of result.failures) {
        warn(`  - ${failure}`);
      }
      for (const warning of result.warnings) {
        warn(`  - WARN: ${warning}`);
      }
    }
  }

  if (warnings.length > 0 && failures.length === 0) {
    warn(`[managed-email-groups] Completed with ${warnings.length} warning(s).`);
  }
  if (failures.length > 0) {
    warn(`[managed-email-groups] Found ${failures.length} group configuration failure(s).`);
    process.exitCode = 1;
    return;
  }
  log('[managed-email-groups] All verified group checks passed.');
}

main().catch(error => {
  if (jsonOutput) {
    console.log(
      JSON.stringify(
        {
          status: 'error',
          error: error instanceof Error ? error.message : String(error),
        },
        null,
        2
      )
    );
  } else {
    console.error(`[managed-email-groups] ERROR: ${error instanceof Error ? error.message : String(error)}`);
  }
  process.exitCode = 2;
});
