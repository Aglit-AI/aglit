import { createHash, randomUUID } from 'node:crypto';
import type { NativeControlContext, NativeControlProjection } from '../provider/codex-native-control-service';
import type { authorizeCustomerGuestSession } from './customer-guest-session-authority';

type Dependencies = Parameters<typeof authorizeCustomerGuestSession>[0];
export type CustomerGuestNativeReadinessStatus = {
  state: 'waiting-for-native-onboarding' | 'validating' | 'ready' | 'revoked';
  sessionId?: string;
  reason: 'start-chat' | 'browser-action-pending' | 'browser-action-rejected' | 'browser-frame-pending' |
    'verified' | 'owner-or-invocation-changed' | 'expired' | 'choose-one-chat';
  validatedAt?: number; imageAssetUri?: string;
};
type Challenge = {
  agentId: string; sessionId: string; owner: string; invocation: string;
  expiresAt: number; createHash: string; captureHash: string; url: string;
  sawCreate: boolean; status: CustomerGuestNativeReadinessStatus;
};
let held: CustomerGuestNativeReadinessAuthority | undefined;
const digest = (code: string) => createHash('sha256').update(code).digest('hex');

/** Called only with the original post-projection native result. It grants no execution. */
export async function observeCustomerGuestNativeReadiness(context: NativeControlContext, projection: NativeControlProjection, frame?: { data: string; mimeType: string }, nativeDenied = false): Promise<void> {
  if (process.env.AGLIT_LOCAL_GUEST !== '1') return;
  await held?.observe(context, projection, frame, nativeDenied);
}

