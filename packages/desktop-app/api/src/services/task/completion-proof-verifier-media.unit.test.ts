import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PathManager } from '../../utils/path-manager';
import { appendSessionTimelineEntry, ensureSessionTimeline } from '../chat/session-timeline-log';
import {
  COMPLETION_PROOF_VERIFIER_SYSTEM_PROMPT,
  CompletionProofVerifier,
  buildCompletionProofVerifierSessionId,
  isCompletionProofVerifierEnabled,
  formatActionableCompletionProofFollowUp,
  loadCompletionProofSourceContext,
  parseCompletionProofVerdict,
} from './completion-proof-verifier';

describe('CompletionProofVerifier', () => {
  const originalVerifierEnabled = process.env.AGLIT_ENABLE_COMPLETION_PROOF_VERIFIER;
  const reviewerSessionId = (kind: 'todo' | 'task', itemId: string, proofAttemptScope = '') =>
    buildCompletionProofVerifierSessionId({
      sourceAgentId: 'source-agent',
      kind,
      itemId,
      proofAttemptScope,
    });

  const imageProofAttemptScope = (
    completionClaim: string,
    proofImageAssetUri: string,
    proofPath: string
  ) => {
    const stat = fs.statSync(proofPath);
    return JSON.stringify([
      completionClaim,
      proofImageAssetUri,
      '',
      `${stat.size}:${stat.mtimeMs}`,
      'unavailable',
    ]);
  };

  afterEach(() => {
    if (originalVerifierEnabled === undefined) {
      delete process.env.AGLIT_ENABLE_COMPLETION_PROOF_VERIFIER;
    } else {
      process.env.AGLIT_ENABLE_COMPLETION_PROOF_VERIFIER = originalVerifierEnabled;
    }
    jest.restoreAllMocks();
  });

  it('creates an isolated no-tools validator session with the proof attached', async () => {
    process.env.AGLIT_ENABLE_COMPLETION_PROOF_VERIFIER = 'true';
    const tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'completion-proof-verifier-'));
    const proofPath = path.join(
      tempUserData,
      'agents',
      'source-agent',
      'sessions',
      'source-session',
      'proof.png'
    );
    fs.mkdirSync(path.dirname(proofPath), { recursive: true });
    fs.writeFileSync(proofPath, 'proof');
    const userDataSpy = jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tempUserData);
    const executeTool = jest.fn().mockResolvedValue({
      content: [
        {
          type: 'text',
          text: '{"verdict":"pass","reason":"The requested state is directly visible.","missingEvidence":[]}',
        },
      ],
      isError: false,
    });
    const registerEphemeralAgent = jest.fn((agent: any) => agent);
    const loadSourceContext = jest.fn().mockReturnValue({
      sessionId: 'source-session',
      userRequests: [
        'Fix the blank browser previews and validate the repaired behavior in the real app.',
      ],
      todos: ['[pending] Verify source context in runtime'],
    });
    const verifier = new CompletionProofVerifier(
      {
        getAgent: jest.fn().mockResolvedValue({
          id: 'source-agent',
          provider: 'codex',
          providerSettings: { chatModel: 'gpt-5' },
        }),
        registerEphemeralAgent,
      } as any,
      () => ({ executeTool }) as any,
      undefined,
      loadSourceContext
    );

    try {
      await expect(
        verifier.verify({
          kind: 'todo',
          sourceAgentId: 'source-agent',
          sourceSessionId: 'source-session',
          itemId: 'todo-1',
          title: 'Show the completed dialog',
          completionClaim: 'The dialog is complete.',
          proofImageAssetUri: '/session-assets/source-agent/source-session/proof.png',
        })
      ).resolves.toMatchObject({ verdict: 'pass' });

      expect(registerEphemeralAgent).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 'completion-proof-verifier',
          name: 'Completion check',
          hidden: true,
          toolIds: [],
          systemPrompt: COMPLETION_PROOF_VERIFIER_SYSTEM_PROMPT,
        }),
        { ttlMs: 10 * 60 * 1000 }
      );
      const expectedReviewerSessionId = reviewerSessionId(
        'todo',
        'todo-1',
        imageProofAttemptScope(
          'The dialog is complete.',
          '/session-assets/source-agent/source-session/proof.png',
          proofPath
        )
      );
      expect(executeTool).toHaveBeenCalledWith(
        'p1_chat',
        expect.objectContaining({
          action: 'send_message',
          create_session_id: expectedReviewerSessionId,
          focus: false,
          reasoning_effort: 'medium',
          image_attachment: {
            path: fs.realpathSync(proofPath),
            mime_type: 'image/png',
          },
          message: expect.stringContaining('Source session id: source-session'),
        }),
        expect.objectContaining({
          sessionId: expectedReviewerSessionId,
          hiddenFromConversation: true,
          metadata: expect.objectContaining({
            completionProofVerifier: true,
          }),
        })
      );
      expect(executeTool.mock.calls[0]?.[1]).not.toHaveProperty('hidden');
      expect(executeTool.mock.calls[0]?.[1]?.message).toContain(
        'Fix the blank browser previews and validate the repaired behavior in the real app.'
      );
      expect(executeTool.mock.calls[0]?.[1]?.message).toContain(
        '[pending] Verify source context in runtime'
      );
      expect(executeTool.mock.calls[0]?.[1]?.message).toContain(
        'Assess the completed item and claim against the attached proof'
      );
      expect(loadSourceContext).toHaveBeenCalledWith(
        expect.objectContaining({
          sourceAgentId: 'source-agent',
          sourceSessionId: 'source-session',
        })
      );
      expect(executeTool.mock.calls[0]?.[1]).not.toHaveProperty('session_id');
    } finally {
      userDataSpy.mockRestore();
      fs.rmSync(tempUserData, { recursive: true, force: true });
    }
  });

  it('samples a scoped proof recording into an inspectable chronological contact sheet', async () => {
    process.env.AGLIT_ENABLE_COMPLETION_PROOF_VERIFIER = 'true';
    const tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'completion-proof-video-'));
    const sessionPath = path.join(
      tempUserData,
      'agents',
      'source-agent',
      'sessions',
      'source-session'
    );
    const videoPath = path.join(sessionPath, 'proof.mp4');
    const contactSheetPath = path.join(sessionPath, 'proof-contact-sheet.jpg');
    fs.mkdirSync(sessionPath, { recursive: true });
    fs.writeFileSync(videoPath, 'video');
    fs.writeFileSync(contactSheetPath, 'contact-sheet');
    const userDataSpy = jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tempUserData);
    const executeTool = jest.fn().mockResolvedValue({
      content: [
        {
          type: 'text',
          text: '{"verdict":"pass","reason":"The recording shows the workflow completing.","missingEvidence":[]}',
        },
      ],
      isError: false,
    });
    const createVideoContactSheet = jest.fn().mockResolvedValue(contactSheetPath);
    const verifier = new CompletionProofVerifier(
      {
        getAgent: jest.fn().mockResolvedValue({ id: 'source-agent' }),
        registerEphemeralAgent: jest.fn((agent: any) => agent),
      } as any,
      () => ({ executeTool }) as any,
      createVideoContactSheet
    );

    try {
      await expect(
        verifier.verify({
          kind: 'task',
          sourceAgentId: 'source-agent',
          sourceSessionId: 'source-session',
          itemId: 'task-video',
          title: 'Verify reconnect behavior',
          completionClaim: 'Reconnect completes without losing the stream.',
          proofVideoAssetUri: '/session-assets/source-agent/source-session/proof.mp4',
        })
      ).resolves.toMatchObject({ verdict: 'pass' });

      expect(createVideoContactSheet).toHaveBeenCalledWith(fs.realpathSync(videoPath));
      expect(executeTool).toHaveBeenCalledWith(
        'p1_chat',
        expect.objectContaining({
          message: expect.stringContaining('Proof recording inspectable: yes'),
          image_attachment: {
            path: contactSheetPath,
            mime_type: 'image/jpeg',
          },
        }),
        expect.any(Object)
      );
    } finally {
      userDataSpy.mockRestore();
      fs.rmSync(tempUserData, { recursive: true, force: true });
    }
  });

  it('serializes distinct reviews and caches repeated reviews', async () => {
    process.env.AGLIT_ENABLE_COMPLETION_PROOF_VERIFIER = 'true';
    let releaseFirst: (() => void) | undefined;
    const firstBlocked = new Promise<void>(resolve => {
      releaseFirst = resolve;
    });
    const executeTool = jest
      .fn()
      .mockImplementationOnce(async () => {
        await firstBlocked;
        return {
          content: [
            {
              type: 'text',
              text: '{"verdict":"pass","reason":"First proof is sufficient.","missingEvidence":[]}',
            },
          ],
          isError: false,
        };
      })
      .mockResolvedValue({
        content: [
          {
            type: 'text',
            text: '{"verdict":"pass","reason":"Second proof is sufficient.","missingEvidence":[]}',
          },
        ],
        isError: false,
      });
    const verifier = new CompletionProofVerifier(
      {
        getAgent: jest.fn().mockResolvedValue({
          id: 'source-agent',
          providerSettings: { chatProvider: 'codex', chatModel: 'gpt-5' },
        }),
        registerEphemeralAgent: jest.fn((agent: any) => agent),
      } as any,
      () => ({ executeTool }) as any
    );
    const firstRequest = {
      kind: 'todo' as const,
      sourceAgentId: 'source-agent',
      sourceSessionId: 'source-session',
      itemId: 'todo-first',
      title: 'First',
      completionClaim: 'First done',
    };
    const secondRequest = { ...firstRequest, itemId: 'todo-second', title: 'Second' };

    const first = verifier.verify(firstRequest);
    const second = verifier.verify(secondRequest);
    try {
      for (let attempt = 0; attempt < 20 && executeTool.mock.calls.length === 0; attempt += 1) {
        await new Promise<void>(resolve => setImmediate(resolve));
      }
      expect(executeTool).toHaveBeenCalledTimes(1);
    } finally {
      releaseFirst?.();
    }
    await expect(first).resolves.toMatchObject({ verdict: 'pass' });
    await expect(second).resolves.toMatchObject({ verdict: 'pass' });
    expect(executeTool).toHaveBeenCalledTimes(2);

    await expect(verifier.verify(secondRequest)).resolves.toMatchObject({ verdict: 'pass' });
    expect(executeTool).toHaveBeenCalledTimes(2);
  });

  it('uses separate hidden reviewer sessions for later proof attempts on the same item', async () => {
    process.env.AGLIT_ENABLE_COMPLETION_PROOF_VERIFIER = 'true';
    const executeTool = jest.fn().mockResolvedValue({
      content: [
        {
          type: 'text',
          text: '{"verdict":"fail","reason":"The result is not visible.","missingEvidence":["A fresh result image."]}',
        },
      ],
      isError: false,
    });
    const verifier = new CompletionProofVerifier(
      {
        getAgent: jest.fn().mockResolvedValue({ id: 'source-agent' }),
        registerEphemeralAgent: jest.fn((agent: any) => agent),
      } as any,
      () => ({ executeTool }) as any,
      undefined,
      undefined,
      jest.fn().mockReturnValue(false)
    );
    const request = {
      kind: 'todo' as const,
      sourceAgentId: 'source-agent',
      sourceSessionId: 'source-session',
      itemId: 'todo-retry',
      title: 'Show the result',
      completionClaim: 'First proof attempt',
    };

    await verifier.verify(request);
    await verifier.verify({ ...request, completionClaim: 'Second proof attempt' });

    expect(executeTool).toHaveBeenCalledTimes(2);
    expect(executeTool.mock.calls[0]?.[1]).toMatchObject({
      create_session_id: reviewerSessionId(
        'todo',
        'todo-retry',
        JSON.stringify(['First proof attempt', '', '', 'unavailable', 'unavailable'])
      ),
    });
    expect(executeTool.mock.calls[1]?.[1]).toMatchObject({
      create_session_id: reviewerSessionId(
        'todo',
        'todo-retry',
        JSON.stringify(['Second proof attempt', '', '', 'unavailable', 'unavailable'])
      ),
    });
    expect(executeTool.mock.calls[0]?.[1]?.create_session_id).not.toBe(
      executeTool.mock.calls[1]?.[1]?.create_session_id
    );
  });

  it('delivers each sequential proof attempt with its exact image', async () => {
    process.env.AGLIT_ENABLE_COMPLETION_PROOF_VERIFIER = 'true';
    const tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'completion-proof-images-'));
    const sourceSessionPath = path.join(
      tempUserData,
      'agents',
      'source-agent',
      'sessions',
      'source-session'
    );
    const firstProofPath = path.join(sourceSessionPath, 'first.png');
    const secondProofPath = path.join(sourceSessionPath, 'second.png');
    fs.mkdirSync(sourceSessionPath, { recursive: true });
    fs.writeFileSync(firstProofPath, 'first-proof');
    fs.writeFileSync(secondProofPath, 'second-proof');
    const userDataSpy = jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tempUserData);
    const executeTool = jest.fn().mockResolvedValue({
      content: [
        {
          type: 'text',
          text: '{"verdict":"inconclusive","reason":"Inspect the next proof.","missingEvidence":["Next proof"],"incompleteEvidence":[]}',
        },
      ],
      isError: false,
    });
    const verifier = new CompletionProofVerifier(
      {
        registerEphemeralAgent: jest.fn((agent: any) => agent),
      } as any,
      () => ({ executeTool }) as any,
      undefined,
      () => ({ sessionId: 'source-session', userRequests: [], todos: [] }),
      jest.fn().mockReturnValue(false)
    );
    const request = {
      kind: 'todo' as const,
      sourceAgentId: 'source-agent',
      sourceSessionId: 'source-session',
      itemId: 'todo-image-retry',
      title: 'Show the result',
      completionClaim: 'The result was inspected.',
    };

    try {
      await verifier.verify({
        ...request,
        proofImageAssetUri: '/session-assets/source-agent/source-session/first.png',
      });
      await verifier.verify({
        ...request,
        proofImageAssetUri: '/session-assets/source-agent/source-session/second.png',
      });

      expect(executeTool).toHaveBeenCalledTimes(2);
      expect(executeTool.mock.calls[0]?.[1]?.image_attachment).toEqual({
        path: fs.realpathSync(firstProofPath),
        mime_type: 'image/png',
      });
      expect(executeTool.mock.calls[1]?.[1]?.image_attachment).toEqual({
        path: fs.realpathSync(secondProofPath),
        mime_type: 'image/png',
      });
      expect(executeTool.mock.calls[0]?.[1]?.create_session_id).not.toBe(
        executeTool.mock.calls[1]?.[1]?.create_session_id
      );
    } finally {
      userDataSpy.mockRestore();
      fs.rmSync(tempUserData, { recursive: true, force: true });
    }
  });
});
