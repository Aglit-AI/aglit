/// <reference types="jest" />
/** @jest-environment node */

import { spawn } from 'node:child_process';
import path from 'node:path';

describe('workspace task quality review recursion real-process integration', () => {
  jest.setTimeout(60_000);

  it('keeps repeated review refreshes task-free, bounded, fingerprint-stable, and singly persisted', async () => {
    const repoRoot = process.cwd();
    const harnessPath = path.join(__dirname, 'workspace-task-quality-review.process-harness.ts');
    const child = spawn(
      process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm',
      [
        'exec',
        'jest',
        '--config',
        'packages/desktop-app/api/jest.integration.config.js',
        '--runInBand',
        '--testMatch',
        `**/${path.basename(harnessPath)}`,
      ],
      { cwd: repoRoot, env: { ...process.env }, stdio: ['ignore', 'pipe', 'pipe'] }
    );
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    child.stdout.on('data', chunk => stdout.push(Buffer.from(chunk)));
    child.stderr.on('data', chunk => stderr.push(Buffer.from(chunk)));
    const exitCode = await new Promise<number | null>((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', resolve);
    });
    const output = Buffer.concat(stdout).toString('utf8');
    const errors = Buffer.concat(stderr).toString('utf8');
    expect(exitCode).toBe(0);
    const reportLine = output
      .trim()
      .split('\n')
      .find(line => line.includes('workspace-task-quality-review-process-harness'));
    if (!reportLine)
      throw new Error(`Harness report missing. stderr:\n${errors}\nstdout:\n${output}`);
    const report = JSON.parse(reportLine.slice(reportLine.indexOf('{')));
    expect(report).toMatchObject({
      reviewInvocations: 4,
      taskRecordsCreated: 0,
      reviewerToolIds: ['p1_system'],
      artifactKeys: ['review-recursion-process-harness'],
      artifactStatus: 'ready',
    });
    expect(report.stableFingerprint).toMatch(/^[a-f0-9]{64}$/);
  });
});
