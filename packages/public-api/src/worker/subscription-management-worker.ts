import releasePolicy from '../../../host-setup-shared/src/billing/release-policy.json';
/** Native stores own billing. All routes inherit the parent consolidated human authentication. */
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { windowsSubscriptionSession, verifyMicrosoftSubscription } from './microsoft-subscription-service';
import { getTeamManagementActor } from './team-management-access';
import { billingState, mobileSubscriptionStatus, verifyStoreSubscription, verifyMacStoreSubscription, StorePurchaseError, type MobileBillingEnv } from './mobile-subscription-service';

const app = new Hono<{ Bindings: MobileBillingEnv; Variables: { authContext?: unknown } }>();
app.use('*', async (c, next) => {
  c.header('Cache-Control', 'private, no-store');
  if (c.req.path.endsWith('/webhook')) return c.json({ error: 'stripe_retired' }, 410);
  if (!getTeamManagementActor(c)) return c.json({ error: 'Use your own signed-in account' }, 401);
  return next();
});
app.onError((error, c) => c.json({ error: error instanceof StorePurchaseError ? 'purchase_not_owned' : 'subscription_verification_unavailable',
  message: error instanceof StorePurchaseError ? error.message : 'Unable to verify subscription. Please try again.' }, error instanceof StorePurchaseError ? 403 : 503));
app.on('GET', ['/access', '/mobile'], async c => {
  const actor = getTeamManagementActor(c)!;
  const auth = c.get('authContext') as { subject: { id: string } };
  return c.json(await mobileSubscriptionStatus(c.env, { id: auth.subject.id, email: actor.email }));
});
app.post('/mac/verify', bodyLimit({ maxSize: 1024, onError: c => c.json({ error: 'invalid_purchase' }, 400) }), async c => {
  let body: unknown;
  try { body = await c.req.json(); } catch { return c.json({ error: 'invalid_purchase' }, 400); }
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).join(',') !== 'purchaseId')
    return c.json({ error: 'invalid_purchase' }, 400);
  const { purchaseId } = body as { purchaseId?: unknown };
  if (typeof purchaseId !== 'string' || !/^[1-9][0-9]{0,19}$/.test(purchaseId)) return c.json({ error: 'invalid_purchase' }, 400);
  const actor = getTeamManagementActor(c)!;
  const auth = c.get('authContext') as { subject: { id: string } };
  const record = await verifyMacStoreSubscription(c.env, auth.subject.id, purchaseId);
  await billingState(c.env, auth.subject.id).writeStoreSubscription(record);
  return c.json(await mobileSubscriptionStatus(c.env, { id: auth.subject.id, email: actor.email }));
});
app.get('/windows/session', async c => {
  const query = c.req.queries();
  if (Object.keys(query).some(key => key !== 'plan') || query.plan && query.plan.length !== 1) return c.json({ error: 'invalid_plan' }, 400);
  const plan = query.plan?.[0] ?? 'monthly';
  if (plan !== 'monthly' && plan !== 'yearly') return c.json({ error: 'invalid_plan' }, 400);
  if (!releasePolicy.paidAccessEnabled) return c.json({ error: 'paid_access_disabled' }, 409);
  const auth = c.get('authContext') as { subject: { id: string } };
  return c.json(await windowsSubscriptionSession(c.env, auth.subject.id, plan));
});
app.post('/windows/verify', bodyLimit({ maxSize: 18000, onError: c => c.json({ error: 'invalid_purchase' }, 400) }), async c => {
  let body: unknown;
  try { body = await c.req.json(); } catch { return c.json({ error: 'invalid_purchase' }, 400); }
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
      Object.keys(body).some(key => key !== 'storeKey')) return c.json({ error: 'invalid_purchase' }, 400);
  const { storeKey } = body as { storeKey?: unknown };
  if (typeof storeKey !== 'string' || !storeKey.trim() || storeKey.length > 16384)
    return c.json({ error: 'invalid_purchase' }, 400);
  const actor = getTeamManagementActor(c)!;
  const auth = c.get('authContext') as { subject: { id: string } };
  const record = await verifyMicrosoftSubscription(c.env, auth.subject.id, storeKey);
  await billingState(c.env, auth.subject.id).writeStoreSubscription(record);
  return c.json(await mobileSubscriptionStatus(c.env, { id: auth.subject.id, email: actor.email }));
});
app.post('/mobile/verify', bodyLimit({ maxSize: 10000, onError: c => c.json({ error: 'invalid_purchase' }, 400) }), async c => {
  // Reject unknown inputs before store requests or writes. Auth selects the user, never the payload.
  if (Number(c.req.header('Content-Length') ?? 0) > 10000) return c.json({ error: 'invalid_purchase' }, 400);
  const raw = await c.req.text();
  if (raw.length > 10000) return c.json({ error: 'invalid_purchase' }, 400);
  let body: unknown;
  try { body = JSON.parse(raw); } catch { return c.json({ error: 'invalid_purchase' }, 400); }
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
      Object.keys(body).some(key => !['store', 'purchaseId'].includes(key))) return c.json({ error: 'invalid_purchase' }, 400);
  const purchase = body as { store?: unknown; purchaseId?: unknown };
  if ((purchase.store !== 'apple' && purchase.store !== 'google') || typeof purchase.purchaseId !== 'string' ||
      !purchase.purchaseId.trim() || purchase.purchaseId.length > 8192) return c.json({ error: 'invalid_purchase' }, 400);
  const actor = getTeamManagementActor(c)!;
  const auth = c.get('authContext') as { subject: { id: string } };
  const record = await verifyStoreSubscription(c.env, auth.subject.id, purchase.store, purchase.purchaseId);
  await billingState(c.env, auth.subject.id).writeStoreSubscription(record);
  return c.json(await mobileSubscriptionStatus(c.env, { id: auth.subject.id, email: actor.email }));
});
// Compatibility consumers receive store-derived status; legacy Stripe fields cannot grant access.
app.get('/status', async c => {
  const actor = getTeamManagementActor(c)!;
  const auth = c.get('authContext') as { subject: { id: string } };
  const status = await mobileSubscriptionStatus(c.env, { id: auth.subject.id, email: actor.email });
  return c.json({ subscription: { userID: auth.subject.id, subscriptionID: '', plan: releasePolicy.paidAccessEnabled && status.entitled ? 'Pro' : 'Free',
    planExpirationDate: status.expiresAt, isActive: status.entitled, status: status.entitled ? 'active' : 'expired', isExpired: !status.entitled,
    isAutomaticRenewalDisabled: false, ...status } });
});
const retired = (c: any) => c.json({ error: 'stripe_retired', message: 'Subscribe and manage billing in the Aglit iOS or Android app through the App Store or Google Play.' }, 410);
app.post('/checkout', retired);
app.post('/upgrade', retired);
app.post('/cancel', retired);
app.get('/receipts', retired);
app.get('/webhook', retired);
app.post('/webhook', retired);
export default app;
