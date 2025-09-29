import React, { useState } from 'react';
import ReactDOM from 'react-dom';

import { Building, Check, Crown, LogIn, Settings, Star, Users, X } from 'lucide-react';
import api from '../../hooks/api';
import { useAuth } from '../../hooks/useAuth';
import { UserTier, useSubscriptionSync } from '../../hooks/useUser';
import { GradientButton } from './GradientButton';

// Plan type as string literals
type Plan = 'Free' | 'Pro' | 'Business' | 'Enterprise';

interface UpgradePlanDialogProps {
  currentTier: UserTier;
  currentPlan?: Plan;
  className?: string;
  size?: 'sm' | 'md' | 'lg';
  variant?: 'primary' | 'primary-light' | 'secondary';
  children?: React.ReactNode;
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
    id: 'Free',
    name: 'Free Plan',
    tier: 'free',
    price: '$0/month',
    description: 'Get started with basic features',
    features: [
      'Basic agent functionality',
      'Local development tools',
      'Community support'
    ],
    icon: <Star className="h-6 w-6" />,
    gradient: 'from-gray-400 to-gray-500'
  },
  {
    id: 'Pro',
    name: 'Pro Plan',
    tier: 'pro',
    price: '$10/month',
    description: 'Perfect for individual creators and power users',
    features: [
      'Create permenant MCP URLs',
      'Store your agent configuration in the Cloud',
      'Cross-device agent synchronization',
    ],
    icon: <Crown className="h-6 w-6" />,
    gradient: 'from-blue-400 to-indigo-500',
    isPopular: true
  },
  {
    id: 'Business',
    name: 'Business Plan',
    tier: 'business',
    price: '$20/month',
    description: 'Ideal for teams and growing organizations. Everything in Pro, plus:',
    features: [
      'Agent and tool shared across members',
      'Secure team management'
    ],
    icon: <Users className="h-6 w-6" />,
    gradient: 'from-purple-400 to-pink-500'
  },
  {
    id: 'Enterprise',
    name: 'Enterprise Plan',
    tier: 'enterprise',
    price: 'Inquire',
    description: 'Comprehensive solution for large organizations. Everything in Business, plus:',
    features: [
      'Self hosting and on premise management',
      'Secure org management'
    ],
    icon: <Building className="h-6 w-6" />,
    gradient: 'from-amber-400 to-orange-500'
  }
];

