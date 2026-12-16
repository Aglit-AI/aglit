import { getAppBaseUrl } from './remote-access/http-security';
import type { StripeWebBilling } from '@aglit-ai/types';
import type { KVNamespace } from '@cloudflare/workers-types';
import { accountSubscriptionTrial } from './account-subscription-trial';
import { UserInformationService } from '../core/services/user-information-service';

export type StripeWebEnv = {
  DOMAIN_NAME?: string;
  DEV_ALLOWED_ORIGINS?: string;
  AGLIT_APP_ORIGIN?: string;
  ENVIRONMENT?: string;
  USER_REGISTRY: KVNamespace;
  EMAIL_TO_USER_ID: KVNamespace;
  // Separate names intentionally prevent reuse of the retired Stripe account.
  STRIPE_WEB_SECRET_KEY?: string;
  STRIPE_WEB_PRO_PRICE_ID?: string;
  STRIPE_WEB_WEBHOOK_SECRET?: string;
};
const users = (env: StripeWebEnv) => new UserInformationService(env.USER_REGISTRY, env.EMAIL_TO_USER_ID);
const returnUrl = (env: StripeWebEnv) => `${getAppBaseUrl(env)}/`;
type Customer = { id: string; metadata?: { aglit_user_id?: string }; email?: string; deleted?: boolean };
type Subscription = { id: string; status: string; customer: string; metadata?: { aglit_user_id?: string }; items: { data: { price: { id: string }; current_period_end: number }[] } };

async function stripe<T>(env: StripeWebEnv, path: string, body?: URLSearchParams, idempotencyKey?: string, method = body ? 'POST' : 'GET'): Promise<T> {
  if (!env.STRIPE_WEB_SECRET_KEY || !env.STRIPE_WEB_PRO_PRICE_ID) throw new Error('Stripe checkout is not configured');
  const response = await fetch(`https://api.stripe.com/v1/${path}`, {
    method, body, signal: AbortSignal.timeout(15000),
    headers: { Authorization: `Bearer ${env.STRIPE_WEB_SECRET_KEY}`, 'Stripe-Version': '2025-06-30.basil',
      ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}) },
  });
  if (!response.ok) {
    const failure = await response.json().catch(() => null) as { error?: { code?: string; type?: string } } | null;
    throw new Error(`Stripe billing unavailable (${response.status}; ${failure?.error?.type ?? 'unknown'}; ${failure?.error?.code ?? 'unknown'})`);
  }
  return response.json() as Promise<T>;
}

async function customerFor(env: StripeWebEnv, userId: string) {
  const { user } = await users(env).getUser(userId);
  if (user.stripeWebBilling?.customerId) {
    const customer = await stripe<Customer>(env, `customers/${encodeURIComponent(user.stripeWebBilling.customerId)}`);
    if (customer.deleted || customer.metadata?.aglit_user_id !== userId) throw new Error('Billing account mismatch');
    if (customer.email !== user.email) await stripe(env, `customers/${encodeURIComponent(customer.id)}`, new URLSearchParams({ email: user.email }));
    return customer.id;
  }
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(userId));
  const key = Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, '0')).join('');
  const customer = await stripe<Customer>(env, 'customers', new URLSearchParams({
    email: user.email, 'metadata[aglit_user_id]': userId,
  }), `aglit-web-customer-v1-${key}`);
  await users(env).updateUser(userId, { stripeWebBilling: { customerId: customer.id, active: false, expiresAt: 0, verifiedAt: 0 } });
  return customer.id;
}

// Stripe state is re-verified at most once a minute per isolate, as before, but the
// verification time stays in this isolate: USER_REGISTRY is written only when the
// billing state itself changes. A memo serves one user only and only while the
// stored state still matches it, so another isolate's write (webhook, checkout)
// invalidates it on the next read. Entitlement staleness stays at most 60 s.
const STRIPE_VERIFY_MS = 60_000, STRIPE_VERIFIED_LIMIT = 1_000;
const stripeVerified = new Map<string, { at: number; billing: StripeWebBilling }>();
const sameStripeBilling = (left: StripeWebBilling, right: StripeWebBilling) =>
  left.customerId === right.customerId && (left.subscriptionId ?? null) === (right.subscriptionId ?? null) &&
  left.active === right.active && left.expiresAt === right.expiresAt;
const rememberStripeVerification = (userId: string, billing: StripeWebBilling) => {
  stripeVerified.delete(userId);
  if (stripeVerified.size >= STRIPE_VERIFIED_LIMIT) stripeVerified.delete(stripeVerified.keys().next().value!);
  stripeVerified.set(userId, { at: billing.verifiedAt, billing });
};

