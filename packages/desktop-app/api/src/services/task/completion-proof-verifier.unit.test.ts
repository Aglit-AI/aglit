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

  it('versions hidden reviewer sessions with the active verifier prompt', () => {
    const base = {
      sourceAgentId: 'source-agent',
      kind: 'todo' as const,
      itemId: 'todo-prompt-version',
    };
    expect(
      buildCompletionProofVerifierSessionId({ ...base, verifierPrompt: 'review policy v1' })
    ).not.toBe(
      buildCompletionProofVerifierSessionId({ ...base, verifierPrompt: 'review policy v2' })
    );
  });

  it('isolates hidden reviewer sessions for changed proof attempts', () => {
    const base = {
      sourceAgentId: 'source-agent',
      kind: 'todo' as const,
      itemId: 'todo-proof-attempt',
    };
    expect(
      buildCompletionProofVerifierSessionId({ ...base, proofAttemptScope: 'proof-one' })
    ).not.toBe(buildCompletionProofVerifierSessionId({ ...base, proofAttemptScope: 'proof-two' }));
  });

  it('separates item ids from reviewer scope when deriving hidden session ids', () => {
    const shared = {
      sourceAgentId: 'source-agent',
      kind: 'todo' as const,
      verifierPrompt: 'review policy',
    };
    expect(
      buildCompletionProofVerifierSessionId({
        ...shared,
        itemId: 'todo-boundary',
        reviewerScope: '-workspace',
      })
    ).not.toBe(
      buildCompletionProofVerifierSessionId({
        ...shared,
        itemId: 'todo-boundary-',
        reviewerScope: 'workspace',
      })
    );
  });

  it('selects the source workspace reviewer and invalidates verdicts when guidance changes', async () => {
    process.env.AGLIT_ENABLE_COMPLETION_PROOF_VERIFIER = 'true';
    const profile = {
      id: 'qa',
      name: 'Quality',
      instructions: 'Check ordering.',
      workspaceId: 'workspace-a',
    };
    const loadReviewer = jest.fn().mockImplementation(async () => ({ ...profile }));
    const verifier = new CompletionProofVerifier(
      {} as any,
      () => undefined,
      undefined,
      () => ({
        sessionId: 'source-session',
        workspaceId: 'workspace-a',
        userRequests: [],
        todos: [],
      }),
      undefined,
      loadReviewer
    );
    const run = jest
      .spyOn(verifier as any, 'runVerification')
      .mockResolvedValue({ verdict: 'pass', reason: 'Verified', missingEvidence: [] });
    const request = {
      kind: 'task' as const,
      sourceAgentId: 'source-agent',
      itemId: 'task-1',
      title: 'Check ordering',
      completionClaim: 'Done',
    };
    const first = await verifier.verify(request);
    expect(loadReviewer).toHaveBeenCalledWith('workspace-a');
    expect(first.reviewer).toMatchObject({ displayName: 'Quality (Reviewer)', role: 'reviewer' });
    await verifier.verify(request);
    expect(run).toHaveBeenCalledTimes(1);
    profile.instructions = 'Check replay after reconnect.';
    await verifier.verify(request);
    expect(run).toHaveBeenCalledTimes(2);
    expect(run).toHaveBeenLastCalledWith(
      request,
      expect.anything(),
      expect.objectContaining({ instructions: profile.instructions })
    );
  });

  it('is enabled by default and supports an explicit false kill switch', () => {
    delete process.env.AGLIT_ENABLE_COMPLETION_PROOF_VERIFIER;
    expect(isCompletionProofVerifierEnabled()).toBe(true);

    process.env.AGLIT_ENABLE_COMPLETION_PROOF_VERIFIER = 'false';
    expect(isCompletionProofVerifierEnabled()).toBe(false);

    process.env.AGLIT_ENABLE_COMPLETION_PROOF_VERIFIER = 'typo';
    expect(isCompletionProofVerifierEnabled()).toBe(true);

    process.env.AGLIT_ENABLE_COMPLETION_PROOF_VERIFIER = 'true';
    expect(isCompletionProofVerifierEnabled()).toBe(true);
  });

  it('fails closed without registering an agent or invoking a model while disabled', async () => {
    process.env.AGLIT_ENABLE_COMPLETION_PROOF_VERIFIER = 'false';
    const registerEphemeralAgent = jest.fn();
    const executeTool = jest.fn();
    const verifier = new CompletionProofVerifier(
      { registerEphemeralAgent } as any,
      () => ({ executeTool }) as any
    );

    await expect(
      verifier.verify({
        kind: 'todo',
        sourceAgentId: 'source-agent',
        sourceSessionId: 'source-session',
        itemId: 'todo-disabled',
        title: 'Disabled verifier',
        completionClaim: 'Done',
      })
    ).resolves.toMatchObject({
      verdict: 'error',
      reason: expect.stringContaining('completion remains pending'),
    });

    expect(registerEphemeralAgent).not.toHaveBeenCalled();
    expect(executeTool).not.toHaveBeenCalled();
  });

  it('uses an intentionally strict dedicated system prompt', () => {
    expect(COMPLETION_PROOF_VERIFIER_SYSTEM_PROMPT).toContain(
      'Assess the completed item, not unrelated remaining work'
    );
    expect(COMPLETION_PROOF_VERIFIER_SYSTEM_PROMPT).toContain(
      'Missing, stale, blank, ambiguous, preparatory, or irrelevant proof means inconclusive'
    );
    expect(COMPLETION_PROOF_VERIFIER_SYSTEM_PROMPT).toContain(
      'never require supplied proof to show its own completed card'
    );
    expect(COMPLETION_PROOF_VERIFIER_SYSTEM_PROMPT).toContain(
      'For static visual outcomes inspect a fresh actual-product image'
    );
    expect(COMPLETION_PROOF_VERIFIER_SYSTEM_PROMPT).toContain(
      'For interaction, flicker, streaming, or behavior over time require a recording'
    );
    expect(COMPLETION_PROOF_VERIFIER_SYSTEM_PROMPT).toContain(
      'Never invent candidates, navigate, perform work, repair work'
    );
  });

  it('keeps the original user request and todos after a tool-heavy tail', () => {
    const tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'completion-proof-source-context-'));
    const sessionPath = path.join(
      tempUserData,
      'agents',
      'source-agent',
      'sessions',
      'source-session'
    );
    const userDataSpy = jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tempUserData);
    try {
      ensureSessionTimeline(sessionPath);
      appendSessionTimelineEntry(sessionPath, {
        role: 'user',
        content: 'Old reviewer feedback is not a human requirement.',
        metadata: { author: { kind: 'agent', id: 'reviewer', displayName: 'Song (Reviewer)' } },
        timestamp: new Date().toISOString(),
      } as any);
      appendSessionTimelineEntry(sessionPath, {
        role: 'user',
        content: 'Fix blank browser previews in the real app.',
        timestamp: new Date().toISOString(),
      } as any);
      for (let index = 0; index < 80; index += 1) {
        appendSessionTimelineEntry(sessionPath, {
          role: 'tool',
          content: `tool-output-${index}`,
          timestamp: new Date().toISOString(),
        } as any);
      }
      appendSessionTimelineEntry(sessionPath, {
        role: 'user',
        content: 'Also confirm the preview still works after refresh.',
        timestamp: new Date().toISOString(),
      } as any);
      fs.writeFileSync(
        path.join(sessionPath, 'todo-list.json'),
        JSON.stringify({
          items: [
            {
              id: '1',
              type: 'todo',
              status: 'completed',
              order: 1,
              content: 'Trace source session storage',
            },
            {
              id: '2',
              type: 'todo',
              status: 'pending',
              order: 2,
              content: 'Verify source context in runtime',
            },
            {
              id: '3',
              type: 'message',
              status: 'pending',
              order: 3,
              content: 'internal scheduler message',
            },
          ],
          nextOrder: 4,
        })
      );

      expect(
        loadCompletionProofSourceContext({
          sourceAgentId: 'source-agent',
          sourceSessionId: 'source-session',
        })
      ).toEqual({
        sessionId: 'source-session',
        userRequests: [
          'Fix blank browser previews in the real app.',
          'Also confirm the preview still works after refresh.',
        ],
        todos: [
          '[completed] Trace source session storage',
          '[pending] Verify source context in runtime',
        ],
      });
    } finally {
      userDataSpy.mockRestore();
      fs.rmSync(tempUserData, { recursive: true, force: true });
    }
  });

  it('prefers the agent timeline when the canonical copy has no user requests', () => {
    const tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'completion-proof-source-paths-'));
    const agentSessionPath = path.join(
      tempUserData,
      'agents',
      'source-agent',
      'sessions',
      'source-session'
    );
    const canonicalSessionPath = path.join(tempUserData, 'sessions', 'source-session');
    const userDataSpy = jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tempUserData);
    try {
      ensureSessionTimeline(canonicalSessionPath);
      appendSessionTimelineEntry(canonicalSessionPath, {
        role: 'assistant',
        content: 'Canonical copy has no user turns.',
        timestamp: new Date().toISOString(),
      } as any);
      ensureSessionTimeline(agentSessionPath);
      appendSessionTimelineEntry(agentSessionPath, {
        role: 'user',
        content: 'can u heck rthe logs? many api reqyesrs are taking 10+ seconds',
        timestamp: new Date().toISOString(),
      } as any);
      for (let index = 0; index < 80; index += 1) {
        appendSessionTimelineEntry(agentSessionPath, {
          role: 'tool',
          content: `tool-output-${index}`,
          timestamp: new Date().toISOString(),
        } as any);
      }
      fs.writeFileSync(
        path.join(agentSessionPath, 'todo-list.json'),
        JSON.stringify({
          items: [
            {
              id: '1',
              type: 'todo',
              status: 'completed',
              order: 1,
              content: 'Report slow-request findings',
            },
          ],
          nextOrder: 2,
        })
      );

      expect(
        loadCompletionProofSourceContext({
          sourceAgentId: 'source-agent',
          sourceSessionId: 'source-session',
        })
      ).toEqual({
        sessionId: 'source-session',
        userRequests: ['can u heck rthe logs? many api reqyesrs are taking 10+ seconds'],
        todos: ['[completed] Report slow-request findings'],
      });
    } finally {
      userDataSpy.mockRestore();
      fs.rmSync(tempUserData, { recursive: true, force: true });
    }
  });

  it('formats fail follow-ups from directly observed incomplete evidence only', () => {
    expect(
      formatActionableCompletionProofFollowUp({
        verdict: 'fail',
        reason: 'The dialog is not visible.',
        missingEvidence: [],
        incompleteEvidence: ['The dialog is still blank.'],
      })
    ).toBe(
      'Completion reviewer found unfinished work: The dialog is not visible.\n\n- The dialog is still blank.\nComplete the remaining work and validate its actual result.'
    );
    expect(
      formatActionableCompletionProofFollowUp({
        verdict: 'error',
        reason: 'The proof verifier returned an invalid verdict.',
        missingEvidence: [],
      })
    ).toBeNull();
    expect(
      formatActionableCompletionProofFollowUp({
        verdict: 'fail',
        reason: 'The proof verifier returned an invalid verdict.',
        missingEvidence: [],
      })
    ).toBeNull();
  });

  it('parses a strict failed verdict from fenced JSON', () => {
    expect(
      parseCompletionProofVerdict({
        content: [
          {
            type: 'text',
            text: '```json\n{"verdict":"fail","reason":"The dialog is not visible.","missingEvidence":[],"incompleteEvidence":["The dialog is still blank."]}\n```',
          },
        ],
      })
    ).toEqual({
      verdict: 'fail',
      reason: 'The dialog is not visible.',
      missingEvidence: [],
      incompleteEvidence: ['The dialog is still blank.'],
    });
  });

  it('skips pending wrapper text and parses the later audited final verdict', () => {
    expect(
      parseCompletionProofVerdict({
        content: [{ type: 'text', text: 'PENDING_EXECUTION' }],
        _meta: {
          finalMessage:
            '{"verdict":"pass","reason":"The completed state is visible.","missingEvidence":[]}',
        },
      })
    ).toEqual({
      verdict: 'pass',
      reason: 'The completed state is visible.',
      missingEvidence: [],
      incompleteEvidence: [],
    });
  });

  it('loads the persisted audited verifier reply when the provider result is only a wrapper', async () => {
    process.env.AGLIT_ENABLE_COMPLETION_PROOF_VERIFIER = 'true';
    const tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'completion-proof-audited-reply-'));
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
    const executeTool = jest.fn().mockImplementation(async (_toolName, _args, context) => {
      const verifierSessionPath = path.join(
        tempUserData,
        'agents',
        'completion-proof-verifier',
        'sessions',
        context.sessionId
      );
      ensureSessionTimeline(verifierSessionPath);
      appendSessionTimelineEntry(verifierSessionPath, {
        role: 'assistant',
        content:
          '{"verdict":"pass","reason":"The inspected state is visible.","missingEvidence":[],"incompleteEvidence":[]}',
        timestamp: new Date().toISOString(),
        metadata: {
          messageType: 'message',
          source: 'respond_to_user',
          fromRespondToUserTool: true,
        },
      } as any);
      return {
        content: [{ type: 'text', text: 'PENDING_EXECUTION' }],
        isError: false,
      };
    });
    const verifier = new CompletionProofVerifier(
      {
        registerEphemeralAgent: jest.fn((agent: any) => agent),
      } as any,
      () => ({ executeTool }) as any,
      undefined,
      () => ({ sessionId: 'source-session', userRequests: [], todos: [] })
    );

    try {
      await expect(
        verifier.verify({
          kind: 'todo',
          sourceAgentId: 'source-agent',
          sourceSessionId: 'source-session',
          itemId: 'todo-audited-reply',
          title: 'Verify the visible state',
          completionClaim: 'The visible state was inspected.',
          proofImageAssetUri: '/session-assets/source-agent/source-session/proof.png',
        })
      ).resolves.toMatchObject({
        verdict: 'pass',
        reason: 'The inspected state is visible.',
      });
    } finally {
      userDataSpy.mockRestore();
      fs.rmSync(tempUserData, { recursive: true, force: true });
    }
  });

  it('does not reuse an older same-session audited pass for a pending invocation', async () => {
    process.env.AGLIT_ENABLE_COMPLETION_PROOF_VERIFIER = 'true';
    const tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'completion-proof-same-session-'));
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
    const completionClaim = 'The visible state was inspected.';
    const proofImageAssetUri = '/session-assets/source-agent/source-session/proof.png';
    const verifierSessionPath = path.join(
      tempUserData,
      'agents',
      'completion-proof-verifier',
      'sessions',
      reviewerSessionId(
        'todo',
        'todo-same-session',
        imageProofAttemptScope(completionClaim, proofImageAssetUri, proofPath)
      )
    );
    ensureSessionTimeline(verifierSessionPath);
    appendSessionTimelineEntry(verifierSessionPath, {
      role: 'assistant',
      content:
        '{"verdict":"pass","reason":"An older invocation passed.","missingEvidence":[],"incompleteEvidence":[]}',
      timestamp: new Date().toISOString(),
      metadata: {
        messageType: 'message',
        source: 'respond_to_user',
        fromRespondToUserTool: true,
      },
    } as any);
    const userDataSpy = jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tempUserData);
    const executeTool = jest.fn().mockResolvedValue({
      content: [{ type: 'text', text: 'PENDING_EXECUTION' }],
      isError: false,
    });
    const verifier = new CompletionProofVerifier(
      { registerEphemeralAgent: jest.fn((agent: any) => agent) } as any,
      () => ({ executeTool }) as any,
      undefined,
      () => ({ sessionId: 'source-session', userRequests: [], todos: [] })
    );

    jest.useFakeTimers();
    try {
      const verification = verifier.verify({
        kind: 'todo',
        sourceAgentId: 'source-agent',
        sourceSessionId: 'source-session',
        itemId: 'todo-same-session',
        title: 'Verify the visible state',
        completionClaim,
        proofImageAssetUri,
      });
      await jest.advanceTimersByTimeAsync(30_100);
      await expect(verification).resolves.toMatchObject({ verdict: 'error' });
      expect(executeTool).toHaveBeenCalledWith(
        'p1_chat',
        expect.objectContaining({ session_id: path.basename(verifierSessionPath) }),
        expect.anything()
      );
    } finally {
      jest.useRealTimers();
      userDataSpy.mockRestore();
      fs.rmSync(tempUserData, { recursive: true, force: true });
    }
  });

  it('waits for a delayed audited reply after malformed provider prose', async () => {
    process.env.AGLIT_ENABLE_COMPLETION_PROOF_VERIFIER = 'true';
    const tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'completion-proof-delayed-reply-'));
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
    const executeTool = jest.fn().mockImplementation(async (_toolName, _args, context) => {
      const verifierSessionPath = path.join(
        tempUserData,
        'agents',
        'completion-proof-verifier',
        'sessions',
        context.sessionId
      );
      setTimeout(() => {
        ensureSessionTimeline(verifierSessionPath);
        appendSessionTimelineEntry(verifierSessionPath, {
          role: 'assistant',
          content:
            '{"verdict":"pass","reason":"The delayed audited reply is valid.","missingEvidence":[],"incompleteEvidence":[]}',
          timestamp: new Date().toISOString(),
          metadata: {
            messageType: 'message',
            source: 'respond_to_user',
            fromRespondToUserTool: true,
          },
        } as any);
      }, 10);
      return {
        content: [{ type: 'text', text: '{"verdict":"pass"} trailing prose' }],
        isError: false,
      };
    });
    const verifier = new CompletionProofVerifier(
      {
        registerEphemeralAgent: jest.fn((agent: any) => agent),
      } as any,
      () => ({ executeTool }) as any,
      undefined,
      () => ({ sessionId: 'source-session', userRequests: [], todos: [] })
    );

    try {
      await expect(
        verifier.verify({
          kind: 'todo',
          sourceAgentId: 'source-agent',
          sourceSessionId: 'source-session',
          itemId: 'todo-delayed-audited-reply',
          title: 'Verify the visible state',
          completionClaim: 'The visible state was inspected.',
          proofImageAssetUri: '/session-assets/source-agent/source-session/proof.png',
        })
      ).resolves.toMatchObject({
        verdict: 'pass',
        reason: 'The delayed audited reply is valid.',
      });
    } finally {
      userDataSpy.mockRestore();
      fs.rmSync(tempUserData, { recursive: true, force: true });
    }
  });

  it('does not reuse an audited pass from an older proof attempt', async () => {
    process.env.AGLIT_ENABLE_COMPLETION_PROOF_VERIFIER = 'true';
    const tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'completion-proof-stale-pass-'));
    const oldProofPath = path.join(
      tempUserData,
      'agents',
      'source-agent',
      'sessions',
      'source-session',
      'old-proof.png'
    );
    const newProofPath = path.join(path.dirname(oldProofPath), 'new-proof.png');
    fs.mkdirSync(path.dirname(oldProofPath), { recursive: true });
    fs.writeFileSync(oldProofPath, 'old-proof');
    fs.writeFileSync(newProofPath, 'new-proof');
    const completionClaim = 'The visible state was inspected.';
    const oldProofUri = '/session-assets/source-agent/source-session/old-proof.png';
    const newProofUri = '/session-assets/source-agent/source-session/new-proof.png';
    const staleSessionPath = path.join(
      tempUserData,
      'agents',
      'completion-proof-verifier',
      'sessions',
      reviewerSessionId(
        'todo',
        'todo-stale-pass',
        imageProofAttemptScope(completionClaim, oldProofUri, oldProofPath)
      )
    );
    ensureSessionTimeline(staleSessionPath);
    appendSessionTimelineEntry(staleSessionPath, {
      role: 'assistant',
      content:
        '{"verdict":"pass","reason":"The older proof passed.","missingEvidence":[],"incompleteEvidence":[]}',
      timestamp: new Date().toISOString(),
      metadata: {
        messageType: 'message',
        source: 'respond_to_user',
        fromRespondToUserTool: true,
      },
    } as any);
    const userDataSpy = jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tempUserData);
    const executeTool = jest.fn().mockResolvedValue({
      content: [
        {
          type: 'text',
          text: '{"verdict":"inconclusive","reason":"The new proof is obscured.","missingEvidence":["Visible state"],"incompleteEvidence":[]}',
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
      () => ({ sessionId: 'source-session', userRequests: [], todos: [] })
    );

    try {
      await expect(
        verifier.verify({
          kind: 'todo',
          sourceAgentId: 'source-agent',
          sourceSessionId: 'source-session',
          itemId: 'todo-stale-pass',
          title: 'Verify the visible state',
          completionClaim,
          proofImageAssetUri: newProofUri,
        })
      ).resolves.toMatchObject({
        verdict: 'inconclusive',
        reason: 'The new proof is obscured.',
      });
    } finally {
      userDataSpy.mockRestore();
      fs.rmSync(tempUserData, { recursive: true, force: true });
    }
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
          name: 'Song (Reviewer)',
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
