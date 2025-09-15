import React from 'react';

import { Building, Crown, User, Users, Zap } from 'lucide-react';

import { UserTier, getUpgradeMessage } from '../../hooks/useUser';
import { GradientButton } from '../universal/GradientButton';

interface UpgradePromptProps {
  targetFeature: 'personal' | 'team' | 'organization';
  currentTier: UserTier;
  className?: string;
}

export function UpgradePrompt({ targetFeature, currentTier, className = '' }: UpgradePromptProps) {
  const isPersonalFeature = targetFeature === 'personal';
  const isTeamFeature = targetFeature === 'team';
  const isOrgFeature = targetFeature === 'organization';

  const targetTier = isPersonalFeature ? 'premium' : 'enterprise';
  const planName = isPersonalFeature ? 'Pro' : 'Business';

  const features = isPersonalFeature
    ? [
        'Create public agents accessible by external LLMs',
        'Share your AI workflows with the community',
        'Cross-device agent synchronization',
        'Enhanced agent discoverability',
        'Community collaboration features',
      ]
    : isTeamFeature
      ? [
          'Team agent collaboration and sharing',
          'Centralized team workspace',
          'Advanced permission controls',
          'Team productivity analytics',
          'Business-grade security & compliance',
        ]
      : [
          'Enterprise-wide agent governance',
          'Organization-level access controls',
          'Centralized management dashboard',
          'Custom deployment & integration',
          'Premium support & SLA guarantees',
        ];

  const icon = isPersonalFeature ? (
    <User className="h-12 w-12" />
  ) : isTeamFeature ? (
    <Users className="h-12 w-12" />
  ) : (
    <Building className="h-12 w-12" />
  );
  const titleIcon = isPersonalFeature ? (
    <User className="h-5 w-5" />
  ) : isTeamFeature ? (
    <Crown className="h-5 w-5" />
  ) : (
    <Building className="h-5 w-5" />
  );

  return (
    <div className={`flex-1 flex flex-col items-center justify-center p-8 ${className}`}>
      <div className="text-center max-w-md">
        <div className="flex justify-center mb-6">
          <div className="p-4 rounded-2xl bg-gradient-to-br from-emerald-100 to-emerald-200 dark:from-emerald-900/20 dark:to-emerald-800/20 text-black dark:text-black">
            {icon}
          </div>
        </div>

        <div className="flex items-center justify-center gap-2 mb-4">
          <div className="text-black dark:text-black">{titleIcon}</div>
          <h3 className="text-xl font-semibold text-neutral-900 dark:text-neutral-100">
            {isPersonalFeature
              ? 'Personal Agents'
              : isTeamFeature
                ? 'Team Agents'
                : 'Organization Agents'}
          </h3>
        </div>

        <p className="text-sm text-neutral-600 dark:text-neutral-400 mb-6">
          {getUpgradeMessage(currentTier, targetFeature)}
        </p>

        <div className="mb-8">
          <ul className="space-y-3 text-left">
            {features.map((feature, index) => (
              <li
                key={index}
                className="flex items-center gap-3 text-sm text-neutral-700 dark:text-neutral-300"
              >
                <div className="flex-shrink-0 w-5 h-5 rounded-full bg-emerald-100 dark:bg-emerald-900/20 flex items-center justify-center">
                  <Zap className="h-3 w-3 text-emerald-600 dark:text-emerald-400" />
                </div>
                {feature}
              </li>
            ))}
          </ul>
        </div>

        <div className="space-y-3">
          <GradientButton
            variant="subtle"
            size="md"
            className="w-full shine-button"
            onClick={() => {
              // TODO: Implement upgrade flow - link to placeholder
              const url = isPersonalFeature
                ? 'https://placeholder.com/pro-plan'
                : 'https://placeholder.com/business-plan';
              window.open(url, '_blank');
            }}
          >
            <Crown size={16} />
            Upgrade to {planName} Plan
          </GradientButton>

          <button
            className="text-xs text-neutral-500 dark:text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-300 transition-colors"
            onClick={() => {
              // TODO: Implement learn more flow
              window.open('https://placeholder.com/pricing', '_blank');
            }}
          >
            Learn more about our plans
          </button>
        </div>
      </div>
    </div>
  );
}
