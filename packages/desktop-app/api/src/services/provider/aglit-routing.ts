import {
  type AglitRouteTarget,
  type ProviderModelSettings,
  getProviderModelCandidates,
  getProviderModels,
  getVisionModels,
  isProviderDefaultModelSelection,
  resolveProviderModelSelection,
  resolveProviderVisionModelSelection,
} from '@aglit-ai/types';
import { normalizeCodexCompatibleModel } from './codex-model-compat';
import { customerModelCatalogSnapshot, hasCustomerModelCatalog } from './customer-model-catalog';
const AUTO_ROUTE_MODEL_IDS = new Set(['', 'smart-auto']);

export type AglitResolvedCandidate = {
  provider: AglitRouteTarget;
  model: string | null;
  transport?: 'local' | 'public-model-proxy';
};

/** Only an explicit router selection may use Aglit; device enrollment is not one. */
export const resolveSelectedProviderRoute = (options: {
  requestedProvider?: string | null;
  sessionProvider?: string | null;
  sessionRouter?: 'aglit';
  sessionTransport?: 'local' | 'public-model-proxy';
}): { router?: 'aglit'; transport?: 'local' | 'public-model-proxy' } => {
  if (options.requestedProvider && options.requestedProvider !== 'aglit') return {};
  if (options.sessionRouter === 'aglit' || options.sessionProvider === 'aglit') {
    return { router: 'aglit', transport: options.sessionTransport };
  }
  return {};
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

/** Account/model selection is separate from the single execution harness. */
export const resolveAglitProviderCandidates = (options: ResolveAglitProviderCandidatesOptions): AglitResolvedCandidate[] => {
  if (new Set(options.excludeProviders ?? []).has('codex') ||
      (options.availableProviders && !new Set(options.availableProviders).has('codex'))) return [];
  const model = resolveCandidateModel('codex', normalizeRequestedModel(options.requestedModel), options.requiresVision === true);
  return model ? [{ provider: 'codex', model }] : [];
};

export const resolveAglitProviderCandidatesWithPublicModelProxyFirst = (
  options: ResolveAglitProviderCandidatesWithProxyOptions
): AglitResolvedCandidate[] => {
  const local = resolveAglitProviderCandidates(options).map(candidate => ({ ...candidate, transport: 'local' as const }));
  if (!options.publicModelProxyAvailable || !new Set(options.proxyHarnessProviders).has('codex')) {
    return options.publicModelProxyOnly ? [] : local;
  }
  const proxy = resolveAglitProviderCandidates({ ...options, availableProviders: ['codex'] })
    .map(candidate => ({ ...candidate, transport: 'public-model-proxy' as const }));
  return proxy.length ? proxy : options.publicModelProxyOnly ? [] : local;
};

export const resolveLockedAglitRouteCandidates = (
  locked: AglitResolvedCandidate,
  _candidates: AglitResolvedCandidate[],
  _now = Date.now(),
  proxyHarnessProviders?: Iterable<AglitRouteTarget>
): AglitResolvedCandidate[] => {
  if (locked.provider !== 'codex' ||
      (locked.transport === 'public-model-proxy' && proxyHarnessProviders && !new Set(proxyHarnessProviders).has('codex'))) return [];
  if (hasCustomerModelCatalog() && !customerModelCatalogSnapshot()?.models.some(model => model.id === locked.model)) return [];
  return [locked];
};
