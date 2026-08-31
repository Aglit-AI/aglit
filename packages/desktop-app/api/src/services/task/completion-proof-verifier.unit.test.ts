import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { PathManager } from '../../utils/path-manager';
import {
  COMPLETION_PROOF_VERIFIER_SYSTEM_PROMPT,
  CompletionProofVerifier,
  parseCompletionProofVerdict,
} from './completion-proof-verifier';

describe('CompletionProofVerifier', () => {
  it('uses an intentionally strict dedicated system prompt', () => {
    expect(COMPLETION_PROOF_VERIFIER_SYSTEM_PROMPT).toContain('maximally strict');
    expect(COMPLETION_PROOF_VERIFIER_SYSTEM_PROMPT).toContain('Never give');
    expect(COMPLETION_PROOF_VERIFIER_SYSTEM_PROMPT).toContain(
      'root-cause analysis proportionate'
    );
    expect(COMPLETION_PROOF_VERIFIER_SYSTEM_PROMPT).toContain('random hacks');
    expect(COMPLETION_PROOF_VERIFIER_SYSTEM_PROMPT).toContain('durable regression coverage');
    expect(COMPLETION_PROOF_VERIFIER_SYSTEM_PROMPT).toContain('Do not perform or repair');
  });

  it('parses a strict failed verdict from fenced JSON', () => {
    expect(
      parseCompletionProofVerdict({
        content: [
          {
            type: 'text',
            text: '```json\n{"verdict":"fail","reason":"The dialog is not visible.","missingEvidence":["Rendered dialog"]}\n```',
          },
        ],
      })
    ).toEqual({
      verdict: 'fail',
      reason: 'The dialog is not visible.',
      missingEvidence: ['Rendered dialog'],
    });
  });

  it('launches a hidden verifier agent with the proof attached', async () => {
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
    const verifier = new CompletionProofVerifier(
      {
        getAgent: jest.fn().mockResolvedValue({
          id: 'source-agent',
          provider: 'codex',
          providerSettings: { chatModel: 'gpt-5' },
        }),
        registerEphemeralAgent,
      } as any,
      () => ({ executeTool } as any)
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
          name: 'Completion Proof Verifier',
          hidden: true,
          toolIds: [],
          systemPrompt: COMPLETION_PROOF_VERIFIER_SYSTEM_PROMPT,
        }),
        { ttlMs: 10 * 60 * 1000 }
      );
      expect(executeTool).toHaveBeenCalledWith(
        'p1_chat',
        expect.objectContaining({
          action: 'send_message',
          hidden: true,
          focus: false,
          image_attachment: {
            path: fs.realpathSync(proofPath),
            mime_type: 'image/png',
          },
        }),
        expect.objectContaining({
          hiddenFromConversation: true,
          metadata: expect.objectContaining({ completionProofVerifier: true }),
        })
      );
    } finally {
      userDataSpy.mockRestore();
      fs.rmSync(tempUserData, { recursive: true, force: true });
    }
  });
});