export async function stripeWebStatus(env: StripeWebEnv, userId: string, force = false, knownBilling?: StripeWebBilling | null) {
  const saved = knownBilling === undefined ? (await users(env).getUser(userId)).user.stripeWebBilling : knownBilling;
  if (!saved) { stripeVerified.delete(userId); return null; }
  if (!force && saved.verifiedAt + STRIPE_VERIFY_MS > Date.now()) return saved;
  const memo = stripeVerified.get(userId);
  if (!force && memo && memo.at + STRIPE_VERIFY_MS > Date.now() && sameStripeBilling(memo.billing, saved)) return memo.billing;
  const result = await stripe<{ data: Subscription[]; has_more: boolean }>(env,
    `subscriptions?customer=${encodeURIComponent(saved.customerId)}&status=all&limit=100`);
  if (result.has_more) throw new Error('Billing history requires reconciliation');
  const pending = result.data.find(subscription => subscription.customer === saved.customerId &&
    subscription.metadata?.aglit_user_id === userId && !['canceled', 'incomplete_expired'].includes(subscription.status) &&
    subscription.items.data.some(item => item.price.id === env.STRIPE_WEB_PRO_PRICE_ID));
  const matching = result.data.filter(subscription => subscription.customer === saved.customerId &&
    subscription.metadata?.aglit_user_id === userId && ['active', 'trialing'].includes(subscription.status))
    .flatMap(subscription => subscription.items.data.filter(item => item.price.id === env.STRIPE_WEB_PRO_PRICE_ID)
      .map(item => ({ subscriptionId: subscription.id, expiresAt: item.current_period_end * 1000 })))
    .filter(item => Number.isFinite(item.expiresAt) && item.expiresAt > Date.now())
    .sort((a, b) => b.expiresAt - a.expiresAt)[0];
  const next = { customerId: saved.customerId, subscriptionId: matching?.subscriptionId ?? pending?.id, active: Boolean(matching), expiresAt: matching?.expiresAt ?? 0, verifiedAt: Date.now() };
  // A fresh verification that changed nothing must not cost a KV write.
  if (!sameStripeBilling(saved, next)) await users(env).updateUser(userId, { stripeWebBilling: next });
  rememberStripeVerification(userId, next);
  return next;
}

// Close checkouts before enumerating subscriptions. A retry can safely skip terminal states.
export async function cancelStripeForDeletion(env: StripeWebEnv, userId: string, billing?: StripeWebBilling | null) {
  if (!billing) return false;
  const { customerId } = billing;
  if (!customerId) throw new Error('Missing billing customer');
  const customer = await stripe<Customer>(env, 'customers/' + encodeURIComponent(customerId));
  if (customer.id !== customerId || customer.deleted || customer.metadata?.aglit_user_id !== userId)
    throw new Error('Billing account mismatch');
  const query = '?customer=' + encodeURIComponent(customerId) + '&limit=100';
  type Checkout = { id: string; mode: string; customer: string; client_reference_id: string; status: string };
  const open = await stripe<{ data: Checkout[]; has_more: boolean }>(env, 'checkout/sessions' + query + '&status=open');
  if (open.has_more !== false) throw new Error('Too many pending checkouts');
  for (const session of open.data) {
    if (session.mode !== 'subscription') continue;
    if (session.customer !== customerId || session.client_reference_id !== userId)
      throw new Error('Checkout owner mismatch');
    const expired = await stripe<Checkout>(env, 'checkout/sessions/' + encodeURIComponent(session.id) + '/expire', new URLSearchParams());
    if (expired.id !== session.id || expired.status !== 'expired') throw new Error('Checkout still open');
  }
  let cursor = '';
  let cancelled = false;
  do {
    const page = await stripe<{ data: Subscription[]; has_more: boolean }>(env,
      'subscriptions' + query + '&status=all' + cursor);
    for (const sub of page.data) {
      if (['canceled', 'incomplete_expired'].includes(sub.status)) continue;
      if (sub.customer !== customerId || sub.metadata?.aglit_user_id !== userId)
        throw new Error('Subscription owner mismatch');
      const result = await stripe<Subscription>(env, 'subscriptions/' + encodeURIComponent(sub.id), undefined, undefined, 'DELETE');
      if (result.id !== sub.id || result.status !== 'canceled') throw new Error('Subscription still open');
      cancelled = true;
    }
    if (page.has_more === false) break;
    const last = page.data[page.data.length - 1]?.id;
    if (!last || typeof page.has_more !== 'boolean') throw new Error('Invalid subscription page');
    cursor = '&starting_after=' + encodeURIComponent(last);
  } while (cursor);
  return cancelled;
}

