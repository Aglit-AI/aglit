import { randomUUID } from 'node:crypto';
import { prepareCustomerNativeAutomation } from '../core/desktop/customer-native-automation-preparation';
import { ensureConfiguredNativeBrowserExtension, NativeBrowserExtensionDisabledError, NativeBrowserExtensionFileAccessRequiredError } from '../core/browser/native-browser-extension-setup';
import { PROVIDER_MODELS } from '@aglit-ai/types';
import { guestTeamPoolServesModel, readCustomerModelCatalog } from '../provider/customer-model-catalog';
import { teamPoolId } from '../provider/team-model-account-pool';
import { currentEnrollmentTeam } from '../remote/team-enrollment-trust';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import type { FileStorageManager } from '../core/file-storage-manager';
import { OAuthStorageHelper, type UnifiedOAuthStorage } from '../core/oauth-storage-schema';
import { readCustomerHostOwner } from './customer-host-owner';
import type { CustomerHostPrincipal } from './customer-host-session-service';
import type { EmployeeManagementService } from '../agent/employee-management-service';
import { DefaultAgentService } from '../agent/default-agent-service';
import { ROOT_EMPLOYEE_ID } from '../agent/system/root-agent';
import { LocalHostTargetError } from '../../standalone/local-host-shell-target';
import { readCustomerGuestLocalOwner, customerGuestLocalConfigurationReceipt, matchesCustomerGuestLocalConfigurationReceipt, type CustomerGuestLocalConfigurationReceipt, type CustomerGuestLocalOwner } from './customer-guest-local-owner';

type Owner = { kind: 'account'; principal: Readonly<CustomerHostPrincipal> } |
  { kind: 'local-os'; principal: Readonly<CustomerGuestLocalOwner> };
type Grant = { owner: Owner; expiresAt: number };
type Receipt = { version: 1; ownerId: string; ownerEmail: string; employeeId: string };
type LocalReceipt = CustomerGuestLocalConfigurationReceipt;
const database = 'customer-guest-configuration';
const localDatabase = 'customer-local-guest-configuration-v1';
const sameOwner = (a: Owner, b: Owner) => a.kind === b.kind && JSON.stringify(a.principal) === JSON.stringify(b.principal);

