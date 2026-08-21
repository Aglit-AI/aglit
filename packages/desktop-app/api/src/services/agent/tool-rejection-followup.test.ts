/// <reference types="jest" />

import { buildApprovalRejectionFollowUpResult } from './tool-rejection-followup';

describe('buildApprovalRejectionFollowUpResult', () => {
  it('includes the rejection reason in both instructions and _meta', () => {
    const result = buildApprovalRejectionFollowUpResult('Use meshy instead');
    const content = Array.isArray(result.content) ? result.content : [];
    const text = content.find(item => item.type === 'text')?.text ?? '';

    expect(result.isError).toBe(false);
    expect(text).toContain('[INSTRUCTIONS]');
    expect(text).toContain('[USER MESSAGE] Use meshy instead');
    const meta = (result as { _meta?: { x_aglit_user_msg?: string } })._meta;
    expect((result as { _meta?: { approvalRejected?: boolean } })._meta?.approvalRejected).toBe(
      true
    );
    expect(meta?.x_aglit_user_msg).toBe('Use meshy instead');
  });

  it('omits user message metadata when no reason is provided', () => {
    const result = buildApprovalRejectionFollowUpResult('   ');
    const content = Array.isArray(result.content) ? result.content : [];
    const text = content.find(item => item.type === 'text')?.text ?? '';

    expect(result.isError).toBe(false);
    expect(text).toContain('[INSTRUCTIONS]');
    expect(text).not.toContain('[USER MESSAGE]');
    expect((result as { _meta?: { approvalRejected?: boolean } })._meta?.approvalRejected).toBe(
      true
    );
  });

  it('does not nest a transport envelope inside the rejection user message', () => {
    const wrappedReason = [
      "[INSTRUCTIONS] A pending tool request was declined. Continue with the user's latest direction and do not retry the declined tool unless they ask.",
      '',
      '[USER MESSAGE] Continue the existing Codex session',
    ].join('\n');

    const result = buildApprovalRejectionFollowUpResult(wrappedReason);
    const content = Array.isArray(result.content) ? result.content : [];
    const text = content.find(item => item.type === 'text')?.text ?? '';

    expect(text.match(/\[INSTRUCTIONS\]/g)).toHaveLength(1);
    expect(text).toContain('[USER MESSAGE] Continue the existing Codex session');
    expect((result as { _meta?: { x_aglit_user_msg?: string } })._meta?.x_aglit_user_msg).toBe(
      'Continue the existing Codex session'
    );
  });
});
