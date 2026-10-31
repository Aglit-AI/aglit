import {
  type AglitRouteTarget,
  type ProviderModelSettings,
  getAglitRouteTargets,
  getProviderModelCandidates,
  getProviderModels,
  getVisionModels,
  isProviderDefaultModelSelection,
  resolveProviderModelSelection,
  resolveProviderVisionModelSelection,
} from '@aglit-ai/types';
import { normalizeCodexCompatibleModel } from './codex-model-compat';
import { customerModelCatalogSnapshot, hasCustomerModelCatalog } from './customer-model-catalog';
import {
  GLM_FALLBACK_MODEL,
  isGlmFallbackActive,
  isGlmFallbackModel,
} from './glm-fallback';

const AUTO_ROUTE_MODEL_IDS = new Set(['', 'smart-auto']);

export type AglitResolvedCandidate = {
  provider: AglitRouteTarget;
  model: string | null;
  transport?: 'local' | 'public-model-proxy';
};

type ResolveAglitProviderCandidatesOptions = {
  providerSettings?: ProviderModelSettings | null;
  requestedModel?: string | null;
  requiresVision?: boolean;
  availableProviders?: Iterable<AglitRouteTarget>;
  excludeProviders?: Iterable<AglitRouteTarget>;
  providerPlanPriority?: Partial<Record<AglitRouteTarget, number>>;
};

type ResolveAglitProviderCandidatesWithProxyOptions = ResolveAglitProviderCandidatesOptions & {
  preferRequestedModel?: boolean;
  now?: number;
  /** Installed native CLIs; proxy credentials replace login, not the CLI executable. */
  proxyHarnessProviders: Iterable<AglitRouteTarget>;
  publicModelProxyAvailable?: boolean;
  publicModelProxyOnly?: boolean;
  assignmentKey?: string | null;
};

/** New automatic work uses Codex; existing locks and explicit models keep their path. */
const preferDefaultCodexHarness = (
  candidates: AglitResolvedCandidate[],
  options: ResolveAglitProviderCandidatesWithProxyOptions
): AglitResolvedCandidate[] => {
  if (normalizeRequestedModel(options.requestedModel) && options.preferRequestedModel) {
    return candidates;
  }
  const primary = candidates.filter(
    candidate => candidate.provider === 'codex' && !isGlmFallbackModel(candidate.model)
  );
  return [
    ...primary,
    ...candidates.filter(candidate => !primary.includes(candidate)),
  ];
};

const CHAT_PRIORITY_PAID: AglitRouteTarget[] = [
  'codex',
  'grok',
  'claude',
  'copilot',
  'ollama',
  'qwen',
];

const CHAT_PRIORITY_FREE: AglitRouteTarget[] = [
  'copilot',
  'ollama',
  'qwen',
  'codex',
  'grok',
  'claude',
];

const VISION_PRIORITY_PAID: AglitRouteTarget[] = [
  'codex',
  'grok',
  'claude',
  'ollama',
  'qwen',
];
const VISION_PRIORITY_FREE: AglitRouteTarget[] = [
  'ollama',
  'qwen',
  'codex',
  'grok',
  'claude',
];

const normalizeRequestedModel = (value?: string | null): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  if (AUTO_ROUTE_MODEL_IDS.has(trimmed.toLowerCase()) || isProviderDefaultModelSelection(trimmed)) {
    return null;
  }
  return trimmed;
};

