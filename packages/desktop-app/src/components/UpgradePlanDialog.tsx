import React, { memo, useCallback, useEffect, useState } from 'react';

import {
  Building,
  Check,
  Crown,
  LogIn,
  Minus,
  Plus,
  Settings,
  Star,
  UserPlus,
  Users,
} from 'lucide-react';

import analyticsService from '../analytics';
import { typedApi } from '../api/desktop-api';
import { useAuth } from '../hooks/useAuth';
import { UserTier, useSubscriptionSync } from '../hooks/useUser';
import { Dialog } from './Dialog';
import { GradientButton } from './GradientButton';
import { AuthProviderButtons } from './shared/AuthProviderButtons';

// Plan type as string literals
type Plan = 'Free' | 'Pro' | 'Business' | 'Enterprise';

interface UpgradePlanDialogProps {
  currentTier: UserTier;
  currentPlan?: Plan;
  className?: string;
  size?: 'sm' | 'md' | 'lg';
  variant?: 'primary' | 'primary-light' | 'secondary';
  children?: React.ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  hideTrigger?: boolean;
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
    description: 'Free 1 month trial to test out features',
    features: ['Desktop app access'],
    icon: <Star className="h-6 w-6" />,
    gradient: 'from-gray-400 to-gray-500',
  },
  {
    id: 'Pro',
    name: 'Pro Plan',
    tier: 'pro',
    price: '$5/month',
    description: 'For individual creators and power users',
    features: [
      'Agents and chats can be enabled for personal use',
      'Anywhere access for agents and chats',
    ],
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
    features: ['Agents can be used for business purposes', 'Anywhere access for agents and chats'],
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
      '3 starter agents created for you per year',
      'Configurable MDM policies',
    ],
    icon: <Building className="h-6 w-6" />,
    gradient: 'from-amber-400 to-orange-500',
  },
];