export async function stripeWebCheckout(env: StripeWebEnv, userId: string) {
  const customer = await customerFor(env, userId);
  const billing = await stripeWebStatus(env, userId, true);
  // Even a failed or pending payment takes precedence over an older open checkout.
  if (billing?.subscriptionId) return stripeWebPortal(env, userId);
  const price = await stripe<{ active: boolean; currency: string; unit_amount: number; recurring?: { interval: string; interval_count: number } }>(env,
    `prices/${encodeURIComponent(env.STRIPE_WEB_PRO_PRICE_ID ?? '')}`);
  if (!price.active || price.currency !== 'usd' || price.unit_amount !== 500 || price.recurring?.interval !== 'month' || price.recurring.interval_count !== 1)
    throw new Error('The $5 monthly Pro price is not configured');
  // Reuse the open session so repeated clicks do not start parallel subscriptions.
  const sessions = await stripe<{ data: { id: string; url: string; status: string; mode: string; client_reference_id: string }[] }>(env,
    `checkout/sessions?customer=${encodeURIComponent(customer)}&limit=10`);
  const existing = sessions.data.find(session => session.status === 'open' && session.mode === 'subscription' && session.client_reference_id === userId);
  if (existing) return { url: existing.url };
  const { user } = await users(env).getUser(userId);
  const trial = await accountSubscriptionTrial(env.USER_REGISTRY, user);
  const session = await stripe<{ url: string }>(env, 'checkout/sessions', new URLSearchParams({
    mode: 'subscription', customer, client_reference_id: userId,
    'line_items[0][price]': env.STRIPE_WEB_PRO_PRICE_ID!, 'line_items[0][quantity]': '1',
    'subscription_data[metadata][aglit_user_id]': userId,
    ...(trial.trialActive && trial.trialExpiresAt && trial.trialExpiresAt > Date.now() + 48 * 60 * 60 * 1000
      ? { 'subscription_data[trial_end]': String(Math.floor(trial.trialExpiresAt / 1000)) } : {}),
    success_url: `${returnUrl(env)}?billing=success`, cancel_url: `${returnUrl(env)}?billing=cancelled`,
  }), `aglit-web-checkout-${customer}-${sessions.data[0]?.id ?? 'initial'}`);
  return { url: session.url };
}

export async function stripeWebPortal(env: StripeWebEnv, userId: string) {
  const { user } = await users(env).getUser(userId);
  if (!user.stripeWebBilling?.customerId) throw new Error('No Stripe subscription found');
  const customer = await customerFor(env, userId);
  const session = await stripe<{ url: string }>(env, 'billing_portal/sessions', new URLSearchParams({ customer, return_url: returnUrl(env) }));
  return { url: session.url };
}

export async function stripeWebWebhook(env: StripeWebEnv, raw: string, signature: string) {
  if (!env.STRIPE_WEB_WEBHOOK_SECRET) throw new Error('Stripe webhook is not configured');
  const parts = signature.split(',').map(part => part.split('='));
  const timestamp = parts.find(([key]) => key === 't')?.[1];
  if (!timestamp || !/^\d+$/.test(timestamp) || Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.STRIPE_WEB_WEBHOOK_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
  let valid = false;
  for (const [name, value] of parts) {
    if (name !== 'v1' || !/^[a-f0-9]{64}$/.test(value)) continue;
    valid ||= await crypto.subtle.verify('HMAC', key, Uint8Array.from(value.match(/../g)!, hex => parseInt(hex, 16)), new TextEncoder().encode(`${timestamp}.${raw}`));
  }
  if (!valid) return false;
  let event: { type: string; data: { object: { customer?: string } } };
  try { event = JSON.parse(raw); } catch { return false; }
  if (!event || typeof event.type !== 'string' || !event.data || typeof event.data.object !== 'object' || !event.data.object) return false;
  if (!['checkout.session.completed', 'customer.subscription.created', 'customer.subscription.updated', 'customer.subscription.deleted', 'invoice.paid', 'invoice.payment_failed'].includes(event.type)) return true;
  const customerId = event.data.object.customer;
  if (!customerId || !/^cus_[A-Za-z0-9]+$/.test(customerId)) return false;
  const customer = await stripe<Customer>(env, `customers/${customerId}`);
  const userId = customer.metadata?.aglit_user_id;
  if (!userId) return true;
  const { user } = await users(env).getUser(userId);
  if (user.stripeWebBilling?.customerId !== customerId) throw new Error('Billing account mismatch');
  // Read current Stripe state instead of applying possibly stale/replayed event snapshots.
  await stripeWebStatus(env, userId, true);
  return true;
}
