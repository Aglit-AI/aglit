import { randomUUID } from 'node:crypto';
import { PROVIDER_MODELS } from '@aglit-ai/types';
import type { FileStorageManager } from '../core/file-storage-manager';
import { OAuthStorageHelper, type UnifiedOAuthStorage } from '../core/oauth-storage-schema';
import { readCustomerHostOwner } from './customer-host-owner';
import type { CustomerHostPrincipal } from './customer-host-session-service';
import type { AgentManagementService } from '../agent/agent-management-service';
import { DefaultAgentService } from '../agent/default-agent-service';
import { ROOT_AGENT_ID } from '../agent/system/root-agent';
import { LocalHostTargetError } from '../../standalone/local-host-shell-target';

type Grant = { owner: Readonly<CustomerHostPrincipal>; expiresAt: number };
type Receipt = { version: 1; ownerId: string; ownerEmail: string; agentId: string };
const database = 'customer-guest-configuration';

/** Native enrolled-guest SDK composition only; never authenticates claimed user fields. */
export class CustomerGuestConfigurationService {
  private readonly grants = new Map<string, Grant>();
  private busy = false;
  constructor(private readonly storage: FileStorageManager, private readonly agents: AgentManagementService) {}
  private async owner() {
    if (process.env.AGLIT_LOCAL_GUEST !== '1') throw new LocalHostTargetError(403, 'local_customer_guest_required');
    const store = await this.storage.get<UnifiedOAuthStorage>(OAuthStorageHelper.STORAGE_KEY, 'sessions');
    const active = Object.values(store?.userSessions ?? {}).filter(item => item.session.isActive);
    if (active.length !== 1) throw new LocalHostTargetError(401, 'guest_owner_login_required');
    const session = active[0];
    const owner = Object.freeze({ ownerId: session.user.id, ownerEmail: session.user.email.toLowerCase(), oauthSessionId: session.sessionId });
    await readCustomerHostOwner(this.storage, owner);
    return owner;
  }
  async authorize() {
    const owner = await this.owner();
    for (const [id, grant] of this.grants) if (grant.expiresAt <= Date.now()) this.grants.delete(id);
    if (this.grants.size >= 8) throw new LocalHostTargetError(409, 'guest_configuration_pending');
    const grantId = randomUUID();
    this.grants.set(grantId, { owner, expiresAt: Date.now() + 60000 });
    return { ownerId: owner.ownerId, ownerEmail: owner.ownerEmail, grantId };
  }
  async configure(input: { grantId: string; employeeName: string; systemPrompt: string; provider: 'codex' | 'grok' | 'gemini' | 'claude'; model: string }) {
    const grant = this.grants.get(input.grantId);
    this.grants.delete(input.grantId); // One use, including all failed attempts.
    if (!grant || grant.expiresAt <= Date.now()) throw new LocalHostTargetError(403, 'guest_configuration_grant_unavailable');
    if (this.busy) throw new LocalHostTargetError(409, 'guest_configuration_pending');
    this.busy = true;
    try {
      const live = async () => {
        const current = await this.owner();
        if (current.ownerId !== grant.owner.ownerId || current.ownerEmail !== grant.owner.ownerEmail ||
            current.oauthSessionId !== grant.owner.oauthSessionId || grant.expiresAt <= Date.now())
          throw new LocalHostTargetError(403, 'guest_configuration_owner_changed');
      };
      await live();
      if (!['codex', 'grok', 'gemini', 'claude'].includes(input.provider) || !PROVIDER_MODELS[input.provider].some(model => model.id === input.model))
        throw new LocalHostTargetError(400, 'invalid_guest_configuration');
      let receipt = await this.storage.get<Receipt>(database, 'agent');
      if (receipt && (receipt.version !== 1 || receipt.ownerId !== grant.owner.ownerId ||
          receipt.ownerEmail !== grant.owner.ownerEmail || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(receipt.agentId)))
        throw new LocalHostTargetError(403, 'guest_configuration_owner_changed');
      if (!receipt) {
        receipt = { version: 1, ownerId: grant.owner.ownerId, ownerEmail: grant.owner.ownerEmail, agentId: randomUUID() };
        await live(); await this.storage.put(database, 'agent', receipt); await live();
      }
      const root = DefaultAgentService.getAgentById(ROOT_AGENT_ID);
      if (!root) throw new LocalHostTargetError(503, 'guest_default_tools_unavailable');
      const existing = await this.agents.getAgent(receipt.agentId, { skipProviderHydration: true });
      await live();
      const configuration = { name: input.employeeName, systemPrompt: input.systemPrompt,
        providerSettings: { chatProvider: input.provider === 'grok' || input.provider === 'gemini' ? 'codex' : input.provider, chatModel: input.model },
        remoteMcpEnabled: false, remotePublicChatEnabled: false, enableAutopilotByDefault: false };
      if (existing) await this.agents.updateAgent(receipt.agentId, configuration);
      else await this.agents.createAgent({ ...configuration, id: receipt.agentId, toolIds: [...root.toolIds] });
      await live();
      return { ownerId: grant.owner.ownerId, agentId: receipt.agentId, configured: true as const };
    } finally { this.busy = false; }
  }
}
