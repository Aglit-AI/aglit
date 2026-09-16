import 'reflect-metadata';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import sharp from 'sharp';

import { getToolActionInputSchema } from '../../../../../types/src/generated/tool-schemas';
import { collectAssistantMessageAttachments } from '../../../../src/components/chat/text/completedTodoProofItems';
import { PathManager } from '../../utils/path-manager';
import * as timeline from '../chat/session-timeline-log';

Object.assign(globalThis, {
  ReadableStream: require('node:stream/web').ReadableStream,
  MessagePort: require('node:worker_threads').MessagePort,
  MessageChannel: require('node:worker_threads').MessageChannel,
});
const { SystemToolsProvider } = require('./first-party-providers/system/system-tools');

describe('user-facing proof contracts', () => {
  it('generates the same strict proof contract for replies and clarification', () => {
    const reply = getToolActionInputSchema('p1_system', 'respond_to_user');
    const clarification = getToolActionInputSchema('p1_system', 'request_clarification');
    expect(clarification?.additionalProperties).toBe(false);
    expect(clarification?.properties.proof.properties).toEqual(reply?.properties.proof.properties);
    expect(clarification?.properties.proof.anyOf).toEqual([
      { required: ['assetUri'] },
      { required: ['imageAssetUri'] },
    ]);
    expect(clarification?.properties.proof.additionalProperties).toBe(false);
    expect(clarification?.properties.proof.properties.boundingBox.additionalProperties).toBe(false);
  });
});

