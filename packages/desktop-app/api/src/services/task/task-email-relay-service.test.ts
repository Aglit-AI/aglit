/// <reference types="jest" />

import * as fs from 'fs';
import { ReadableStream } from 'node:stream/web';
import { MessageChannel, MessagePort } from 'node:worker_threads';
import * as os from 'os';
import * as path from 'path';
import { container } from 'tsyringe';
import { SqliteStorageBackend } from '../core/sqlite-storage-backend';

(globalThis as unknown as { ReadableStream?: typeof ReadableStream }).ReadableStream ??=
  ReadableStream;
(globalThis as unknown as { MessagePort?: typeof MessagePort }).MessagePort ??= MessagePort;
(globalThis as unknown as { MessageChannel?: typeof MessageChannel }).MessageChannel ??=
  MessageChannel;

jest.mock('../../routers/user-oauth-router', () => {
  const getGoogleAccessTokenForScopes = jest.fn();
  return {
    UserOAuthRouter: {
      getGoogleAccessTokenForScopes,
      getGoogleAccessTokensForScopes: jest.fn(async (...args: unknown[]) => {
        const result = await getGoogleAccessTokenForScopes(...args);
        if (!result?.ok) {
          return result;
        }
        return {
          ok: true,
          tokens: [
            {
              accessToken: result.accessToken,
              scopes: result.scopes,
              email: 'allen@aglit.ai',
              sessionId: 'google-test-session',
            },
          ],
        };
      }),
    },
  };
});

jest.mock('../remote/remote-access-service', () => {
  class RemoteAccessService {
    getRegisteredDeviceId = jest.fn(async () => 'test-device-id');
  }
  return {
    PUBLIC_CHAT_SESSION_TTL_MS: 30 * 60 * 1000,
    RemoteAccessService,
  };
});

jest.mock('../agent/agent-management-service', () => ({
  AgentManagementService: class AgentManagementService {},
}));

jest.mock('../workspace/workspace-service', () => ({
  getManagedResourcesSnapshot: jest.fn(),
}));

import { AGLIT_EMAIL_BLUE_LOGO_URL } from '../../../../../types/src/html-templates';
import { UserOAuthRouter } from '../../routers/user-oauth-router';
import * as WorkspaceService from '../workspace/workspace-service';
import { PUBLIC_CHAT_SESSION_TTL_MS, RemoteAccessService } from '../remote/remote-access-service';
import { TaskEmailRelayService, matchesInboundEmailTrigger } from './task-email-relay-service';

const routingBackends: Array<{ backend: SqliteStorageBackend; root: string }> = [];
function routingStorage(root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-email-sql-test-'))) {
  fs.mkdirSync(path.join(root, 'agents'), { recursive: true });
  const backend = new SqliteStorageBackend(root);
  routingBackends.push({ backend, root });
  return {
    userDataPath: root,
    emailRouting: (action: string, input = {}) => backend.emailRouting(action, input),
    putApproval: (key: string, value: unknown) => backend.put('tool-approvals', key, value),
  };
}

function decodeBase64Url(value: string): string {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const padding = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
  return Buffer.from(`${normalized}${padding}`, 'base64').toString('utf8');
}

