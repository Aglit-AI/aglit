/// <reference types="jest" />
/** @jest-environment node */

import { isExactApprovalIntentPhrase } from './voice-approval-gating';

describe('isExactApprovalIntentPhrase', () => {
  it('matches exact approve/reject phrases', () => {
    expect(isExactApprovalIntentPhrase('approve', 'en')).toBe(true);
    expect(isExactApprovalIntentPhrase('Approve.', 'en')).toBe(true);
    expect(isExactApprovalIntentPhrase('go ahead', 'en')).toBe(true);
    expect(isExactApprovalIntentPhrase('reject', 'en')).toBe(true);
    expect(isExactApprovalIntentPhrase("don't do that", 'en')).toBe(true);
  });

  it('does not match non-exact variants', () => {
    expect(isExactApprovalIntentPhrase('I approve', 'en')).toBe(false);
    expect(isExactApprovalIntentPhrase('please approve this one', 'en')).toBe(false);
    expect(isExactApprovalIntentPhrase('no, use meshy instead', 'en')).toBe(false);
  });

  it('supports CJK exact matching', () => {
    expect(isExactApprovalIntentPhrase('是的', 'zh')).toBe(true);
    expect(isExactApprovalIntentPhrase('  是的。', 'zh')).toBe(true);
    expect(isExactApprovalIntentPhrase('是的 请继续', 'zh')).toBe(false);
  });
});
