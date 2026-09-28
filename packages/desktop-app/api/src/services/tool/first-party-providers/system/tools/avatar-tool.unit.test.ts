import 'reflect-metadata';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import sharp from 'sharp';

import type { FileStorageManager } from '../../../../core/file-storage-manager';
import { substituteVariables } from './avatar-tool';
import { resolveAvatarSpeakProofForSession } from './avatar-speak-proof';

describe('authenticated speak recipient substitution', () => {
  it('resolves the recipient from the authenticated email rather than the local account', async () => {
    await expect(
      substituteVariables('Understood, ${knowledge:firstName}.', 'sam.lee@example.com')
    ).resolves.toBe('Understood, Sam.');
  });
});

describe('resolveAvatarSpeakProofForSession', () => {
  it('accepts only proof from the exact agent/session scope', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'avatar-speak-proof-'));
    const agentId = 'agent-a';
    const sessionId = 'session-a';
    const exactProofPath = path.join(
      root,
      'agents',
      agentId,
      'sessions',
      sessionId,
      'proofs',
      'proof.png'
    );
    fs.mkdirSync(path.dirname(exactProofPath), { recursive: true });
    await sharp(
      Buffer.from(
        '<svg width="64" height="64" xmlns="http://www.w3.org/2000/svg"><rect width="64" height="64" fill="white"/><rect x="4" y="4" width="28" height="56" fill="#1860b4"/><circle cx="47" cy="32" r="13" fill="#d13b3b"/></svg>'
      )
    )
      .png()
      .toFile(exactProofPath);

    const storageManager = {
      getFullFilePath: (segments: string[]) => path.join(root, ...segments),
    } as unknown as FileStorageManager;
    const exactAssetUri = `/session-assets/${agentId}/${sessionId}/proofs/proof.png`;

    try {
      await expect(
        resolveAvatarSpeakProofForSession(
          {
            imageAssetUri: exactAssetUri,
            caption: '  Exact scoped proof  ',
            agentId,
            sessionId,
          },
          storageManager
        )
      ).resolves.toEqual({
        imageAssetUri: exactAssetUri,
        caption: 'Exact scoped proof',
      });
      await expect(
        resolveAvatarSpeakProofForSession(
          {
            imageAssetUri: `/session-assets/sessions/${sessionId}/proofs/proof.png`,
            agentId,
            sessionId,
          },
          storageManager
        )
      ).resolves.toBeNull();
      await expect(
        resolveAvatarSpeakProofForSession(
          {
            imageAssetUri: `/session-assets/agent-b/${sessionId}/proofs/proof.png`,
            agentId,
            sessionId,
          },
          storageManager
        )
      ).resolves.toBeNull();
      await expect(
        resolveAvatarSpeakProofForSession(
          {
            imageAssetUri: `/session-assets/${agentId}/session-b/proofs/proof.png`,
            agentId,
            sessionId,
          },
          storageManager
        )
      ).resolves.toBeNull();
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
