import React, { useState } from 'react';

import { X, Crown, Building, Check, Star } from 'lucide-react';

import { Plan } from '@aglit-ai/types';
import { UserTier } from '../../hooks/useUser';
import { GradientButton } from './GradientButton';
import api from '../../hooks/api';

interface UpgradePlanDialogProps {
  isOpen: boolean;
  onClose: () => void;
  currentTier: UserTier;
  currentPlan?: Plan;
}

interface PlanOption {
  id: Plan;
  name: string;
  tier: UserTier;
  price: string;
  description: string;
  features: string[];
  icon: React.ReactNode;
  gradient: string;
  isPopular?: boolean;
}

const planOptions: PlanOption[] = [
  {
    id: Plan.Pro,
    name: 'Pro Plan',
    tier: 'pro',
    price: '$10/month',
    description: 'Perfect for individual creators and power users',
    features: [
      'Create public agents accessible by external LLMs',
      'Share your AI workflows with the community',
      'Cross-device agent synchronization',
      'Enhanced agent discoverability',
      'Community collaboration features'
    ],
    icon: <Crown className="h-6 w-6" />,
    gradient: 'from-blue-400 to-indigo-500'
  },
  {
    id: Plan.Business,
    name: 'Business Plan',
    tier: 'business',
    price: '$20/month',
    description: 'Ideal for teams and growing organizations',
    features: [
      'Everything in Pro, plus:',
      'Team agent collaboration and sharing',
      'Centralized team workspace',
      'Advanced permission controls',
      'Team productivity analytics',
      'Business-grade security & compliance'
    ],
    icon: <Building className="h-6 w-6" />,
    gradient: 'from-purple-400 to-pink-500',
    isPopular: true
  },
  {
    id: Plan.Enterprise,
    name: 'Enterprise Plan',
    tier: 'enterprise',
    price: '$100/month',
    description: 'Comprehensive solution for large organizations',
    features: [
      'Everything in Business, plus:',
      'Enterprise-wide agent governance',
      'Organization-level access controls',
      'Centralized management dashboard',
      'Custom deployment & integration',
      'Premium support & SLA guarantees',
      'Dedicated account management'
    ],
    icon: <Building className="h-6 w-6" />,
    gradient: 'from-amber-400 to-orange-500'
  }
];

export function UpgradePlanDialog({
  isOpen,
  onClose,
  currentTier,
  currentPlan
}: UpgradePlanDialogProps) {
  if (!isOpen) return null;

  const availablePlans = planOptions.filter(plan => {
    // Only show plans that are upgrades from current tier
    const tierHierarchy = ['free', 'pro', 'business', 'enterprise'];
    const currentTierIndex = tierHierarchy.indexOf(currentTier);
    const planTierIndex = tierHierarchy.indexOf(plan.tier);
    return planTierIndex > currentTierIndex;
  });

  const canUpgradeTo = (plan: PlanOption) => {
    if (!currentPlan) return true;

    const planHierarchy = [Plan.Pro, Plan.Business, Plan.Enterprise];
    const currentIndex = planHierarchy.indexOf(currentPlan);
    const targetIndex = planHierarchy.indexOf(plan.id);

    return targetIndex > currentIndex;
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black bg-opacity-50">
      <div className="bg-white dark:bg-gray-800 rounded-lg shadow-xl max-w-4xl w-full mx-4 max-h-[90vh] overflow-y-auto">
        {/* Header */}
        <div className="flex items-center justify-between p-6 border-b border-gray-200 dark:border-gray-700">
          <div>
            <h2 className="text-2xl font-bold text-gray-900 dark:text-gray-100">
              Upgrade Your Plan
            </h2>
            <p className="text-sm text-gray-600 dark:text-gray-400 mt-1">
              Choose the plan that best fits your needs
            </p>
          </div>
          <button
            onClick={onClose}
            className="p-2 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors"
          >
            <X className="h-5 w-5 text-gray-500 dark:text-gray-400" />
          </button>
        </div>

        {/* Plan Grid */}
        <div className="p-6">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {availablePlans.map((plan) => {
              const canUpgrade = canUpgradeTo(plan);

              return (
                <div
                  key={plan.id}
                  className={`relative rounded-xl border-2 transition-all duration-200 hover:border-gray-300 dark:hover:border-gray-600 border-gray-200 dark:border-gray-700 ${
                    !canUpgrade ? 'opacity-50' : ''
                  }`}
                >
                  {/* Popular Badge */}
                  {plan.isPopular && (
                    <div className="absolute -top-3 left-1/2 transform -translate-x-1/2">
                      <div className="bg-gradient-to-r from-purple-500 to-pink-500 text-white text-xs font-bold px-3 py-1 rounded-full flex items-center gap-1">
                        <Star className="h-3 w-3" />
                        Most Popular
                      </div>
                    </div>
                  )}

                  <div className="p-6">
                    {/* Plan Header */}
                    <div className="text-center mb-6">
                      <div className={`inline-flex p-3 rounded-xl bg-gradient-to-r ${plan.gradient} text-white mb-4`}>
                        {plan.icon}
                      </div>
                      <h3 className="text-xl font-bold text-gray-900 dark:text-gray-100 mb-2">
                        {plan.name}
                      </h3>
                      <div className="text-3xl font-bold text-gray-900 dark:text-gray-100 mb-2">
                        {plan.price}
                      </div>
                      <p className="text-sm text-gray-600 dark:text-gray-400">
                        {plan.description}
                      </p>
                    </div>

                    {/* Features List */}
                    <ul className="space-y-3 mb-6">
                      {plan.features.map((feature, index) => (
                        <li key={index} className="flex items-start gap-3 text-sm">
                          <Check className="h-4 w-4 text-green-500 mt-0.5 flex-shrink-0" />
                          <span className="text-gray-700 dark:text-gray-300">{feature}</span>
                        </li>
                      ))}
                    </ul>

                    {/* Action Button */}
                    <GradientButton
                      variant="primary"
                      size="lg"
                      className="w-full"
                      disabled={!canUpgrade}
                      onClick={async () => {
                        try {
                          const response = await api.call<{ url?: string; errorCode?: string }>({
                            method: 'POST',
                            path: '/subscriptions/checkout',
                            body: { plan: plan.id }
                          });

                          if (response.url) {
                            // Open Stripe checkout in new window
                            window.open(response.url, '_blank');
                            onClose();
                          } else {
                            console.error('No checkout URL returned:', response);
                          }
                        } catch (error) {
                          console.error('Failed to create checkout:', error);
                        }
                      }}
                    >
                      <Crown className="h-4 w-4" />
                      {canUpgrade ? `Select ${plan.name}` : 'Current Plan'}
                    </GradientButton>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-900/50">
          <div className="flex flex-col sm:flex-row items-center justify-between gap-4">
            <div className="text-xs text-gray-500 dark:text-gray-400">
              All plans include 30-day money-back guarantee. No setup fees.
            </div>
            <button
              onClick={onClose}
              className="text-sm text-gray-600 dark:text-gray-400 hover:text-gray-800 dark:hover:text-gray-200 transition-colors"
            >
              Cancel
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}