const resolveCandidateModel = (
  provider: AglitRouteTarget,
  requestedModel: string | null,
  requiresVision: boolean
): string | null => {
  if (provider === 'codex' && hasCustomerModelCatalog()) {
    const catalog = customerModelCatalogSnapshot();
    const model = requestedModel ?? catalog?.defaultModel;
    return model && catalog?.models.some(value => value.id === model) ? model : null;
  }
  if (requiresVision) {
    const visionModels = new Set(getVisionModels(provider).map(model => model.id.toLowerCase()));
    if (visionModels.size === 0) {
      return null;
    }
    if (!requestedModel) {
      return resolveProviderVisionModelSelection(provider, null) ?? null;
    }
    const candidates = getProviderModelCandidates(provider, requestedModel);
    const matchedCandidate = candidates.find(candidate =>
      visionModels.has(candidate.toLowerCase())
    );
    return normalizeCodexCompatibleModel(provider, matchedCandidate ?? null);
  }

  if (!requestedModel) {
    return normalizeCodexCompatibleModel(provider, resolveProviderModelSelection(provider, null));
  }

  const providerModelIds = new Set(
    getProviderModels(provider).map(model =>
      (normalizeCodexCompatibleModel(provider, model.id) ?? model.id).toLowerCase()
    )
  );
  const candidates = getProviderModelCandidates(provider, requestedModel).map(
    model => normalizeCodexCompatibleModel(provider, model) ?? model
  );
  const matchedCandidate = candidates.find(candidate =>
    providerModelIds.has(candidate.toLowerCase())
  );
  return normalizeCodexCompatibleModel(provider, matchedCandidate ?? null);
};

export const resolveAglitProviderCandidates = (
  options: ResolveAglitProviderCandidatesOptions
): AglitResolvedCandidate[] => {
  const routeTargets = getAglitRouteTargets(options.providerSettings);
  const accountCatalogActive = hasCustomerModelCatalog();
  const availableProviders = new Set(options.availableProviders ?? routeTargets);
  const excludedProviders = new Set(options.excludeProviders ?? []);
  const requestedModel = normalizeRequestedModel(options.requestedModel);
  const requiresVision = options.requiresVision === true;
  const planPriority = options.providerPlanPriority ?? {};
  const hasAnyPaidProviders = Object.values(planPriority).some(
    priorityValue => typeof priorityValue === 'number' && priorityValue > 0
  );
  const priority = requiresVision
    ? hasAnyPaidProviders
      ? VISION_PRIORITY_PAID
      : VISION_PRIORITY_FREE
    : hasAnyPaidProviders
      ? CHAT_PRIORITY_PAID
      : CHAT_PRIORITY_FREE;
  const basePriorityIndex = new Map(priority.map((provider, index) => [provider, index]));

  const orderedProviders = priority
    .filter(
      provider =>
        routeTargets.includes(provider) &&
        availableProviders.has(provider) &&
        (!accountCatalogActive || provider === 'codex') &&
        !excludedProviders.has(provider)
    )
    .sort((left, right) => {
      const leftPlanPriority = planPriority[left] ?? 0;
      const rightPlanPriority = planPriority[right] ?? 0;
      if (leftPlanPriority !== rightPlanPriority) {
        return rightPlanPriority - leftPlanPriority;
      }
      return (
        (basePriorityIndex.get(left) ?? Number.MAX_SAFE_INTEGER) -
        (basePriorityIndex.get(right) ?? Number.MAX_SAFE_INTEGER)
      );
    });

  const candidates: AglitResolvedCandidate[] = [];
  for (const provider of orderedProviders) {
    const model = resolveCandidateModel(provider, requestedModel, requiresVision);
    if (!model) {
      continue;
    }
    candidates.push({ provider, model });
  }
  return candidates;
};

