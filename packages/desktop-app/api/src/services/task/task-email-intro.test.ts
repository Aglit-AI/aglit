/// <reference types="jest" />
import * as fs from 'fs';
import { ReadableStream } from 'node:stream/web';
import { MessageChannel, MessagePort } from 'node:worker_threads';
import * as os from 'os';
import * as path from 'path';
import { container } from 'tsyringe';

import { AGLIT_EMAIL_BLUE_LOGO_URL } from '../../../../../types/src/html-templates';
import { UserOAuthRouter } from '../../routers/user-oauth-router';
import { PUBLIC_CHAT_SESSION_TTL_MS, RemoteAccessService } from '../remote/remote-access-service';
import * as WorkspaceService from '../workspace/workspace-service';
import { TaskEmailRelayService, matchesInboundEmailTrigger } from './task-email-relay-service';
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

function decodeBase64Url(value: string): string {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const padding = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
  return Buffer.from(`${normalized}${padding}`, 'base64').toString('utf8');
}

describe('TaskEmailRelayService', () => {
  const originalFetch = global.fetch;

  describe('recipient intro email', () => {
    let tempRoot: string;
    let service: TaskEmailRelayService;
    let fetchMock: jest.Mock;
    let createLoginLink: jest.Mock;
    let readAliases: jest.SpyInstance;
    let routingBackend: SqliteStorageBackend;
    let relays: TaskEmailRelayService[];
    const createRelay = () => {
      const relay = new TaskEmailRelayService({
        userDataPath: tempRoot,
        emailRouting: (action: string, input = {}) => routingBackend.emailRouting(action, input),
      } as any);
      relays.push(relay);
      return relay;
    };
    const agentId = 'aglit-milly-agent';
    const mailboxEmail = 'allen@aglit.ai';
    const recipient = 'allen@aglit.ai';
    const intro = (sessionId = 'intro-allen', recipientEmail = recipient) => ({
      agentId,
      sessionId,
      recipientEmail,
      mailboxEmail,
      replyAlias: 'milly@aglit.ai',
      agentName: 'Milly',
      workspaceId: 'demo-workspace',
      emailTaskId: 'email-milly-task',
    });
    const createRecipientChat = (sessionId: string, userEmail: string) => {
      const dir = path.join(tempRoot, 'agents', agentId, 'sessions', sessionId);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'session-config.json'),
        JSON.stringify({
          agentId,
          sessionId,
          workspaceId: 'demo-workspace',
          remoteAuth: { authMode: 'email', userEmail },
        })
      );
      return dir;
    };

    beforeEach(() => {
      tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-intro-test-'));
      routingBackend = new SqliteStorageBackend(tempRoot);
      relays = [];
      service = createRelay();
      readAliases = jest
        .spyOn(TaskEmailRelayService.prototype as any, 'fetchGmailJson')
        .mockResolvedValue({
          sendAs: [{ sendAsEmail: 'milly@aglit.ai', verificationStatus: 'accepted' }],
        });
      createRecipientChat('intro-allen', recipient);
      createLoginLink = jest.fn((_agent, sessionId, email) => ({
        token: `test-login-${sessionId}-${email}`,
        expiresAt: Date.now() + PUBLIC_CHAT_SESSION_TTL_MS,
      }));
      jest.spyOn(container, 'resolve').mockImplementation((token: any) => {
        if (token === RemoteAccessService)
          return {
            getChatConfig: jest.fn(async () => ({
              remotePublicChatUrl: 'https://console.aglit.app/',
            })),
            createPublicChatLoginLink: createLoginLink,
          } as never;
        throw new Error('Unexpected container dependency');
      });
      jest.spyOn(UserOAuthRouter, 'getGoogleAccessTokensForScopes').mockResolvedValue({
        ok: true,
        tokens: [
          {
            accessToken: 'squad-test-token',
            scopes: [],
            email: 'allen@aglit.ai',
            sessionId: 'squad',
          },
          { accessToken: 'demo-test-token', scopes: [], email: mailboxEmail, sessionId: 'demo' },
        ],
      });
      fetchMock = jest.fn(async () => ({
        ok: true,
        json: async () => ({
          id: `sent-${fetchMock.mock.calls.length}`,
          threadId: `thread-${fetchMock.mock.calls.length}`,
        }),
      }));
      global.fetch = fetchMock as typeof fetch;
    });

    afterEach(async () => {
      // Route persistence is queued; drain every restarted relay before closing its database.
      await Promise.all(relays.map(relay => (relay as any).emailRouting.writes));
      await routingBackend.close();
      fs.rmSync(tempRoot, { recursive: true, force: true });
    });

    it('sends separate Milly intros with recipient-bound login, correct sender and reply routing', async () => {
      const jeremy = 'allen@aglit.ai';
      createRecipientChat('intro-jeremy', jeremy);
      const allenResult = await service.sendIntroEmail(intro());
      const jeremyResult = await service.sendIntroEmail(intro('intro-jeremy', jeremy));
      expect(allenResult).toEqual(
        expect.objectContaining({ sent: true, sentMessageId: 'sent-1', sentThreadId: 'thread-1' })
      );
      expect(jeremyResult).toEqual(
        expect.objectContaining({ sent: true, sentMessageId: 'sent-2', sentThreadId: 'thread-2' })
      );
      expect(createLoginLink.mock.calls.map(call => call.slice(0, 3))).toEqual([
        [agentId, 'intro-allen', recipient],
        [agentId, 'intro-jeremy', jeremy],
      ]);
      fetchMock.mock.calls.forEach(([, init], index) => {
        expect(init.headers.Authorization).toBe('Bearer demo-test-token');
        const body = JSON.parse(init.body);
        expect(body.threadId).toBeUndefined();
        const mime = decodeBase64Url(body.raw);
        expect(mime).toContain('From: "Milly" <milly@aglit.ai>');
        expect(mime).toContain('Reply-To: milly@aglit.ai');
        expect(mime).toContain(`To: ${index === 0 ? recipient : jeremy}`);
        expect(mime).not.toMatch(/^Cc:|^Bcc:|^In-Reply-To:/m);
        expect(mime).toContain('loginToken=');
        expect(mime).toContain('Open Aglit');
        expect(mime).toContain('reply to this email');
        expect(mime).toContain('Content-Type: text/html');
        expect(mime).toContain(AGLIT_EMAIL_BLUE_LOGO_URL);
      });
      expect(readAliases).toHaveBeenCalledWith('/settings/sendAs', 'demo-test-token');
      const freshService = createRelay();
      expect(
        await freshService.resolveSessionForInbound({
          threadId: 'thread-1',
          messageId: 'real-reply-1',
          fromEmail: recipient,
        })
      ).toBe('intro-allen');
      expect(
        await freshService.resolveSessionForInbound({
          threadId: 'thread-2',
          messageId: 'real-reply-2',
          fromEmail: jeremy,
        })
      ).toBe('intro-jeremy');
      expect(
        await freshService.resolveSessionForInbound({
          threadId: 'thread-1',
          messageId: 'other-person',
          fromEmail: jeremy,
        })
      ).toBeNull();
      // The sent origin is not a user reply and must never launch work.
      expect(
        await freshService.resolveSessionForInbound({
          threadId: 'thread-1',
          messageId: 'sent-1',
          fromEmail: recipient,
        })
      ).toBeNull();
      expect(
        await freshService.resolveSessionForInbound({
          threadId: 'thread-1',
          messageId: 'sent-1',
          internetMessageId: allenResult.internetMessageId,
        })
      ).toBeNull();
    });

    it.each([
      ['Mike', 'mike@aglit.ai', 'allen@aglit.ai'],
      ['Agle', 'agle@aglit.ai', 'allen@aglit.ai'],
      ['Eglit', 'eglit@aglit.ai', 'allen@aglit.ai'],
      ['Miki', 'miki@aglit.ai', 'allen@aglit.ai'],
      ['Milly', 'milly@aglit.ai', 'allen@aglit.ai'],
      ['Iris', 'iris@aglit.ai', 'allen@aglit.ai'],
      ['Brian', 'brian@aglit.ai', 'allen@aglit.ai'],
    ])(
      'replies as %s on an ordinary inbound thread without intro metadata',
      async (name, alias, mailbox) => {
        jest.spyOn(service as any, 'getConnectedGoogleMailboxEmail').mockResolvedValue(mailbox);
        jest.spyOn(UserOAuthRouter, 'getGoogleAccessTokenForScopes').mockResolvedValue({
          ok: true,
          accessToken: 'ordinary-reply-test-token',
          scopes: ['https://www.googleapis.com/auth/gmail.send'],
        });
        readAliases.mockResolvedValue({
          sendAs: [{ sendAsEmail: alias, verificationStatus: 'accepted' }],
        });
        const trigger = { mailbox, to: alias };
        expect(service.resolveMailboxIdentity(trigger)).toBe(mailbox);
        expect(service.resolveReplyMailboxIdentity(trigger)).toBe(alias);
        // Repair an existing thread that previously persisted the shared login mailbox.
        service.setSessionRelayTarget('intro-allen', {
          threadId: 'ordinary-thread',
          toEmail: recipient,
          replyMailboxEmail: mailbox,
          subject: 'Please reply',
          references: [],
        });
        service.bindInboundToSession(
          {
            threadId: 'ordinary-thread',
            messageId: 'ordinary-inbound',
            fromEmail: recipient,
            replyToEmail: recipient,
            toEmails: [alias],
            subject: 'Please reply',
            references: [],
            internetMessageId: '<ordinary-inbound@example.com>',
          } as any,
          'intro-allen',
          service.resolveReplyMailboxIdentity(trigger)
        );
        expect(service.getSessionRelayTarget('intro-allen')?.senderMailboxEmail).toBeUndefined();
        expect(
          (
            await service.postSessionMessage('intro-allen', 'Here is your reply.', {
              agentName: name,
            })
          ).sent
        ).toBe(true);
        expect(readAliases).toHaveBeenCalledWith('/settings/sendAs', 'ordinary-reply-test-token');
        const body = JSON.parse(fetchMock.mock.calls[0][1].body);
        const mime = decodeBase64Url(body.raw);
        expect(body.threadId).toBe('ordinary-thread');
        expect(mime.match(/^From:.*<([^>]+)>$/m)?.[1]).toBe(alias);
        expect(mime.match(/^Reply-To:.*$/gm)).toEqual([`Reply-To: ${alias}`]);
        expect(mime.match(/^To:.*$/gm)).toEqual([`To: ${recipient}`]);
        expect(mime).toContain(`To: ${recipient}`);
        expect(mime).toContain('In-Reply-To: <ordinary-inbound@example.com>');
        expect(mime).not.toContain(`From: "${name}" <${mailbox}>`);
      }
    );

    it.each(['pending', 'missing', 'unreadable'])(
      'does not send an ordinary reply with a %s alias',
      async state => {
        jest
          .spyOn(service as any, 'getConnectedGoogleMailboxEmail')
          .mockResolvedValue(mailboxEmail);
        jest.spyOn(UserOAuthRouter, 'getGoogleAccessTokenForScopes').mockResolvedValue({
          ok: true,
          accessToken: 'ordinary-reply-test-token',
          scopes: ['https://www.googleapis.com/auth/gmail.send'],
        });
        if (state === 'unreadable') readAliases.mockRejectedValueOnce(new Error('scope denied'));
        else
          readAliases.mockResolvedValueOnce({
            sendAs:
              state === 'missing'
                ? []
                : [{ sendAsEmail: 'milly@aglit.ai', verificationStatus: 'pending' }],
          });
        service.bindInboundToSession(
          {
            threadId: 'ordinary-thread',
            messageId: 'ordinary-inbound',
            fromEmail: recipient,
            toEmails: ['milly@aglit.ai'],
            subject: 'Please reply',
            references: [],
          } as any,
          'intro-allen'
        );
        expect(
          await service.postSessionMessage('intro-allen', 'Here is your reply.', {
            agentName: 'Milly',
          })
        ).toEqual(expect.objectContaining({ sent: false, reason: 'auth_missing' }));
        expect(fetchMock).not.toHaveBeenCalled();
      }
    );

    it('returns the original receipt after restart without resending', async () => {
      const first = await service.sendIntroEmail(intro());
      service = createRelay();
      expect(await service.sendIntroEmail(intro())).toEqual({ ...first, alreadySent: true });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(createLoginLink).toHaveBeenCalledTimes(1);
    });

    it('keeps a mocked reply and completion bound to the Demo sender after restarts', async () => {
      await service.sendIntroEmail(intro());
      service = createRelay();
      service.bindInboundToSession(
        {
          threadId: 'thread-1',
          messageId: 'recipient-reply',
          fromEmail: recipient,
          replyToEmail: 'other@example.com',
          toEmails: ['milly@aglit.ai'],
          subject: 'My first task',
          internetMessageId: '<recipient-reply@example.com>',
          references: [],
        } as any,
        'intro-allen'
      );
      service = createRelay();
      expect(
        (
          await service.postSessionMessage('intro-allen', 'Your task is finished.', {
            agentName: 'Milly',
          })
        ).sent
      ).toBe(true);
      const [, init] = fetchMock.mock.calls[1];
      expect(init.headers.Authorization).toBe(fetchMock.mock.calls[0][1].headers.Authorization);
      const body = JSON.parse(init.body);
      expect(body.threadId).toBe('thread-1');
      const mime = decodeBase64Url(body.raw);
      expect(mime).toContain('From: "Milly" <milly@aglit.ai>');
      expect(mime).toContain('Reply-To: milly@aglit.ai');
      expect(mime).toContain(`To: ${recipient}`);
      expect(mime).toContain('In-Reply-To: <recipient-reply@example.com>');
      expect(mime).toContain('Your task is finished.');
    });

    it('supports first login from a server-bound empty intro inbox without impersonating its recipient', async () => {
      const configPath = path.join(
        tempRoot,
        'agents',
        agentId,
        'sessions',
        'intro-allen',
        'session-config.json'
      );
      fs.writeFileSync(
        configPath,
        JSON.stringify({
          agentId,
          workspaceId: 'demo-workspace',
          emailIntro: { recipientEmail: recipient, emailTaskId: 'email-milly-task' },
        })
      );
      expect((await service.sendIntroEmail(intro())).sent).toBe(true);
      expect(JSON.parse(fs.readFileSync(configPath, 'utf8')).remoteAuth).toBeUndefined();
    });

    it('keeps uncertain delivery claimed across restarts', async () => {
      fetchMock.mockRejectedValueOnce(new Error('connection closed after send'));
      expect(await service.sendIntroEmail(intro())).toEqual(
        expect.objectContaining({ sent: false, reason: 'network_error' })
      );
      service = createRelay();
      expect(await service.sendIntroEmail(intro())).toEqual(
        expect.objectContaining({ sent: false, reason: 'duplicate' })
      );
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('does not resend an accepted message with incomplete Gmail receipts', async () => {
      fetchMock.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ id: 'accepted-no-thread' }),
      });
      expect(await service.sendIntroEmail(intro())).toEqual(
        expect.objectContaining({ sent: false, reason: 'api_error' })
      );
      expect(await service.sendIntroEmail(intro())).toEqual(
        expect.objectContaining({ sent: false, reason: 'duplicate' })
      );
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('rejects other recipients, agents and workspaces before creating links or sending', async () => {
      for (const input of [
        { ...intro(), recipientEmail: 'other@example.com' },
        { ...intro(), agentId: 'aglit-agle-agent' },
        { ...intro(), workspaceId: 'squad-workspace' },
      ]) {
        expect((await service.sendIntroEmail(input)).sent).toBe(false);
      }
      expect(createLoginLink).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('does not fall back to Squad credentials when the Demo connection is unavailable', async () => {
      jest.spyOn(UserOAuthRouter, 'getGoogleAccessTokensForScopes').mockResolvedValue({
        ok: true,
        tokens: [
          {
            accessToken: 'squad-test-token',
            scopes: [],
            email: 'allen@aglit.ai',
            sessionId: 'squad',
          },
        ],
      });
      expect(await service.sendIntroEmail(intro())).toEqual(
        expect.objectContaining({ sent: false, reason: 'auth_missing' })
      );
      expect(fetchMock).not.toHaveBeenCalled();
      expect(
        fs.existsSync(
          path.join(
            tempRoot,
            'agents',
            agentId,
            'sessions',
            'intro-allen',
            'intro-email-receipt.json'
          )
        )
      ).toBe(false);
    });

    it('claims one send when calls overlap', async () => {
      const results = await Promise.all([
        service.sendIntroEmail(intro()),
        service.sendIntroEmail(intro()),
      ]);
      expect(results.filter(result => result.sent)).toHaveLength(1);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it.each(['pending', 'missing', 'unreadable', 'different'])(
      'does not send or fall back for a %s alias',
      async state => {
        if (state === 'unreadable') readAliases.mockRejectedValueOnce(new Error('scope denied'));
        else
          readAliases.mockResolvedValueOnce({
            sendAs:
              state === 'missing'
                ? []
                : [
                    {
                      sendAsEmail: state === 'different' ? 'brian@aglit.ai' : 'milly@aglit.ai',
                      verificationStatus: state === 'different' ? 'accepted' : 'pending',
                    },
                  ],
          });
        expect(await service.sendIntroEmail(intro())).toEqual(
          expect.objectContaining({ sent: false, reason: 'auth_missing' })
        );
        expect(fetchMock).not.toHaveBeenCalled();
        expect(
          fs.existsSync(
            path.join(
              tempRoot,
              'agents',
              agentId,
              'sessions',
              'intro-allen',
              'intro-email-receipt.json'
            )
          )
        ).toBe(false);
        // A pre-send verification failure permits a later authorized configuration repair.
        readAliases.mockResolvedValueOnce({
          sendAs: [{ sendAsEmail: 'milly@aglit.ai', verificationStatus: 'accepted' }],
        });
        expect((await service.sendIntroEmail(intro())).sent).toBe(true);
        expect(fetchMock).toHaveBeenCalledTimes(1);
      }
    );
  });

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });
});
