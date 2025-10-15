import React, { useState } from 'react';

import { Building, Check, Crown, LogIn, Settings, Star, Users } from 'lucide-react';

import api from '../hooks/api';
import { useAuth } from '../hooks/useAuth';
import { UserTier, useSubscriptionSync } from '../hooks/useUser';
import { Dialog } from './Dialog';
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
    name: 'Free Trial',
    tier: 'free',
    price: '$0/month',
    description: 'Basic features for quick trials',
    features: [
      'For testing only',
      'No commercialization allowed',
      'Trial can terminate at any time',
    ],
    icon: <Star className="h-6 w-6" />,
    gradient: 'from-gray-400 to-gray-500',
  },
  {
    id: 'Pro',
    name: 'Pro Plan',
    tier: 'pro',
    price: '$5/month',
    description: 'For individual creators and power users',
    features: ['Agents and chats can be enabled for personal use', 'No commercialization allowed'],
    icon: <Crown className="h-6 w-6" />,
    gradient: 'from-blue-400 to-indigo-500',
    isPopular: true,
  },
  {
    id: 'Business',
    name: 'Business Plan',
    tier: 'business',
    price: '$20/month',
    description: 'Pet seat. For teams applying agents in their business',
    features: ['Agents can be used for business purposes', 'No commercialization allowed'],
    icon: <Users className="h-6 w-6" />,
    gradient: 'from-purple-400 to-pink-500',
  },
  {
    id: 'Enterprise',
    name: 'Enterprise Plan',
    tier: 'enterprise',
    price: '$50/month',
    description:
      'Per seat. Comprehensive solution for large organizations. Minimum of 20 seats and 1 year commitment',
    features: [
      'Full rights to resell, license, or embed agents or chats into commercial offerings',
      'Self hosting and on premise management',
    ],
    icon: <Building className="h-6 w-6" />,
    gradient: 'from-amber-400 to-orange-500',
  },
];

