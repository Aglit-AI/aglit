import { consumerToolApprovalMode, consumerToolRequiresApproval } from './consumer-tool-approval';

describe('consumer approval methods', () => {
  it.each([
    ['intelligent', true, 0, false, false],
    ['intelligent', false, 40, false, false],
    ['intelligent', false, 76, false, true],
    ['intelligent', false, 20, true, true],
    ['read_only', true, 0, false, false],
    ['read_only', false, 0, false, true],
    ['read_only', false, null, false, true],
    ['all', true, 0, false, true],
    ['all', false, 0, false, true],
  ] as const)(
    '%s readOnly=%s risk=%s sensitive=%s asks=%s',
    (mode, readOnly, riskScore, sensitive, expected) => {
      expect(consumerToolRequiresApproval({ mode, readOnly, riskScore, sensitive })).toBe(expected);
    }
  );
  it('rejects unknown modes and legacy bypass values', () => {
    expect(consumerToolApprovalMode('none')).toBeNull();
    expect(consumerToolApprovalMode('read_only')).toBe('read_only');
    expect(consumerToolApprovalMode({ mode: 'all' })).toBeNull();
  });
});
