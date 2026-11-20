'use strict';
// Shared iOS/Mac review admission. Product metadata must be complete before an
// existing app review can be replaced; this helper never purchases or releases.
const EULA = 'https://www.apple.com/legal/internet-services/itunes/dev/stdeula/';
const PRIVACY = 'https://aglit.ai/privacy/';
const releasePolicy = require('../../packages/host-setup-shared/src/billing/release-policy.json');
const products = {
  '6754395814': { group: '22505646', subscription: '6826048181', product: 'ai.aglit.anywhere.monthly' },
};
async function list(request, route) {
  const rows = [];
  for (let page = 0; page < 20; page++) {
    const response = await request(route);
    if (!Array.isArray(response.data)) throw Error('Apple review metadata is unavailable');
    rows.push(...response.data);
    if (!response.links?.next) return rows;
    const next = new URL(response.links.next);
    if (next.origin !== 'https://api.appstoreconnect.apple.com' || !next.pathname.startsWith('/v1/')) throw Error('Unexpected Apple pagination');
    route = next.pathname.slice(3) + next.search;
  }
  throw Error('Apple review metadata pagination exceeded');
}
async function subscriptionReviewPlan(request, appId) {
  const config = products[appId];
  if (!config) throw Error('Configured Aglit app required');
  // The bundled free release exposes no purchase path or paid feature. Keep the
  // first-subscription website admission unchanged for a future paid release.
  if (!releasePolicy.purchasesEnabled) return [];
  const groups = await list(request, `/apps/${appId}/subscriptionGroups?limit=200`);
  if (!groups.some(row => row.id === config.group)) throw Error('Subscription group belongs to another app');
  const subscriptions = await list(request, `/subscriptionGroups/${config.group}/subscriptions?limit=200`);
  const product = subscriptions.find(row => row.id === config.subscription);
  // Apple requires the first subscription and binary to use the ASC website.
  // An approved binary, group or non-consumable is not subscription approval.
  const subscriptionVersions = new Map();
  let previouslyApproved = false, catalogCount = 0;
  if (groups.length > 200) throw Error('Subscription approval inventory is unavailable; use the App Store Connect website and preserve existing reviews');
  for (const group of groups) {
    if (typeof group.id !== 'string' || !/^[A-Za-z0-9-]{1,100}$/.test(group.id)) throw Error('Subscription approval identity is unavailable');
    const catalog = group.id === config.group ? subscriptions : await list(request, `/subscriptionGroups/${group.id}/subscriptions?limit=200`);
    catalogCount += catalog.length;
    if (catalogCount > 4000) throw Error('Subscription approval inventory exceeded its bound; preserve existing reviews');
    for (const subscription of catalog) {
      if (typeof subscription.id !== 'string' || !/^[A-Za-z0-9-]{1,100}$/.test(subscription.id)) throw Error('Subscription approval identity is unavailable');
      if (subscription.type === 'subscriptions' && subscription.attributes?.state === 'APPROVED') { previouslyApproved = true; break; }
      const versions = await list(request, `/subscriptions/${subscription.id}/versions?limit=200`);
      subscriptionVersions.set(subscription.id, versions);
      if (versions.some(row => row.type === 'subscriptionVersions' && typeof row.id === 'string' && /^[A-Za-z0-9-]{1,100}$/.test(row.id) && Number.isInteger(row.attributes?.version) && row.attributes.state === 'APPROVED')) { previouslyApproved = true; break; }
    }
    if (previouslyApproved) break;
  }
  if (!previouslyApproved) throw Error('Submit the first subscription with the app binary through https://appstoreconnect.apple.com; existing reviews were left unchanged');
  if (product?.attributes?.productId !== config.product || product.attributes.subscriptionPeriod !== 'ONE_MONTH') throw Error('Subscription identity differs');
  if (!['READY_TO_SUBMIT','WAITING_FOR_REVIEW','IN_REVIEW','PENDING_BINARY_APPROVAL','APPROVED'].includes(product.attributes.state)) throw Error('Complete subscription metadata and its App Review screenshot before replacing app review');
  const screenshot = (await request(`/subscriptions/${config.subscription}/appStoreReviewScreenshot`)).data;
  if (screenshot?.attributes?.assetDeliveryState?.state !== 'COMPLETE') throw Error('A completed native App Review screenshot is required before replacing app review');
  const required = [];
  for (const [relationship, type, route] of [
    ['subscriptionVersion', 'subscriptionVersions', `/subscriptions/${config.subscription}/versions?limit=200`],
    ['subscriptionGroupVersion', 'subscriptionGroupVersions', `/subscriptionGroups/${config.group}/versions?limit=200`],
  ]) {
    const versions = relationship === 'subscriptionVersion' && subscriptionVersions.has(config.subscription)
      ? subscriptionVersions.get(config.subscription) : await list(request, route);
    if (!versions.length || versions.some(row => !Number.isInteger(row.attributes?.version))) throw Error('Subscription version identity unavailable');
    const maximum = Math.max(...versions.map(row => row.attributes.version));
    const latest = versions.filter(row => row.attributes.version === maximum);
    if (latest.length !== 1) throw Error('Ambiguous subscription version');
    const row = latest[0];
    if (row.attributes.state === 'APPROVED') continue;
    if (!['PREPARE_FOR_SUBMISSION','READY_FOR_REVIEW','WAITING_FOR_REVIEW','IN_REVIEW'].includes(row.attributes.state)) throw Error('Subscription version requires attention');
    required.push({relationship, type, id:row.id});
  }
  return required;
}
function assertReviewItems(rows, versionId, allowed) {
  if (!Array.isArray(rows) || rows.filter(row => row.relationships?.appStoreVersion?.data?.id === versionId).length !== 1 || rows.some(row => {
    const links = Object.entries(row.relationships ?? {}).filter(([key, value]) => key !== 'reviewSubmission' && value?.data);
    return links.length !== 1 || !(links[0][0] === 'appStoreVersion' && links[0][1].data.id === versionId || allowed.some(reference => links[0][0] === reference.relationship && links[0][1].data.id === reference.id));
  })) throw Error('A submission containing unrelated review items must be preserved');
}
async function includeSubscriptions(request, submissionId, versionId, required) {
  const rows = await list(request, `/reviewSubmissions/${submissionId}/items?include=appStoreVersion,subscriptionVersion,subscriptionGroupVersion&limit=200`);
  assertReviewItems(rows, versionId, required);
  for (const reference of required) {
    if (rows.some(row => row.relationships?.[reference.relationship]?.data?.id === reference.id)) continue;
    await request('/reviewSubmissionItems', {method:'POST', body:JSON.stringify({data:{type:'reviewSubmissionItems',relationships:{
      reviewSubmission:{data:{type:'reviewSubmissions',id:submissionId}},
      [reference.relationship]:{data:{type:reference.type,id:reference.id}},
    }}})});
  }
  const observed = await list(request, `/reviewSubmissions/${submissionId}/items?include=appStoreVersion,subscriptionVersion,subscriptionGroupVersion&limit=200`);
  if (required.some(reference => !observed.some(row => row.relationships?.[reference.relationship]?.data?.id === reference.id))) throw Error('Subscription review attachment was not confirmed');
}
async function updateSubscriptionLegalMetadata(request, versionId) {
  const version = await request(`/appStoreVersions/${versionId}?include=app`);
  const appId = version.data?.relationships?.app?.data?.id;
  const app = version.included?.find(row => row.type === 'apps' && row.id === appId);
  if (!products[app?.id]) throw Error('Configured Aglit app required for legal metadata');
  const infos = await list(request, `/apps/${app.id}/appInfos?limit=200`);
  // iOS and the Mac App Store share app information. While the other platform is
  // in review, the next app information is locked rather than editable.
  const next = infos.filter(row => !['READY_FOR_SALE','REPLACED_WITH_NEW_INFO'].includes(row.attributes?.appStoreState));
  if (next.length !== 1) throw Error('One next app information record is required');
  const editable = ['PREPARE_FOR_SUBMISSION','READY_FOR_REVIEW','DEVELOPER_REJECTED','REJECTED','METADATA_REJECTED'].includes(next[0].attributes?.appStoreState);
  const policies = await list(request, `/appInfos/${next[0].id}/appInfoLocalizations?limit=200`);
  if (!policies.length) throw Error('Localized privacy policy metadata required');
  for (const row of policies) {
    if (row.attributes?.privacyPolicyUrl !== PRIVACY && !editable) throw Error(`Privacy policy is not set and app information is locked (${next[0].attributes?.appStoreState}) by another platform's review`);
    if (row.attributes?.privacyPolicyUrl !== PRIVACY) await request(`/appInfoLocalizations/${row.id}`, {method:'PATCH',body:JSON.stringify({data:{type:'appInfoLocalizations',id:row.id,attributes:{privacyPolicyUrl:PRIVACY}}})});
    const observed = (await request(`/appInfoLocalizations/${row.id}`)).data;
    if (observed?.attributes?.privacyPolicyUrl !== PRIVACY) throw Error('Localized privacy policy was not confirmed');
  }
  const entries = await list(request, `/appStoreVersions/${versionId}/appStoreVersionLocalizations?limit=200`);
  if (!entries.length) throw Error('App Store descriptions are required');
  for (const row of entries) {
    const existing = row.attributes?.description;
    if (typeof existing !== 'string' || !existing.trim()) throw Error('Complete every App Store description before submission');
    const description = existing.includes(EULA) ? existing : existing.trim() + '\n\nTerms of Use (Apple Standard EULA): ' + EULA;
    if (description.length > 4000) throw Error('Shorten the localized description to include the required EULA');
    if (description !== existing) await request(`/appStoreVersionLocalizations/${row.id}`, {method:'PATCH',body:JSON.stringify({data:{type:'appStoreVersionLocalizations',id:row.id,attributes:{description}}})});
    const observed = (await request(`/appStoreVersionLocalizations/${row.id}`)).data;
    if (observed?.attributes?.description !== description) throw Error('Localized EULA metadata was not confirmed');
  }
}
module.exports = {EULA, PRIVACY, assertReviewItems, subscriptionReviewPlan, includeSubscriptions, updateSubscriptionLegalMetadata};