export const resolveAglitProviderCandidatesWithPublicModelProxyFirst = (
  options: ResolveAglitProviderCandidatesWithProxyOptions
): AglitResolvedCandidate[] => {
  const localCandidates = resolveAglitProviderCandidates(options).map(candidate => ({
    ...candidate,
    transport: 'local' as const,
  }));

  if (!options.publicModelProxyAvailable) {
    return preferDefaultCodexHarness(localCandidates, options);
  }

  const routeTargets = getAglitRouteTargets(options.providerSettings);
  const accountCatalogActive = hasCustomerModelCatalog();
  const proxyProviders: AglitRouteTarget[] = accountCatalogActive ? ['codex'] : ['codex', 'grok'];
  const installedHarnesses = new Set(options.proxyHarnessProviders);
  const proxyCandidates: AglitResolvedCandidate[] = [];
  for (const provider of proxyProviders) {
    if (!routeTargets.includes(provider) || !installedHarnesses.has(provider)) {
      continue;
    }
    const requested = options.requestedModel?.trim() ?? '';
    const requestedIsGrok = requested.toLowerCase().startsWith('grok-');
    const requestedModel =
      !accountCatalogActive && provider === 'codex' && (requestedIsGrok || isGlmFallbackModel(requested))
        ? null
        : provider === 'grok' && requested && !requestedIsGrok
          ? null
          : options.requestedModel;
    const proxyCandidate = resolveAglitProviderCandidates({
      ...options,
      requestedModel,
      availableProviders: [provider],
    }).find(candidate => candidate.provider === provider);
    if (proxyCandidate) {
      proxyCandidates.push({
        ...proxyCandidate,
        transport: 'public-model-proxy',
      });
    }
  }

  const excludedProviders = new Set(options.excludeProviders ?? []);
  if (
    !accountCatalogActive &&
    installedHarnesses.has('codex') &&
    routeTargets.includes('codex') &&
    !excludedProviders.has('codex') &&
    isGlmFallbackActive(options.now) &&
    !proxyCandidates.some(candidate => isGlmFallbackModel(candidate.model))
  ) {
    proxyCandidates.push({
      provider: 'codex',
      model: GLM_FALLBACK_MODEL,
      transport: 'public-model-proxy',
    });
  }

  const orderedProxyCandidates = preferDefaultCodexHarness(proxyCandidates, options);
  // The default harness must not replace an explicitly selected model with a
  // different provider or a temporary fallback model.
  const requestedModel = normalizeRequestedModel(options.requestedModel);
  if (requestedModel && options.preferRequestedModel) {
    orderedProxyCandidates.sort(
      (left, right) =>
        Number(right.model === requestedModel) - Number(left.model === requestedModel)
    );
  }

  if (options.publicModelProxyOnly) {
    return orderedProxyCandidates;
  }

  const proxiedProviders = new Set(orderedProxyCandidates.map(candidate => candidate.provider));
  return [
    ...orderedProxyCandidates,
    ...localCandidates.filter(candidate => !proxiedProviders.has(candidate.provider)),
  ];
};

export const resolveLockedAglitRouteCandidates = (
  lockedCandidate: AglitResolvedCandidate,
  fallbackCandidates: AglitResolvedCandidate[],
  now = Date.now(),
  proxyHarnessProviders?: Iterable<AglitRouteTarget>
): AglitResolvedCandidate[] => {
  const installedHarnesses = proxyHarnessProviders ? new Set(proxyHarnessProviders) : null;
  const eligibleFallbacks = fallbackCandidates.filter(
    candidate => !isGlmFallbackModel(candidate.model) || isGlmFallbackActive(now)
  );
  if (
    (lockedCandidate.transport === 'public-model-proxy' &&
      installedHarnesses &&
      !installedHarnesses.has(lockedCandidate.provider)) ||
    (isGlmFallbackModel(lockedCandidate.model) && !isGlmFallbackActive(now))
  ) {
    return eligibleFallbacks;
  }
  const uniqueFallbacks = eligibleFallbacks.filter(
    candidate =>
      candidate.provider !== lockedCandidate.provider ||
      candidate.model !== lockedCandidate.model ||
      candidate.transport !== lockedCandidate.transport
  );
  // Keep the current peer first for continuity. Remaining Codex/Grok/GLM peers
  // stay available so a dead lock can rotate instead of trapping the follow-up.
  return uniqueFallbacks.length > 0 ? [lockedCandidate, ...uniqueFallbacks] : [lockedCandidate];
};