describe('user-facing clarification proof', () => {
  const agentId = 'proof-card-agent';
  const sessionId = 'proof-card-session';
  const assetUri = `/session-assets/${agentId}/${sessionId}/evidence.png`;
  let userDataPath: string;
  let sessionPath: string;
  let provider: any;

  beforeEach(async () => {
    userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-proof-cards-'));
    sessionPath = path.join(userDataPath, 'agents', agentId, 'sessions', sessionId);
    fs.mkdirSync(sessionPath, { recursive: true });
    jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(userDataPath);
    await sharp({ create: { width: 48, height: 48, channels: 3, background: '#327aba' } })
      .png()
      .toFile(path.join(sessionPath, 'evidence.png'));
    provider = Object.create(SystemToolsProvider.prototype);
    Object.assign(provider, {
      consumePendingHandoffInput: jest.fn().mockReturnValue(null),
      ensureSessionPaths: jest.fn().mockReturnValue({ sessionPath }),
      toolApprovalService: { listPendingApprovalsForSession: jest.fn().mockReturnValue([]) },
      sessionTodoService: {
        getSummary: jest.fn().mockResolvedValue({ unresolvedItems: [{ id: 'pending-input' }] }),
      },
      registerWaitingUserReply: jest.fn(),
      postSlackRelayMessage: jest.fn().mockResolvedValue(undefined),
      postEmailRelayMessage: jest.fn().mockResolvedValue(undefined),
      maybeSpeakEmailRelayMessage: jest.fn().mockResolvedValue(undefined),
      agentService: {
        getAgent: jest.fn().mockResolvedValue({ name: 'Proof reviewer' }),
        sendTaskClarificationRequiredPushNotification: jest.fn().mockResolvedValue(undefined),
      },
      taskService: { applyChatSessionTaskLifecycleEvent: jest.fn().mockResolvedValue(null) },
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(userDataPath, { recursive: true, force: true });
  });

  const request = (provider: any, proof?: Record<string, unknown>) =>
    provider.handleRequestClarification(
      {
        action: 'request_clarification',
        inputType: 'physical_action',
        summary: 'Please connect the device shown in the evidence.',
        detect_cutoff: false,
        ...(proof ? { proof } : {}),
      },
      { agentId, sessionId, id: 'proof-clarification-execution' }
    );

  it('persists scoped image proof for refresh and the existing attachment renderer', async () => {
    const result = await request(provider, { assetUri, caption: 'Disconnected device' });
    expect(result.isError).toBe(false);
    const entries = timeline.readRecentSessionTimelineEntries(sessionPath, { limit: 5 });
    const message = entries.find(entry => entry.metadata?.fromRequestClarificationTool === true);
    expect(message?.metadata?.proof).toMatchObject({ assetUri, thumbnailAssetUri: assetUri });
    expect(result._meta.proof).toEqual(message?.metadata?.proof);
    expect(collectAssistantMessageAttachments(undefined, message?.metadata)).toEqual([
      expect.objectContaining({
        sessionAssetUri: assetUri,
        previewSessionAssetUri: assetUri,
        renderAs: 'image',
      }),
    ]);
    expect(
      provider.agentService.sendTaskClarificationRequiredPushNotification
    ).toHaveBeenCalledWith(agentId, 'Proof reviewer', sessionId, expect.any(String), assetUri);
    expect(provider.postEmailRelayMessage).toHaveBeenCalledWith(
      sessionId,
      expect.any(String),
      expect.objectContaining({
        attachments: [
          expect.objectContaining({ localPath: path.join(sessionPath, 'evidence.png') }),
        ],
      })
    );
  });

  it('retains primary video while relaying only its scoped thumbnail', async () => {
    fs.writeFileSync(path.join(sessionPath, 'evidence.mp4'), 'unit-test-video');
    const videoUri = assetUri.replace('.png', '.mp4');
    const result = await request(provider, { assetUri: videoUri, thumbnailAssetUri: assetUri });
    expect(result.isError).toBe(false);
    const entries = timeline.readRecentSessionTimelineEntries(sessionPath, { limit: 5 });
    const message = entries.find(entry => entry.metadata?.fromRequestClarificationTool === true);
    expect(collectAssistantMessageAttachments(undefined, message?.metadata)).toEqual([
      expect.objectContaining({
        sessionAssetUri: videoUri,
        previewSessionAssetUri: assetUri,
        renderAs: 'video',
      }),
    ]);
    expect(
      provider.agentService.sendTaskClarificationRequiredPushNotification
    ).toHaveBeenCalledWith(agentId, 'Proof reviewer', sessionId, expect.any(String), assetUri);
  });

  it.each([
    { assetUri: '/session-assets/another-agent/proof-card-session/evidence.png' },
    { assetUri: '/session-assets/proof-card-agent/another-session/evidence.png' },
    { assetUri: '/session-assets/proof-card-agent/proof-card-session/missing.png' },
    {
      assetUri,
      thumbnailAssetUri: '/session-assets/another-agent/proof-card-session/evidence.png',
    },
  ])('rejects missing or foreign proof before persistence and relays: %j', async proof => {
    const result = await request(provider, proof);
    expect(result.isError).toBe(true);
    expect(timeline.hasSessionTimelineEntries(sessionPath)).toBe(false);
    expect(provider.registerWaitingUserReply).not.toHaveBeenCalled();
    expect(provider.postEmailRelayMessage).not.toHaveBeenCalled();
    expect(
      provider.agentService.sendTaskClarificationRequiredPushNotification
    ).not.toHaveBeenCalled();
  });

  it('does not let an earlier text-only clarification erase newly supplied proof', async () => {
    await request(provider);
    await request(provider, { assetUri });
    await request(provider, { assetUri });
    const entries = timeline.readRecentSessionTimelineEntries(sessionPath, { limit: 10 });
    expect(
      entries.filter(entry => entry.metadata?.fromRequestClarificationTool === true)
    ).toHaveLength(2);
    expect(entries.filter(entry => entry.metadata?.proof)).toHaveLength(1);
  });

  it('does not publish or pause when timeline persistence fails', async () => {
    jest.spyOn(timeline, 'appendSessionTimelineEntry').mockImplementation(() => {
      throw new Error('write failed');
    });
    const result = await request(provider, { assetUri });
    expect(result.isError).toBe(true);
    expect(provider.registerWaitingUserReply).not.toHaveBeenCalled();
    expect(provider.postEmailRelayMessage).not.toHaveBeenCalled();
    expect(provider.taskService.applyChatSessionTaskLifecycleEvent).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    'persists reply proof after identical text, existing attachment: %s',
    async existingAttachment => {
      const finalMessage =
        'The requested artifact is ready, and this reply includes the scoped evidence for review.';
      timeline.appendSessionTimelineEntry(sessionPath, {
        role: 'assistant',
        content: finalMessage,
        timestamp: new Date().toISOString(),
        metadata: {
          messageType: 'message',
          fromRespondToUserTool: existingAttachment || undefined,
          attachments: existingAttachment
            ? [
                {
                  name: 'Completion image proof',
                  mimeType: 'image/png',
                  renderAs: 'image',
                  url: assetUri,
                  previewSessionAssetUri: assetUri,
                  previewUrl: assetUri,
                },
              ]
            : undefined,
        },
      });
      provider.sessionTodoService.list = jest.fn().mockResolvedValue([]);
      provider.sessionTodoService.checkCanFinalize = jest
        .fn()
        .mockResolvedValue({ canFinalize: true });
      provider.agentService.getAgent.mockResolvedValue({
        name: 'Proof reviewer',
        hidden: true,
        memoryEnabled: false,
      });
      provider.systemSettingsService = {
        isAgentLearningEnabled: jest.fn().mockResolvedValue(false),
      };
      provider.taskService.resolveTaskBySessionId = jest.fn().mockResolvedValue(null);
      const result = await provider.finalizeTask(
        { finalMessage, proof: { assetUri } },
        { agentId, sessionId, id: 'proof-reply-execution' }
      );
      if (result.isError) throw new Error(JSON.stringify(result));
      expect(result.isError).toBe(false);
      const entries = timeline.readRecentSessionTimelineEntries(sessionPath, { limit: 10 });
      const reply = entries.find(
        entry => entry.metadata?.fromRespondToUserTool === true && entry.metadata?.proof
      );
      expect(reply?.metadata?.proof).toMatchObject({ assetUri, thumbnailAssetUri: assetUri });
      expect(collectAssistantMessageAttachments(undefined, reply?.metadata)).toEqual([
        expect.objectContaining({
          url: assetUri,
          previewSessionAssetUri: assetUri,
          renderAs: 'image',
        }),
      ]);
    }
  );
});