describe('TaskEmailRelayService', () => {
  const originalFetch = global.fetch;

  afterEach(async () => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
    for (const { backend, root } of routingBackends.splice(0)) {
      await backend.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('bounds an oversized email debug log without copying it into another large file', () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-email-debug-'));
    const logPath = path.join(tempRoot, 'logs', 'email-relay-debug.log');
    try {
      fs.mkdirSync(path.dirname(logPath), { recursive: true });
      fs.writeFileSync(logPath, '');
      fs.truncateSync(logPath, 33 * 1024 * 1024);
      const service = new TaskEmailRelayService(routingStorage(tempRoot) as any);
      (service as any).appendDebugLog('rotation-check', { recovered: true });
      expect(fs.statSync(logPath).size).toBeLessThan(1024);
      expect(fs.existsSync(`${logPath}.1`)).toBe(false);
      expect(JSON.parse(fs.readFileSync(logPath, 'utf8'))).toEqual(
        expect.objectContaining({ event: 'rotation-check', recovered: true })
      );
    } finally {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('parses normalized email webhook payloads', () => {
    const service = new TaskEmailRelayService({} as any);

    const inbound = service.parseInboundMessage({
      eventType: 'gmail.message_received',
      payload: {
        messageId: 'msg-1',
        threadId: 'thread-1',
        subject: 'Need approval',
        text: 'Can you approve this deployment?',
        fromEmail: 'alex@example.com',
        fromName: 'Alex',
        toEmails: ['ops@example.com'],
        ccEmails: ['lead@example.com'],
        receivedAt: '2026-04-18T12:00:00.000Z',
        internetMessageId: '<message-1@example.com>',
        references: ['<parent@example.com>'],
      },
      headers: {},
      receivedAt: '2026-04-18T12:00:00.000Z',
    });

    expect(inbound).toEqual(
      expect.objectContaining({
        messageId: 'msg-1',
        threadId: 'thread-1',
        subject: 'Need approval',
        attachments: [],
        fromEmail: 'alex@example.com',
        toEmails: ['ops@example.com'],
        ccEmails: ['lead@example.com'],
      })
    );
  });

  it('parses webhook payload aliases used by remote email events', () => {
    const service = new TaskEmailRelayService({} as any);

    const inbound = service.parseInboundMessage({
      eventType: 'email.received',
      payload: {
        messageId: 'msg-2',
        threadId: 'thread-2',
        subject: 'Aglit Email Trigger Smoke',
        textBody: 'Please confirm the relay works.',
        from: 'allen@aglit.ai',
        to: 'allen@aglit.ai',
        cc: ['ops@example.com'],
        replyTo: 'allen@aglit.ai',
        receivedAt: '2026-04-19T07:00:00.000Z',
      },
      headers: {},
      receivedAt: '2026-04-19T07:00:00.000Z',
    });

    expect(inbound).toEqual(
      expect.objectContaining({
        messageId: 'msg-2',
        threadId: 'thread-2',
        subject: 'Aglit Email Trigger Smoke',
        text: 'Please confirm the relay works.',
        attachments: [],
        fromEmail: 'allen@aglit.ai',
        replyToEmail: 'allen@aglit.ai',
        toEmails: ['allen@aglit.ai'],
        ccEmails: ['ops@example.com'],
      })
    );
  });

  it('parses wrapped webhook bodies from the remote webhook router', () => {
    const service = new TaskEmailRelayService({} as any);

    const inbound = service.parseInboundMessage({
      eventType: 'email.received',
      payload: {
        eventType: 'email.received',
        payload: {
          messageId: 'msg-3',
          threadId: 'thread-3',
          subject: 'Wrapped webhook payload',
          text: 'Wrapped payload body',
          fromEmail: 'allen@aglit.ai',
          replyToEmail: 'allen@aglit.ai',
          toEmails: ['allen@aglit.ai'],
          ccEmails: [],
          receivedAt: '2026-04-19T08:00:00.000Z',
        },
        headers: {},
        receivedAt: '2026-04-19T08:00:00.000Z',
      },
      headers: {},
      receivedAt: '2026-04-19T08:00:00.000Z',
    });

    expect(inbound).toEqual(
      expect.objectContaining({
        messageId: 'msg-3',
        threadId: 'thread-3',
        subject: 'Wrapped webhook payload',
        text: 'Wrapped payload body',
        attachments: [],
        fromEmail: 'allen@aglit.ai',
        replyToEmail: 'allen@aglit.ai',
        toEmails: ['allen@aglit.ai'],
      })
    );
  });

  it('parses subject-only emails and preserves attachment metadata from webhook payloads', () => {
    const service = new TaskEmailRelayService({} as any);

    const inbound = service.parseInboundMessage({
      eventType: 'email.received',
      payload: {
        messageId: 'msg-4',
        threadId: 'thread-4',
        subject: 'Please review the attached PRD',
        text: '',
        fromEmail: 'pm@example.com',
        toEmails: ['allen@aglit.ai'],
        attachments: [
          {
            filename: 'prd.pdf',
            mimeType: 'application/pdf',
            attachmentId: 'att-1',
          },
        ],
        receivedAt: '2026-04-19T09:00:00.000Z',
      },
      headers: {},
      receivedAt: '2026-04-19T09:00:00.000Z',
    });

    expect(inbound).toEqual(
      expect.objectContaining({
        messageId: 'msg-4',
        threadId: 'thread-4',
        subject: 'Please review the attached PRD',
        text: '',
        attachments: [
          {
            filename: 'prd.pdf',
            mimeType: 'application/pdf',
            attachmentId: 'att-1',
          },
        ],
      })
    );
  });

  it('posts session messages to Gmail using a threaded raw MIME payload', async () => {
    const service = new TaskEmailRelayService({} as any);
    jest.spyOn(UserOAuthRouter, 'getGoogleAccessTokenForScopes').mockResolvedValue({
      ok: true,
      accessToken: 'ya29.test',
      scopes: ['https://www.googleapis.com/auth/gmail.send'],
    });

    service.bindInboundToSession(
      {
        eventType: 'gmail.message_received',
        messageId: 'msg-1',
        threadId: 'thread-1',
        subject: 'Need approval',
        text: 'Can you approve this deployment?',
        fromEmail: 'alex@example.com',
        receivedAt: '2026-04-18T12:00:00.000Z',
        toEmails: ['ops@example.com'],
        ccEmails: [],
        references: ['<parent@example.com>'],
        internetMessageId: '<message-1@example.com>',
      },
      'session-1'
    );

    const fetchMock = jest.fn(async () => ({
      ok: true,
      json: async () => ({ id: 'sent-1' }),
    })) as unknown as typeof fetch;
    global.fetch = fetchMock;

    const result = await service.postSessionMessage(
      'session-1',
      '## Done\n\n| Step | Status |\n| --- | --- |\n| Deploy | Approved |',
      {
        agentName: 'Agle',
        examplePhrases: ['Pull the latest dashboard numbers'],
        workspaceLink: 'https://openai.aglit.ai/remote-access?workspaceId=openai',
        auditLink: {
          url: 'https://console.aglit.ai/agents/aglit-agle-agent/chats/session-1?audit=1',
          expiresAt: '2026-04-27T00:00:00.000Z',
          recipientEmail: 'alex@example.com',
          sessionId: 'session-1',
          agentId: 'aglit-agle-agent',
          loginToken: 'login-token-1',
        },
      }
    );

    expect(result.sent).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = (fetchMock as unknown as jest.Mock).mock.calls[0] as [
      string,
      RequestInit | undefined,
    ];
    const body = JSON.parse(String(init?.body ?? '{}'));
    expect(body.threadId).toBe('thread-1');
    expect(typeof body.raw).toBe('string');
    expect(body.raw.length).toBeGreaterThan(20);
    const rawMime = decodeBase64Url(body.raw);
    expect(rawMime).toContain('From: ops@example.com');
    expect(rawMime).not.toMatch(/^Reply-To:/m);
    expect(rawMime).toContain('Subject: Re: Need approval');
    expect(rawMime).toContain('In-Reply-To: <message-1@example.com>');
    expect(rawMime).toContain('References: <parent@example.com> <message-1@example.com>');
    expect(rawMime).toContain(
      AGLIT_EMAIL_BLUE_LOGO_URL
    );
    expect(rawMime).toContain('Audit');
    expect(rawMime).toContain('https://console.aglit.ai/mobile/open?target=');
    expect(rawMime).toContain('View Workspace');
    expect(rawMime).toContain(
      'https://console.aglit.ai/agents/aglit-agle-agent/chats/session-1?audit=1'
    );
    expect(rawMime).toContain('loginToken=login-token-1');
    expect(rawMime).not.toContain('target=aglit-ai%3A%2F%2Fsession%2Faglit-agle-agent%2Fsession-1');
    expect(rawMime).toContain('target=aglit-ai%3A%2F%2Fdashboard%3FworkspaceId%3Dopenai');
    expect(rawMime).not.toContain('Open in Mobile App');
    expect(rawMime).toContain(
      'mailto:ops@example.com?subject=Need+approval&body=Pull+the+latest+dashboard+numbers'
    );
    const tryAskingStart = rawMime.lastIndexOf('Try asking next');
    const tryAskingEnd = rawMime.indexOf('Reply to this email to send a follow-up', tryAskingStart);
    const tryAskingSection =
      tryAskingStart >= 0 && tryAskingEnd > tryAskingStart
        ? rawMime.slice(tryAskingStart, tryAskingEnd)
        : rawMime;
    expect(tryAskingSection).not.toContain('white-space:nowrap');
    expect(tryAskingSection).not.toContain('overflow-x:auto');
    expect(tryAskingSection).toContain(
      'display:inline-block;vertical-align:top;margin:0 8px 8px 0'
    );
    expect(rawMime).toContain(
      'Reply to this email to send a follow-up and continue the same conversation.'
    );
    expect(rawMime).toContain('This is a shared demo account.');
    expect(rawMime).not.toContain('continue the same conversation. • This is');
    expect(rawMime).toContain('Upgrade your plan');
    expect(rawMime).toContain('https://aglit.ai/#upgrade-plan');
    expect(rawMime).not.toContain('Agle replied below.');
    expect(rawMime).not.toContain('Agle responded:');
    expect(rawMime).toContain('Assistant responded:');
    expect((rawMime.match(/class="email-card"/g) ?? []).length).toBe(2);
    expect(rawMime).toContain('class="email-card-inner"');
    expect(
      rawMime.indexOf(
        AGLIT_EMAIL_BLUE_LOGO_URL
      )
    ).toBeLessThan(rawMime.indexOf('class="email-content"'));
    expect(rawMime.indexOf('Try asking next')).toBeGreaterThan(rawMime.indexOf('View Workspace'));
  });

  it('dedupes repeated final session messages for the same inbound email', async () => {
    const service = new TaskEmailRelayService({} as any);
    jest.spyOn(UserOAuthRouter, 'getGoogleAccessTokenForScopes').mockResolvedValue({
      ok: true,
      accessToken: 'ya29.test',
      scopes: ['https://www.googleapis.com/auth/gmail.send'],
    });

    service.bindInboundToSession(
      {
        eventType: 'gmail.message_received',
        messageId: 'msg-dedupe-1',
        threadId: 'thread-dedupe-1',
        subject: 'Bedroom layout links',
        text: 'Can you send the bedroom layout links?',
        fromEmail: 'alex@example.com',
        receivedAt: '2026-05-30T12:00:00.000Z',
        toEmails: ['ops@example.com'],
        ccEmails: [],
        references: ['<parent@example.com>'],
        internetMessageId: '<msg-dedupe-1@example.com>',
      },
      'session-dedupe-1'
    );

    const fetchMock = jest.fn(async () => ({
      ok: true,
      json: async () => ({ id: 'sent-dedupe-1', threadId: 'thread-dedupe-1' }),
    })) as unknown as typeof fetch;
    global.fetch = fetchMock;

    const first = await service.postSessionMessage('session-dedupe-1', 'Done.');
    const second = await service.postSessionMessage('session-dedupe-1', 'Done.');

    expect(first.sent).toBe(true);
    expect(second).toEqual({ sent: false, reason: 'duplicate' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('allows the same final text after a new inbound message in the thread', async () => {
    const service = new TaskEmailRelayService({} as any);
    jest.spyOn(UserOAuthRouter, 'getGoogleAccessTokenForScopes').mockResolvedValue({
      ok: true,
      accessToken: 'ya29.test',
      scopes: ['https://www.googleapis.com/auth/gmail.send'],
    });

    const baseInbound = {
      eventType: 'gmail.message_received',
      threadId: 'thread-dedupe-followup',
      subject: 'Bedroom layout links',
      text: 'Can you send the bedroom layout links?',
      fromEmail: 'alex@example.com',
      receivedAt: '2026-05-30T12:00:00.000Z',
      toEmails: ['ops@example.com'],
      ccEmails: [],
      references: ['<parent@example.com>'],
    };
    service.bindInboundToSession(
      {
        ...baseInbound,
        messageId: 'msg-dedupe-followup-1',
        internetMessageId: '<msg-dedupe-followup-1@example.com>',
      },
      'session-dedupe-followup'
    );

    const fetchMock = jest.fn(async () => ({
      ok: true,
      json: async () => ({ id: 'sent-dedupe-followup', threadId: 'thread-dedupe-followup' }),
    })) as unknown as typeof fetch;
    global.fetch = fetchMock;

    const first = await service.postSessionMessage('session-dedupe-followup', 'Done.');
    service.bindInboundToSession(
      {
        ...baseInbound,
        messageId: 'msg-dedupe-followup-2',
        internetMessageId: '<msg-dedupe-followup-2@example.com>',
      },
      'session-dedupe-followup'
    );
    const second = await service.postSessionMessage('session-dedupe-followup', 'Done.');

    expect(first.sent).toBe(true);
    expect(second.sent).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('uses the hosted aglit logo for non-Lucas email replies', async () => {
    const service = new TaskEmailRelayService({} as any);
    jest.spyOn(UserOAuthRouter, 'getGoogleAccessTokenForScopes').mockResolvedValue({
      ok: true,
      accessToken: 'ya29.test',
      scopes: ['https://www.googleapis.com/auth/gmail.send'],
    });

    service.bindInboundToSession(
      {
        eventType: 'gmail.message_received',
        messageId: 'msg-inline-logo-1',
        threadId: 'thread-inline-logo-1',
        subject: 'Branding check',
        text: 'Please reply.',
        fromEmail: 'alex@example.com',
        receivedAt: '2026-04-18T12:00:00.000Z',
        toEmails: ['ops@example.com'],
        ccEmails: [],
        references: [],
        internetMessageId: '<message-inline-logo-1@example.com>',
      },
      'session-inline-logo-1'
    );

    const fetchMock = jest.fn(async () => ({
      ok: true,
      json: async () => ({ id: 'sent-inline-logo-1' }),
    })) as unknown as typeof fetch;
    global.fetch = fetchMock;

    const result = await service.postSessionMessage('session-inline-logo-1', 'Reply body.', {
      agentName: 'Myra',
    });

    expect(result.sent).toBe(true);
    const [, init] = (fetchMock as unknown as jest.Mock).mock.calls[0] as [
      string,
      RequestInit | undefined,
    ];
    const body = JSON.parse(String(init?.body ?? '{}'));
    const rawMime = decodeBase64Url(body.raw);
    expect(rawMime).toContain('Content-Type: multipart/alternative;');
    expect(rawMime).toContain(
      'src="https://console.aglit.ai/remote-access/assets/company-assets/aglit/company-logo.png"'
    );
    expect(rawMime).not.toContain('Content-ID: <aglit-logo-icon>');
    expect(rawMime).not.toContain('https://console.aglit.ai/logo-icon-white.png');
    expect(rawMime).toContain('alt="Myra"');
  });

  it('uses the connected Gmail mailbox as From without routing replies to the inbound assistant mailbox', async () => {
    const service = new TaskEmailRelayService({
      get: jest.fn(async () => ({
        userSessions: {
          'google-session-1': {
            user: {
              email: 'allen@aglit.ai',
              provider: 'google',
            },
            session: {
              isActive: true,
              lastActivity: '2026-04-20T23:00:00.000Z',
            },
            tokens: {},
          },
        },
      })),
    } as any);
    jest.spyOn(UserOAuthRouter, 'getGoogleAccessTokenForScopes').mockResolvedValue({
      ok: true,
      accessToken: 'ya29.test',
      scopes: ['https://www.googleapis.com/auth/gmail.send'],
    });

    service.bindInboundToSession(
      {
        eventType: 'gmail.message_received',
        messageId: 'msg-from-1',
        threadId: 'thread-from-1',
        subject: 'Sender test',
        text: 'Verify sender header.',
        fromEmail: 'alex@example.com',
        receivedAt: '2026-04-20T23:00:00.000Z',
        toEmails: ['ops@example.com'],
        ccEmails: [],
        references: [],
      },
      'session-from-1'
    );

    const fetchMock = jest.fn(async () => ({
      ok: true,
      json: async () => ({ id: 'sent-from-1' }),
    })) as unknown as typeof fetch;
    global.fetch = fetchMock;

    const result = await service.postSessionMessage('session-from-1', 'Done.', {
      agentName: 'Agle',
    });

    expect(result.sent).toBe(true);
    const [, init] = (fetchMock as unknown as jest.Mock).mock.calls[0] as [
      string,
      RequestInit | undefined,
    ];
    const body = JSON.parse(String(init?.body ?? '{}'));
    const rawMime = decodeBase64Url(body.raw);
    expect(rawMime).toContain('From: allen@aglit.ai');
    expect(rawMime).not.toMatch(/^Reply-To:/m);
    expect(rawMime).not.toContain('From: "Assistant" <allen@aglit.ai>');
  });

  it('uses the agent name as the visible sender label for demo Gmail notifications', async () => {
    const service = new TaskEmailRelayService({
      get: jest.fn(async () => ({
        userSessions: {
          'google-session-1': {
            user: {
              email: 'allen@aglit.ai',
              provider: 'google',
            },
            session: {
              isActive: true,
              lastActivity: '2026-04-20T23:00:00.000Z',
            },
            tokens: {},
          },
        },
      })),
    } as any);
    jest.spyOn(UserOAuthRouter, 'getGoogleAccessTokenForScopes').mockResolvedValue({
      ok: true,
      accessToken: 'ya29.test',
      scopes: ['https://www.googleapis.com/auth/gmail.send'],
    });

    service.bindInboundToSession(
      {
        eventType: 'gmail.message_received',
        messageId: 'msg-myra-from-1',
        threadId: 'thread-myra-from-1',
        subject: 'Agent sender test',
        text: 'Verify sender header.',
        fromEmail: 'alex@example.com',
        receivedAt: '2026-04-20T23:00:00.000Z',
        toEmails: ['allen@aglit.ai'],
        ccEmails: [],
        references: [],
      },
      'session-myra-from-1'
    );

    const fetchMock = jest.fn(async () => ({
      ok: true,
      json: async () => ({ id: 'sent-myra-from-1' }),
    })) as unknown as typeof fetch;
    global.fetch = fetchMock;

    const result = await service.postSessionMessage('session-myra-from-1', 'Done.', {
      agentName: 'Myra',
    });

    expect(result.sent).toBe(true);
    const [, init] = (fetchMock as unknown as jest.Mock).mock.calls[0] as [
      string,
      RequestInit | undefined,
    ];
    const body = JSON.parse(String(init?.body ?? '{}'));
    const rawMime = decodeBase64Url(body.raw);
    expect(rawMime).toContain('From: "Myra" <allen@aglit.ai>');
    expect(rawMime).not.toContain('From: allen@aglit.ai');
    expect(rawMime).not.toContain('From: "Demo Aglit" <allen@aglit.ai>');
  });

  it('uses the named inbound assistant alias as the visible sender label only', async () => {
    const service = new TaskEmailRelayService({
      get: jest.fn(async () => ({
        userSessions: {
          'google-session-1': {
            user: {
              email: 'allen@aglit.ai',
              provider: 'google',
            },
            session: {
              isActive: true,
              lastActivity: '2026-04-20T23:00:00.000Z',
            },
            tokens: {},
          },
        },
      })),
    } as any);
    jest.spyOn(UserOAuthRouter, 'getGoogleAccessTokenForScopes').mockResolvedValue({
      ok: true,
      accessToken: 'ya29.test',
      scopes: ['https://www.googleapis.com/auth/gmail.send'],
    });

    service.bindInboundToSession(
      {
        eventType: 'gmail.message_received',
        messageId: 'msg-reply-to-1',
        threadId: 'thread-reply-to-1',
        subject: 'Alias reply test',
        text: 'Reply to alias.',
        fromEmail: 'alex@example.com',
        receivedAt: '2026-04-20T23:00:00.000Z',
        toEmails: ['lucas@aglit.ai'],
        ccEmails: [],
        references: [],
      },
      'session-reply-to-1'
    );

    const fetchMock = jest.fn(async () => ({
      ok: true,
      json: async () => ({ id: 'sent-reply-to-1' }),
    })) as unknown as typeof fetch;
    global.fetch = fetchMock;

    const result = await service.postSessionMessage('session-reply-to-1', 'Done.', {
      agentName: 'Lucas',
    });

    expect(result.sent).toBe(true);
    const [, init] = (fetchMock as unknown as jest.Mock).mock.calls[0] as [
      string,
      RequestInit | undefined,
    ];
    const body = JSON.parse(String(init?.body ?? '{}'));
    const rawMime = decodeBase64Url(body.raw);
    expect(rawMime).toContain('From: "Lucas" <allen@aglit.ai>');
    expect(rawMime).not.toMatch(/^Reply-To:/m);
    expect(rawMime).not.toContain('From: "Demo Aglit" <allen@aglit.ai>');
    expect(rawMime).toContain(
      AGLIT_EMAIL_BLUE_LOGO_URL
    );
  });

  it('uses the inbound to mailbox for the visible sender label while replying only to the requester', async () => {
    const service = new TaskEmailRelayService({
      get: jest.fn(async () => ({
        userSessions: {
          'google-session-1': {
            user: {
              email: 'allen@aglit.ai',
              provider: 'google',
            },
            session: {
              isActive: true,
              lastActivity: '2026-04-20T23:00:00.000Z',
            },
            tokens: {},
          },
        },
      })),
    } as any);
    jest.spyOn(UserOAuthRouter, 'getGoogleAccessTokenForScopes').mockResolvedValue({
      ok: true,
      accessToken: 'ya29.test',
      scopes: ['https://www.googleapis.com/auth/gmail.send'],
    });

    service.bindInboundToSession(
      {
        eventType: 'gmail.message_received',
        messageId: 'msg-merdy-backing-1',
        threadId: 'thread-merdy-backing-1',
        subject: 'Merdy reply test',
        text: 'Reply to Merdy.',
        fromEmail: 'alex@example.com',
        receivedAt: '2026-04-20T23:00:00.000Z',
        toEmails: ['merdy@aglit.ai'],
        ccEmails: [],
        references: [],
      },
      'session-merdy-backing-1'
    );

    const fetchMock = jest.fn(async () => ({
      ok: true,
      json: async () => ({
        id: 'sent-merdy-backing-1',
        threadId: 'thread-merdy-backing-1',
      }),
    })) as unknown as typeof fetch;
    global.fetch = fetchMock;

    const result = await service.postSessionMessage('session-merdy-backing-1', 'Done.', {
      agentName: 'Merdy',
      examplePhrases: ['Create a checkerboard in Meridian.'],
    });

    expect(result.sent).toBe(true);
    const [, init] = (fetchMock as unknown as jest.Mock).mock.calls[0] as [
      string,
      RequestInit | undefined,
    ];
    const body = JSON.parse(String(init?.body ?? '{}'));
    const rawMime = decodeBase64Url(body.raw);
    expect(body.threadId).toBe('thread-merdy-backing-1');
    expect(rawMime).toContain('From: "Merdy" <allen@aglit.ai>');
    expect(rawMime).toContain('To: alex@example.com');
    expect(rawMime).not.toMatch(/^Reply-To:/m);
    expect(rawMime).toContain('Subject: Re: Merdy reply test');
    expect(rawMime).toContain('mailto:merdy@aglit.ai?');
    expect(rawMime).not.toContain('mailto:alex@example.com?');
  });

  it('blocks email sends when the delivery recipient is the inbound assistant mailbox', async () => {
    const service = new TaskEmailRelayService({
      get: jest.fn(async () => ({
        userSessions: {
          'google-session-1': {
            user: {
              email: 'allen@aglit.ai',
              provider: 'google',
            },
            session: {
              isActive: true,
              lastActivity: '2026-04-20T23:00:00.000Z',
            },
            tokens: {},
          },
        },
      })),
    } as any);
    const tokenSpy = jest
      .spyOn(UserOAuthRouter, 'getGoogleAccessTokenForScopes')
      .mockResolvedValue({
        ok: true,
        accessToken: 'ya29.test',
        scopes: ['https://www.googleapis.com/auth/gmail.send'],
      });
    const fetchMock = jest.fn() as unknown as typeof fetch;
    global.fetch = fetchMock;
    tokenSpy.mockClear();

    const result = await service.postMessage(
      {
        threadId: 'thread-loop-risk-1',
        toEmail: 'merdy@aglit.ai',
        replyMailboxEmail: 'merdy@aglit.ai',
        subject: 'Loop prevention',
        references: [],
      },
      'Done.',
      { agentName: 'Merdy' }
    );

    expect(result).toEqual(
      expect.objectContaining({
        sent: false,
        reason: 'loop_prevention',
      })
    );
    expect(tokenSpy).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('blocks email sends when the delivery recipient is the backing Gmail mailbox', async () => {
    const service = new TaskEmailRelayService({
      get: jest.fn(async () => ({
        userSessions: {
          'google-session-1': {
            user: {
              email: 'allen@aglit.ai',
              provider: 'google',
            },
            session: {
              isActive: true,
              lastActivity: '2026-04-20T23:00:00.000Z',
            },
            tokens: {},
          },
        },
      })),
    } as any);
    const tokenSpy = jest
      .spyOn(UserOAuthRouter, 'getGoogleAccessTokenForScopes')
      .mockResolvedValue({
        ok: true,
        accessToken: 'ya29.test',
        scopes: ['https://www.googleapis.com/auth/gmail.send'],
      });
    const fetchMock = jest.fn() as unknown as typeof fetch;
    global.fetch = fetchMock;
    tokenSpy.mockClear();

    const result = await service.postMessage(
      {
        threadId: 'thread-loop-risk-2',
        toEmail: 'allen@aglit.ai',
        replyMailboxEmail: 'merdy@aglit.ai',
        subject: 'Loop prevention',
        references: [],
      },
      'Done.',
      { agentName: 'Merdy' }
    );

    expect(result).toEqual(
      expect.objectContaining({
        sent: false,
        reason: 'loop_prevention',
      })
    );
    expect(tokenSpy).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('falls back to the connected Gmail mailbox as From when no reply mailbox is available', async () => {
    const service = new TaskEmailRelayService({
      get: jest.fn(async () => ({
        userSessions: {
          'google-session-1': {
            user: {
              email: 'allen@aglit.ai',
              provider: 'google',
            },
            session: {
              isActive: true,
              lastActivity: '2026-04-20T23:00:00.000Z',
            },
            tokens: {},
          },
        },
      })),
    } as any);
    jest.spyOn(UserOAuthRouter, 'getGoogleAccessTokenForScopes').mockResolvedValue({
      ok: true,
      accessToken: 'ya29.test',
      scopes: ['https://www.googleapis.com/auth/gmail.send'],
    });

    const fetchMock = jest.fn(async () => ({
      ok: true,
      json: async () => ({ id: 'sent-fallback-from-1' }),
    })) as unknown as typeof fetch;
    global.fetch = fetchMock;

    const result = await service.postMessage(
      {
        threadId: 'thread-fallback-from-1',
        toEmail: 'alex@example.com',
        subject: 'Fallback sender test',
        references: [],
      },
      'Done.',
      { agentName: 'Agle' }
    );

    expect(result.sent).toBe(true);
    const [, init] = (fetchMock as unknown as jest.Mock).mock.calls[0] as [
      string,
      RequestInit | undefined,
    ];
    const body = JSON.parse(String(init?.body ?? '{}'));
    const rawMime = decodeBase64Url(body.raw);
    expect(rawMime).toContain('From: allen@aglit.ai');
    expect(rawMime).not.toContain('"Assistant" <allen@aglit.ai>');
    expect(rawMime).not.toMatch(/^Reply-To:/m);
  });

  it('strips a leading subject line from the outbound email body', async () => {
    const service = new TaskEmailRelayService({} as any);
    jest.spyOn(UserOAuthRouter, 'getGoogleAccessTokenForScopes').mockResolvedValue({
      ok: true,
      accessToken: 'ya29.test',
      scopes: ['https://www.googleapis.com/auth/gmail.send'],
    });

    service.bindInboundToSession(
      {
        eventType: 'gmail.message_received',
        messageId: 'msg-subject-strip-1',
        threadId: 'thread-subject-strip-1',
        subject: 'Template cleanup test',
        text: 'Please verify subject cleanup.',
        fromEmail: 'alex@example.com',
        receivedAt: '2026-04-20T23:00:00.000Z',
        toEmails: ['ops@example.com'],
        ccEmails: [],
        references: [],
      },
      'session-subject-strip-1'
    );

    const fetchMock = jest.fn(async () => ({
      ok: true,
      json: async () => ({ id: 'sent-subject-strip-1' }),
    })) as unknown as typeof fetch;
    global.fetch = fetchMock;

    const result = await service.postSessionMessage(
      'session-subject-strip-1',
      'Subject: Re: Template cleanup test\n\nThis is the actual body.',
      { agentName: 'Agle' }
    );

    expect(result.sent).toBe(true);
    const [, init] = (fetchMock as unknown as jest.Mock).mock.calls[0] as [
      string,
      RequestInit | undefined,
    ];
    const body = JSON.parse(String(init?.body ?? '{}'));
    const rawMime = decodeBase64Url(body.raw);
    expect(rawMime).not.toContain('Subject: Re: Template cleanup test\n\nThis is the actual body.');
    expect(rawMime).toContain('This is the actual body.');
  });

  it('does not retry without threadId when Gmail rejects a relay thread id', async () => {
    const service = new TaskEmailRelayService({} as any);
    jest.spyOn(UserOAuthRouter, 'getGoogleAccessTokenForScopes').mockResolvedValue({
      ok: true,
      accessToken: 'ya29.test',
      scopes: ['https://www.googleapis.com/auth/gmail.send'],
    });

    service.bindInboundToSession(
      {
        eventType: 'email.received',
        messageId: 'msg-retry-1',
        threadId: 'thread-not-a-gmail-id',
        subject: 'Synthetic webhook thread',
        text: 'Please reply.',
        fromEmail: 'alex@example.com',
        replyToEmail: 'alex@example.com',
        receivedAt: '2026-04-19T08:00:00.000Z',
        toEmails: ['allen@aglit.ai'],
        ccEmails: [],
        references: [],
        internetMessageId: '<synthetic@example.com>',
      },
      'session-retry-1'
    );

    const fetchMock = jest.fn().mockResolvedValueOnce({
      ok: false,
      status: 400,
      text: async () =>
        JSON.stringify({
          error: { code: 400, message: 'Invalid thread_id value', status: 'INVALID_ARGUMENT' },
        }),
    }) as unknown as typeof fetch;
    global.fetch = fetchMock;

    const result = await service.postSessionMessage('session-retry-1', 'Retry thread send');

    expect(result.sent).toBe(false);
    expect(result.reason).toBe('http_error');
    expect((fetchMock as unknown as jest.Mock).mock.calls).toHaveLength(1);
    const [, firstInit] = (fetchMock as unknown as jest.Mock).mock.calls[0] as [
      string,
      RequestInit | undefined,
    ];
    expect(JSON.parse(String(firstInit?.body ?? '{}')).threadId).toBe('thread-not-a-gmail-id');
  });

  it('preserves an existing assistant mailbox identity when rebinding a thread without an override', () => {
    const service = new TaskEmailRelayService({} as any);

    service.bindInboundToSession(
      {
        eventType: 'gmail.message_received',
        messageId: 'msg-preserve-1',
        threadId: 'thread-preserve-1',
        subject: 'Preserve assistant identity',
        text: 'Please start.',
        fromEmail: 'alex@example.com',
        replyToEmail: 'alex@example.com',
        receivedAt: '2026-04-18T12:00:00.000Z',
        toEmails: ['allen@aglit.ai'],
        ccEmails: [],
        references: [],
        internetMessageId: '<message-preserve-1@example.com>',
      },
      'session-preserve-1',
      'handy@aglit.ai'
    );

    service.bindInboundToSession(
      {
        eventType: 'gmail.message_received',
        messageId: 'msg-preserve-2',
        threadId: 'thread-preserve-1',
        subject: 'Re: Preserve assistant identity',
        text: 'Follow up.',
        fromEmail: 'alex@example.com',
        replyToEmail: 'alex@example.com',
        receivedAt: '2026-04-18T12:01:00.000Z',
        toEmails: ['allen@aglit.ai'],
        ccEmails: [],
        references: ['<message-preserve-1@example.com>'],
        internetMessageId: '<message-preserve-2@example.com>',
      },
      'session-preserve-1'
    );

    expect(service.getSessionRelayTarget('session-preserve-1')).toEqual(
      expect.objectContaining({
        threadId: 'thread-preserve-1',
        toEmail: 'alex@example.com',
        replyMailboxEmail: 'handy@aglit.ai',
        progressRelayMode: 'first',
      })
    );
  });

  it('does not route the original inbound email back into the session as a follow-up', async () => {
    const service = new TaskEmailRelayService(routingStorage() as any);
    const inbound = {
      eventType: 'gmail.message_received',
      messageId: 'msg-origin-1',
      threadId: 'thread-origin-1',
      subject: 'Start task',
      text: 'Please start.',
      fromEmail: 'alex@example.com',
      replyToEmail: 'alex@example.com',
      receivedAt: '2026-04-18T12:00:00.000Z',
      toEmails: ['miki@aglit.ai'],
      ccEmails: [],
      references: [],
      internetMessageId: '<message-origin-1@example.com>',
    };

    service.bindInboundToSession(inbound, 'session-origin-1', 'miki@aglit.ai');

    expect(service.getSessionRelayTarget('session-origin-1')).toEqual(
      expect.objectContaining({
        sourceMessageId: 'msg-origin-1',
        internetMessageId: '<message-origin-1@example.com>',
      })
    );
    expect(await service.resolveSessionForInbound(inbound)).toBeNull();
    expect(
      await service.resolveSessionForInbound({
        ...inbound,
        messageId: 'msg-follow-up-1',
        subject: 'Re: Start task',
        text: 'Follow up.',
        references: ['<message-origin-1@example.com>'],
        internetMessageId: '<message-follow-up-1@example.com>',
      })
    ).toBe('session-origin-1');
  });

  it('allows one progress acknowledgement for inbound email sessions', () => {
    const service = new TaskEmailRelayService({} as any);
    service.bindInboundToSession(
      {
        eventType: 'gmail.message_received',
        messageId: 'msg-ack-1',
        threadId: 'thread-ack-1',
        subject: 'Start task',
        text: 'Please start.',
        fromEmail: 'alex@example.com',
        receivedAt: '2026-04-18T12:00:00.000Z',
        toEmails: ['miki@aglit.ai'],
        ccEmails: [],
        references: [],
        internetMessageId: '<message-ack-1@example.com>',
      },
      'session-ack-1',
      'miki@aglit.ai'
    );

    expect(service.claimProgressMessageRelay('session-ack-1')).toBe(true);
    expect(service.claimProgressMessageRelay('session-ack-1')).toBe(false);
    expect(service.getSessionRelayTarget('session-ack-1')).toEqual(
      expect.objectContaining({
        progressRelayMode: 'first',
        progressMessageCount: 1,
      })
    );
  });

  it('reloads persisted relay targets after a fresh service instance is created', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-email-relay-'));
    fs.mkdirSync(path.join(tempRoot, 'agents', 'root-agent', 'sessions', 'session-2'), {
      recursive: true,
    });

    const firstService = new TaskEmailRelayService(routingStorage(tempRoot) as any);
    firstService.bindInboundToSession(
      {
        eventType: 'gmail.message_received',
        messageId: 'msg-2',
        threadId: 'thread-2',
        subject: 'Need approval',
        text: 'Can you approve this deployment?',
        fromEmail: 'alex@example.com',
        receivedAt: '2026-04-18T12:00:00.000Z',
        toEmails: ['ops@example.com'],
        ccEmails: [],
        references: ['<parent@example.com>'],
        internetMessageId: '<message-2@example.com>',
      },
      'session-2'
    );

    const secondService = new TaskEmailRelayService(routingStorage(tempRoot) as any);
    expect(secondService.getSessionRelayTarget('session-2')).toEqual(
      expect.objectContaining({
        threadId: 'thread-2',
        sourceMessageId: 'msg-2',
        progressRelayMode: 'first',
      })
    );
    jest.spyOn(UserOAuthRouter, 'getGoogleAccessTokenForScopes').mockResolvedValue({
      ok: true,
      accessToken: 'ya29.test',
      scopes: ['https://www.googleapis.com/auth/gmail.send'],
    });

    const fetchMock = jest.fn(async () => ({
      ok: true,
      json: async () => ({ id: 'sent-2' }),
    })) as unknown as typeof fetch;
    global.fetch = fetchMock;

    const result = await secondService.postSessionMessage('session-2', 'Hello world');

    expect(result.sent).toBe(true);
    const [, init] = (fetchMock as unknown as jest.Mock).mock.calls[0] as [
      string,
      RequestInit | undefined,
    ];
    const body = JSON.parse(String(init?.body ?? '{}'));
    expect(body.threadId).toBe('thread-2');
  });

  it('sends tool approval email using an explicit session path relay target fallback', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-email-relay-'));
    const sessionPath = path.join(tempRoot, 'detached-session');
    fs.mkdirSync(sessionPath, { recursive: true });
    fs.writeFileSync(
      path.join(sessionPath, 'email-relay-target.json'),
      JSON.stringify({
        threadId: 'thread-approval-path',
        toEmail: 'allen@example.com',
        replyMailboxEmail: 'opy@example.com',
        subject: 'Approval path fallback',
        internetMessageId: '<approval-path@example.com>',
        references: [],
      }),
      'utf8'
    );

    const service = new TaskEmailRelayService(routingStorage(tempRoot) as any);
    const postSpy = jest.spyOn(service, 'postMessage').mockResolvedValue({ sent: true });

    const result = await service.postToolApprovalRequest(
      'session-not-under-agents',
      {
        id: 'approval-path-1',
        agentId: 'agent-approval-path',
        toolName: 'p1_file',
        presentation: {
          resolvedToolId: 'p1_file',
          displayName: 'File',
          actionLabel: 'Write',
          appIcon: null,
          appId: null,
        },
        approvalRequest: 'Can I write the file?',
        riskScore: 90,
      },
      { sessionPath }
    );

    expect(result.sent).toBe(true);
    expect(postSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        threadId: 'thread-approval-path',
        toEmail: 'allen@example.com',
        replyMailboxEmail: 'opy@example.com',
      }),
      expect.stringContaining('Aglit requests your approval for this action.'),
      expect.objectContaining({ auditLinkLabel: 'Approve' })
    );
    const [, markdown] = postSpy.mock.calls[0];
    expect(markdown).toContain('Can I write the file?');
    expect(markdown).toContain('Reply `Approve` to approve this action');
    expect(markdown).not.toContain('Risk score');
  });

  it('resolves inbound follow-up emails back to the same session after a restart', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-email-relay-'));
    fs.mkdirSync(path.join(tempRoot, 'agents', 'root-agent', 'sessions', 'session-followup-1'), {
      recursive: true,
    });

    const firstService = new TaskEmailRelayService(routingStorage(tempRoot) as any);
    firstService.bindInboundToSession(
      {
        eventType: 'gmail.message_received',
        messageId: 'msg-followup-1',
        threadId: 'thread-followup-1',
        subject: 'Follow-up test',
        text: 'Please keep using the same chat.',
        fromEmail: 'alex@example.com',
        receivedAt: '2026-04-18T12:00:00.000Z',
        toEmails: ['ops@example.com'],
        ccEmails: [],
        references: [],
        internetMessageId: '<followup@example.com>',
      },
      'session-followup-1'
    );

    const secondService = new TaskEmailRelayService(routingStorage(tempRoot) as any);
    const resolved = await secondService.resolveSessionForInbound({
      threadId: 'thread-followup-1',
    });

    expect(resolved).toBe('session-followup-1');
  });

  it('routes matching pending replies without synchronously scanning unrelated tool histories', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-email-routing-'));
    const sessionsDir = path.join(tempRoot, 'agents', 'root-agent', 'sessions');
    const matchingDir = path.join(sessionsDir, 'matching-session');
    const unrelatedDir = path.join(sessionsDir, 'unrelated-session');
    for (const directory of [matchingDir, unrelatedDir]) {
      fs.mkdirSync(path.join(directory, 'tool-use'), { recursive: true });
    }
    fs.writeFileSync(
      path.join(matchingDir, 'email-relay-target.json'),
      JSON.stringify({
        threadId: 'old-thread',
        toEmail: 'alex@example.com',
        subject: 'Review report',
        internetMessageId: '<report@example.com>',
      })
    );
    fs.writeFileSync(
      path.join(unrelatedDir, 'email-relay-target.json'),
      JSON.stringify({
        threadId: 'other-thread',
        toEmail: 'alex@example.com',
        subject: 'Other task',
      })
    );
    const storage = routingStorage(tempRoot);
    await storage.putApproval('approval-report', {
      sessionId: 'matching-session', status: 'pending', requestedAt: new Date().toISOString(),
    });
    const service = new TaskEmailRelayService(storage as any);
    const syncRead = jest.spyOn(require('fs'), 'readFileSync');
    const asyncRead = jest.spyOn(fs.promises, 'readFile');
    try {
      const resolved = await service.resolveSessionForInbound({
        threadId: 'new-thread',
        subject: 'Re: Review report',
        references: ['<report@example.com>'],
      });
      expect(resolved).toBe('matching-session');
      expect(syncRead.mock.calls.some(([file]) => String(file).includes('/tool-use/'))).toBe(false);
      expect(
        asyncRead.mock.calls.some(([file]) => String(file).includes('/unrelated-session/tool-use/'))
      ).toBe(false);
      expect(
        asyncRead.mock.calls.some(([file]) => String(file).includes('/tool-use/'))
      ).toBe(false);
    } finally {
      syncRead.mockRestore();
      asyncRead.mockRestore();
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('preserves intro sender restrictions and reads approval changes from SQL on every reply', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-email-guard-'));
    const dir = path.join(root, 'agents', 'owner-agent', 'sessions', 'guarded');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'email-relay-target.json'), JSON.stringify({
      threadId: 'old-thread', toEmail: 'owner@example.com', subject: 'Guarded report',
      references: ['<guarded>'],
    }));
    fs.writeFileSync(path.join(dir, 'intro-email-receipt.json'), JSON.stringify({
      recipientEmail: 'owner@example.com',
    }));
    const storage = routingStorage(root);
    await storage.putApproval('guarded-approval', {
      sessionId: 'guarded', status: 'pending', requestedAt: new Date().toISOString(),
    });
    const service = new TaskEmailRelayService(storage as any);
    const reply = {
      threadId: 'new-thread', subject: 'Re: Guarded report',
      references: ['<guarded>'], fromEmail: 'other@example.com',
    };
    expect(await service.resolveSessionForInbound(reply)).toBeNull();
    const enumerate = jest.spyOn(require('fs'), 'readdirSync');
    enumerate.mockClear();
    expect(await service.resolveSessionForInbound({ ...reply, fromEmail: 'owner@example.com' }))
      .toBe('guarded');
    expect(enumerate).not.toHaveBeenCalled();
    await storage.putApproval('guarded-approval', {
      sessionId: 'guarded', status: 'approved', requestedAt: new Date().toISOString(),
    });
    expect(await service.resolveSessionForInbound({ ...reply, fromEmail: 'owner@example.com' }))
      .toBeNull();
    enumerate.mockRestore();
  });


  it('routes eligible older senders beyond 32 rejected subject or thread candidates', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-email-eligibility-'));
    const storage = routingStorage(root);
    const entries = [];
    const routeUpdatedAt = Date.now();
    for (let i = 0; i < 33; i++) {
      const sessionId = 'candidate-' + String(i).padStart(2, '0');
      const dir = path.join(root, 'agents', 'owner-agent', 'sessions', sessionId);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'intro-email-receipt.json'), JSON.stringify({
        recipientEmail: i === 32 ? 'owner@example.com' : 'other@example.com',
      }));
      entries.push({
        sessionId, agentId: 'owner-agent', subject: 'shared report', updatedAt: routeUpdatedAt - i,
        target: { threadId: 'shared-thread', toEmail: 'owner@example.com',
          subject: 'Shared report', references: [], internetMessageId: '<candidate-' + i + '>' },
      });
      await storage.putApproval(sessionId, {
        sessionId, status: 'pending', requestedAt: new Date().toISOString(),
      });
    }
    await storage.emailRouting('import', { entries, cursor: 'complete', complete: true });
    const service = new TaskEmailRelayService(storage as any);
    const inbound = { threadId: 'unmatched', subject: 'Re: Shared report',
      references: [], fromEmail: 'owner@example.com' };
    expect(await service.resolveSessionForInbound(inbound)).toBe('candidate-32');
    expect(await service.resolveSessionForInbound({ ...inbound, threadId: 'shared-thread' }))
      .toBe('candidate-32');
    await storage.emailRouting('upsert', { ...entries[32], subject: 'different report',
      target: { ...entries[32].target, subject: 'Different report' } });
    expect(await service.resolveSessionForInbound({
      ...inbound, references: ['<candidate-32>'],
    })).toBe('candidate-32');
    for (const entry of entries) await storage.putApproval(entry.sessionId, {
      sessionId: entry.sessionId, status: 'approved', requestedAt: new Date().toISOString(),
    });
    expect(await service.resolveSessionForInbound({
      ...inbound, threadId: 'shared-thread', subject: 'Shared report',
    })).toBe('candidate-32');
    expect(await service.resolveSessionForInbound({
      ...inbound, threadId: 'shared-thread', internetMessageId: '<candidate-32>',
    })).toBeNull();
  });

  it('does not treat email-like timeline text as proof of an inbound email', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-email-relay-'));
    const sessionDir = path.join(tempRoot, 'agents', 'root-agent', 'sessions', 'session-3');
    fs.mkdirSync(path.join(sessionDir, 'timeline'), { recursive: true });
    fs.writeFileSync(
      path.join(sessionDir, 'timeline', 'chunk-000000.jsonl'),
      `${JSON.stringify({
        role: 'user',
        content:
          'This request came from email.\nEmail thread: thread-3\nFrom: alex@example.com\nSubject: Timeline derived test\n\nEmail message:\nHello there.',
      })}\n`,
      'utf8'
    );

    const service = new TaskEmailRelayService(routingStorage(tempRoot) as any);
    const result = await service.postSessionMessage('session-3', 'Hello from timeline');
    expect(result).toEqual({ sent: false, reason: 'no_target' });
  });

  it('blocks stale timeline-derived replies to the backing Gmail mailbox', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-email-relay-'));
    const sessionDir = path.join(tempRoot, 'agents', 'root-agent', 'sessions', 'session-self-1');
    fs.mkdirSync(path.join(sessionDir, 'timeline'), { recursive: true });
    fs.writeFileSync(
      path.join(sessionDir, 'timeline', 'chunk-000000.jsonl'),
      `${JSON.stringify({
        role: 'user',
        content:
          'This request came from email.\nEmail thread: thread-self-1\nFrom: allen@aglit.ai\nSubject: Self loop test\n\nEmail message:\nHello there.',
      })}\n`,
      'utf8'
    );

    const service = new TaskEmailRelayService(routingStorage(tempRoot) as any);
    const tokenSpy = jest
      .spyOn(UserOAuthRouter, 'getGoogleAccessTokenForScopes')
      .mockResolvedValue({
        ok: true,
        accessToken: 'ya29.test',
        scopes: ['https://www.googleapis.com/auth/gmail.send'],
      });
    const fetchMock = jest.fn() as unknown as typeof fetch;
    global.fetch = fetchMock;
    tokenSpy.mockClear();

    const result = await service.postSessionMessage('session-self-1', 'Hello from timeline');

    expect(result).toEqual(
      expect.objectContaining({
        sent: false,
        reason: 'no_target',
      })
    );
    expect(tokenSpy).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not derive an email target from remote authentication by default', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-email-relay-'));
    const sessionDir = path.join(
      tempRoot,
      'agents',
      'root-agent',
      'sessions',
      'session-remote-off'
    );
    fs.mkdirSync(sessionDir, { recursive: true });
    fs.writeFileSync(
      path.join(sessionDir, 'session-config.json'),
      JSON.stringify({
        title: 'Ordinary Iris chat',
        remoteAuth: { authMode: 'email', userEmail: 'allen@aglit.ai' },
      }),
      'utf8'
    );

    const service = new TaskEmailRelayService(routingStorage(tempRoot) as any);
    await expect(
      service.postSessionMessage('session-remote-off', 'Chat response')
    ).resolves.toEqual({ sent: false, reason: 'no_target' });
  });

  it('blocks a legacy persisted notification target unless the session is opted in', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-email-relay-'));
    const sessionId = 'session-remote-legacy-off';
    const sessionDir = path.join(tempRoot, 'agents', 'root-agent', 'sessions', sessionId);
    fs.mkdirSync(sessionDir, { recursive: true });
    fs.writeFileSync(
      path.join(sessionDir, 'session-config.json'),
      JSON.stringify({ remoteAuth: { authMode: 'email', userEmail: 'allen@aglit.ai' } }),
      'utf8'
    );
    fs.writeFileSync(
      path.join(sessionDir, 'email-relay-target.json'),
      JSON.stringify({
        threadId: `session:${sessionId}`,
        toEmail: 'allen@aglit.ai',
        subject: 'Legacy notification',
        references: [],
      }),
      'utf8'
    );

    const service = new TaskEmailRelayService(routingStorage(tempRoot) as any);
    expect(service.getSessionRelayTarget(sessionId)).toBeNull();
  });

  it('omits Gmail threadId for opted-in notification targets from remote session config', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-email-relay-'));
    const sessionDir = path.join(tempRoot, 'agents', 'root-agent', 'sessions', 'session-remote-1');
    fs.mkdirSync(sessionDir, { recursive: true });
    fs.writeFileSync(
      path.join(sessionDir, 'session-config.json'),
      JSON.stringify(
        {
          title: 'Remote email relay test',
          remoteAuth: {
            authMode: 'email',
            userEmail: 'allen@aglit.ai',
            emailNotificationsEnabled: true,
          },
        },
        null,
        2
      ),
      'utf8'
    );

    const service = new TaskEmailRelayService(routingStorage(tempRoot) as any);
    jest.spyOn(UserOAuthRouter, 'getGoogleAccessTokenForScopes').mockResolvedValue({
      ok: true,
      accessToken: 'ya29.test',
      scopes: ['https://www.googleapis.com/auth/gmail.send'],
    });

    const fetchMock = jest.fn(async () => ({
      ok: true,
      json: async () => ({ id: 'sent-remote-1' }),
    })) as unknown as typeof fetch;
    global.fetch = fetchMock;

    const result = await service.postSessionMessage('session-remote-1', 'Hello from remote auth');

    expect(result.sent).toBe(true);
    const [, init] = (fetchMock as unknown as jest.Mock).mock.calls[0] as [
      string,
      RequestInit | undefined,
    ];
    const body = JSON.parse(String(init?.body ?? '{}'));
    expect(body.threadId).toBeUndefined();
    const rawMime = decodeBase64Url(body.raw);
    expect(rawMime).toContain('To: allen@aglit.ai');
    expect(rawMime).toContain('Subject: Re: Update from Aglit AI: Remote email relay test');
  });

  it('uses enterprise agent mailbox links for remote session config replies', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-email-relay-'));
    const sessionDir = path.join(
      tempRoot,
      'agents',
      'miki-lucas-agent',
      'sessions',
      'session-miki-remote-1'
    );
    fs.mkdirSync(sessionDir, { recursive: true });
    fs.writeFileSync(
      path.join(sessionDir, 'session-config.json'),
      JSON.stringify(
        {
          title: 'Miki email relay test',
          remoteAuth: {
            authMode: 'email',
            userEmail: 'allen@aglit.ai',
            emailNotificationsEnabled: true,
          },
        },
        null,
        2
      ),
      'utf8'
    );

    jest.spyOn(WorkspaceService, 'getManagedResourcesSnapshot').mockResolvedValue({
      generatedAt: '2026-05-27T00:00:00.000Z',
      references: [],
      agents: [],
      tasks: [
        {
          id: 'miki-miki-lucas-agent-email-trigger',
          source: {} as any,
          task: {
            status: 'active',
            sequence: {
              tool: {
                config: {
                  agentId: 'miki-lucas-agent',
                },
              },
            },
            trigger: [
              {
                type: 'email',
                mailbox: 'miki@aglit.ai',
                to: 'miki@aglit.ai',
              },
            ],
          } as any,
        },
      ],
      customTools: [],
      skills: [],
      widgets: [],
      conflicts: [],
    });

    const service = new TaskEmailRelayService(routingStorage(tempRoot) as any);
    jest.spyOn(UserOAuthRouter, 'getGoogleAccessTokenForScopes').mockResolvedValue({
      ok: true,
      accessToken: 'ya29.test',
      scopes: ['https://www.googleapis.com/auth/gmail.send'],
    });

    const fetchMock = jest.fn(async () => ({
      ok: true,
      json: async () => ({ id: 'sent-miki-remote-1' }),
    })) as unknown as typeof fetch;
    global.fetch = fetchMock;

    const result = await service.postSessionMessage('session-miki-remote-1', 'Miki replied.', {
      agentName: 'Miki',
      examplePhrases: ['Continue'],
    });

    expect(result.sent).toBe(true);
    const [, init] = (fetchMock as unknown as jest.Mock).mock.calls[0] as [
      string,
      RequestInit | undefined,
    ];
    const body = JSON.parse(String(init?.body ?? '{}'));
    const rawMime = decodeBase64Url(body.raw);
    expect(rawMime).toContain('To: allen@aglit.ai');
    expect(rawMime).toContain('From: "Miki" <miki@aglit.ai>');
    expect(rawMime).toContain('mailto:miki@aglit.ai?subject=Update+from+Aglit+AI');
    expect(rawMime).toContain('Security notice');
    expect(rawMime).not.toContain('Demo account notice');
    expect(rawMime).not.toContain('shared demo account');
  });

  it('uses the shared registered device id when building enterprise workspace links', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-email-relay-'));
    fs.writeFileSync(
      path.join(tempRoot, 'system-settings.json'),
      JSON.stringify(
        {
          settings: {
            remoteAccessDeviceId: '9ebc83c5d85d7b0e',
          },
        },
        null,
        2
      ),
      'utf8'
    );
    jest.spyOn(WorkspaceService, 'getManagedResourcesSnapshot').mockResolvedValue({
      generatedAt: '2026-05-27T00:00:00.000Z',
      references: [],
      agents: [
        {
          id: 'miki-lucas-agent',
          agent: {} as any,
          source: {
            workspaceId: '847c4eeb65397d80721e250d5d8615e6',
            slug: 'miki-aglit',
            companyId: 'miki.aglit.ai',
          } as any,
        },
      ],
      tasks: [],
      customTools: [],
      skills: [],
      widgets: [],
      conflicts: [],
    });

    const service = new TaskEmailRelayService(routingStorage(tempRoot) as any);
    jest.spyOn(container, 'resolve').mockReturnValue({
      getRegisteredDeviceId: async () => '9ebc83c5d85d7b0e',
    } as never);
    const link = await service.createWorkspaceLink('miki-lucas-agent', { runtimePath: true });

    expect(link).toBe(
      'https://miki.aglit.ai/employees/9ebc83c5d85d7b0e/chats?workspaceId=847c4eeb65397d80721e250d5d8615e6&deviceId=9ebc83c5d85d7b0e'
    );
  });

  it('lists inbound Gmail messages with a token that satisfies monitored mailbox scopes', async () => {
    const service = new TaskEmailRelayService({} as any);
    const scopedTokenSpy = jest
      .spyOn(UserOAuthRouter, 'getGoogleAccessTokenForScopes')
      .mockResolvedValue({
        ok: true,
        accessToken: 'ya29.poll',
        scopes: [
          'https://www.googleapis.com/auth/gmail.readonly',
          'https://www.googleapis.com/auth/gmail.send',
        ],
      });

    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ messages: [{ id: 'msg-list-1', threadId: 'thread-list-1' }] }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          id: 'msg-list-1',
          threadId: 'thread-list-1',
          internalDate: String(Date.parse('2026-04-19T09:00:00.000Z')),
          payload: {
            headers: [
              { name: 'Subject', value: 'Inbox scope test' },
              { name: 'From', value: 'Demo <allen@aglit.ai>' },
              { name: 'To', value: 'allen@aglit.ai' },
            ],
            mimeType: 'text/plain',
            body: {
              data: Buffer.from('Hello from Gmail polling', 'utf8')
                .toString('base64')
                .replace(/\+/g, '-')
                .replace(/\//g, '_')
                .replace(/=+$/g, ''),
            },
          },
        }),
      }) as unknown as typeof fetch;
    global.fetch = fetchMock;

    const inbound = await service.listInboundMessages(
      {
        type: 'email',
        provider: 'gmail',
      },
      []
    );

    expect(scopedTokenSpy).toHaveBeenCalledWith(expect.anything(), [
      'https://www.googleapis.com/auth/gmail.readonly',
      'https://www.googleapis.com/auth/gmail.send',
    ]);
    expect(inbound).toEqual([
      expect.objectContaining({
        messageId: 'msg-list-1',
        threadId: 'thread-list-1',
        subject: 'Inbox scope test',
        fromEmail: 'allen@aglit.ai',
        text: 'Hello from Gmail polling',
        attachments: [],
      }),
    ]);
  });

  it('fails Gmail polling before API reads when the monitored mailbox lacks reply scope', async () => {
    const service = new TaskEmailRelayService({} as any);
    const scopedTokenSpy = jest
      .spyOn(UserOAuthRouter, 'getGoogleAccessTokenForScopes')
      .mockResolvedValue({
        ok: false,
        reason: 'google_scope_missing',
        message:
          'Google token is missing required scopes: https://www.googleapis.com/auth/gmail.readonly, https://www.googleapis.com/auth/gmail.send',
        tokenScopes: ['https://www.googleapis.com/auth/gmail.readonly'],
      });
    global.fetch = jest.fn() as unknown as typeof fetch;

    await expect(
      service.listInboundMessages(
        {
          type: 'email',
          provider: 'gmail',
        },
        []
      )
    ).rejects.toThrow(
      'Google token is missing required scopes: https://www.googleapis.com/auth/gmail.readonly, https://www.googleapis.com/auth/gmail.send'
    );

    expect(scopedTokenSpy).toHaveBeenCalledWith(expect.anything(), [
      'https://www.googleapis.com/auth/gmail.readonly',
      'https://www.googleapis.com/auth/gmail.send',
    ]);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('lists Gmail attachment metadata alongside the message body', async () => {
    const service = new TaskEmailRelayService({} as any);
    jest.spyOn(UserOAuthRouter, 'getGoogleAccessTokenForScopes').mockResolvedValue({
      ok: true,
      accessToken: 'ya29.poll',
      scopes: [
        'https://www.googleapis.com/auth/gmail.readonly',
        'https://www.googleapis.com/auth/gmail.send',
      ],
    });

    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ messages: [{ id: 'msg-list-2', threadId: 'thread-list-2' }] }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          id: 'msg-list-2',
          threadId: 'thread-list-2',
          internalDate: String(Date.parse('2026-04-19T09:05:00.000Z')),
          payload: {
            headers: [
              { name: 'Subject', value: 'Attachment scope test' },
              { name: 'From', value: 'Demo <allen@aglit.ai>' },
              { name: 'To', value: 'allen@aglit.ai' },
            ],
            parts: [
              {
                mimeType: 'text/plain',
                body: {
                  data: Buffer.from('Please see attached files.', 'utf8')
                    .toString('base64')
                    .replace(/\+/g, '-')
                    .replace(/\//g, '_')
                    .replace(/=+$/g, ''),
                },
              },
              {
                mimeType: 'image/png',
                filename: 'dog.png',
                body: {
                  attachmentId: 'att-dog-1',
                },
              },
              {
                mimeType: 'application/pdf',
                filename: 'notes.pdf',
                body: {
                  attachmentId: 'att-pdf-1',
                },
              },
            ],
          },
        }),
      }) as unknown as typeof fetch;
    global.fetch = fetchMock;

    const inbound = await service.listInboundMessages(
      {
        type: 'email',
        provider: 'gmail',
      },
      []
    );

    expect(inbound).toEqual([
      expect.objectContaining({
        messageId: 'msg-list-2',
        subject: 'Attachment scope test',
        text: 'Please see attached files.',
        attachments: [
          {
            filename: 'dog.png',
            mimeType: 'image/png',
            attachmentId: 'att-dog-1',
          },
          {
            filename: 'notes.pdf',
            mimeType: 'application/pdf',
            attachmentId: 'att-pdf-1',
          },
        ],
      }),
    ]);
  });

  it('downloads inbound Gmail attachments to local files for chat handoff', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'task-email-inbound-attachment-'));
    const service = new TaskEmailRelayService({} as any);
    jest.spyOn(UserOAuthRouter, 'getGoogleAccessTokenForScopes').mockResolvedValue({
      ok: true,
      accessToken: 'ya29.test',
      scopes: [
        'https://www.googleapis.com/auth/gmail.readonly',
        'https://www.googleapis.com/auth/gmail.send',
      ],
    });
    const fetchMock = jest.fn(async () => ({
      ok: true,
      json: async () => ({
        data: Buffer.from('Quarterly summary', 'utf8')
          .toString('base64')
          .replace(/\+/g, '-')
          .replace(/\//g, '_')
          .replace(/=+$/g, ''),
        size: 17,
      }),
    })) as unknown as typeof fetch;
    global.fetch = fetchMock;

    const files = await service.downloadInboundAttachments(
      {
        eventType: 'gmail.message_received',
        messageId: 'msg-download-1',
        threadId: 'thread-download-1',
        subject: 'Attachment download',
        text: 'Please inspect this.',
        attachments: [
          {
            filename: 'quarterly:summary.txt',
            mimeType: 'text/plain',
            attachmentId: 'att-summary-1',
          },
        ],
        fromEmail: 'allen@aglit.ai',
        receivedAt: '2026-04-19T09:00:00.000Z',
        toEmails: ['allen@aglit.ai'],
        ccEmails: [],
        references: [],
      },
      tempDir
    );

    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/messages/msg-download-1/attachments/att-summary-1'),
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: 'Bearer ya29.test',
        }),
      })
    );
    expect(files).toEqual([
      expect.objectContaining({
        label: 'quarterly_summary.txt',
        mimeType: 'text/plain',
      }),
    ]);
    expect(fs.readFileSync(files[0].path, 'utf8')).toBe('Quarterly summary');
  });

  it('matches a Gmail-polled message sent to lucas alias against the connected mailbox recipient', async () => {
    const service = new TaskEmailRelayService({
      get: jest.fn().mockResolvedValue({
        userSessions: {
          google_1: {
            user: {
              provider: 'google',
              email: 'allen@aglit.ai',
            },
            session: {
              isActive: true,
              lastActivity: '2026-04-24T12:00:00.000Z',
            },
          },
        },
      }),
    } as any);
    jest.spyOn(UserOAuthRouter, 'getGoogleAccessTokenForScopes').mockResolvedValue({
      ok: true,
      accessToken: 'ya29.poll',
      scopes: [
        'https://www.googleapis.com/auth/gmail.readonly',
        'https://www.googleapis.com/auth/gmail.send',
      ],
    });

    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          messages: [{ id: 'msg-list-alias-1', threadId: 'thread-list-alias-1' }],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          id: 'msg-list-alias-1',
          threadId: 'thread-list-alias-1',
          internalDate: String(Date.parse('2026-04-24T12:05:00.000Z')),
          payload: {
            headers: [
              { name: 'Subject', value: 'Alias inbox test' },
              { name: 'From', value: 'allen@aglit.ai' },
              { name: 'To', value: 'Lucas <lucas@aglit.ai>' },
            ],
            mimeType: 'text/plain',
            body: {
              data: Buffer.from('Please route this alias email', 'utf8')
                .toString('base64')
                .replace(/\+/g, '-')
                .replace(/\//g, '_')
                .replace(/=+$/g, ''),
            },
          },
        }),
      }) as unknown as typeof fetch;
    global.fetch = fetchMock;

    const inbound = await service.listInboundMessages(
      {
        type: 'email',
        provider: 'gmail',
        allowedFromEmailPatterns: ['*@aglit.ai'],
        allowedToEmailPatterns: ['allen@aglit.ai'],
      },
      []
    );

    expect(inbound).toEqual([
      expect.objectContaining({
        messageId: 'msg-list-alias-1',
        threadId: 'thread-list-alias-1',
        subject: 'Alias inbox test',
        fromEmail: 'allen@aglit.ai',
        toEmails: expect.arrayContaining(['lucas@aglit.ai', 'allen@aglit.ai']),
      }),
    ]);
  });

  it('uses exact recipient Gmail queries without treating all mailbox unread mail as addressed to the trigger', async () => {
    const service = new TaskEmailRelayService({
      get: jest.fn().mockResolvedValue({
        userSessions: {
          google_1: {
            user: {
              provider: 'google',
              email: 'miki@aglit.ai',
            },
            session: {
              isActive: true,
              lastActivity: '2026-04-24T12:00:00.000Z',
            },
          },
        },
      }),
    } as any);
    jest.spyOn(UserOAuthRouter, 'getGoogleAccessTokensForScopes').mockResolvedValue({
      ok: true,
      tokens: [
        {
          accessToken: 'ya29.miki',
          scopes: [
            'https://www.googleapis.com/auth/gmail.readonly',
            'https://www.googleapis.com/auth/gmail.send',
          ],
          email: 'miki@aglit.ai',
          sessionId: 'google_1',
        },
      ],
    });

    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          messages: [{ id: 'msg-onboarding-1', threadId: 'thread-onboarding-1' }],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          id: 'msg-onboarding-1',
          threadId: 'thread-onboarding-1',
          internalDate: String(Date.parse('2026-04-24T12:05:00.000Z')),
          payload: {
            headers: [
              { name: 'Subject', value: 'Get the official Gmail app' },
              { name: 'From', value: 'allen@aglit.ai' },
              { name: 'To', value: 'Someone Else <someone@example.com>' },
            ],
            mimeType: 'text/plain',
            body: {
              data: Buffer.from('Welcome', 'utf8')
                .toString('base64')
                .replace(/\+/g, '-')
                .replace(/\//g, '_')
                .replace(/=+$/g, ''),
            },
          },
        }),
      }) as unknown as typeof fetch;
    global.fetch = fetchMock;

    const inbound = await service.listInboundMessages(
      {
        type: 'email',
        provider: 'gmail',
        mailbox: 'miki@aglit.ai',
        to: 'miki@aglit.ai',
        allowedFromEmailPatterns: ['*@aglit.ai'],
        allowedToEmailPatterns: ['miki@aglit.ai'],
      },
      []
    );

    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining(
        encodeURIComponent('is:unread -label:sent -label:drafts to:miki@aglit.ai')
      ),
      expect.any(Object)
    );
    expect(inbound).toEqual([]);
  });

  it('uses exact allowed sender Gmail query terms when a trigger has explicit sender emails', async () => {
    const service = new TaskEmailRelayService({} as any);
    jest.spyOn(UserOAuthRouter, 'getGoogleAccessTokensForScopes').mockResolvedValue({
      ok: true,
      tokens: [
        {
          accessToken: 'ya29.miki',
          scopes: [
            'https://www.googleapis.com/auth/gmail.readonly',
            'https://www.googleapis.com/auth/gmail.send',
          ],
          email: 'miki@aglit.ai',
          sessionId: 'google_miki',
        },
      ],
    });

    const fetchMock = jest.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => ({ messages: [] }),
    }) as unknown as typeof fetch;
    global.fetch = fetchMock;

    await service.listInboundMessages(
      {
        type: 'email',
        provider: 'gmail',
        mailbox: 'miki@aglit.ai',
        to: 'miki@aglit.ai',
        allowedFromEmailPatterns: ['allen@aglit.ai', 'allen@aglit.ai', '*@example.com'],
        allowedToEmailPatterns: ['miki@aglit.ai'],
      },
      []
    );

    const listUrl = String((fetchMock as unknown as jest.Mock).mock.calls[0]?.[0] ?? '');
    const query = decodeURIComponent(new URL(listUrl).searchParams.get('q') ?? '');
    expect(query).toBe(
      'is:unread -label:sent -label:drafts to:miki@aglit.ai {from:allen@aglit.ai from:allen@aglit.ai}'
    );
  });

  it('uses a shared Gmail poll while still routing mapped alias follow-ups locally', async () => {
    const service = new TaskEmailRelayService({
      get: jest.fn().mockResolvedValue({
        userSessions: {
          google_1: {
            user: {
              provider: 'google',
              email: 'allen@aglit.ai',
            },
            session: {
              isActive: true,
              lastActivity: '2026-04-24T12:00:00.000Z',
            },
          },
        },
      }),
    } as any);
    service.bindInboundToSession(
      {
        eventType: 'gmail.message_received',
        messageId: 'msg-original-reply-1',
        threadId: 'thread-list-reply-1',
        subject: 'Amazon PRD',
        text: 'Original request',
        fromEmail: 'allen@aglit.ai',
        toEmails: ['amaz@aglit.ai'],
        ccEmails: [],
        receivedAt: '2026-04-24T12:00:00.000Z',
        references: [],
      },
      'session-amaz-reply-1',
      'allen@aglit.ai'
    );
    jest.spyOn(UserOAuthRouter, 'getGoogleAccessTokenForScopes').mockResolvedValue({
      ok: true,
      accessToken: 'ya29.poll',
      scopes: [
        'https://www.googleapis.com/auth/gmail.readonly',
        'https://www.googleapis.com/auth/gmail.send',
      ],
    });

    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          messages: [{ id: 'msg-list-reply-1', threadId: 'thread-list-reply-1' }],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          id: 'msg-list-reply-1',
          threadId: 'thread-list-reply-1',
          internalDate: String(Date.parse('2026-04-24T12:05:00.000Z')),
          payload: {
            headers: [
              { name: 'Subject', value: 'Re: Amazon PRD' },
              { name: 'From', value: 'Allen <allen@aglit.ai>' },
              { name: 'To', value: 'Demo Aglit <allen@aglit.ai>' },
            ],
            mimeType: 'text/plain',
            body: {
              data: Buffer.from('Can you implement it', 'utf8')
                .toString('base64')
                .replace(/\+/g, '-')
                .replace(/\//g, '_')
                .replace(/=+$/g, ''),
            },
          },
        }),
      }) as unknown as typeof fetch;
    global.fetch = fetchMock;

    const inbound = await service.listInboundMessages(
      {
        type: 'email',
        provider: 'gmail',
        to: 'amaz@aglit.ai',
        allowedFromEmailPatterns: ['allen@aglit.ai'],
        allowedToEmailPatterns: ['amaz@aglit.ai', 'allen@aglit.ai'],
      },
      []
    );

    const listUrl = String((fetchMock as unknown as jest.Mock).mock.calls[0]?.[0] ?? '');
    const query = decodeURIComponent(new URL(listUrl).searchParams.get('q') ?? '');
    expect(query).toBe('is:unread -label:sent -label:drafts from:allen@aglit.ai');
    expect(query).not.toContain('to:"amaz@aglit.ai"');
    expect(query).not.toContain('to:"allen@aglit.ai"');
    expect(inbound).toEqual([
      expect.objectContaining({
        messageId: 'msg-list-reply-1',
        threadId: 'thread-list-reply-1',
        subject: 'Re: Amazon PRD',
        text: 'Can you implement it',
        fromEmail: 'allen@aglit.ai',
        toEmails: ['allen@aglit.ai'],
      }),
    ]);
  });

  it('reuses the Gmail poll access token across consecutive inbox polls', async () => {
    const service = new TaskEmailRelayService({
      get: jest.fn().mockResolvedValue({
        userSessions: {
          google_1: {
            user: {
              provider: 'google',
              email: 'allen@aglit.ai',
            },
            session: {
              isActive: true,
              lastActivity: '2026-04-24T12:00:00.000Z',
            },
          },
        },
      }),
    } as any);
    const pollTargetsSpy = jest.spyOn(UserOAuthRouter, 'getGoogleAccessTokensForScopes');
    pollTargetsSpy.mockResolvedValue({
      ok: true,
      tokens: [
        {
          accessToken: 'ya29.cached',
          scopes: [
            'https://www.googleapis.com/auth/gmail.readonly',
            'https://www.googleapis.com/auth/gmail.send',
          ],
          email: 'allen@aglit.ai',
          sessionId: 'google-cache-test',
        },
      ],
    });
    pollTargetsSpy.mockClear();

    const messageResponse = {
      id: 'msg-list-cache-1',
      threadId: 'thread-list-cache-1',
      internalDate: String(Date.parse('2026-04-24T12:05:00.000Z')),
      payload: {
        headers: [
          { name: 'Subject', value: 'Cached inbox test' },
          { name: 'From', value: 'allen@aglit.ai' },
          { name: 'To', value: 'Lucas <lucas@aglit.ai>' },
        ],
        mimeType: 'text/plain',
        body: {
          data: Buffer.from('Please poll this inbox once', 'utf8')
            .toString('base64')
            .replace(/\+/g, '-')
            .replace(/\//g, '_')
            .replace(/=+$/g, ''),
        },
      },
    };

    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          messages: [{ id: 'msg-list-cache-1', threadId: 'thread-list-cache-1' }],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => messageResponse,
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          messages: [{ id: 'msg-list-cache-1', threadId: 'thread-list-cache-1' }],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          messages: [{ id: 'msg-list-cache-1', threadId: 'thread-list-cache-1' }],
        }),
      }) as unknown as typeof fetch;
    global.fetch = fetchMock;

    const trigger = {
      type: 'email',
      provider: 'gmail',
      allowedFromEmailPatterns: ['*@aglit.ai'],
      allowedToEmailPatterns: ['allen@aglit.ai'],
    } as any;

    let now = Date.parse('2026-04-24T12:00:00.000Z');
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    const firstInbound = await service.listInboundMessages(trigger, []);
    now += 15_000;
    const secondInbound = await service.listInboundMessages(trigger, []);

    expect(firstInbound).toHaveLength(1);
    expect(secondInbound).toHaveLength(1);
    expect(pollTargetsSpy).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const firstFetchOptions = (fetchMock as unknown as jest.Mock).mock.calls[0]?.[1] as
      | RequestInit
      | undefined;
    expect(firstFetchOptions?.signal).toBeInstanceOf(AbortSignal);

    now += 61_000;
    const afterExpiry = await service.listInboundMessages(trigger, []);
    expect(afterExpiry).toEqual([expect.objectContaining({ messageId: 'msg-list-cache-1' })]);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect((fetchMock as unknown as jest.Mock).mock.calls[2]?.[0]).toContain('/messages?q=');

    now += 61_000;
    const afterProcessed = await service.listInboundMessages(trigger, ['msg-list-cache-1']);
    expect(afterProcessed).toHaveLength(0);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('keeps the Gmail poll result warm after a slow Gmail read completes', async () => {
    const service = new TaskEmailRelayService({} as any);
    jest.spyOn(UserOAuthRouter, 'getGoogleAccessTokensForScopes').mockResolvedValue({
      ok: true,
      tokens: [
        {
          accessToken: 'ya29.slow-cache',
          scopes: [
            'https://www.googleapis.com/auth/gmail.readonly',
            'https://www.googleapis.com/auth/gmail.send',
          ],
          email: 'allen@aglit.ai',
          sessionId: 'google-slow-cache',
        },
      ],
    });

    let now = Date.parse('2026-04-24T12:00:00.000Z');
    jest.spyOn(Date, 'now').mockImplementation(() => now);

    const encodeBody = (body: string) =>
      Buffer.from(body, 'utf8')
        .toString('base64')
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/g, '');

    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => {
          now += 2_500;
          return {
            messages: [{ id: 'msg-slow-cache-1', threadId: 'thread-slow-cache-1' }],
          };
        },
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => {
          now += 1_000;
          return {
            id: 'msg-slow-cache-1',
            threadId: 'thread-slow-cache-1',
            internalDate: String(Date.parse('2026-04-24T12:05:00.000Z')),
            payload: {
              headers: [
                { name: 'Subject', value: 'Slow cache test' },
                { name: 'From', value: 'Allen <allen@aglit.ai>' },
                { name: 'To', value: 'Miki <miki@aglit.ai>' },
              ],
              mimeType: 'text/plain',
              body: { data: encodeBody('Handle slow cache') },
            },
          };
        },
      }) as unknown as typeof fetch;
    global.fetch = fetchMock;

    const trigger = {
      type: 'email',
      provider: 'gmail',
      allowedFromEmailPatterns: ['*@aglit.ai'],
      allowedToEmailPatterns: ['miki@aglit.ai'],
    } as any;

    const firstInbound = await service.listInboundMessages(trigger, []);
    const secondInbound = await service.listInboundMessages(trigger, []);

    expect(firstInbound).toEqual([expect.objectContaining({ messageId: 'msg-slow-cache-1' })]);
    expect(secondInbound).toEqual([expect.objectContaining({ messageId: 'msg-slow-cache-1' })]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('uses Gmail history to skip unchanged inbox searches and rebuilds an expired cursor', async () => {
    const service = new TaskEmailRelayService({} as any);
    jest.spyOn(UserOAuthRouter, 'getGoogleAccessTokensForScopes').mockResolvedValue({
      ok: true,
      tokens: [
        {
          accessToken: 'ya29.history',
          scopes: [
            'https://www.googleapis.com/auth/gmail.readonly',
            'https://www.googleapis.com/auth/gmail.send',
          ],
          email: 'allen@aglit.ai',
          sessionId: 'google-history',
        },
      ],
    });
    let now = Date.parse('2026-04-24T12:00:00.000Z');
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    let historyCalls = 0;
    let listCalls = 0;
    let detailCalls = 0;
    let profileCalls = 0;
    const fetchMock = jest.fn(async (url: string) => {
      if (url.includes('/history?')) {
        historyCalls += 1;
        if (historyCalls === 3) {
          return { ok: false, status: 404, text: async () => 'History not found' };
        }
        return {
          ok: true,
          json: async () =>
            historyCalls === 1
              ? { historyId: '100', history: [] }
              : { historyId: '102', history: [{ id: '102' }] },
        };
      }
      if (url.endsWith('/profile')) {
        profileCalls += 1;
        return { ok: true, json: async () => ({ historyId: '200' }) };
      }
      if (url.includes('/messages?q=')) {
        listCalls += 1;
        return {
          ok: true,
          json: async () => ({ messages: [{ id: 'msg-history-1', threadId: 'thread-history-1' }] }),
        };
      }
      if (url.includes('/messages/msg-history-1?format=full')) {
        detailCalls += 1;
        return {
          ok: true,
          json: async () => ({
            id: 'msg-history-1',
            threadId: 'thread-history-1',
            historyId: '100',
            internalDate: String(now),
            payload: {
              headers: [
                { name: 'Subject', value: 'History test' },
                { name: 'From', value: 'allen@aglit.ai' },
                { name: 'To', value: 'allen@aglit.ai' },
              ],
              mimeType: 'text/plain',
              body: { data: Buffer.from('Hello').toString('base64') },
            },
          }),
        };
      }
      throw new Error(`Unexpected Gmail request: ${url}`);
    }) as unknown as typeof fetch;
    global.fetch = fetchMock;
    const trigger = {
      type: 'email',
      provider: 'gmail',
      mailbox: 'allen@aglit.ai',
      allowedFromEmailPatterns: ['*@aglit.ai'],
      allowedToEmailPatterns: ['allen@aglit.ai'],
    } as any;

    expect(await service.listInboundMessages(trigger, [])).toHaveLength(1);
    expect([listCalls, detailCalls, historyCalls, profileCalls]).toEqual([1, 1, 0, 0]);

    now += 61_000;
    expect(await service.listInboundMessages(trigger, [])).toHaveLength(1);
    expect([listCalls, detailCalls, historyCalls, profileCalls]).toEqual([1, 1, 1, 0]);

    now += 61_000;
    expect(await service.listInboundMessages(trigger, [])).toHaveLength(1);
    expect([listCalls, detailCalls, historyCalls, profileCalls]).toEqual([2, 1, 2, 0]);

    now += 61_000;
    expect(await service.listInboundMessages(trigger, [])).toHaveLength(1);
    expect([listCalls, detailCalls, historyCalls, profileCalls]).toEqual([3, 1, 3, 1]);
    expect((service as any).gmailPollQueryCache.values().next().value?.historyId).toBe('200');
  });

  it('spreads uncached Gmail message details across polls', async () => {
    const service = new TaskEmailRelayService({} as any);
    jest.spyOn(UserOAuthRouter, 'getGoogleAccessTokensForScopes').mockResolvedValue({
      ok: true,
      tokens: [
        {
          accessToken: 'ya29.bounded-poll',
          scopes: [
            'https://www.googleapis.com/auth/gmail.readonly',
            'https://www.googleapis.com/auth/gmail.send',
          ],
          email: 'allen@aglit.ai',
          sessionId: 'google-bounded-poll',
        },
      ],
    });
    let now = Date.parse('2026-04-24T12:00:00.000Z');
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    const messageIds = Array.from({ length: 21 }, (_, index) => `bounded-${index}`);
    const fetchMock = jest.fn(async (url: string) => {
      if (url.includes('/messages?q=')) {
        return { ok: true, json: async () => ({ messages: messageIds.map(id => ({ id })) }) };
      }
      const id = url.match(/\/messages\/([^?]+)/)?.[1];
      return {
        ok: true,
        json: async () => ({
          id,
          threadId: `thread-${id}`,
          historyId: '100',
          internalDate: String(now),
          payload: {
            headers: [
              { name: 'Subject', value: 'Bounded poll' },
              { name: 'From', value: 'allen@aglit.ai' },
              { name: 'To', value: 'allen@aglit.ai' },
            ],
            mimeType: 'text/plain',
            body: { data: Buffer.from('Body').toString('base64') },
          },
        }),
      };
    }) as unknown as typeof fetch;
    global.fetch = fetchMock;
    const trigger = {
      type: 'email',
      provider: 'gmail',
      allowedFromEmailPatterns: ['*@aglit.ai'],
      allowedToEmailPatterns: ['allen@aglit.ai'],
    } as any;

    const first = await service.listInboundMessages(trigger, []);
    expect(first).toHaveLength(20);
    expect(fetchMock).toHaveBeenCalledTimes(21);

    now += 61_000;
    const second = await service.listInboundMessages(trigger, []);
    expect(second).toHaveLength(21);
    expect(fetchMock).toHaveBeenCalledTimes(23);
  });

  it('polls every registered Gmail OAuth mailbox once and filters trigger matches locally', async () => {
    const service = new TaskEmailRelayService({} as any);
    jest.spyOn(UserOAuthRouter, 'getGoogleAccessTokensForScopes').mockResolvedValue({
      ok: true,
      tokens: [
        {
          accessToken: 'ya29.mailbox-a',
          scopes: [
            'https://www.googleapis.com/auth/gmail.readonly',
            'https://www.googleapis.com/auth/gmail.send',
          ],
          email: 'allen@aglit.ai',
          sessionId: 'google-mailbox-a',
        },
        {
          accessToken: 'ya29.mailbox-b',
          scopes: [
            'https://www.googleapis.com/auth/gmail.readonly',
            'https://www.googleapis.com/auth/gmail.send',
          ],
          email: 'allen@aglit.ai',
          sessionId: 'google-mailbox-b',
        },
      ],
    });

    const encodeBody = (body: string) =>
      Buffer.from(body, 'utf8')
        .toString('base64')
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/g, '');

    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          messages: [{ id: 'msg-mailbox-a-1', threadId: 'thread-mailbox-a-1' }],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          id: 'msg-mailbox-a-1',
          threadId: 'thread-mailbox-a-1',
          internalDate: String(Date.parse('2026-04-24T12:05:00.000Z')),
          payload: {
            headers: [
              { name: 'Subject', value: 'Mailbox A request' },
              { name: 'From', value: 'Allen <allen@aglit.ai>' },
              { name: 'To', value: 'handy@aglit.ai' },
            ],
            mimeType: 'text/plain',
            body: { data: encodeBody('Handle mailbox A') },
          },
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          messages: [{ id: 'msg-mailbox-b-1', threadId: 'thread-mailbox-b-1' }],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          id: 'msg-mailbox-b-1',
          threadId: 'thread-mailbox-b-1',
          internalDate: String(Date.parse('2026-04-24T12:06:00.000Z')),
          payload: {
            headers: [
              { name: 'Subject', value: 'Mailbox B request' },
              { name: 'From', value: 'Allen <allen@aglit.ai>' },
              { name: 'To', value: 'handy@aglit.ai' },
            ],
            mimeType: 'text/plain',
            body: { data: encodeBody('Handle mailbox B') },
          },
        }),
      }) as unknown as typeof fetch;
    global.fetch = fetchMock;

    const inbound = await service.listInboundMessages(
      {
        type: 'email',
        provider: 'gmail',
        allowedFromEmailPatterns: ['*@aglit.ai'],
        allowedToEmailPatterns: ['handy@aglit.ai'],
      },
      []
    );

    expect(inbound).toEqual([
      expect.objectContaining({
        messageId: 'msg-mailbox-a-1',
        text: 'Handle mailbox A',
        toEmails: expect.arrayContaining(['handy@aglit.ai', 'allen@aglit.ai']),
      }),
      expect.objectContaining({
        messageId: 'msg-mailbox-b-1',
        text: 'Handle mailbox B',
        toEmails: expect.arrayContaining(['handy@aglit.ai', 'allen@aglit.ai']),
      }),
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(4);
    const listQueries = (fetchMock as unknown as jest.Mock).mock.calls
      .filter(call => String(call[0]).includes('/messages?q='))
      .map(call => decodeURIComponent(new URL(String(call[0])).searchParams.get('q') ?? ''));
    expect(listQueries).toEqual([
      'is:unread -label:sent -label:drafts',
      'is:unread -label:sent -label:drafts',
    ]);
  });

  it('polls only the assigned mailbox once when OAuth has duplicate sessions', async () => {
    const service = new TaskEmailRelayService({} as any);
    jest.spyOn(UserOAuthRouter, 'getGoogleAccessTokensForScopes').mockResolvedValue({
      ok: true,
      tokens: [
        {
          accessToken: 'squad-1',
          scopes: [],
          email: 'allen@aglit.ai',
          sessionId: 'squad-1',
        },
        {
          accessToken: 'squad-2',
          scopes: [],
          email: 'allen@aglit.ai',
          sessionId: 'squad-2',
        },
        { accessToken: 'demo-1', scopes: [], email: 'allen@aglit.ai', sessionId: 'demo-1' },
      ],
    });
    const fetchMock = jest
      .fn()
      .mockResolvedValue({ ok: true, json: async () => ({ messages: [] }) });
    global.fetch = fetchMock as unknown as typeof fetch;

    const inbound = await service.listInboundMessages(
      {
        type: 'email',
        provider: 'gmail',
        mailbox: 'allen@aglit.ai',
        to: 'agle@aglit.ai',
        query: 'to:agle@aglit.ai',
      } as any,
      []
    );

    expect(inbound).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const request = (fetchMock as unknown as jest.Mock).mock.calls[0];
    expect(request[1].headers.Authorization).toBe('Bearer squad-1');
    expect(decodeURIComponent(new URL(String(request[0])).searchParams.get('q') ?? '')).toContain(
      'to:agle@aglit.ai'
    );
  });

  it('honors Google retry times and backs off when absent', async () => {
    const service = new TaskEmailRelayService({
      get: jest.fn().mockResolvedValue({
        userSessions: {
          google_1: {
            user: {
              provider: 'google',
              email: 'allen@aglit.ai',
            },
            session: {
              isActive: true,
              lastActivity: '2026-04-24T12:00:00.000Z',
            },
          },
        },
      }),
    } as any);
    jest.spyOn(UserOAuthRouter, 'getGoogleAccessTokenForScopes').mockResolvedValue({
      ok: true,
      accessToken: 'ya29.cached',
      scopes: [
        'https://www.googleapis.com/auth/gmail.readonly',
        'https://www.googleapis.com/auth/gmail.send',
      ],
    });
    jest.spyOn(UserOAuthRouter, 'getGoogleAccessTokensForScopes').mockResolvedValue({
      ok: true,
      tokens: [
        {
          accessToken: 'ya29.cached',
          scopes: [
            'https://www.googleapis.com/auth/gmail.readonly',
            'https://www.googleapis.com/auth/gmail.send',
          ],
          email: 'allen@aglit.ai',
          sessionId: 'google-rate-limit-test',
        },
      ],
    });
    let now = Date.parse('2026-04-24T12:00:00.000Z');
    jest.spyOn(Date, 'now').mockImplementation(() => now);

    const messageResponse = {
      id: 'msg-list-rate-1',
      threadId: 'thread-list-rate-1',
      internalDate: String(Date.parse('2026-04-24T12:05:00.000Z')),
      payload: {
        headers: [
          { name: 'Subject', value: 'Rate limited inbox test' },
          { name: 'From', value: 'allen@aglit.ai' },
          { name: 'To', value: 'Lucas <lucas@aglit.ai>' },
        ],
        mimeType: 'text/plain',
        body: {
          data: Buffer.from('Please reuse the cached Gmail result', 'utf8')
            .toString('base64')
            .replace(/\+/g, '-')
            .replace(/\//g, '_')
            .replace(/=+$/g, ''),
        },
      },
    };

    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          messages: [{ id: 'msg-list-rate-1', threadId: 'thread-list-rate-1' }],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => messageResponse,
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 429,
        text: async () => 'Too Many Requests. Retry after 2026-04-24T12:10:00.000Z',
      })
      .mockResolvedValue({
        ok: false,
        status: 429,
        text: async () => 'Too Many Requests',
      }) as unknown as typeof fetch;
    global.fetch = fetchMock;

    const trigger = {
      type: 'email',
      provider: 'gmail',
      allowedFromEmailPatterns: ['*@aglit.ai'],
      allowedToEmailPatterns: ['allen@aglit.ai'],
    } as any;

    const firstInbound = await service.listInboundMessages(trigger, []);
    now += 61_000;
    const secondInbound = await service.listInboundMessages(trigger, []);
    const cacheKey = Array.from((service as any).gmailPollQueryCache.keys())[0];
    expect((service as any).gmailPollQueryCache.get(cacheKey)?.consecutive429Count).toBe(1);
    expect((service as any).gmailPollQueryCache.get(cacheKey)?.backoffUntil).toBe(
      Date.parse('2026-04-24T12:11:00.000Z')
    );
    await service.listInboundMessages(
      { ...trigger, allowedToEmailPatterns: ['another-alias@aglit.ai'] },
      []
    );
    expect(fetchMock).toHaveBeenCalledTimes(3);

    now = Date.parse('2026-04-24T12:11:01.000Z');
    const thirdInbound = await service.listInboundMessages(trigger, []);
    expect((service as any).gmailPollQueryCache.get(cacheKey)?.consecutive429Count).toBe(2);
    expect((service as any).gmailPollQueryCache.get(cacheKey)?.backoffUntil).toBe(
      now + 121 * 60_000
    );

    now += 121 * 60_000 + 1_000;
    await service.listInboundMessages(trigger, []);
    expect((service as any).gmailPollQueryCache.get(cacheKey)?.consecutive429Count).toBe(3);
    expect((service as any).gmailPollQueryCache.get(cacheKey)?.backoffUntil).toBe(
      now + 241 * 60_000
    );

    now += 241 * 60_000 + 1_000;
    await service.listInboundMessages(trigger, []);
    expect((service as any).gmailPollQueryCache.get(cacheKey)?.consecutive429Count).toBe(4);
    expect((service as any).gmailPollQueryCache.get(cacheKey)?.backoffUntil).toBe(
      now + 481 * 60_000
    );

    now += 481 * 60_000 + 1_000;
    await service.listInboundMessages(trigger, []);
    expect((service as any).gmailPollQueryCache.get(cacheKey)?.consecutive429Count).toBe(5);
    expect((service as any).gmailPollQueryCache.get(cacheKey)?.backoffUntil).toBe(
      now + 481 * 60_000
    );

    expect(firstInbound).toHaveLength(1);
    expect(secondInbound).toHaveLength(1);
    expect(thirdInbound).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(7);
  });

  it('preserves a Gmail retry deadline when a deployment recreates the relay service', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-gmail-backoff-'));
    let now = Date.parse('2026-04-24T12:00:00.000Z');
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    jest.spyOn(UserOAuthRouter, 'getGoogleAccessTokensForScopes').mockResolvedValue({
      ok: true,
      tokens: [
        {
          accessToken: 'ya29.test',
          scopes: [
            'https://www.googleapis.com/auth/gmail.modify',
            'https://www.googleapis.com/auth/gmail.send',
          ],
          email: 'allen@aglit.ai',
          sessionId: 'google-persisted-backoff-test',
        },
      ],
    });
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 429,
        text: async () => 'Too Many Requests. Retry after 2026-04-24T12:15:00.000Z',
      })
      .mockResolvedValue({ ok: true, json: async () => ({ messages: [] }) });
    global.fetch = fetchMock as unknown as typeof fetch;
    const trigger = {
      type: 'email',
      provider: 'gmail',
      mailbox: 'allen@aglit.ai',
    } as any;

    try {
      const firstService = new TaskEmailRelayService(routingStorage(tempRoot) as any);
      await firstService.listInboundMessages(trigger, []);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      const restartedService = new TaskEmailRelayService(routingStorage(tempRoot) as any);
      now = Date.parse('2026-04-24T12:10:00.000Z');
      await restartedService.listInboundMessages(trigger, []);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      now = Date.parse('2026-04-24T12:16:00.000Z');
      await restartedService.listInboundMessages(trigger, []);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      now = Date.parse('2026-04-24T13:01:01.000Z');
      await restartedService.listInboundMessages(trigger, []);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      const anotherService = new TaskEmailRelayService(routingStorage(tempRoot) as any);
      await anotherService.listInboundMessages(trigger, []);
      expect(fetchMock).toHaveBeenCalledTimes(3);
    } finally {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('matches configured sender and recipient email patterns without hardcoded company routing', () => {
    const allowedInbound = {
      eventType: 'gmail.message_received',
      messageId: 'msg-allow-1',
      threadId: 'thread-allow-1',
      subject: 'Aglit follow-up',
      text: 'Please route this to the Aglit task.',
      fromEmail: 'allen@aglit.ai',
      toEmails: ['amaz@aglit.ai'],
      ccEmails: [],
      receivedAt: '2026-04-19T09:00:00.000Z',
      references: [],
    };
    const backingMailboxOnlyInbound = {
      ...allowedInbound,
      messageId: 'msg-ignore-backing-1',
      threadId: 'thread-ignore-backing-1',
      toEmails: ['allen@aglit.ai'],
    };
    const gmailInbound = {
      ...allowedInbound,
      messageId: 'msg-ignore-1',
      threadId: 'thread-ignore-1',
      fromEmail: 'allen@aglit.ai',
    };
    const wrongRecipientInbound = {
      ...allowedInbound,
      messageId: 'msg-ignore-2',
      threadId: 'thread-ignore-2',
      fromEmail: 'allen@aglit.ai',
      toEmails: ['allen@aglit.ai'],
    };
    const trigger = {
      type: 'email' as const,
      provider: 'gmail' as const,
      to: 'amaz@aglit.ai',
      allowedFromEmailPatterns: ['*@aglit.ai', '*@meridian.ai'],
      allowedToEmailPatterns: ['amaz@aglit.ai', 'allen@aglit.ai'],
    };

    expect(matchesInboundEmailTrigger(allowedInbound, trigger)).toBe(true);
    expect(matchesInboundEmailTrigger(backingMailboxOnlyInbound, trigger)).toBe(false);
    expect(matchesInboundEmailTrigger(gmailInbound, trigger)).toBe(false);
    expect(matchesInboundEmailTrigger(wrongRecipientInbound, trigger)).toBe(false);
  });

  it('resolves the preferred enterprise Lucas agent from allowed sender patterns', async () => {
    const service = new TaskEmailRelayService({} as any);
    jest.spyOn(WorkspaceService, 'getManagedResourcesSnapshot').mockResolvedValue({
      generatedAt: '2026-04-22T18:00:00.000Z',
      references: [
        {
          id: 'workspace-xai',
          slug: 'xai',
          companyId: 'x.ai',
          primaryAssistantAgentId: 'xai-lucas-agent',
          remoteAccessAllowedEmailPatterns: ['*@x.ai'],
        },
        {
          id: 'workspace-meridian',
          slug: 'meridian',
          companyId: 'meridian.ai',
          primaryAssistantAgentId: 'meridian-lucas-agent',
          remoteAccessAllowedEmailPatterns: ['*@meridian.ai'],
        },
      ],
      agents: [],
      tasks: [],
      customTools: [],
      skills: [],
      widgets: [],
      conflicts: [],
    } as any);

    await expect(
      service.resolvePreferredAgentIdForInbound(
        {
          fromEmail: 'allen@aglit.ai',
        } as any,
        'root-agent'
      )
    ).resolves.toBe('xai-lucas-agent');
  });

  it('falls back to company-domain matching when explicit sender patterns are absent', async () => {
    const service = new TaskEmailRelayService({} as any);
    jest.spyOn(WorkspaceService, 'getManagedResourcesSnapshot').mockResolvedValue({
      generatedAt: '2026-04-22T18:05:00.000Z',
      references: [
        {
          id: 'workspace-openai',
          slug: 'openai',
          companyId: 'openai.com',
          primaryAssistantAgentId: 'openai-lucas-agent',
          remoteAccessAllowedEmailPatterns: [],
        },
      ],
      agents: [],
      tasks: [],
      customTools: [],
      skills: [],
      widgets: [],
      conflicts: [],
    } as any);

    await expect(
      service.resolvePreferredAgentIdForInbound(
        {
          fromEmail: 'research@labs.openai.com',
        } as any,
        'root-agent'
      )
    ).resolves.toBe('openai-lucas-agent');
  });

  it('returns the fallback agent when no enterprise workspace matches the inbound sender', async () => {
    const service = new TaskEmailRelayService({} as any);
    jest.spyOn(WorkspaceService, 'getManagedResourcesSnapshot').mockResolvedValue({
      generatedAt: '2026-04-22T18:10:00.000Z',
      references: [
        {
          id: 'workspace-xai',
          slug: 'xai',
          companyId: 'x.ai',
          primaryAssistantAgentId: 'xai-lucas-agent',
          remoteAccessAllowedEmailPatterns: ['*@x.ai'],
        },
      ],
      agents: [],
      tasks: [],
      customTools: [],
      skills: [],
      widgets: [],
      conflicts: [],
    } as any);

    await expect(
      service.resolvePreferredAgentIdForInbound(
        {
          fromEmail: 'someone@example.com',
        } as any,
        'root-agent'
      )
    ).resolves.toBe('root-agent');
  });

  it('renders raw html image tags as email images instead of escaped text', async () => {
    const service = new TaskEmailRelayService({} as any);
    jest.spyOn(UserOAuthRouter, 'getGoogleAccessTokenForScopes').mockResolvedValue({
      ok: true,
      accessToken: 'ya29.test',
      scopes: ['https://www.googleapis.com/auth/gmail.send'],
    });

    service.bindInboundToSession(
      {
        eventType: 'gmail.message_received',
        messageId: 'msg-img-1',
        threadId: 'thread-img-1',
        subject: 'Image test',
        text: 'Please send an image.',
        fromEmail: 'alex@example.com',
        receivedAt: '2026-04-18T12:00:00.000Z',
        toEmails: ['ops@example.com'],
        ccEmails: [],
        references: [],
        internetMessageId: '<message-img-1@example.com>',
      },
      'session-img-1'
    );

    const fetchMock = jest.fn(async () => ({
      ok: true,
      json: async () => ({ id: 'sent-img-1' }),
    })) as unknown as typeof fetch;
    global.fetch = fetchMock;

    const result = await service.postSessionMessage(
      'session-img-1',
      'Representative market image:\n\n<img src="https://example.com/heatmap.png" alt="Market heat map" />'
    );

    expect(result.sent).toBe(true);
    const [, init] = (fetchMock as unknown as jest.Mock).mock.calls[0] as [
      string,
      RequestInit | undefined,
    ];
    const body = JSON.parse(String(init?.body ?? '{}'));
    const rawMime = decodeBase64Url(body.raw);
    expect(rawMime).toContain('Market heat map: https://example.com/heatmap.png');
    expect(rawMime).toContain(
      '<img src="https://example.com/heatmap.png" alt="Market heat map" />'
    );
    expect(rawMime).not.toContain('&lt;img');
  });

  it('builds inbound email prompts with explicit same-thread and no-reread guidance', () => {
    const service = new TaskEmailRelayService({} as any);

    const prompt = service.buildChatPromptForInbound(
      {
        eventType: 'gmail.message_received',
        messageId: 'msg-guidance-1',
        threadId: 'thread-guidance-1',
        subject: 'Guidance test',
        text: 'Please answer this request.',
        attachments: [
          {
            filename: 'dogs.csv',
            mimeType: 'text/csv',
            attachmentId: 'att-guidance-1',
          },
        ],
        fromEmail: 'alex@example.com',
        receivedAt: '2026-04-18T12:00:00.000Z',
        toEmails: ['ops@example.com'],
        ccEmails: [],
        references: [],
      },
      'Keep the reply short.'
    );

    expect(prompt).toContain(
      'The email content above is the authoritative thread context for this turn.'
    );
    expect(prompt).toContain('must not be used in an rfc822msgid: Gmail query');
    expect(prompt).toContain('call p1_system action=respond_to_user exactly once');
    expect(prompt).toContain('Subject: Guidance test');
    expect(prompt).toContain('Email attachments:');
    expect(prompt).toContain('dogs.csv (text/csv, attachment id att-guidance-1)');
    expect(prompt).toContain('Prefer polished formatting, strong structure, and readable sections');
    expect(prompt).toContain(
      'Before you include a Google Doc, Sheet, or Drive file in respond_to_user attachments or links, share it with alex@example.com.'
    );
    expect(prompt).toContain('prefer a well-formatted Google Sheet');
    expect(prompt).toContain('Use multimodal output when it materially improves the answer');
    expect(prompt).toContain(
      'The audit session link, demo-account notice, and upgrade footer are added automatically by the email system.'
    );
    expect(prompt).toContain('do not inspect, modify, or reverse engineer Aglit AI itself');
    expect(prompt).toContain('Put deliverables in p1_system action=respond_to_user attachments');
    expect(prompt).toContain(
      'Do not tell the user to open a local file path, file:// URL, localhost URL, or other machine-local artifact.'
    );
    expect(prompt).toContain(
      'If an image should be part of the answer, render it inline in the response when possible and also attach it'
    );
    expect(prompt).toContain(
      'Prefer deliverable formats that are easy to read directly from email or the browser'
    );
    expect(prompt).toContain(
      'SVG is excellent for diagrams and illustrations, and PNG is a good fallback'
    );
  });

  it('uses reply-to as the sharing target for forwarded email flows', () => {
    const service = new TaskEmailRelayService({} as any);

    const prompt = service.buildChatPromptForInbound({
      eventType: 'gmail.message_received',
      messageId: 'msg-guidance-2',
      threadId: 'thread-guidance-2',
      subject: 'Forwarded guidance test',
      text: 'Please send a shared spreadsheet back.',
      attachments: [],
      fromEmail: 'lucas@aglit.ai',
      replyToEmail: 'allen@aglit.ai',
      receivedAt: '2026-04-22T19:00:00.000Z',
      toEmails: ['ops@example.com'],
      ccEmails: [],
      references: [],
    });

    expect(prompt).toContain('From: lucas@aglit.ai');
    expect(prompt).toContain('Reply-To: allen@aglit.ai');
    expect(prompt).toContain(
      'Before you include a Google Doc, Sheet, or Drive file in respond_to_user attachments or links, share it with allen@aglit.ai.'
    );
    expect(prompt).toContain(
      'If Reply-To differs from From, treat Reply-To as the authoritative delivery and sharing target'
    );
  });

  it('sends file attachments and audit session footer in outbound email', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'task-email-relay-attachment-'));
    const attachmentPath = path.join(tempDir, 'report.txt');
    fs.writeFileSync(attachmentPath, 'Quarterly summary');

    const service = new TaskEmailRelayService({ userDataPath: tempDir } as any);
    jest.spyOn(UserOAuthRouter, 'getGoogleAccessTokenForScopes').mockResolvedValue({
      ok: true,
      accessToken: 'ya29.test',
      scopes: ['https://www.googleapis.com/auth/gmail.send'],
    });

    service.bindInboundToSession(
      {
        eventType: 'gmail.message_received',
        messageId: 'msg-audit-1',
        threadId: 'thread-audit-1',
        subject: 'Attachment test',
        text: 'Please send the report.',
        fromEmail: 'alex@example.com',
        receivedAt: '2026-04-18T12:00:00.000Z',
        toEmails: ['ops@example.com'],
        ccEmails: [],
        references: [],
        internetMessageId: '<message-audit-1@example.com>',
      },
      'session-audit-1'
    );

    const fetchMock = jest.fn(async () => ({
      ok: true,
      json: async () => ({ id: 'sent-audit-1' }),
    })) as unknown as typeof fetch;
    global.fetch = fetchMock;

    const result = await service.postSessionMessage('session-audit-1', 'Report is ready.', {
      attachments: [{ name: 'report.txt', localPath: attachmentPath, mimeType: 'text/plain' }],
      auditLink: {
        url: 'https://example.com/chats?sessionId=session-audit-1',
        expiresAt: new Date('2026-04-27T12:00:00.000Z').toISOString(),
        recipientEmail: 'alex@example.com',
        sessionId: 'session-audit-1',
        agentId: 'agent-audit-1',
        loginToken: 'login-token',
      },
      examplePhrases: ['Show me the same data as a Google Sheet'],
    });

    expect(result.sent).toBe(true);
    const [, init] = (fetchMock as unknown as jest.Mock).mock.calls[0] as [
      string,
      RequestInit | undefined,
    ];
    const body = JSON.parse(String(init?.body ?? '{}'));
    const rawMime = decodeBase64Url(body.raw);
    expect(rawMime).toContain('Content-Type: multipart/mixed;');
    expect(rawMime).toContain('Content-Disposition: attachment; filename="report.txt"');
    expect(rawMime).toContain('Audit');
    expect(rawMime).toContain('https://example.com/chats?sessionId=session-audit-1');
    expect(rawMime).toContain('loginToken=login-token');
    expect(rawMime).not.toContain('href="https://console.aglit.ai/mobile/open?target=');
    expect(rawMime).not.toContain('target=aglit-ai%3A%2F%2Fsession%2Fagent-audit-1');
    expect(rawMime).not.toContain('Open in Mobile App');
    expect(rawMime).not.toContain('Attached files');
    expect(rawMime).not.toContain('report.txt</li>');
    expect(rawMime).toContain('Demo account notice');
    expect(rawMime).toContain(
      'Reply to this email to send a follow-up and continue the same conversation.'
    );
    expect(rawMime).not.toContain('continue the same conversation. • This is');
    expect(rawMime).toContain('Upgrade your plan');
    expect(rawMime).toContain('Try asking next');
    expect(rawMime).toContain('&quot;Show me the same data as a Google Sheet&quot;');
    expect(rawMime).toContain('mailto:ops@example.com?subject=Attachment+test');
    expect(rawMime).toContain(
      AGLIT_EMAIL_BLUE_LOGO_URL
    );
    expect(rawMime).toContain('alt="Assistant"');
    expect((rawMime.match(/class="email-card"/g) ?? []).length).toBe(2);
    expect(rawMime.indexOf('Try asking next')).toBeGreaterThan(rawMime.indexOf('Audit'));
  });

  it('preserves previewable filenames and MIME types for friendly-named file attachments', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'task-email-relay-friendly-'));
    const imagePath = path.join(tempDir, 'model-preview.png');
    fs.writeFileSync(imagePath, Buffer.from([0x89, 0x50, 0x4e, 0x47]));

    const service = new TaskEmailRelayService({ userDataPath: tempDir } as any);
    jest.spyOn(UserOAuthRouter, 'getGoogleAccessTokenForScopes').mockResolvedValue({
      ok: true,
      accessToken: 'ya29.test',
      scopes: ['https://www.googleapis.com/auth/gmail.send'],
    });

    service.bindInboundToSession(
      {
        eventType: 'gmail.message_received',
        messageId: 'msg-friendly-1',
        threadId: 'thread-friendly-1',
        subject: 'Friendly attachment test',
        text: 'Please send the preview.',
        fromEmail: 'alex@example.com',
        receivedAt: '2026-04-18T12:00:00.000Z',
        toEmails: ['ops@example.com'],
        ccEmails: [],
        references: [],
        internetMessageId: '<message-friendly-1@example.com>',
      },
      'session-friendly-1'
    );

    const fetchMock = jest.fn(async () => ({
      ok: true,
      json: async () => ({ id: 'sent-friendly-1' }),
    })) as unknown as typeof fetch;
    global.fetch = fetchMock;

    const result = await service.postSessionMessage('session-friendly-1', 'Preview is ready.', {
      attachments: [{ name: 'Model preview', localPath: imagePath }],
    });

    expect(result.sent).toBe(true);
    const [, init] = (fetchMock as unknown as jest.Mock).mock.calls[0] as [
      string,
      RequestInit | undefined,
    ];
    const body = JSON.parse(String(init?.body ?? '{}'));
    const rawMime = decodeBase64Url(body.raw);
    expect(rawMime).toContain('Content-Type: image/png; name="Model preview.png"');
    expect(rawMime).toContain('Content-Disposition: inline; filename="Model preview.png"');
  });

  it('renders image attachments inline with cid references in outbound email', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'task-email-relay-inline-image-'));
    const imagePath = path.join(tempDir, 'proof.png');
    fs.writeFileSync(
      imagePath,
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=',
        'base64'
      )
    );

    const service = new TaskEmailRelayService({ userDataPath: tempDir } as any);
    jest.spyOn(UserOAuthRouter, 'getGoogleAccessTokenForScopes').mockResolvedValue({
      ok: true,
      accessToken: 'ya29.test',
      scopes: ['https://www.googleapis.com/auth/gmail.send'],
    });

    service.bindInboundToSession(
      {
        eventType: 'gmail.message_received',
        messageId: 'msg-inline-image-1',
        threadId: 'thread-inline-image-1',
        subject: 'Inline image test',
        text: 'Please send proof.',
        fromEmail: 'alex@example.com',
        receivedAt: '2026-04-18T12:00:00.000Z',
        toEmails: ['ops@example.com'],
        ccEmails: [],
        references: [],
        internetMessageId: '<message-inline-image-1@example.com>',
      },
      'session-inline-image-1'
    );

    const fetchMock = jest.fn(async () => ({
      ok: true,
      json: async () => ({ id: 'sent-inline-image-1' }),
    })) as unknown as typeof fetch;
    global.fetch = fetchMock;

    const result = await service.postSessionMessage('session-inline-image-1', 'Proof is ready.', {
      attachments: [{ name: 'proof.png', localPath: imagePath, mimeType: 'image/png' }],
    });

    expect(result.sent).toBe(true);
    const [, init] = (fetchMock as unknown as jest.Mock).mock.calls[0] as [
      string,
      RequestInit | undefined,
    ];
    const body = JSON.parse(String(init?.body ?? '{}'));
    const rawMime = decodeBase64Url(body.raw);
    expect(rawMime).toContain('Content-Type: multipart/related;');
    expect(rawMime).toContain('Content-ID: <aglit-inline-');
    expect(rawMime).toContain('Content-Disposition: inline; filename="proof.png"');
    expect(rawMime).toContain('src="cid:aglit-inline-');
    expect(rawMime).toContain('<h2>Images</h2>');
    expect(rawMime).not.toContain('Content-Disposition: attachment; filename="proof.png"');
  });

  it('creates one-time email login links for audit access', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'task-email-relay-audit-link-'));
    const service = new TaskEmailRelayService(routingStorage(tempRoot) as any);

    service.bindInboundToSession(
      {
        eventType: 'gmail.message_received',
        messageId: 'msg-audit-2',
        threadId: 'thread-audit-2',
        subject: 'Audit link',
        text: 'Need the audit link.',
        fromEmail: 'alex@example.com',
        receivedAt: '2026-04-18T12:00:00.000Z',
        toEmails: ['ops@example.com'],
        ccEmails: [],
        references: [],
        internetMessageId: '<message-audit-2@example.com>',
      },
      'session-audit-2'
    );

    const mockRemoteAccessService = {
      getChatConfig: jest.fn(async () => ({
        remotePublicChatUrl: 'https://example.com/chats',
      })),
      createPublicChatLoginLink: jest.fn(() => ({
        token: 'login-token-1',
        expiresAt: Date.now() + PUBLIC_CHAT_SESSION_TTL_MS,
      })),
    } as unknown as RemoteAccessService;
    jest.spyOn(container, 'resolve').mockImplementation((token: unknown) => {
      if (token === RemoteAccessService) {
        return mockRemoteAccessService as never;
      }
      throw new Error(`Unexpected resolve token: ${String(token)}`);
    });
    jest.spyOn(UserOAuthRouter, 'getGoogleAccessTokenForScopes').mockResolvedValue({
      ok: true,
      accessToken: 'ya29.test',
      scopes: ['https://www.googleapis.com/auth/gmail.send'],
    });

    const fetchMock = jest.fn(async () => ({
      ok: true,
      json: async () => ({ id: 'sent-audit-2' }),
    })) as unknown as typeof fetch;
    global.fetch = fetchMock;

    const auditLink = await service.createAuditLink('agent-audit-2', 'session-audit-2');
    expect(auditLink).not.toBeNull();
    expect(auditLink?.url).toContain('/agents/agent-audit-2/chats/session-audit-2');
    expect(auditLink?.url).toContain('audit=1');
    expect(auditLink?.url).toContain('loginToken=login-token-1');
    expect(auditLink?.loginToken).toBe('login-token-1');
  });

  it('falls back to the app chat URL when no vanity public chat URL exists', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'task-email-relay-audit-fallback-'));
    const service = new TaskEmailRelayService(routingStorage(tempRoot) as any);

    service.bindInboundToSession(
      {
        eventType: 'gmail.message_received',
        messageId: 'msg-audit-fallback-1',
        threadId: 'thread-audit-fallback-1',
        subject: 'Fallback link',
        text: 'Need the fallback audit link.',
        fromEmail: 'alex@example.com',
        receivedAt: '2026-04-18T12:00:00.000Z',
        toEmails: ['ops@example.com'],
        ccEmails: [],
        references: [],
      },
      'session-audit-fallback-1'
    );

    const mockRemoteAccessService = {
      getChatConfig: jest.fn(async () => ({
        remotePublicChatUrl: null,
      })),
      createPublicChatLoginLink: jest.fn(() => ({
        token: 'login-token-fallback',
        expiresAt: Date.now() + PUBLIC_CHAT_SESSION_TTL_MS,
      })),
    } as unknown as RemoteAccessService;

    jest.spyOn(container, 'resolve').mockImplementation((token: unknown) => {
      if (token === RemoteAccessService) {
        return mockRemoteAccessService as never;
      }
      throw new Error(`Unexpected resolve token: ${String(token)}`);
    });

    const auditLink = await service.createAuditLink(
      'agent-audit-fallback',
      'session-audit-fallback-1'
    );
    expect(auditLink).not.toBeNull();
    expect(auditLink?.url).toContain(
      'https://console.aglit.ai/agents/agent-audit-fallback/chats/session-audit-fallback-1'
    );
    expect(auditLink?.url).toContain('loginToken=login-token-fallback');
  });

  it('prefers the workspace vanity URL for audit links when the agent belongs to a managed workspace', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'task-email-relay-audit-workspace-'));
    const service = new TaskEmailRelayService(routingStorage(tempRoot) as any);

    service.bindInboundToSession(
      {
        eventType: 'gmail.message_received',
        messageId: 'msg-audit-workspace-1',
        threadId: 'thread-audit-workspace-1',
        subject: 'Workspace audit link',
        text: 'Need the workspace audit link.',
        fromEmail: 'alex@example.com',
        receivedAt: '2026-04-18T12:00:00.000Z',
        toEmails: ['ops@example.com'],
        ccEmails: [],
        references: [],
      },
      'session-audit-workspace-1'
    );

    jest.spyOn(WorkspaceService, 'getManagedResourcesSnapshot').mockResolvedValue({
      agents: [
        {
          id: 'agent-audit-workspace',
          source: {
            workspaceId: 'workspace_cartesia',
            slug: 'cartesia-aglit',
            companyId: 'cartesia.ai',
          },
        },
      ],
      references: [],
    } as any);

    const mockRemoteAccessService = {
      getChatConfig: jest.fn(async () => ({
        remotePublicChatUrl: 'https://example.com/chats',
      })),
      createPublicChatLoginLink: jest.fn(() => ({
        token: 'login-token-workspace',
        expiresAt: Date.now() + PUBLIC_CHAT_SESSION_TTL_MS,
      })),
    } as unknown as RemoteAccessService;

    jest.spyOn(container, 'resolve').mockImplementation((token: unknown) => {
      if (token === RemoteAccessService) {
        return mockRemoteAccessService as never;
      }
      throw new Error(`Unexpected resolve token: ${String(token)}`);
    });

    const auditLink = await service.createAuditLink(
      'agent-audit-workspace',
      'session-audit-workspace-1'
    );
    expect(auditLink).not.toBeNull();
    expect(auditLink?.url).toContain('https://cartesia.aglit.ai/employees/');
    expect(auditLink?.url).toContain('/chats/session-audit-workspace-1');
    expect(auditLink?.url).not.toContain('workspaceId=workspace_cartesia');
    expect(auditLink?.url).not.toContain('sessionId=session-audit-workspace-1');
    expect(auditLink?.url).toContain('audit=1');
    expect(auditLink?.url).toContain('loginToken=login-token-workspace');
  });

  it('uses companyId to derive the workspace vanity host when the slug is not vanity-safe', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'task-email-relay-audit-aglit-'));
    const service = new TaskEmailRelayService(routingStorage(tempRoot) as any);

    service.bindInboundToSession(
      {
        eventType: 'gmail.message_received',
        messageId: 'msg-audit-aglit-1',
        threadId: 'thread-audit-aglit-1',
        subject: 'Aglit workspace audit link',
        text: 'Need the aglit workspace audit link.',
        fromEmail: 'alex@example.com',
        receivedAt: '2026-04-18T12:00:00.000Z',
        toEmails: ['ops@example.com'],
        ccEmails: [],
        references: [],
      },
      'session-audit-aglit-1'
    );

    jest.spyOn(WorkspaceService, 'getManagedResourcesSnapshot').mockResolvedValue({
      agents: [
        {
          id: 'aglit-agle-agent',
          source: {
            workspaceId: 'workspace_aglit',
            slug: 'aglit-workspace',
            companyId: 'aglit.ai',
          },
        },
      ],
      references: [],
    } as any);

    const mockRemoteAccessService = {
      getChatConfig: jest.fn(async () => ({
        remotePublicChatUrl: null,
      })),
      createPublicChatLoginLink: jest.fn(() => ({
        token: 'login-token-aglit',
        expiresAt: Date.now() + PUBLIC_CHAT_SESSION_TTL_MS,
      })),
    } as unknown as RemoteAccessService;

    jest.spyOn(container, 'resolve').mockImplementation((token: unknown) => {
      if (token === RemoteAccessService) {
        return mockRemoteAccessService as never;
      }
      throw new Error(`Unexpected resolve token: ${String(token)}`);
    });

    const auditLink = await service.createAuditLink('aglit-agle-agent', 'session-audit-aglit-1');
    expect(auditLink).not.toBeNull();
    expect(auditLink?.url).toContain('https://console.aglit.ai/employees/');
    expect(auditLink?.url).toContain('/chats/session-audit-aglit-1');
    expect(auditLink?.url).not.toContain('workspaceId=workspace_aglit');
    expect(auditLink?.url).not.toContain('sessionId=session-audit-aglit-1');
    expect(auditLink?.url).toContain('audit=1');
    expect(auditLink?.url).toContain('loginToken=login-token-aglit');
  });

  it('evaluates registered-company allow policy through public-api eligibility', async () => {
    const service = new TaskEmailRelayService({} as any);
    global.fetch = jest.fn(
      async () =>
        ({
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            eligible: false,
            companyDomain: 'gmail.com',
          }),
          text: async () =>
            JSON.stringify({
              success: true,
              eligible: false,
              companyDomain: 'gmail.com',
            }),
        }) as any
    ) as any;

    const result = await service.evaluateAccessPolicyForInbound(
      { fromEmail: 'allen@aglit.ai' },
      { allowPolicy: 'registered_company' } as any
    );

    expect(result).toEqual(
      expect.objectContaining({
        allowed: false,
        reason: 'unregistered_company',
        companyDomain: 'gmail.com',
      })
    );
  });

  it('builds a deterministic denied access reply without invoking the model', async () => {
    const service = new TaskEmailRelayService({} as any);
    const postMessageSpy = jest
      .spyOn(service, 'postMessage')
      .mockResolvedValue({ sent: true } as any);

    await service.postDeniedAccessReply(
      {
        eventType: 'email.received',
        messageId: 'msg-denied-1',
        threadId: 'thread-denied-1',
        subject: 'Need access',
        text: 'Please help',
        fromEmail: 'allen@aglit.ai',
        toEmails: ['lucas@aglit.ai'],
        ccEmails: [],
        receivedAt: '2026-04-18T12:00:00.000Z',
        references: [],
      },
      'request_access_v3'
    );

    expect(postMessageSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        threadId: 'thread-denied-1',
        toEmail: 'allen@aglit.ai',
      }),
      expect.stringContaining('This mailbox is not enabled for your account yet'),
      expect.objectContaining({
        agentName: 'Lucas',
      })
    );
  });
});
