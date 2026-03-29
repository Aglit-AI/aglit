import { describe, expect, it } from '@jest/globals';

import { isCompanyPlan } from './subscriptionPlans';

describe('isCompanyPlan', () => {
  it('returns true for company plans', () => {
    expect(isCompanyPlan('Business')).toBe(true);
    expect(isCompanyPlan('EnterpriseBasic')).toBe(true);
    expect(isCompanyPlan('EnterprisePro')).toBe(true);
  });

  it('returns false for non-company plans', () => {
    expect(isCompanyPlan('Free')).toBe(false);
    expect(isCompanyPlan('Pro')).toBe(false);
    expect(isCompanyPlan(undefined)).toBe(false);
  });
});