/** One authority per guest API generation. Challenges die with the generation/owner/CLI. */
export class CustomerGuestNativeReadinessAuthority {
  private readonly challenges = new Map<string, Challenge>();
  private readonly processLeases = new WeakMap<object, string>();
  constructor(private readonly deps: Dependencies) { held = this; }
  private async authorize(sessionId: string) {
    const { authorizeCustomerGuestSession: authorize } = await import('./customer-guest-session-authority');
    return authorize(this.deps, sessionId);
  }
  private async configuredAgent(): Promise<string> {
    const { readCustomerGuestLocalOwner, matchesCustomerGuestLocalConfigurationReceipt } = await import('./customer-guest-local-owner');
    const local = readCustomerGuestLocalOwner();
    if (local) {
      const receipt = await this.deps.storage.get<Record<string, unknown>>('customer-local-guest-configuration-v1', 'agent');
      if (!matchesCustomerGuestLocalConfigurationReceipt(receipt, local)) throw new Error('Configured native guest owner required');
      return receipt.agentId;
    }
    const [{ OAuthStorageHelper }, { readCustomerHostOwner }] = await Promise.all([import('../core/oauth-storage-schema'), import('./customer-host-owner')]);
    const sessions = await this.deps.storage.get<import('../core/oauth-storage-schema').UnifiedOAuthStorage>(OAuthStorageHelper.STORAGE_KEY, 'sessions');
    const active = Object.values(sessions?.userSessions ?? {}).filter(item => item.session.isActive);
    if (active.length !== 1) throw new Error('Configured guest owner required');
    const principal = { ownerId: active[0].user.id, ownerEmail: active[0].user.email.toLowerCase(), oauthSessionId: active[0].sessionId };
    await readCustomerHostOwner(this.deps.storage, principal);
    const receipt = await this.deps.storage.get<Record<string, unknown>>('customer-guest-configuration', 'agent');
    if (!receipt || receipt.version !== 1 || receipt.ownerId !== principal.ownerId || receipt.ownerEmail !== principal.ownerEmail ||
      typeof receipt.agentId !== 'string' || !/^[a-f0-9-]{36}$/.test(receipt.agentId)) throw new Error('Configured guest owner required');
    return receipt.agentId;
  }
  private async resolveSession(): Promise<string | undefined | null> {
    const agentId = await this.configuredAgent();
    const { getActiveProviderInvocations } = await import('../chat/chat-orchestrator-service');
    const sessions = [...new Set(getActiveProviderInvocations(true, 'runtime').filter(entry =>
      entry.agentId === agentId && entry.status === 'active' && entry.providerProcessAlive === true &&
      ['codex', 'claude'].includes(String(entry.provider))).map(entry => entry.sessionId).filter((id): id is string => typeof id === 'string'))];
    if (sessions.length !== 1) return sessions.length > 1 ? null : undefined;
    await this.authorize(sessions[0]); return sessions[0];
  }
  private async scope(sessionId: string) {
    const owner = await this.authorize(sessionId);
    const conversation = await this.deps.chats.getConversationById(sessionId, null, {
      includeMessages: false, includeToolExecutions: false, includeFullToolData: false,
    });
    const { getActiveProviderInvocations, getProviderInvocationEntry } = await import('../chat/chat-orchestrator-service');
    // Runtime scope excludes durable/synthetic records from another process generation.
    const live = getActiveProviderInvocations(true, 'runtime').filter(entry =>
      entry.sessionId === sessionId && entry.agentId === conversation?.agentId &&
      entry.status === 'active' && entry.providerProcessAlive === true &&
      ['codex', 'claude'].includes(String(entry.provider)));
    if (!conversation?.agentId || conversation.agentId !== await this.configuredAgent() || live.length !== 1) return;
    const entry = getProviderInvocationEntry(live[0].streamId);
    // Bind the held CLI process handle, not a turn/stream timestamp. A next turn
    // on this process retains its lease; a replacement CLI cannot inherit it.
    const handle = entry?.process?.kill;
    if (!handle || !entry?.pid || entry.syntheticPendingApproval) return;
    let lease = this.processLeases.get(handle);
    if (!lease) { lease = randomUUID(); this.processLeases.set(handle, lease); }
    return { owner: JSON.stringify(owner), agentId: conversation.agentId,
      invocation: JSON.stringify([lease, entry.pid, live[0].provider]), pendingApproval: live[0].hasPendingApproval, paused: live[0].pausedByUser };
  }
  private async assertCurrent(challenge: Challenge): Promise<boolean> {
    if (held !== this || this.challenges.get(challenge.sessionId) !== challenge || Date.now() >= challenge.expiresAt) {
      challenge.status = { state: 'revoked', sessionId: challenge.sessionId, reason: 'expired' }; return false;
    }
    let current;
    try { current = await this.scope(challenge.sessionId); } catch { /* deny */ }
    if (!current || current.agentId !== challenge.agentId || current.owner !== challenge.owner || current.invocation !== challenge.invocation) {
      challenge.status = { state: 'revoked', sessionId: challenge.sessionId, reason: 'owner-or-invocation-changed' }; return false;
    }
    return challenge.status.state !== 'revoked';
  }
  async status(): Promise<CustomerGuestNativeReadinessStatus> {
    const sessionId = await this.resolveSession();
    if (!sessionId) {
      if (sessionId === null) return { state: 'waiting-for-native-onboarding', reason: 'choose-one-chat' };
      const agentId = await this.configuredAgent();
      const existing = [...this.challenges.values()].filter(challenge => challenge.agentId === agentId);
      if (existing.length === 1) { await this.assertCurrent(existing[0]); return { ...existing[0].status }; }
      return { state: 'waiting-for-native-onboarding', reason: 'start-chat' };
    }
    await this.authorize(sessionId);
    const challenge = this.challenges.get(sessionId);
    if (!challenge) return { state: 'waiting-for-native-onboarding', sessionId, reason: 'start-chat' };
    await this.assertCurrent(challenge);
    return { ...challenge.status };
  }
  async start(): Promise<CustomerGuestNativeReadinessStatus> {
    const sessionId = await this.resolveSession();
    if (!sessionId) return { state: 'waiting-for-native-onboarding', reason: sessionId === null ? 'choose-one-chat' : 'start-chat' };
    const current = await this.scope(sessionId);
    if (!current) return { state: 'waiting-for-native-onboarding', sessionId, reason: 'start-chat' };
    const existing = this.challenges.get(sessionId);
    if (existing && await this.assertCurrent(existing) && ['validating', 'ready'].includes(existing.status.state)) return { ...existing.status };
    for (const [id, entry] of this.challenges) if (Date.now() >= entry.expiresAt) this.challenges.delete(id);
    if (this.challenges.size >= 8 && !this.challenges.has(sessionId)) throw new Error('Native validation capacity reached');
    if (current.pendingApproval || current.paused) return { state: 'waiting-for-native-onboarding', sessionId, reason: 'start-chat' };
    const nonce = randomUUID(), variable = 'aglitSetupProof_' + nonce.replaceAll('-', '');
    // Public disposable page; the nonce is random proof correlation, never a credential.
    const url = 'https://example.com/?aglit-native-proof=' + nonce;
    const createCode = `var ${variable} = await cua.createBrowserTab("chrome", ${JSON.stringify(url)}, { sessionName: "🧪 Aglit setup validation" });`;
    const captureCode = `await ${variable}.getScreenshot();`;
    const challenge: Challenge = { ...current, sessionId, expiresAt: Date.now() + 15 * 60_000,
      createHash: digest(createCode), captureHash: digest(captureCode), url, sawCreate: false,
      status: { state: 'validating', sessionId, reason: 'browser-action-pending' } };
    this.challenges.set(sessionId, challenge);
    try {
      if (!await this.assertCurrent(challenge)) return { ...challenge.status };
      const [{ container }, { ToolsProviderService }] = await Promise.all([import('tsyringe'), import('../tool/tools-provider-service')]);
      const result = await container.resolve(ToolsProviderService).executeTool('p1_chat', {
        action: 'queue_message', agent_id: current.agentId, session_id: sessionId,
        resume_inactive_session: false, focus: false,
        message: 'Validate native browser setup inside this VM in this same conversation. Keep normal approvals. Use your native cua_repl js tool (or p1_codex_browser execute with Claude). Run the following two JavaScript calls exactly, separately and in order; read the native documentation returned by the first before the second. Do not alter the code, substitute screenshots, reuse existing user tabs, or retry a failed mutation. If a permission or API is unavailable, report that actual blocker. Leave the disposable validation tab visible for review.\nFirst call:\n' + createCode + '\nSecond call:\n' + captureCode,
      }, { id: randomUUID(), agentId: current.agentId, sessionId, metadata: { userInitiated: true } });
      if (result.isError) challenge.status = { state: 'waiting-for-native-onboarding', sessionId, reason: 'browser-action-rejected' };
      await this.assertCurrent(challenge);
    } catch {
      challenge.status = { state: 'waiting-for-native-onboarding', sessionId, reason: 'browser-action-rejected' };
      await this.assertCurrent(challenge);
    }
    return { ...challenge.status };
  }
  async observe(context: NativeControlContext, projection: NativeControlProjection, frame?: { data: string; mimeType: string }, nativeDenied = false): Promise<void> {
    const challenge = this.challenges.get(context.sessionId);
    if (!challenge || challenge.agentId !== context.agentId || challenge.status.state !== 'validating') return;
    const hash = projection.arguments.code_sha256;
    if (hash !== challenge.createHash && hash !== challenge.captureHash) return;
    if (!await this.assertCurrent(challenge)) return;
    const denied = nativeDenied || projection.result.isError === true || projection.result.structuredContent == null ||
      (projection.result.structuredContent as Record<string, unknown>).success !== true ||
      projection.arguments.native_server !== 'cua_repl' || projection.arguments.native_tool !== 'js';
    if (denied) { challenge.status = { state: 'waiting-for-native-onboarding', sessionId: challenge.sessionId, reason: 'browser-action-rejected' }; return; }
    if (hash === challenge.createHash) {
      challenge.sawCreate = true;
      challenge.status = { state: 'validating', sessionId: challenge.sessionId, reason: 'browser-frame-pending' }; return;
    }
    const meta = projection.metadata;
    // Full URL and tab identity originate in native toolSurface/browser_use, not text
    // printed by the model. The image exists only after frame/target validation.
    if (!challenge.sawCreate || meta.appId !== 'com.google.Chrome' || meta.url !== challenge.url ||
      typeof meta.tabId !== 'string' || !/^[1-9][0-9]{0,15}$/.test(meta.tabId) ||
      typeof meta.imageAssetUri !== 'string' || !meta.imageAssetUri.startsWith(`/session-assets/${encodeURIComponent(context.agentId)}/${encodeURIComponent(context.sessionId)}/native-control/browser/`) ||
      (Array.isArray(meta.evidenceDiagnostics) && meta.evidenceDiagnostics.length)) {
      challenge.status = { state: 'waiting-for-native-onboarding', sessionId: challenge.sessionId, reason: 'browser-action-rejected' }; return;
    }
    // Reject an entirely blank browser image too. Existing generic projection
    // validates encoding/binding; it only applies blank-pixel checks to app frames.
    try {
      if (!frame || !['image/png', 'image/jpeg'].includes(frame.mimeType) || frame.data.length > 14 * 1024 * 1024) throw Error();
      const { default: sharp } = await import('sharp');
      const stats = await sharp(Buffer.from(frame.data, 'base64'), { limitInputPixels: 32_000_000 }).stats();
      const channels = stats.channels.slice(0, 3);
      if (channels.length !== 3 || channels.every(channel => channel.min >= 254 && channel.stdev <= 0.25) ||
        channels.every(channel => channel.max <= 1 && channel.stdev <= 0.25) ||
        channels.every(channel => channel.stdev <= 0.25)) throw Error();
    } catch { challenge.status = { state: 'waiting-for-native-onboarding', sessionId: challenge.sessionId, reason: 'browser-action-rejected' }; return; }
    if (!await this.assertCurrent(challenge)) return;
    challenge.status = { state: 'ready', sessionId: challenge.sessionId, reason: 'verified',
      validatedAt: Date.now(), imageAssetUri: meta.imageAssetUri };
  }
}
