import { useTypedTranslation } from '@/i18n';

import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { Plan } from '@aglit-ai/types';
import {
  Building,
  Check,
  Crown,
  Minus,
  Plus,
  Settings,
  Shield,
  Star,
  UserPlus,
  Users,
} from 'lucide-react';

import analyticsService from '../analytics';
import { typedApi } from '../api/desktop-api';
import { useAuth } from '../hooks/useAuth';
import { UserTier, useSubscriptionSync } from '../hooks/useUser';
import { PLAN_CARD_HIERARCHY, type PlanCardId, toPlanCardId } from '../utils/subscriptionPlans';
import { Dialog } from './Dialog';
import { GradientButton } from './GradientButton';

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
  visiblePlanIds?: readonly PlanCardId[];
}

interface PlanOption {
  id: PlanCardId;
  checkoutPlan: Plan;
  name: string;
  tier: UserTier;
  price: string;
  description: string;
  features: string[];
  icon: React.ReactNode;
  gradient: string;
}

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
  visiblePlanIds,
}: UpgradePlanDialogProps) {
  const { t } = useTypedTranslation();
  const plansRowRef = useRef<HTMLDivElement | null>(null);
  const [internalIsOpen, setInternalIsOpen] = useState(false);
  const [isProcessingCheckout, setIsProcessingCheckout] = useState(false);
  const [checkoutPlan, setCheckoutPlan] = useState<string | null>(null);
  const [seatQuantityInput, setSeatQuantityInput] = useState('1');
  const { user, isAuthenticated } = useAuth();
  const { syncNow, isLoading: isSyncing } = useSubscriptionSync();
  const isControlled = typeof open === 'boolean';
  const isOpen = isControlled ? Boolean(open) : internalIsOpen;
  const currentPlanId = toPlanCardId(currentPlan);
  const isEnterpriseProUser = currentPlanId === 'EnterprisePro';
  const visiblePlanIdSet = useMemo(
    () => (visiblePlanIds && visiblePlanIds.length > 0 ? new Set(visiblePlanIds) : null),
    [visiblePlanIds]
  );

  const formatPlanName = useCallback(
    (planCode?: string | null): string => {
      switch (toPlanCardId(planCode)) {
        case 'Pro':
          return t('common.plans.pro.name');
        case 'Business':
          return t('common.plans.business.name');
        case 'EnterpriseBasic':
          return t('common.plans.enterpriseBasic.name');
        case 'EnterprisePro':
          return t('common.plans.enterprisePro.name');
        default:
          return t('common.plans.free.name');
      }
    },
    [t]
  );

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

  const logUpgradeDialog = useCallback(
    (event: string, payload?: Record<string, unknown>) => {
      console.info('[UpgradePlanDialog]', event, {
        currentPlan: currentPlan ?? 'unknown',
        currentTier,
        isAuthenticated,
        isControlled,
        isOpen,
        ...payload,
      });
    },
    [currentPlan, currentTier, isAuthenticated, isControlled, isOpen]
  );

  const openExternalUrl = useCallback(
    async (url: string) => {
      logUpgradeDialog('open_external_requested', {
        url,
        hasElectronOpenExternal: typeof window.electronAPI?.openExternal === 'function',
      });
      if (window.electronAPI?.openExternal) {
        try {
          await window.electronAPI.openExternal(url);
          logUpgradeDialog('open_external_succeeded', { url, target: 'electron' });
          return true;
        } catch (error) {
          console.error('[UpgradePlanDialog] open_external_failed', { url, error });
          return false;
        }
      }
      const openedWindow = window.open(url, '_blank', 'noopener,noreferrer');
      const opened = openedWindow !== null;
      logUpgradeDialog('open_external_window_open', { url, target: 'window', opened });
      return opened;
    },
    [logUpgradeDialog]
  );

  const handlePlansWheel = useCallback((event: React.WheelEvent<HTMLDivElement>) => {
    const container = plansRowRef.current;
    if (!container) {
      return;
    }
    if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) {
      return;
    }
    event.preventDefault();
    container.scrollLeft += event.deltaY;
  }, []);

  const openDialog = () => {
    logUpgradeDialog('dialog_open_requested');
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
    void syncNow().catch(() => {});
  }, [isOpen, isAuthenticated, syncNow]);

  const closeDialog = (reason = 'unknown') => {
    logUpgradeDialog('dialog_close_requested', { reason });
    setDialogOpen(false);
    setIsProcessingCheckout(false);
    setCheckoutPlan(null);
    setSeatQuantityInput('1');
  };

  const availablePlans: PlanOption[] = [
    {
      id: 'Free',
      checkoutPlan: 'Free',
      name: t('common.plans.free.name'),
      tier: 'free',
      price: t('common.plans.free.price'),
      description: t('common.plans.free.description'),
      features: [
        t('common.plans.free.features.desktopAccess'),
        t('common.plans.free.features.noAds'),
      ],
      icon: <Star className="h-6 w-6" />,
      gradient: 'from-gray-400 to-gray-500',
    },
    {
      id: 'Pro',
      checkoutPlan: 'Pro',
      name: t('common.plans.pro.name'),
      tier: 'pro',
      price: t('common.plans.pro.price'),
      description: t('common.plans.pro.description'),
      features: [
        t('common.plans.pro.features.personalUse'),
        t('common.plans.pro.features.allFree'),
        t('common.plans.pro.features.noAds'),
        t('common.plans.pro.features.mobileAccess'),
        t('common.plans.pro.features.anywhereAccess'),
      ],
      icon: <Crown className="h-6 w-6" />,
      gradient: 'from-blue-400 to-indigo-500',
    },
    {
      id: 'Business',
      checkoutPlan: 'Business',
      name: t('common.plans.business.name'),
      tier: 'business',
      price: t('common.plans.business.price'),
      description: t('common.plans.business.description'),
      features: [
        t('common.plans.business.features.businessUse'),
        t('common.plans.business.features.anywhereAccess'),
        t('common.plans.business.features.agentsInCode'),
        t('common.plans.business.features.skillsAgentsTools'),
      ],
      icon: <Users className="h-6 w-6" />,
      gradient: 'from-purple-400 to-pink-500',
    },
    {
      id: 'EnterpriseBasic',
      checkoutPlan: 'EnterpriseBasic',
      name: t('common.plans.enterpriseBasic.name'),
      tier: 'enterprise',
      price: t('common.plans.enterpriseBasic.price'),
      description: t('common.plans.enterpriseBasic.description'),
      features: [
        t('common.plans.enterpriseBasic.features.allBusiness'),
        t('common.plans.enterpriseBasic.features.starterTasks'),
        t('common.plans.enterpriseBasic.features.customIntegrations'),
        t('common.plans.enterpriseBasic.features.selfHosting'),
      ],
      icon: <Building className="h-6 w-6" />,
      gradient: 'from-amber-400 to-orange-500',
    },
    {
      id: 'EnterprisePro',
      checkoutPlan: 'EnterprisePro',
      name: t('common.plans.enterprisePro.name'),
      tier: 'enterprise',
      price: t('common.plans.enterprisePro.price'),
      description: t('common.plans.enterprisePro.description'),
      features: [
        t('common.plans.enterprisePro.features.allEnterpriseBasic'),
        t('common.plans.enterprisePro.features.redistributeRights'),
        t('common.plans.enterprisePro.features.dedicatedRemoteDesktops'),
        t('common.plans.enterprisePro.features.prioritySupport'),
        t('common.plans.enterprisePro.features.higherSupport'),
        t('common.plans.enterprisePro.features.technicalAccountManager'),
        t('common.plans.enterprisePro.features.deploymentAssistance'),
        t('common.plans.enterprisePro.features.customSsoPolicies'),
      ],
      icon: <Shield className="h-6 w-6" />,
      gradient: 'from-emerald-400 to-cyan-500',
    },
  ];

  const renderedPlans = useMemo(
    () =>
      visiblePlanIdSet
        ? availablePlans.filter(plan => visiblePlanIdSet.has(plan.id))
        : availablePlans,
    [availablePlans, visiblePlanIdSet]
  );

  const canUpgradeTo = (plan: PlanOption) => {
    if (!currentPlan) return true;
    const currentIndex = PLAN_CARD_HIERARCHY.indexOf(currentPlanId);
    const targetIndex = PLAN_CARD_HIERARCHY.indexOf(plan.id);
    if (currentIndex === -1 || targetIndex === -1) {
      return false;
    }
    return targetIndex > currentIndex;
  };

  const canDowngradeTo = (plan: PlanOption) => {
    if (!currentPlan) return false;
    const currentIndex = PLAN_CARD_HIERARCHY.indexOf(currentPlanId);
    const targetIndex = PLAN_CARD_HIERARCHY.indexOf(plan.id);
    if (currentIndex === -1 || targetIndex === -1) {
      return false;
    }
    return targetIndex < currentIndex;
  };

  const isCurrentPlan = (plan: PlanOption) => currentPlanId === plan.id;
  const parsedSeatQuantity = Math.max(1, Number.parseInt(seatQuantityInput, 10) || 1);
  const adjustSeatQuantity = (delta: number) => {
    setSeatQuantityInput(prev => {
      const current = Number.parseInt(prev, 10);
      const next = Math.max(1, (Number.isNaN(current) ? 1 : current) + delta);
      return String(next);
    });
  };

  const dialogTitle = isEnterpriseProUser
    ? t('common.plans.dialog.manageEnterpriseSeats')
    : t('common.plans.dialog.updateYourPlan');

  const handleSeatTopUp = async () => {
    const quantity = parsedSeatQuantity;
    logUpgradeDialog('seat_checkout_clicked', { quantity });
    trackSubscriptionFunnel('checkout_initiated', {
      target_plan: 'EnterprisePro',
      checkout_mode: 'add_seats',
      seat_quantity: quantity,
    });
    try {
      setIsProcessingCheckout(true);
      setCheckoutPlan(t('common.plans.enterprisePro.seatsLabel'));
      const response = await typedApi.post('/subscriptions/checkout', {
        plan: 'EnterprisePro',
        seatAction: 'addSeats',
        seatQuantity: quantity,
      });
      logUpgradeDialog('seat_checkout_response', {
        quantity,
        hasUrl: Boolean(response.url),
        errorCode: response.errorCode ?? null,
      });
      if (response.url) {
        trackSubscriptionFunnel('checkout_redirected', {
          target_plan: 'EnterprisePro',
          checkout_mode: 'add_seats',
          seat_quantity: quantity,
        });
        if (response.seatWarning) {
          alert(response.seatWarning);
        }
        await openExternalUrl(response.url);
        return;
      }
      if (response.errorCode === 'INVALID_UPGRADE') {
        trackSubscriptionFunnel('checkout_rejected', {
          target_plan: 'EnterprisePro',
          checkout_mode: 'add_seats',
          reason: 'invalid_upgrade',
        });
        alert(t('common.plans.alerts.seatUpgradesUnavailable'));
        return;
      }
      trackSubscriptionFunnel('checkout_failed', {
        target_plan: 'EnterprisePro',
        checkout_mode: 'add_seats',
        reason: 'missing_checkout_url',
      });
      alert(
        response.message || response.error || t('common.plans.alerts.failedCreateCheckoutSession')
      );
    } catch (error: any) {
      console.error('[UpgradePlanDialog] seat_checkout_failed', error);
      trackSubscriptionFunnel('checkout_failed', {
        target_plan: 'EnterprisePro',
        checkout_mode: 'add_seats',
        reason: 'request_error',
      });
      alert(error?.message || t('common.plans.alerts.failedToAddSeats'));
    } finally {
      setIsProcessingCheckout(false);
      setCheckoutPlan(null);
    }
  };

  const handlePlanCheckout = useCallback(
    async (plan: PlanOption, direction: 'upgrade' | 'downgrade') => {
      logUpgradeDialog('plan_checkout_clicked', {
        targetPlan: plan.id,
        checkoutPlan: plan.checkoutPlan,
        direction,
      });
      trackSubscriptionFunnel('checkout_initiated', {
        target_plan: plan.checkoutPlan,
        plan_id: plan.id,
        checkout_mode: 'plan_change',
        direction,
      });
      try {
        setIsProcessingCheckout(true);
        setCheckoutPlan(plan.name);
        const response = await typedApi.post('/subscriptions/checkout', {
          plan: plan.checkoutPlan,
        });
        logUpgradeDialog('plan_checkout_response', {
          targetPlan: plan.id,
          checkoutPlan: plan.checkoutPlan,
          direction,
          hasUrl: Boolean(response.url),
          errorCode: response.errorCode ?? null,
        });
        if (response.url) {
          trackSubscriptionFunnel('checkout_redirected', {
            target_plan: plan.checkoutPlan,
            plan_id: plan.id,
            checkout_mode: 'plan_change',
            direction,
          });
          if (response.seatWarning) {
            alert(response.seatWarning);
          }
          await openExternalUrl(response.url);
          return;
        }
        if (response.errorCode === 'INVALID_UPGRADE') {
          trackSubscriptionFunnel('checkout_rejected', {
            target_plan: plan.checkoutPlan,
            plan_id: plan.id,
            checkout_mode: 'plan_change',
            direction,
            reason: 'invalid_upgrade',
          });
          alert(
            direction === 'upgrade'
              ? t('common.plans.alerts.cannotUpgradeToPlan', { plan: plan.name })
              : t('common.plans.alerts.cannotDowngradeToPlan', { plan: plan.name })
          );
          setIsProcessingCheckout(false);
          setCheckoutPlan(null);
          return;
        }
        console.error('[UpgradePlanDialog] missing_checkout_url', {
          plan: plan.id,
          checkoutPlan: plan.checkoutPlan,
          direction,
          response,
        });
        trackSubscriptionFunnel('checkout_failed', {
          target_plan: plan.checkoutPlan,
          plan_id: plan.id,
          checkout_mode: 'plan_change',
          direction,
          reason: 'missing_checkout_url',
        });
        alert(t('common.plans.alerts.failedCreateCheckoutSession'));
        setIsProcessingCheckout(false);
        setCheckoutPlan(null);
      } catch (error: any) {
        console.error('[UpgradePlanDialog] plan_checkout_failed', {
          plan: plan.id,
          checkoutPlan: plan.checkoutPlan,
          direction,
          error,
        });
        trackSubscriptionFunnel('checkout_failed', {
          target_plan: plan.checkoutPlan,
          plan_id: plan.id,
          checkout_mode: 'plan_change',
          direction,
          reason: 'request_error',
        });
        alert(error?.message || t('common.plans.alerts.failedCreateCheckout'));
        setIsProcessingCheckout(false);
        setCheckoutPlan(null);
      }
    },
    [logUpgradeDialog, openExternalUrl, t, trackSubscriptionFunnel]
  );

  const handleEnterpriseProInquiry = useCallback(async () => {
    const subject = encodeURIComponent('Enterprise Pro Inquiry');
    const body = encodeURIComponent(
      ['Hi Aglit team,', '', "I'm interested in Enterprise Pro for my workspace.", ''].join('\n')
    );
    const opened = await openExternalUrl(`mailto:support@aglit.ai?subject=${subject}&body=${body}`);
    trackSubscriptionFunnel('enterprise_inquiry_started', {
      target_plan: 'EnterprisePro',
      opened_email_client: opened ? 1 : 0,
    });
    if (!opened) {
      alert('Please contact support@aglit.ai to inquire about Enterprise Pro.');
    }
  }, [openExternalUrl, trackSubscriptionFunnel]);

  if (!isOpen) {
    if (hideTrigger) {
      return null;
    }
    const buttonLabel =
      children ??
      (isEnterpriseProUser ? t('common.plans.addMoreSeats') : t('common.plans.updatePlan'));
    const ButtonIcon = isEnterpriseProUser ? UserPlus : Crown;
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

  return (
    <Dialog
      isOpen={isOpen}
      onClose={() => closeDialog('dialog_onClose')}
      title={!isEnterpriseProUser ? undefined : dialogTitle}
      maxWidth="6xl"
      showHeaderIcon={false}
      zIndex={100120}
    >
      <div className="flex flex-col">
        <div className="mb-3 shrink-0">
          <p className="text-xs text-blue-100/70 sm:text-sm">
            {isEnterpriseProUser
              ? t('common.plans.dialog.allocateEnterpriseSeats')
              : t('common.plans.dialog.chooseBestPlan')}
          </p>
        </div>

        {isEnterpriseProUser ? (
          <>
            <div className="space-y-6">
              <div className="rounded-2xl border border-amber-400/20 bg-amber-500/10 p-5 shadow-lg shadow-amber-500/10">
                <div className="flex flex-col gap-4">
                  <div className="flex items-center gap-3">
                    <div className="rounded-full bg-amber-500/20 p-2.5 text-amber-200">
                      <UserPlus className="h-5 w-5" />
                    </div>
                    <div>
                      <h3 className="text-base font-semibold text-amber-100">
                        {t('common.plans.enterprisePro.addSeatsTitle')}
                      </h3>
                      <p className="text-sm text-amber-100/80">
                        {t('common.plans.enterprisePro.addSeatsDescription')}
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
                        className="w-16 rounded-lg border border-amber-400/40 bg-transparent px-2.5 py-1.5 text-center text-base font-semibold text-amber-50 focus:border-amber-200 focus:outline-none"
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
                    <div className="text-xs text-amber-100/80 sm:text-sm">
                      {t('common.plans.dialog.signedInAs')}{' '}
                      <span className="font-semibold text-amber-50">
                        {user?.email ?? t('common.plans.dialog.enterpriseUserFallback')}
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            </div>
            <div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
              <GradientButton
                variant="secondary"
                size="lg"
                onClick={() => closeDialog('enterprise_cancel')}
                disabled={isProcessingCheckout}
              >
                {t('common.action.cancel')}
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
                  ? t('common.plans.dialog.openingCheckout')
                  : t('common.plans.enterprisePro.addSeatsCta', { count: parsedSeatQuantity })}
              </GradientButton>
            </div>
          </>
        ) : (
          <div className="min-h-0">
            <div
              ref={plansRowRef}
              onWheel={handlePlansWheel}
              className="overflow-x-auto overflow-y-visible pb-2"
            >
              <div className="mx-auto flex w-max items-stretch gap-4">
                {renderedPlans.map(plan => {
                  const canUpgrade = canUpgradeTo(plan);
                  const canDowngrade = canDowngradeTo(plan);
                  const isCurrent = isCurrentPlan(plan);
                  return (
                    <div
                      key={plan.id}
                      className={`relative flex h-[430px] min-h-[430px] w-[248px] shrink-0 flex-col rounded-lg border border-blue-400/30 bg-slate-900/30 transition-all duration-200 hover:border-blue-400/50 ${
                        !canUpgrade && !canDowngrade && !isCurrent ? 'opacity-50' : ''
                      }`}
                    >
                      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-3">
                        <div className="mb-3 text-center">
                          <div
                            className={`mb-2 inline-flex rounded-lg bg-gradient-to-r p-2 text-white ${plan.gradient}`}
                          >
                            {plan.icon}
                          </div>
                          <h3 className="mb-1 text-base font-bold text-blue-100">{plan.name}</h3>
                          <div className="mb-1 text-xl font-bold text-blue-100">{plan.price}</div>
                          <p className="text-[11px] leading-4.5 text-blue-100/70">
                            {plan.description}
                          </p>
                        </div>
                        <ul className="mb-3 flex-1 space-y-2">
                          {plan.features.map((feature, index) => (
                            <li
                              key={index}
                              className="flex items-start gap-2 text-[11px] sm:text-xs"
                            >
                              <Check className="mt-0.5 h-3.5 w-3.5 flex-shrink-0 text-green-400" />
                              <span className="leading-4.5 text-blue-100/80">{feature}</span>
                            </li>
                          ))}
                        </ul>
                        {isCurrent ? (
                          plan.id === 'Free' ? (
                            <button
                              type="button"
                              className="mt-auto flex w-full cursor-not-allowed items-center justify-center gap-2 rounded-lg border border-blue-400/30 bg-slate-800/50 px-3 py-2 text-xs font-medium text-blue-100 transition-colors"
                              disabled
                            >
                              {t('common.plans.currentPlan')}
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="mt-auto flex w-full items-center justify-center gap-2 rounded-lg border border-blue-400/30 bg-slate-800/50 px-3 py-2 text-xs font-medium text-blue-100 transition-colors hover:bg-slate-800/70"
                              onClick={async () => {
                                try {
                                  const [statusResponse, receiptsResponse] = await Promise.all([
                                    typedApi.get('/subscriptions/status'),
                                    typedApi
                                      .get('/subscriptions/receipts')
                                      .catch(() => ({ receipts: [] as never[] })),
                                  ]);
                                  const subscription = statusResponse.subscription;
                                  const receipts = receiptsResponse.receipts || [];
                                  const lines = [
                                    t('common.plans.manageDetails.currentSubscription', {
                                      plan: formatPlanName(subscription.plan),
                                    }),
                                    t('common.plans.manageDetails.statusLine', {
                                      status: subscription.isActive
                                        ? t('common.status.active')
                                        : t('common.status.inactive'),
                                    }),
                                  ];
                                  if (subscription.planExpirationDate) {
                                    lines.push(
                                      t('common.plans.manageDetails.expiresLine', {
                                        date: new Date(
                                          subscription.planExpirationDate
                                        ).toLocaleDateString(),
                                      })
                                    );
                                  }
                                  if (receipts.length > 0) {
                                    lines.push(
                                      t('common.plans.manageDetails.recentReceiptsLine', {
                                        count: receipts.length,
                                      })
                                    );
                                  }
                                  lines.push('');
                                  lines.push(t('common.plans.manageDetails.contactSupport'));
                                  const message = lines.join('\n');
                                  trackSubscriptionFunnel('manage_subscription_opened', {
                                    target_plan: plan.checkoutPlan,
                                    plan_id: plan.id,
                                  });
                                  alert(message);
                                } catch (error: any) {
                                  console.error('Failed to get subscription info:', error);
                                  trackSubscriptionFunnel('manage_subscription_failed', {
                                    target_plan: plan.checkoutPlan,
                                    plan_id: plan.id,
                                  });
                                  alert(t('common.plans.alerts.unableToLoadSubscriptionInfo'));
                                }
                              }}
                            >
                              <Settings className="h-4 w-4" />
                              {t('common.plans.manage')}
                            </button>
                          )
                        ) : canUpgrade && plan.id !== 'Free' ? (
                          <GradientButton
                            variant="primary"
                            size="lg"
                            className="mt-auto flex w-full items-center justify-center gap-2 px-3 py-2 text-xs"
                            onClick={() =>
                              plan.id === 'EnterprisePro'
                                ? void handleEnterpriseProInquiry()
                                : void handlePlanCheckout(plan, 'upgrade')
                            }
                            disabled={isProcessingCheckout}
                          >
                            <Crown className="h-4 w-4" />
                            {plan.id === 'EnterprisePro'
                              ? t('common.plans.inquire')
                              : t('common.plans.upgrade')}
                          </GradientButton>
                        ) : canDowngrade ? (
                          <GradientButton
                            variant="secondary"
                            size="lg"
                            className="mt-auto flex w-full items-center justify-center gap-2 px-3 py-2 text-xs"
                            onClick={() => void handlePlanCheckout(plan, 'downgrade')}
                            disabled={isProcessingCheckout}
                          >
                            {t('common.plans.downgrade')}
                          </GradientButton>
                        ) : (
                          <button
                            type="button"
                            className="mt-auto flex w-full cursor-not-allowed items-center justify-center gap-2 rounded-lg border border-blue-400/20 bg-slate-800/50 px-3 py-2 text-xs font-medium text-blue-100/50"
                            disabled
                          >
                            {plan.id === 'Free'
                              ? t('common.plans.free.name')
                              : t('common.plans.dialog.notAvailable')}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}

        {isProcessingCheckout && checkoutPlan && (
          <div className="mt-5 shrink-0 rounded-xl border border-blue-400/30 bg-blue-500/10 p-5">
            <div className="flex items-center gap-4">
              <div className="animate-spin">
                <Crown className="h-5 w-5 text-blue-400" />
              </div>
              <div className="flex-1">
                <h3 className="mb-1 text-base font-bold text-blue-100">
                  {t('common.plans.dialog.processingUpgrade', { plan: checkoutPlan })}
                </h3>
                <p className="text-sm text-blue-100/70">
                  {t('common.plans.dialog.completeCheckoutInWindow')}
                </p>
              </div>
            </div>
          </div>
        )}

        <div className="mt-5 shrink-0 border-t border-blue-400/20 pt-4">
          <div className="flex items-center justify-between gap-4 sm:flex-row">
            <div className="text-xs text-blue-100/60">
              {t('common.plans.dialog.questionsContact')}
            </div>
            <button
              type="button"
              onClick={() => closeDialog('footer_cancel')}
              className="text-sm text-blue-100/70 transition-colors hover:text-blue-100"
            >
              {t('common.action.cancel')}
            </button>
          </div>
        </div>
      </div>
    </Dialog>
  );
});
