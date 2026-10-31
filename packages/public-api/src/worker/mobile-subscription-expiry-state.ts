import { enrolledComputerIdentity } from './computer-identity';
import releasePolicy from '../../../host-setup-shared/src/billing/release-policy.json';
import { DurableObject } from 'cloudflare:workers';
import type { KVNamespace } from '@cloudflare/workers-types';
import { mobileSubscriptionStatus, type MobileBillingEnv } from './mobile-subscription-service';
import { UserInformationService } from '../core/services/user-information-service';
import { accountSubscriptionTrial } from './account-subscription-trial';

type Env = MobileBillingEnv & {
  USER_TUNNELS: KVNamespace;
  SUBDOMAIN_REGISTRY: KVNamespace;
  SCOPED_REMOTE_DEVICES?: KVNamespace;
  CLOUDFLARE_ACCOUNT_ID?: string;
  CLOUDFLARE_TUNNEL_MANAGEMENT_API_TOKEN?: string;
};
/** Scheduling metadata and immutable Store purchase ownership; the user object owns access state. */
export class MobileSubscriptionExpiryState extends DurableObject<Env> {
  async claimMicrosoftPurchase(userId: string) {
    if (!userId || userId.length > 256) throw new Error('Invalid subscription owner');
    return this.ctx.storage.transaction(async storage => {
      const owner = await storage.get<string>('microsoftPurchaseOwner');
      if (owner) return owner === userId;
      await storage.put('microsoftPurchaseOwner', userId);
      return true;
    });
  }
  async schedule(userId: string, at: number) {
    if (!userId || userId.length > 256 || !Number.isFinite(at)) throw new Error('Invalid subscription expiry schedule');
    await this.ctx.storage.put('userId', userId);
    await this.ctx.storage.setAlarm(Math.max(Date.now() + 1000, at));
  }
  async alarm() {
    const userId = await this.ctx.storage.get<string>('userId');
    if (!userId) return;
    // Free-release eligibility must never retire an authorized owner's tunnels.
    if (!releasePolicy.paidAccessEnabled) { await this.ctx.storage.deleteAlarm(); return; }
    // Retain a retry alarm before external work, including failed store/Cloudflare requests.
    await this.ctx.storage.setAlarm(Date.now() + 5 * 60 * 1000);
    const users = new UserInformationService(this.env.USER_REGISTRY, this.env.EMAIL_TO_USER_ID);
    const loaded = await users.getUser(userId).catch(error => {
      if (error instanceof Error && error.message.includes('not found')) return null;
      throw error;
    });
    if (!loaded) { await this.ctx.storage.deleteAlarm(); return; }
    const { user } = loaded;
    const status = await mobileSubscriptionStatus(this.env, user, false);
    if (status.entitled) {
      await this.ctx.storage.setAlarm(Math.min(status.expiresAt!, Date.now() + 60 * 60 * 1000));
      return;
    }
    const record = await this.env.USER_TUNNELS.get<{ userId: string; enabled?: boolean; devices?: Array<{ deviceId: string; enabled?: boolean }> }>(userId, 'json');
    if (record && record.userId !== userId) throw new Error('Tunnel owner mismatch');
    const devices = record?.devices ?? [];
    const { user: latest } = await users.getUser(userId);
    const latestTrial = await accountSubscriptionTrial(this.env.USER_REGISTRY, latest);
    if (latestTrial.trialActive) {
      await this.ctx.storage.setAlarm(Math.min(latestTrial.trialExpiresAt!, Date.now() + 60 * 60 * 1000));
      return;
    }
    if (Object.values(latest.mobileSubscriptions ?? {}).some(item => item?.active && item.expiresAt > Date.now())) return;
    // Persist revocation before provider cleanup, so old sessions cannot continue while cleanup retries.
    if (record) await this.env.USER_TUNNELS.put(userId, JSON.stringify({ ...record, enabled: false,
      devices: record.devices?.map(device => ({ ...device, enabled: false })) }));
    await users.updateUser(userId, { enableAnywhereAccess: false, hasSubscription: false });
    for (const device of devices) await this.retireTunnel(userId, device.deviceId);
    await this.ctx.storage.deleteAlarm();
  }
  private async retireTunnel(userId: string, deviceId: string) {
    if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(deviceId)) throw new Error('Invalid owned tunnel device');
    const binding = await this.env.SUBDOMAIN_REGISTRY.get<{ deviceId: string; publicKeyFingerprint?: string }>(`device-tunnel-binding:${deviceId}`, 'json');
    const identity = await enrolledComputerIdentity(this.env, deviceId);
    // Stale user records cannot retire another account's computer or key binding.
    if (!binding || binding.deviceId !== deviceId || identity?.ownerUserId !== userId ||
        binding.publicKeyFingerprint !== identity.publicKeyFingerprint) return;
    const account = this.env.CLOUDFLARE_ACCOUNT_ID;
    const token = this.env.CLOUDFLARE_TUNNEL_MANAGEMENT_API_TOKEN;
    if (!account || !token) throw new Error('Tunnel retirement credentials unavailable');
    const base = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(account)}/cfd_tunnel`;
    const request = async (url: string, method = 'GET') => {
      const response = await fetch(url, { method, headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10000) });
      const body = await response.json() as { success: boolean; result?: Array<{ id: string; name: string }> };
      if (!response.ok || !body.success) throw new Error('Tunnel retirement failed');
      return body.result;
    };
    const name = `${deviceId}-api`;
    const matches = await request(`${base}?name=${encodeURIComponent(name)}&is_deleted=false`);
    for (const tunnel of matches ?? []) {
      if (tunnel.name !== name) continue;
      await request(`${base}/${encodeURIComponent(tunnel.id)}/connections`, 'DELETE');
      await request(`${base}/${encodeURIComponent(tunnel.id)}`, 'DELETE');
    }
    // Keep the device's existing public-key binding so expiry cannot allow another key to take its ID.
    await this.env.SUBDOMAIN_REGISTRY.put(`device-tunnel-binding:${deviceId}`, JSON.stringify({ ...binding, retiredAt: new Date().toISOString() }));
  }
}