export function UpgradePlanDialog({
  currentTier,
  currentPlan,
  className = '',
  size = 'md',
  variant = 'primary',
  children,
}: UpgradePlanDialogProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [isProcessingCheckout, setIsProcessingCheckout] = useState(false);
  const [checkoutPlan, setCheckoutPlan] = useState<string | null>(null);
  const { user, isAuthenticated, signIn, isSigningIn } = useAuth();
  const { syncNow, isLoading: isSyncing } = useSubscriptionSync();

  const openDialog = async () => {
    setIsOpen(true);
    setIsProcessingCheckout(false);
    setCheckoutPlan(null);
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
  const closeDialog = () => {
    setIsOpen(false);
    setIsProcessingCheckout(false);
    setCheckoutPlan(null);
  };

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

  return (
    <Dialog
      isOpen={isOpen}
      onClose={closeDialog}
      title={isAuthenticated ? 'Update Your Plan' : 'Sign In to Upgrade'}
      maxWidth="7xl"
    >
      <div className="mb-4">
        <p className="text-sm text-blue-100/70">
          {isAuthenticated
            ? 'Choose the plan that best fits your needs'
            : 'Sign in to access premium plans and features'}
        </p>
      </div>
      {!isAuthenticated ? (
        // Sign-in prompt
        <div className="text-center py-12">
          <div className="inline-flex p-4 rounded-full bg-gradient-to-r from-blue-400 to-indigo-500 text-white mb-6">
            <LogIn className="h-8 w-8" />
          </div>
          <h3 className="text-xl font-bold text-blue-100 mb-4">Sign In Required</h3>
          <p className="text-blue-100/70 mb-8 max-w-md mx-auto">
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
          {availablePlans.map(plan => {
            const canUpgrade = canUpgradeTo(plan);
            const canDowngrade = canDowngradeTo(plan);
            const isCurrent = isCurrentPlan(plan);

            return (
              <div
                key={plan.id}
                className={`relative flex flex-col h-full rounded-xl border-2 transition-all duration-200 hover:border-blue-400/50 border-blue-400/30 bg-slate-900/30 ${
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
                    <div
                      className={`inline-flex p-3 rounded-xl bg-gradient-to-r ${plan.gradient} text-white mb-4`}
                    >
                      {plan.icon}
                    </div>
                    <h3 className="text-xl font-bold text-blue-100 mb-2">{plan.name}</h3>
                    <div className="text-3xl font-bold text-blue-100 mb-2">{plan.price}</div>
                    <p className="text-sm text-blue-100/70">{plan.description}</p>
                  </div>

                  {/* Features List */}
                  <ul className="space-y-3 mb-6 flex-1">
                    {plan.features.map((feature, index) => (
                      <li key={index} className="flex items-start gap-3 text-sm">
                        <Check className="h-4 w-4 text-green-400 mt-0.5 flex-shrink-0" />
                        <span className="text-blue-100/80">{feature}</span>
                      </li>
                    ))}
                  </ul>

                  {/* Action Button */}
                  {isCurrent ? (
                    plan.id === 'Free' ? (
                      <button
                        className="w-full mt-auto px-6 py-3 bg-slate-800/50 text-blue-100 border-2 border-blue-400/30 rounded-lg font-medium cursor-not-allowed transition-colors flex items-center justify-center gap-2"
                        disabled
                      >
                        Current Plan
                      </button>
                    ) : (
                      <button
                        className="w-full mt-auto px-6 py-3 bg-slate-800/50 text-blue-100 border-2 border-blue-400/30 rounded-lg font-medium hover:bg-slate-800/70 transition-colors flex items-center justify-center gap-2"
                        onClick={async () => {
                          try {
                            // Get current subscription status and receipts
                            const [statusResponse, receiptsResponse] = await Promise.all([
                              api.call({ method: 'GET', path: '/subscriptions/status' }),
                              api
                                .call({ method: 'GET', path: '/subscriptions/receipts' })
                                .catch(() => ({ receipts: [] })),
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
                            alert(
                              'Unable to load subscription information. Please try again or contact support@aglit.ai'
                            );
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
                          console.log(
                            `🔄 [UpgradePlanDialog] Attempting to upgrade from ${currentPlan} to ${plan.id}`
                          );
                          setIsProcessingCheckout(true);
                          setCheckoutPlan(plan.name);

                          // Always use checkout flow for both new subscriptions and upgrades
                          const response = await api.call<{
                            url?: string;
                            errorCode?: string;
                            error?: string;
                            requiresReauth?: boolean;
                            message?: string;
                          }>({
                            method: 'POST',
                            path: '/subscriptions/checkout',
                            body: { plan: plan.id },
                          });

                          if (response.url) {
                            // Open Stripe checkout in new window
                            window.open(response.url, '_blank');
                            // Don't close dialog - keep it open while user completes checkout
                          } else if (response.errorCode === 'INVALID_UPGRADE') {
                            alert(
                              `You cannot upgrade to ${plan.name} because you already have this plan or a higher tier. Please refresh the page to see your current subscription status.`
                            );
                            setIsProcessingCheckout(false);
                            setCheckoutPlan(null);
                          } else {
                            console.error('No checkout URL returned:', response);
                            alert('Failed to create checkout session. Please try again.');
                            setIsProcessingCheckout(false);
                            setCheckoutPlan(null);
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
                          setIsProcessingCheckout(false);
                          setCheckoutPlan(null);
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
                          console.log(
                            `🔽 [UpgradePlanDialog] Attempting to downgrade from ${currentPlan} to ${plan.id}`
                          );
                          setIsProcessingCheckout(true);
                          setCheckoutPlan(plan.name);

                          // Use checkout flow for downgrades too
                          const response = await api.call<{
                            url?: string;
                            errorCode?: string;
                            error?: string;
                            requiresReauth?: boolean;
                            message?: string;
                          }>({
                            method: 'POST',
                            path: '/subscriptions/checkout',
                            body: { plan: plan.id },
                          });

                          if (response.url) {
                            // Open Stripe checkout in new window
                            window.open(response.url, '_blank');
                            // Don't close dialog - keep it open while user completes checkout
                          } else if (response.errorCode === 'INVALID_UPGRADE') {
                            alert(
                              `You cannot downgrade to ${plan.name} at this time. Please contact support@aglit.ai for assistance with plan changes.`
                            );
                            setIsProcessingCheckout(false);
                            setCheckoutPlan(null);
                          } else {
                            console.error('No checkout URL returned:', response);
                            alert('Failed to create checkout session. Please try again.');
                            setIsProcessingCheckout(false);
                            setCheckoutPlan(null);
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
                          setIsProcessingCheckout(false);
                          setCheckoutPlan(null);
                        }
                      }}
                    >
                      Downgrade
                    </GradientButton>
                  ) : (
                    <button
                      className="w-full mt-auto px-6 py-3 bg-slate-800/50 text-blue-100/50 border-2 border-blue-400/20 rounded-lg font-medium cursor-not-allowed flex items-center justify-center gap-2"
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

      {/* Checkout Processing Overlay */}
      {isProcessingCheckout && checkoutPlan && (
        <div className="mt-6 p-6 bg-blue-500/10 border-2 border-blue-400/30 rounded-xl">
          <div className="flex items-center gap-4">
            <div className="animate-spin">
              <Crown className="h-6 w-6 text-blue-400" />
            </div>
            <div className="flex-1">
              <h3 className="text-lg font-bold text-blue-100 mb-1">
                Processing {checkoutPlan} Upgrade
              </h3>
              <p className="text-sm text-blue-100/70">
                Please complete the checkout in the new window. This dialog will remain open until
                you finish or close it.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Footer */}
      <div className="mt-6 pt-4 border-t border-blue-400/20">
        <div className="flex flex-col sm:flex-row items-center justify-between gap-4">
          <div className="text-xs text-blue-100/60">Questions? Contact support@aglit.ai</div>
          <button
            onClick={closeDialog}
            className="text-sm text-blue-100/70 hover:text-blue-100 transition-colors"
          >
            Cancel
          </button>
        </div>
      </div>
    </Dialog>
  );
}

// Export just the upgrade button without dialog for use in other components
export function UpgradeButton({
  currentTier,
  className = '',
  size = 'md',
  variant = 'primary',
  children,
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

      <Dialog
        isOpen={isOpen}
        onClose={() => setIsOpen(false)}
        title="Upgrade Your Plan"
        maxWidth="4xl"
      >
        <p className="text-center text-blue-100/70">
          Upgrade dialog content will be implemented here.
        </p>
      </Dialog>
    </>
  );
}