export const UpgradePlanDialog = memo(function UpgradePlanDialog({
  currentTier,
  currentPlan,
  className = '',
  size = 'md',
  variant = 'primary',
  children,
  open,
  onOpenChange,
  hideTrigger = false,
}: UpgradePlanDialogProps) {
  const [internalIsOpen, setInternalIsOpen] = useState(false);
  const [isProcessingCheckout, setIsProcessingCheckout] = useState(false);
  const [checkoutPlan, setCheckoutPlan] = useState<string | null>(null);
  const [seatQuantityInput, setSeatQuantityInput] = useState('1');
  const { user, isAuthenticated, signIn, signInWithApple, isSigningIn } = useAuth();
  const { syncNow, isLoading: isSyncing } = useSubscriptionSync();
  const isControlled = typeof open === 'boolean';
  const isOpen = isControlled ? Boolean(open) : internalIsOpen;
  const isEnterpriseUser = currentPlan === 'Enterprise';
  const setDialogOpen = useCallback(
    (nextOpen: boolean) => {
      if (!isControlled) {
        setInternalIsOpen(nextOpen);
      }
      onOpenChange?.(nextOpen);
    },
    [isControlled, onOpenChange]
  );
  const trackSubscriptionFunnel = useCallback(
    (stage: string, params?: Record<string, string | number | boolean | undefined>) => {
      analyticsService.trackEvent('subscription_funnel', {
        stage,
        current_tier: currentTier,
        current_plan: currentPlan ?? 'unknown',
        is_authenticated: isAuthenticated ? 1 : 0,
        ...params,
      });
    },
    [currentPlan, currentTier, isAuthenticated]
  );
  const openExternalUrl = useCallback((url: string) => {
    if (window.electronAPI?.openExternal) {
      void window.electronAPI.openExternal(url);
      return;
    }
    window.open(url, '_blank', 'noopener,noreferrer');
  }, []);

  const openDialog = () => {
    setDialogOpen(true);
    setIsProcessingCheckout(false);
    setCheckoutPlan(null);
    setSeatQuantityInput('1');
    trackSubscriptionFunnel('dialog_opened');
  };

  useEffect(() => {
    if (!isOpen || !isAuthenticated) {
      return;
    }

    void syncNow().catch(() => {
      // Ignore sync errors - subscription status will use cached data
    });
  }, [isOpen, isAuthenticated, syncNow]);

  const closeDialog = () => {
    setDialogOpen(false);
    setIsProcessingCheckout(false);
    setCheckoutPlan(null);
    setSeatQuantityInput('1');
  };

  // Check if user already has an active subscription for the requested tier
  const hasActiveSubscription = currentTier !== 'free';
  const isMaxTier = currentTier === 'enterprise';

  // Don't show upgrade button for enterprise users (max tier)
  if (isMaxTier && !isOpen) {
    return null;
  }

  if (!isOpen) {
    if (hideTrigger) {
      return null;
    }

    const buttonLabel =
      children ??
      (isEnterpriseUser ? 'Add More Seats' : hasActiveSubscription ? 'Update Plan' : 'Update Plan');
    const ButtonIcon = isEnterpriseUser ? UserPlus : Crown;

    return (
      <GradientButton
        variant={variant}
        size={size}
        className={className}
        onClick={openDialog}
        disabled={isSyncing}
      >
        <ButtonIcon className="h-4 w-4" />
        {buttonLabel}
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

  const parsedSeatQuantity = Math.max(1, Number.parseInt(seatQuantityInput, 10) || 1);

  const adjustSeatQuantity = (delta: number) => {
    setSeatQuantityInput(prev => {
      const current = Number.parseInt(prev, 10);
      const next = Math.max(1, (Number.isNaN(current) ? 1 : current) + delta);
      return String(next);
    });
  };

  const dialogTitle = isEnterpriseUser
    ? 'Manage Enterprise Seats'
    : isAuthenticated
      ? 'Update Your Plan'
      : 'Sign In to Upgrade';

  const handleSeatTopUp = async () => {
    const quantity = parsedSeatQuantity;
    trackSubscriptionFunnel('checkout_initiated', {
      target_plan: 'Enterprise',
      checkout_mode: 'add_seats',
      seat_quantity: quantity,
    });

    try {
      setIsProcessingCheckout(true);
      setCheckoutPlan('Enterprise Seats');

      const response = await typedApi.post('/subscriptions/checkout', {
        plan: 'Enterprise',
        seatAction: 'addSeats',
        seatQuantity: quantity,
      });

      if (response.url) {
        trackSubscriptionFunnel('checkout_redirected', {
          target_plan: 'Enterprise',
          checkout_mode: 'add_seats',
          seat_quantity: quantity,
        });
        if (response.seatWarning) {
          alert(response.seatWarning);
        }
        window.open(response.url, '_blank');
        return;
      }

      if (response.errorCode === 'INVALID_UPGRADE') {
        trackSubscriptionFunnel('checkout_rejected', {
          target_plan: 'Enterprise',
          checkout_mode: 'add_seats',
          reason: 'invalid_upgrade',
        });
        alert(
          'Seat upgrades are unavailable at the moment. Please contact support@aglit.ai for assistance.'
        );
        return;
      }

      trackSubscriptionFunnel('checkout_failed', {
        target_plan: 'Enterprise',
        checkout_mode: 'add_seats',
        reason: 'missing_checkout_url',
      });
      alert(
        response.message || response.error || 'Failed to create checkout session. Please try again.'
      );
    } catch (error: any) {
      const isAuthExpired =
        error?.error === 'ACCESS_TOKEN_EXPIRED' ||
        error?.error === 'NO_ACCESS_TOKEN' ||
        error?.requiresReauth ||
        (error?.message && error.message.includes('ACCESS_TOKEN_EXPIRED'));

      if (isAuthExpired) {
        trackSubscriptionFunnel('checkout_reauth_required', {
          target_plan: 'Enterprise',
          checkout_mode: 'add_seats',
        });
        try {
          await signIn();
        } catch {
          // Sign-in failed or cancelled
        }
      } else {
        trackSubscriptionFunnel('checkout_failed', {
          target_plan: 'Enterprise',
          checkout_mode: 'add_seats',
          reason: 'request_error',
        });
        alert(error?.message || 'Failed to add seats. Please try again.');
      }
    } finally {
      setIsProcessingCheckout(false);
      setCheckoutPlan(null);
    }
  };

  return (
    <Dialog isOpen={isOpen} onClose={closeDialog} title={dialogTitle} maxWidth="7xl">
      <div className="mb-4">
        <p className="text-sm text-blue-100/70">
          {isEnterpriseUser
            ? 'Allocate additional enterprise seats for your organization.'
            : isAuthenticated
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
          <AuthProviderButtons
            isSigningIn={isSigningIn}
            onGoogleSignIn={() => {
              void signIn().catch(() => {
                // Surface errors through existing auth flow and logs.
              });
            }}
            onAppleSignIn={() => {
              void signInWithApple().catch(() => {
                // Surface errors through existing auth flow and logs.
              });
            }}
            className="justify-center"
          />
        </div>
      ) : isEnterpriseUser ? (
        <div className="space-y-8">
          <div className="rounded-2xl border border-amber-400/20 bg-amber-500/10 p-6 shadow-lg shadow-amber-500/10">
            <div className="flex flex-col gap-4">
              <div className="flex items-center gap-3">
                <div className="rounded-full bg-amber-500/20 p-3 text-amber-200">
                  <UserPlus className="h-6 w-6" />
                </div>
                <div>
                  <h3 className="text-lg font-semibold text-amber-100">Add Enterprise Seats</h3>
                  <p className="text-sm text-amber-100/80">
                    Increase your organization&apos;s seat allocation. Billing is prorated and
                    tracks the total seat quantity on your Enterprise subscription.
                  </p>
                </div>
              </div>

              <div className="flex flex-col gap-4 rounded-xl border border-amber-400/20 bg-amber-500/10 p-4 md:flex-row md:items-center md:justify-between">
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    className="rounded-full border border-amber-400/40 bg-amber-500/20 p-2 text-amber-100 transition hover:border-amber-300 hover:bg-amber-400/30 disabled:cursor-not-allowed disabled:opacity-50"
                    onClick={() => adjustSeatQuantity(-1)}
                    disabled={parsedSeatQuantity <= 1 || isProcessingCheckout}
                  >
                    <Minus className="h-4 w-4" />
                  </button>
                  <input
                    type="number"
                    min={1}
                    inputMode="numeric"
                    className="w-20 rounded-lg border border-amber-400/40 bg-transparent px-3 py-2 text-center text-lg font-semibold text-amber-50 focus:border-amber-200 focus:outline-none"
                    value={seatQuantityInput}
                    onChange={event => {
                      const nextValue = event.target.value.replace(/[^0-9]/g, '');
                      setSeatQuantityInput(nextValue.length > 0 ? nextValue : '1');
                    }}
                    disabled={isProcessingCheckout}
                  />
                  <button
                    type="button"
                    className="rounded-full border border-amber-400/40 bg-amber-500/20 p-2 text-amber-100 transition hover:border-amber-300 hover:bg-amber-400/30 disabled:cursor-not-allowed disabled:opacity-50"
                    onClick={() => adjustSeatQuantity(1)}
                    disabled={isProcessingCheckout}
                  >
                    <Plus className="h-4 w-4" />
                  </button>
                </div>
                <div className="text-sm text-amber-100/80">
                  Signed in as{' '}
                  <span className="font-semibold text-amber-50">
                    {user?.email ?? 'enterprise user'}
                  </span>
                </div>
              </div>
            </div>
          </div>

          <div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
            <GradientButton
              variant="secondary"
              size="lg"
              onClick={closeDialog}
              disabled={isProcessingCheckout}
            >
              Cancel
            </GradientButton>
            <GradientButton
              variant="primary"
              size="lg"
              onClick={handleSeatTopUp}
              disabled={isProcessingCheckout}
              className="flex items-center justify-center gap-2"
            >
              <UserPlus className="h-4 w-4" />
              {isProcessingCheckout
                ? 'Opening Checkout...'
                : `Add ${parsedSeatQuantity} ${parsedSeatQuantity === 1 ? 'Seat' : 'Seats'}`}
            </GradientButton>
          </div>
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
                              typedApi.get('/subscriptions/status'),
                              typedApi
                                .get('/subscriptions/receipts')
                                .catch(() => ({ receipts: [] as never[] })),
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

                            trackSubscriptionFunnel('manage_subscription_opened', {
                              target_plan: plan.id,
                            });
                            alert(message);
                          } catch (error: any) {
                            console.error('Failed to get subscription info:', error);
                            trackSubscriptionFunnel('manage_subscription_failed', {
                              target_plan: plan.id,
                            });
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
                        trackSubscriptionFunnel('checkout_initiated', {
                          target_plan: plan.id,
                          checkout_mode: 'plan_change',
                          direction: 'upgrade',
                        });
                        try {
                          setIsProcessingCheckout(true);
                          setCheckoutPlan(plan.name);

                          // Always use checkout flow for both new subscriptions and upgrades
                          const response = await typedApi.post('/subscriptions/checkout', {
                            plan: plan.id,
                          });

                          if (response.url) {
                            trackSubscriptionFunnel('checkout_redirected', {
                              target_plan: plan.id,
                              checkout_mode: 'plan_change',
                              direction: 'upgrade',
                            });
                            if (response.seatWarning) {
                              alert(response.seatWarning);
                            }
                            // Open Stripe checkout in external browser
                            openExternalUrl(response.url);
                            // Don't close dialog - keep it open while user completes checkout
                          } else if (response.errorCode === 'INVALID_UPGRADE') {
                            trackSubscriptionFunnel('checkout_rejected', {
                              target_plan: plan.id,
                              checkout_mode: 'plan_change',
                              direction: 'upgrade',
                              reason: 'invalid_upgrade',
                            });
                            alert(
                              `You cannot upgrade to ${plan.name} because you already have this plan or a higher tier. Please refresh the page to see your current subscription status.`
                            );
                            setIsProcessingCheckout(false);
                            setCheckoutPlan(null);
                          } else {
                            console.error('No checkout URL returned:', response);
                            trackSubscriptionFunnel('checkout_failed', {
                              target_plan: plan.id,
                              checkout_mode: 'plan_change',
                              direction: 'upgrade',
                              reason: 'missing_checkout_url',
                            });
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
                            trackSubscriptionFunnel('checkout_reauth_required', {
                              target_plan: plan.id,
                              checkout_mode: 'plan_change',
                              direction: 'upgrade',
                            });
                            try {
                              await signIn();
                            } catch {
                              // Sign-in failed or cancelled
                            }
                          } else {
                            // Handle other errors
                            trackSubscriptionFunnel('checkout_failed', {
                              target_plan: plan.id,
                              checkout_mode: 'plan_change',
                              direction: 'upgrade',
                              reason: 'request_error',
                            });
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
                        trackSubscriptionFunnel('checkout_initiated', {
                          target_plan: plan.id,
                          checkout_mode: 'plan_change',
                          direction: 'downgrade',
                        });
                        try {
                          setIsProcessingCheckout(true);
                          setCheckoutPlan(plan.name);

                          // Use checkout flow for downgrades too
                          const response = await typedApi.post('/subscriptions/checkout', {
                            plan: plan.id,
                          });

                          if (response.url) {
                            trackSubscriptionFunnel('checkout_redirected', {
                              target_plan: plan.id,
                              checkout_mode: 'plan_change',
                              direction: 'downgrade',
                            });
                            if (response.seatWarning) {
                              alert(response.seatWarning);
                            }
                            // Open Stripe checkout in external browser
                            openExternalUrl(response.url);
                            // Don't close dialog - keep it open while user completes checkout
                          } else if (response.errorCode === 'INVALID_UPGRADE') {
                            trackSubscriptionFunnel('checkout_rejected', {
                              target_plan: plan.id,
                              checkout_mode: 'plan_change',
                              direction: 'downgrade',
                              reason: 'invalid_upgrade',
                            });
                            alert(
                              `You cannot downgrade to ${plan.name} at this time. Please contact support@aglit.ai for assistance with plan changes.`
                            );
                            setIsProcessingCheckout(false);
                            setCheckoutPlan(null);
                          } else {
                            console.error('No checkout URL returned:', response);
                            trackSubscriptionFunnel('checkout_failed', {
                              target_plan: plan.id,
                              checkout_mode: 'plan_change',
                              direction: 'downgrade',
                              reason: 'missing_checkout_url',
                            });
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
                            trackSubscriptionFunnel('checkout_reauth_required', {
                              target_plan: plan.id,
                              checkout_mode: 'plan_change',
                              direction: 'downgrade',
                            });
                            try {
                              await signIn();
                            } catch {
                              // Sign-in failed or cancelled
                            }
                          } else {
                            trackSubscriptionFunnel('checkout_failed', {
                              target_plan: plan.id,
                              checkout_mode: 'plan_change',
                              direction: 'downgrade',
                              reason: 'request_error',
                            });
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
                      {plan.id === 'Free' ? 'Free Trial' : 'Not Available'}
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
});

// Export just the upgrade button without dialog for use in other components