/** Native enrolled-guest SDK composition only; never authenticates claimed user fields. */
export class CustomerGuestConfigurationService {
  private readonly grants = new Map<string, Grant>();
  private busy = false;
  constructor(private readonly storage: FileStorageManager, private readonly agents: EmployeeManagementService) {}
  private async owner(): Promise<Owner> {
    if (process.env.AGLIT_LOCAL_GUEST !== '1') throw new LocalHostTargetError(403, 'local_customer_guest_required');
    const local = readCustomerGuestLocalOwner();
    if (local) return { kind: 'local-os', principal: local };
    const store = await this.storage.get<UnifiedOAuthStorage>(OAuthStorageHelper.STORAGE_KEY, 'sessions');
    const active = Object.values(store?.userSessions ?? {}).filter(item => item.session.isActive);
    if (active.length !== 1) throw new LocalHostTargetError(401, 'guest_owner_login_required');
    const session = active[0];
    const owner = Object.freeze({ ownerId: session.user.id, ownerEmail: session.user.email.toLowerCase(), oauthSessionId: session.sessionId });
    await readCustomerHostOwner(this.storage, owner);
    return { kind: 'account', principal: owner };
  }
  /** Polling has no configuration grant lifetime: every read rebinds the native
   * owner and its completed configuration receipt before touching the browser. */
  async browserReadiness() {
    const owner = await this.owner();
    const receipt = owner.kind === 'local-os'
      ? await this.storage.get<LocalReceipt>(localDatabase, 'agent')
      : await this.storage.get<Receipt>(database, 'agent');
    const bound = () => owner.kind === 'local-os'
      ? matchesCustomerGuestLocalConfigurationReceipt(receipt, owner.principal)
      : receipt && 'ownerId' in receipt && receipt.version === 1 && receipt.ownerId === owner.principal.ownerId &&
        receipt.ownerEmail === owner.principal.ownerEmail && /^[0-9a-f-]{36}$/.test(receipt.employeeId);
    if (!receipt || !bound()) throw new LocalHostTargetError(403, 'guest_configuration_owner_changed');
    let ready: boolean;
    try { ready = await ensureConfiguredNativeBrowserExtension(receipt.employeeId); }
    catch (error) {
      // A failed native attempt is a recovery state, never pending progress.
      // Return a closed error; do not expose native stderr or alter restrictions.
      throw new LocalHostTargetError(409, error instanceof NativeBrowserExtensionDisabledError
        ? 'guest_browser_extension_disabled' : error instanceof NativeBrowserExtensionFileAccessRequiredError
          ? 'guest_browser_file_access_required' : 'guest_browser_setup_failed');
    }
    const current = await this.owner();
    const latest = owner.kind === 'local-os'
      ? await this.storage.get<LocalReceipt>(localDatabase, 'agent')
      : await this.storage.get<Receipt>(database, 'agent');
    if (!sameOwner(current, owner) || JSON.stringify(latest) !== JSON.stringify(receipt))
      throw new LocalHostTargetError(403, 'guest_configuration_owner_changed');
    return { ready };
  }
  async authorize() {
    const owner = await this.owner();
    for (const [id, grant] of this.grants) if (grant.expiresAt <= Date.now()) this.grants.delete(id);
    if (this.grants.size >= 8) throw new LocalHostTargetError(409, 'guest_configuration_pending');
    const grantId = randomUUID();
    this.grants.set(grantId, { owner, expiresAt: Date.now() + 60000 });
    return owner.kind === 'local-os'
      ? { local_installation_id: owner.principal.installationId, grantId }
      : { ownerId: owner.principal.ownerId, ownerEmail: owner.principal.ownerEmail, grantId };
  }
  async configure(input: { grantId: string; employeeName: string; systemPrompt: string; provider: 'codex' | 'grok' | 'claude' | 'muse' | 'antigravity'; model: string; modelSource?: 'account-pool' }) {
    // The team model account pool is an explicit choice: no provider login in this guest.
    // This guest must be enrolled in the team, and the pool must serve the chosen model.
    const pool = input.modelSource === 'account-pool';
    const grant = this.grants.get(input.grantId);
    this.grants.delete(input.grantId); // One use, including all failed attempts.
    if (!grant || grant.expiresAt <= Date.now()) throw new LocalHostTargetError(403, 'guest_configuration_grant_unavailable');
    if (this.busy) throw new LocalHostTargetError(409, 'guest_configuration_pending');
    this.busy = true;
    let phase: 'owner' | 'automation' | 'catalog' | 'receipt' | 'root' | 'agent-read' | 'agent-write' = 'owner';
    try {
      const live = async () => {
        const previous = phase; phase = 'owner';
        const current = await this.owner();
        if (!sameOwner(current, grant.owner) || grant.expiresAt <= Date.now())
          throw new LocalHostTargetError(403, 'guest_configuration_owner_changed');
        phase = previous;
      };
      await live();
      if (grant.owner.kind === 'local-os' && grant.owner.principal.kind === 'customer-local-guest-owner-v1') {
        phase = 'automation';
        await prepareCustomerNativeAutomation();
        await live();
      }
      phase = 'catalog';
      let poolId: string | undefined;
      if (pool) {
        const team = await currentEnrollmentTeam(this.storage, getLocalSessionDeviceId(), true);
        if (!team?.teamId) throw new LocalHostTargetError(409, 'guest_team_pool_unavailable');
        poolId = teamPoolId(team.teamId);
      }
      const catalog = pool ? null : await readCustomerModelCatalog();
      if (poolId && !await guestTeamPoolServesModel(this.storage, poolId, input.provider, input.model))
        throw new LocalHostTargetError(409, 'guest_team_pool_unavailable');
      const allowed = poolId || (catalog ? catalog.models.some(model => model.provider === input.provider && model.id === input.model) :
        (input.provider === 'codex' || input.provider === 'grok' || input.provider === 'claude') &&
          PROVIDER_MODELS[input.provider].some(model => model.id === input.model));
      await live();
      if (!allowed)
        throw new LocalHostTargetError(400, 'invalid_guest_configuration');
      phase = 'receipt';
      let employeeId: string;
      if (grant.owner.kind === 'local-os') {
        const owner = grant.owner.principal;
        let receipt = await this.storage.get<LocalReceipt>(localDatabase, 'agent');
        if (receipt && !matchesCustomerGuestLocalConfigurationReceipt(receipt, owner))
          throw new LocalHostTargetError(403, 'guest_configuration_owner_changed');
        if (!receipt) {
          receipt = customerGuestLocalConfigurationReceipt(owner, randomUUID());
          await live(); await this.storage.put(localDatabase, 'agent', receipt); await live();
        }
        employeeId = receipt.employeeId;
      } else {
        const owner = grant.owner.principal;
        let receipt = await this.storage.get<Receipt>(database, 'agent');
        if (receipt && (receipt.version !== 1 || receipt.ownerId !== owner.ownerId || receipt.ownerEmail !== owner.ownerEmail ||
            !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(receipt.employeeId)))
          throw new LocalHostTargetError(403, 'guest_configuration_owner_changed');
        if (!receipt) {
          receipt = { version: 1, ownerId: owner.ownerId, ownerEmail: owner.ownerEmail, employeeId: randomUUID() };
          await live(); await this.storage.put(database, 'agent', receipt); await live();
        }
        employeeId = receipt.employeeId;
      }
      phase = 'root';
      const root = DefaultAgentService.getAgentById(ROOT_EMPLOYEE_ID);
      if (!root) throw new LocalHostTargetError(503, 'guest_default_tools_unavailable');
      if (employeeId === ROOT_EMPLOYEE_ID) {
        // Only an existing exact Windows native-owner receipt can select root;
        // requests never contain an agent ID and the fresh path creates UUIDs.
        if (grant.owner.kind !== 'local-os' || grant.owner.principal.kind !== 'customer-windows-local-guest-owner-v1')
          throw new LocalHostTargetError(403, 'guest_configuration_owner_changed');
        const owner = grant.owner.principal;
        const currentRootReceipt = async () => {
          await live();
          const current = await this.storage.get<LocalReceipt>(localDatabase, 'agent');
          if (!matchesCustomerGuestLocalConfigurationReceipt(current, owner) || current.employeeId !== ROOT_EMPLOYEE_ID)
            throw new LocalHostTargetError(403, 'guest_configuration_owner_changed');
          await live();
        };
        await currentRootReceipt();
        phase = 'agent-read';
        const preserved = await this.agents.getAgent(ROOT_EMPLOYEE_ID);
        await live();
        const harness = (provider: unknown) => ['grok', 'muse', 'antigravity'].includes(provider as string) ? 'codex' : provider;
        if (!preserved || input.employeeName !== preserved.name || input.systemPrompt !== '' ||
            harness(preserved.providerSettings?.chatProvider) !== harness(input.provider) ||
            preserved.providerSettings?.chatModel !== input.model)
          throw new LocalHostTargetError(409, 'preserved_root_configuration_mismatch');
        // Root prompt/tools/provider inheritance and all restored work stay intact.
        // Do not call updateAgent, which forbids editing the code-owned root base.
        await currentRootReceipt();
        return {local_installation_id: grant.owner.principal.installationId,
          employeeId: ROOT_EMPLOYEE_ID, configured: true as const, preservedRoot: true as const};
      }
      phase = 'agent-read';
      const existing = await this.agents.getAgent(employeeId, { skipProviderHydration: true });
      await live();
      // Reconnecting the Host must preserve a model chosen in agent settings.
      // Retain it only while the same account's fresh catalog still admits it.
      const selectedModel = !pool && existing?.providerSettings?.chatProvider === 'codex' && catalog?.models.some(model =>
        model.provider === input.provider && model.id === existing.providerSettings?.chatModel)
        ? existing.providerSettings.chatModel : input.model;
      const configuration = { name: input.employeeName, systemPrompt: input.systemPrompt,
        providerSettings: pool
          ? { chatProvider: 'codex' as const, chatModel: selectedModel, useModelProxy: true, chatEndpointId: poolId }
          : { chatProvider: input.provider === 'claude' && !catalog ? 'claude' as const : 'codex' as const, chatModel: selectedModel },
        remoteMcpEnabled: false, remotePublicChatEnabled: false, enableAutopilotByDefault: false };
      // Copy defaults at creation; the employee owns its saved configuration.
      const naming = { ignoreCodeManagedRootName: true };
      phase = 'agent-write';
      if (existing) await this.agents.updateAgent(employeeId, configuration, naming);
      else await this.agents.createAgent({ ...root, ...configuration, id: employeeId,
        toolIds: [...root.toolIds] }, naming);
      await live();
      return grant.owner.kind === 'local-os'
        ? { local_installation_id: grant.owner.principal.installationId, employeeId, configured: true as const }
        : { ownerId: grant.owner.principal.ownerId, employeeId, configured: true as const };
    } catch (error) {
      // Closed diagnostics only: request/agent data and exception text may contain secrets.
      // A logging failure must never replace the original exception or HTTP behavior.
      try {
        const code = error && typeof error === 'object' ? Object.getOwnPropertyDescriptor(error, 'code')?.value : undefined;
        const nativeCode = ['ENOSPC', 'EDQUOT', 'EACCES', 'EPERM', 'ENOENT', 'EIO', 'EROFS', 'SQLITE_FULL', 'SQLITE_BUSY', 'SQLITE_CORRUPT', 'SQLITE_READONLY', 'SQLITE_CANTOPEN', 'ERR_SQLITE_ERROR'].includes(code) ? code : null;
        const category = error instanceof LocalHostTargetError ? 'request' : error instanceof TypeError ? 'type' :
          error instanceof SyntaxError ? 'syntax' : error instanceof RangeError ? 'range' : error instanceof Error ? 'error' : 'unknown';
        const status = error instanceof LocalHostTargetError && [400, 401, 403, 404, 409, 429, 500, 503].includes(error.status) ? error.status : null;
        console.error('[CustomerGuestConfiguration]', { kind: 'aglit-guest-configuration-failure-v1', phase, category, nativeCode, status });
      } catch {}
      if (phase === 'automation' && !(error instanceof LocalHostTargetError))
        throw new LocalHostTargetError(503, 'guest_automation_preparation_failed');
      throw error;
    } finally { this.busy = false; }
  }
}
