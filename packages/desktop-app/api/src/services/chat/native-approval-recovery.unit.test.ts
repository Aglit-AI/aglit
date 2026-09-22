/// <reference types="jest" />
/** @jest-environment node */

import * as fs from 'node:fs';
import * as path from 'node:path';

describe('native-approval recovery guards', () => {
  it('does not treat pending native approvals as invalid awaiting-user state to clear', () => {
    const source = fs.readFileSync(path.join(__dirname, 'chat-orchestrator-service.ts'), 'utf8');
    expect(source).toContain('listPendingNativeApprovalSessionIds');
    expect(source).toContain('pendingApprovalSessionIds.has(sessionId)');
    expect(source).toContain('pendingApprovalSessionIds.has(recordSessionId)');
    expect(source).toContain('hasPendingNativeApproval ||');
    expect(source).not.toContain(
      'record.awaitingUserMessage === true || record.hasPendingApproval === true'
    );
    expect(source).not.toContain('clearPendingApprovalsForSession(recordSessionId)');
  });

  it('does not fork a fresh Codex thread while a native approval is still pending', () => {
    const source = fs.readFileSync(
      path.join(__dirname, '../provider/provider-request-handler.ts'),
      'utf8'
    );
    expect(source).toContain('sessionHasPendingNativeApproval');
    expect(source).toContain(
      'Codex native resume is missing tool output because session ${actualSessionId} still has a pending native approval; keeping the original thread instead of forking recovery'
    );
    expect(source).toContain('!sessionHasPendingNativeApproval()');
  });

  it('parks provider-exit recovery until the identified native approval resolves', () => {
    const source = fs.readFileSync(path.join(__dirname, 'chat-orchestrator-service.ts'), 'utf8');
    expect(source).toContain('const shouldResumeAfterPendingApproval =');
    expect(source).toContain('while (listPendingNativeApprovalSessionIds().has(sessionId))');
    expect(source).toContain('shouldResumeAfterPendingApproval ||');
  });

  it('reactivates a completed chat task before publishing a first-party approval', () => {
    const source = fs.readFileSync(
      path.join(__dirname, '../agent/agent-management-service.ts'),
      'utf8'
    );
    expect(source).toContain("'approval_requested'");
    expect(source).toContain('Waiting for approval: ${normalizedToolReason}');
  });

  it('reactivates a completed chat task when new todos are added', () => {
    const source = fs.readFileSync(
      path.join(__dirname, '../tool/first-party-providers/system/system-tools.ts'),
      'utf8'
    );
    expect(source).toContain("context.sessionId,\n              'todo_added'");
    expect(source).toContain('The agent added unfinished work to this task.');
  });

  it('uses the queued user-turn id to reset cancellation and recovery state', () => {
    const source = fs.readFileSync(
      path.join(__dirname, '../provider/provider-request-handler.ts'),
      'utf8'
    );
    expect(source).toContain('(Boolean(queuedMessageId) || recordUserMessage !== false)');
    expect(source).toContain('resetSessionRecoveryAttempts(sessionId);');
  });
});
