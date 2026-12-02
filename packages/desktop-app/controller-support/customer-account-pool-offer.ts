import { PROVIDER_MODELS } from '@aglit-ai/types';
import type { CustomerAccountPoolOffer, CustomerLocalDraft } from '../../host-setup-shared/src/contracts/customer-local-setup-contract';

/**
 * The team account pool choice offered by VM setup. The setup controller is bundled
 * without the Desktop API, so it cannot read the host's pool connection. The guest
 * joins the same team and resolves that team's pool when it is configured, so it
 * needs no provider sign-in. A team without a pool fails there visibly
 * (guest_team_pool_unavailable); nothing silently switches provider or account.
 */
export async function readCustomerAccountPoolOffer(): Promise<CustomerAccountPoolOffer | null> {
  const models = [...new Set(['gpt-6.2-sol', ...PROVIDER_MODELS.codex.map(model => model.id)])];
  return models.length ? { name: "Your team's account pool", models } : null;
}

export const usesCustomerAccountPool = (draft: Pick<CustomerLocalDraft, 'modelSource'> | null | undefined) =>
  draft?.modelSource === 'account-pool';

/** Pool selections carry no provider credential: they need only an offered pool model. */
export async function assertCustomerAccountPoolDraft(draft: CustomerLocalDraft) {
  const offer = await readCustomerAccountPoolOffer();
  if (!offer) throw Error("Your team's account pool has no available model");
  if (!draft.model || !offer.models.includes(draft.model)) throw Error("Choose a model from your team's account pool");
}
