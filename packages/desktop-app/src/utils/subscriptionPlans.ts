import type { Plan } from '@aglit-ai/types';

export type ExtendedPlan = Plan | 'Free';
export type UserTier = 'free' | 'pro' | 'business' | 'enterprise';

export type PlanCardId = 'Free' | 'Pro' | 'Business' | 'EnterpriseBasic' | 'EnterprisePro';

export const PLAN_CARD_HIERARCHY: readonly PlanCardId[] = [
  'Free',
  'Pro',
  'Business',
  'EnterpriseBasic',
  'EnterprisePro',
];

export const normalizePlanCode = (plan?: string | null): ExtendedPlan => {
  const normalized = typeof plan === 'string' ? plan.trim().toLowerCase() : '';
  if (normalized === 'pro') return 'Pro';
  if (normalized === 'business') return 'Business';
  if (
    normalized === 'enterprisebasic' ||
    normalized === 'enterprise_basic' ||
    normalized === 'enterprise-basic' ||
    normalized === 'enterprise basic'
  ) {
    return 'EnterpriseBasic';
  }
  if (
    normalized === 'enterprisepro' ||
    normalized === 'enterprise_pro' ||
    normalized === 'enterprise-pro' ||
    normalized === 'enterprise pro'
  ) {
    return 'EnterprisePro';
  }
  return 'Free';
};

export const toPlanCardId = (plan?: string | null): PlanCardId => {
  return normalizePlanCode(plan);
};

export const toCheckoutPlanCode = (planCardId: PlanCardId): Plan => {
  return planCardId;
};

export const getUserTierFromPlan = (plan?: string | null): UserTier => {
  const normalized = normalizePlanCode(plan);
  if (normalized === 'Pro') return 'pro';
  if (normalized === 'Business') return 'business';
  if (normalized === 'EnterpriseBasic' || normalized === 'EnterprisePro') return 'enterprise';
  return 'free';
};

export const isPaidPlan = (plan?: string | null): boolean => normalizePlanCode(plan) !== 'Free';

export const isCompanyPlan = (plan?: string | null): boolean => {
  const normalized = normalizePlanCode(plan);
  return (
    normalized === 'Business' || normalized === 'EnterpriseBasic' || normalized === 'EnterprisePro'
  );
};

export const isEnterprisePlan = (plan?: string | null): boolean => {
  const normalized = normalizePlanCode(plan);
  return normalized === 'EnterpriseBasic' || normalized === 'EnterprisePro';
};