export function UpgradePlanDialog({
  currentTier,
  currentPlan,
  className = '',
  size = 'md',
  variant = 'primary',
  children
}: UpgradePlanDialogProps) {
  const [isOpen, setIsOpen] = useState(false);
  const { user, isAuthenticated, signIn, isSigningIn } = useAuth();
  const { syncNow, isLoading: isSyncing } = useSubscriptionSync();

  const openDialog = async () => {
    setIsOpen(true);
    // Sync subscription status when dialog opens to ensure we have latest data
    if (isAuthenticated) {
      try {
        await syncNow();
        console.log('📊 [UpgradePlanDialog] Current subscription plan after sync:', currentPlan);
      } catch (error: any) {
        // Check if it's an authentication error
        const isAuthError =
          error?.message?.includes('ACCESS_TOKEN_EXPIRED') ||
          error?.message?.includes('HTTP 401') ||
          error?.message?.includes('Unauthorized');

        if (isAuthError) {
          console.log('ℹ️ [UpgradePlanDialog] Authentication required for subscription sync');
        } else {
          console.warn('Failed to sync subscription status:', error);
        }
      }
    }
  };
  const closeDialog = () => setIsOpen(false);

  // Check if user already has an active subscription for the requested tier
  const hasActiveSubscription = currentTier !== 'free';
  const isMaxTier = currentTier === 'enterprise';

  // Don't show upgrade button for enterprise users (max tier)
  if (isMaxTier && !isOpen) {
    return null;
  }

  if (!isOpen) {
    return (
      <GradientButton
        variant={variant}
        size={size}
        className={className}
        onClick={openDialog}
        disabled={isSyncing}
      >
        <Crown className="h-4 w-4" />
        {children || (hasActiveSubscription ? 'Update Plan' : 'Update Plan')}
      </GradientButton>
    );
  }

  const availablePlans = planOptions; // Always show all plans

  const canUpgradeTo = (plan: PlanOption) => {
    if (!currentPlan) return true;

    const planHierarchy = ['Free', 'Pro', 'Business', 'Enterprise'];
    const currentIndex = planHierarchy.indexOf(currentPlan);
    const targetIndex = planHierarchy.indexOf(plan.id);

    return targetIndex > currentIndex;
  };

  const canDowngradeTo = (plan: PlanOption) => {
    if (!currentPlan) return false;

    const planHierarchy = ['Free', 'Pro', 'Business', 'Enterprise'];
    const currentIndex = planHierarchy.indexOf(currentPlan);
    const targetIndex = planHierarchy.indexOf(plan.id);

    return targetIndex < currentIndex;
  };

  const isCurrentPlan = (plan: PlanOption) => {
    return currentPlan === plan.id;
  };

  return ReactDOM.createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black bg-opacity-50">
      <div className="bg-white dark:bg-gray-800 rounded-lg shadow-xl max-w-6xl w-full mx-4 max-h-[90vh] overflow-y-auto">
        {/* Header */}
        <div className="flex items-center justify-between p-6 border-b border-gray-200 dark:border-gray-700">
          <div>
            <h2 className="text-2xl font-bold text-gray-900 dark:text-gray-100">
              {isAuthenticated ? 'Update Your Plan' : 'Sign In to Upgrade'}
            </h2>
            <p className="text-sm text-gray-600 dark:text-gray-400 mt-1">
              {isAuthenticated ? 'Choose the plan that best fits your needs' : 'Sign in to access premium plans and features'}
            </p>
          </div>
          <button
            onClick={closeDialog}
            className="p-2 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors"
          >
            <X className="h-5 w-5 text-gray-500 dark:text-gray-400" />
          </button>
        </div>

        {/* Content */}
        <div className="p-6">
          {!isAuthenticated ? (
            // Sign-in prompt
            <div className="text-center py-12">
              <div className="inline-flex p-4 rounded-full bg-gradient-to-r from-blue-400 to-indigo-500 text-white mb-6">
                <LogIn className="h-8 w-8" />
              </div>
              <h3 className="text-xl font-bold text-gray-900 dark:text-gray-100 mb-4">
                Sign In Required
              </h3>
              <p className="text-gray-600 dark:text-gray-400 mb-8 max-w-md mx-auto">
                To upgrade your plan and access premium features, please sign in to your account first.
              </p>
              <GradientButton
                variant="primary"
                size="lg"
                onClick={signIn}
                disabled={isSigningIn}
                className="min-w-32"
              >
                <LogIn className="h-4 w-4" />
                {isSigningIn ? 'Signing In...' : 'Sign In with Google'}
              </GradientButton>
            </div>
          ) : (
            // Plan Grid (only show when authenticated)
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
            {availablePlans.map((plan) => {
              const canUpgrade = canUpgradeTo(plan);
              const canDowngrade = canDowngradeTo(plan);
              const isCurrent = isCurrentPlan(plan);

              return (
                <div
                  key={plan.id}
                  className={`relative flex flex-col h-full rounded-xl border-2 transition-all duration-200 hover:border-gray-300 dark:hover:border-gray-600 border-gray-200 dark:border-gray-700 ${
                    !canUpgrade && !canDowngrade && !isCurrent ? 'opacity-50' : ''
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

                  <div className="p-6 flex-1 flex flex-col">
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
                    <ul className="space-y-3 mb-6 flex-1">
                      {plan.features.map((feature, index) => (
                        <li key={index} className="flex items-start gap-3 text-sm">
                          <Check className="h-4 w-4 text-green-500 mt-0.5 flex-shrink-0" />
                          <span className="text-gray-700 dark:text-gray-300">{feature}</span>
                        </li>
                      ))}
                    </ul>

                    {/* Action Button */}
                    {isCurrent ? (
                      plan.id === 'Free' ? (
                        <button
                          className="w-full mt-auto px-6 py-3 bg-white text-black border-2 border-black rounded-lg font-medium hover:bg-gray-50 transition-colors flex items-center justify-center gap-2"
                          disabled
                        >
                          Current Plan
                        </button>
                      ) : (
                        <button
                          className="w-full mt-auto px-6 py-3 bg-white text-black border-2 border-black rounded-lg font-medium hover:bg-gray-50 transition-colors flex items-center justify-center gap-2"
                          onClick={async () => {
                            try {
                              // Get current subscription status and receipts
                              const [statusResponse, receiptsResponse] = await Promise.all([
                                api.call({ method: 'GET', path: '/subscriptions/status' }),
                                api.call({ method: 'GET', path: '/subscriptions/receipts' }).catch(() => ({ receipts: [] }))
                              ]);

                              // Show subscription management information in an alert
                              // This could be enhanced with a proper management modal in the future
                              const subscription = statusResponse.subscription;
                              const receipts = receiptsResponse.receipts || [];

                              const message = `Current Subscription: ${subscription.plan}
Status: ${subscription.isActive ? 'Active' : 'Inactive'}
${subscription.planExpirationDate ? `Expires: ${new Date(subscription.planExpirationDate).toLocaleDateString()}` : ''}
${receipts.length > 0 ? `\nRecent Receipts: ${receipts.length} available` : ''}

To manage payment methods or cancel your subscription, please contact support@aglit.ai`;

                              alert(message);
                            } catch (error: any) {
                              console.error('Failed to get subscription info:', error);
                              alert('Unable to load subscription information. Please try again or contact support@aglit.ai');
                            }
                          }}
                        >
                          <Settings className="h-4 w-4" />
                          Manage
                        </button>
                      )
                    ) : canUpgrade && plan.id !== 'Free' ? (
                      <GradientButton
                        variant="primary"
                        size="lg"
                        className="w-full mt-auto flex items-center justify-center gap-2"
                        onClick={async () => {
                          try {
                            console.log(`🔄 [UpgradePlanDialog] Attempting to upgrade from ${currentPlan} to ${plan.id}`);

                            // Always use checkout flow for both new subscriptions and upgrades
                            const response = await api.call<{ url?: string; errorCode?: string; error?: string; requiresReauth?: boolean; message?: string }>({
                              method: 'POST',
                              path: '/subscriptions/checkout',
                              body: { plan: plan.id }
                            });

                            if (response.url) {
                              // Open Stripe checkout in new window
                              window.open(response.url, '_blank');
                              closeDialog();
                            } else if (response.errorCode === 'INVALID_UPGRADE') {
                              alert(`You cannot upgrade to ${plan.name} because you already have this plan or a higher tier. Please refresh the page to see your current subscription status.`);
                            } else {
                              console.error('No checkout URL returned:', response);
                              alert('Failed to create checkout session. Please try again.');
                            }
                          } catch (error: any) {
                            console.error('Failed to create checkout:', error);

                            // Check if the error indicates expired authentication
                            // Handle both structured error objects and Error messages from IPC
                            const isAuthExpired =
                              error?.error === 'ACCESS_TOKEN_EXPIRED' ||
                              error?.error === 'NO_ACCESS_TOKEN' ||
                              error?.requiresReauth ||
                              (error?.message && error.message.includes('ACCESS_TOKEN_EXPIRED'));

                            if (isAuthExpired) {
                              console.log('🔒 Authentication expired, triggering sign-in');
                              // Clear any cached auth state and trigger re-authentication
                              try {
                                await signIn();
                                // Dialog will remain open, user can retry after signing in
                              } catch (signInError) {
                                console.error('Sign-in failed:', signInError);
                              }
                            } else {
                              // Handle other errors
                              alert(error?.message || 'Failed to create checkout. Please try again.');
                            }
                          }
                        }}
                      >
                        <Crown className="h-4 w-4" />
                        Upgrade
                      </GradientButton>
                    ) : canDowngrade ? (
                      <GradientButton
                        variant="secondary"
                        size="lg"
                        className="w-full mt-auto flex items-center justify-center gap-2"
                        onClick={async () => {
                          try {
                            console.log(`🔽 [UpgradePlanDialog] Attempting to downgrade from ${currentPlan} to ${plan.id}`);

                            // Use checkout flow for downgrades too
                            const response = await api.call<{ url?: string; errorCode?: string; error?: string; requiresReauth?: boolean; message?: string }>({
                              method: 'POST',
                              path: '/subscriptions/checkout',
                              body: { plan: plan.id }
                            });

                            if (response.url) {
                              // Open Stripe checkout in new window
                              window.open(response.url, '_blank');
                              closeDialog();
                            } else if (response.errorCode === 'INVALID_UPGRADE') {
                              alert(`You cannot downgrade to ${plan.name} at this time. Please contact support@aglit.ai for assistance with plan changes.`);
                            } else {
                              console.error('No checkout URL returned:', response);
                              alert('Failed to create checkout session. Please try again.');
                            }
                          } catch (error: any) {
                            console.error('Failed to create checkout:', error);

                            // Check if the error indicates expired authentication
                            const isAuthExpired =
                              error?.error === 'ACCESS_TOKEN_EXPIRED' ||
                              error?.error === 'NO_ACCESS_TOKEN' ||
                              error?.requiresReauth ||
                              (error?.message && error.message.includes('ACCESS_TOKEN_EXPIRED'));

                            if (isAuthExpired) {
                              console.log('🔒 Authentication expired, triggering sign-in');
                              try {
                                await signIn();
                              } catch (signInError) {
                                console.error('Sign-in failed:', signInError);
                              }
                            } else {
                              alert(error?.message || 'Failed to create checkout. Please try again.');
                            }
                          }
                        }}
                      >
                        {plan.id === 'Free' ? (
                          <>
                            <Star className="h-4 w-4" />
                            Cancel Subscription
                          </>
                        ) : (
                          <>
                            <Crown className="h-4 w-4" />
                            Downgrade
                          </>
                        )}
                      </GradientButton>
                    ) : (
                      <button
                        className="w-full mt-auto px-6 py-3 bg-gray-200 dark:bg-gray-700 text-gray-500 dark:text-gray-400 border-2 border-gray-300 dark:border-gray-600 rounded-lg font-medium cursor-not-allowed flex items-center justify-center gap-2"
                        disabled
                      >
                        {plan.id === 'Free' ? 'Free Plan' : 'Not Available'}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-900/50">
          <div className="flex flex-col sm:flex-row items-center justify-between gap-4">
            <div className="text-xs text-gray-500 dark:text-gray-400">
              Questions? Contact support@aglit.ai
            </div>
            <button
              onClick={closeDialog}
              className="text-sm text-gray-600 dark:text-gray-400 hover:text-gray-800 dark:hover:text-gray-200 transition-colors"
            >
              Cancel
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}

// Export just the upgrade button without dialog for use in other components
export function UpgradeButton({
  currentTier,
  className = '',
  size = 'md',
  variant = 'primary',
  children
}: Omit<UpgradePlanDialogProps, 'currentPlan'>) {
  const [isOpen, setIsOpen] = useState(false);

  return (
    <>
      <GradientButton
        variant={variant}
        size={size}
        className={className}
        onClick={() => setIsOpen(true)}
      >
        <Crown className="h-4 w-4" />
        {children || 'Update Plan'}
      </GradientButton>

      <UpgradePlanDialog
        currentTier={currentTier}
        className=""
        size="md"
        variant="primary"
      >
        {/* Hidden - dialog will be shown programmatically */}
      </UpgradePlanDialog>

      {/* Dialog overlay when opened */}
      {isOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black bg-opacity-50">
          <div className="bg-white dark:bg-gray-800 rounded-lg shadow-xl max-w-4xl w-full mx-4 max-h-[90vh] overflow-y-auto">
            {/* Reuse the dialog content from UpgradePlanDialog but with manual control */}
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
                onClick={() => setIsOpen(false)}
                className="p-2 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors"
              >
                <X className="h-5 w-5 text-gray-500 dark:text-gray-400" />
              </button>
            </div>
            <div className="p-6">
              <p className="text-center text-gray-600 dark:text-gray-400">
                Upgrade dialog content will be implemented here
              </p>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
