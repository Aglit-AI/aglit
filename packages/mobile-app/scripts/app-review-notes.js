const releasePolicy = require('../../host-setup-shared/src/billing/release-policy.json');
const subscriptionCopy = require('../../host-setup-shared/src/ui/subscription-copy.json');
const PREVIOUS_APP_PURPOSE_REVIEW_NOTE =
  'Aglit is not monetizing access. The app lets people turn their own computers into devices they can remotely control.';
const RETIRED_PURPOSE_NOTES = [
  'Aglit creates remotely controlled AI mini computers. Accounts get 30 days free from creation; then full access requires an active subscription (ai.aglit.anywhere.monthly), US$4.99/month with localized pricing and one month free for eligible new subscribers. AI provider credits are separate. Close on the subscription page returns to a limited welcome screen without purchase or paid access; View subscription options reopens it. Restore Purchases, Switch Accounts, Manage or cancel subscription, Privacy Policy and Apple Standard EULA remain accessible. Submit the subscription version and group with this binary and a real purchase-screen review screenshot. Attach a screen recording showing Close, reopening, price/duration, restore and legal links to App Review Information.',
  `${subscriptionCopy.description} ${subscriptionCopy.aiCredits} The App Store auto-renewable subscription includes one month free for eligible new subscribers, then US$4.99 per month with localized store pricing. Included for accepted team members. The app supports restoring purchases and opening the store subscription settings to manage or cancel billing.`,
  'Aglit creates remotely controlled AI mini computers on Apple Silicon Macs, Windows 11, Android, iPhone and iPad. AI credits are not included. Accounts get 30 days free from creation, with no team bypass. Then an auto-renewable App Store subscription is required: US$4.99/month (localized), with one month free for eligible new subscribers. Restore Purchases is supported.',
  `${subscriptionCopy.description} ${subscriptionCopy.aiCredits} The App Store auto-renewable subscription includes one month free for eligible new subscribers, then US$4.99 per month with localized store pricing. ${subscriptionCopy.accountTrial} The app supports restoring purchases and opening the store subscription settings to manage or cancel billing.`,
  'Aglit lets people access their own computers and agents remotely. Anywhere Access uses an App Store auto-renewable subscription: one month free for eligible new subscribers, then US$4.99 per month with localized store pricing. Accepted team members can use Anywhere Access without a subscription. The app supports restoring purchases and opening the store subscription settings to manage or cancel billing.',
  'Aglit lets people access their own computers and agents remotely. Anywhere Access uses an App Store auto-renewable subscription: two weeks free for eligible new subscribers, then US$4.99 per month with localized store pricing. Accepted team members can use Anywhere Access without a subscription. The app supports restoring purchases and opening the store subscription settings to manage or cancel billing.',
  'Aglit lets people access their own computers and agents remotely. Anywhere Access uses an App Store auto-renewable subscription: one month free for eligible new subscribers, then US$7.99 per month with localized store pricing. Accepted team members can use Anywhere Access without a subscription. The app supports restoring purchases and opening the store subscription settings to manage or cancel billing.',
  `${PREVIOUS_APP_PURPOSE_REVIEW_NOTE} We plan to soon open this up to anyone, allowing them to turn their own computer into a remote employee for free. Monetization will be added at a later time.`,
  PREVIOUS_APP_PURPOSE_REVIEW_NOTE,
  'Aglit is not monetizing access at this time. People install Aglit on their own computers so they can remotely control those computers with AI. We plan to open this up to anyone for free, with monetization added at a later time.',
  'Aglit is currently free and does not monetize access. We plan to soon open it up to anyone so they can turn their own computer into a remote employee for free. Monetization will be added at a later time.',
];
// Keep room for Apple's existing reviewer instructions; UI marketing copy can grow.
const PAID_APP_PURPOSE_REVIEW_NOTE =
  `Aglit creates remotely controlled AI mini computers. ${subscriptionCopy.description} ${subscriptionCopy.accountTrial} Existing account trial expirations and verified paid access are preserved. ${subscriptionCopy.enterprise} ${subscriptionCopy.aiCredits} The App Store auto-renewable subscription (ai.aglit.anywhere.monthly) is separate from the account trial: eligible new subscribers receive one month free, then US$4.99/month in the US, with localized store pricing. It renews monthly unless cancelled in App Store subscription settings. Plans open only when requested; Back to app returns to the app without purchasing or blocking free personal use. Restore Purchases, Switch Accounts, Manage or cancel subscription, Privacy Policy and Apple Standard EULA remain accessible. Submit the subscription version and group with this binary and a real purchase-screen review screenshot. Attach a screen recording showing Back to app, reopening, price/duration, restore and legal links to App Review Information.`;

const FREE_APP_PURPOSE_REVIEW_NOTE = 'Aglit creates remotely controlled AI mini computers. This release is free for personal use, including Anywhere Access. No purchase or subscription is required, and it has no paid trial, checkout or paywall. The bundled release policy disables new purchases; existing purchase implementations and product records are dormant. Existing subscriptions are not canceled automatically; users can manage them in their store account. Enterprise use requires a license: support@aglit.ai. AI provider credits and optional third-party services are separate. Privacy Policy and Apple Standard EULA links remain available. Submit this free binary as an app-only review with no dormant In-App Purchase products.';
const APP_PURPOSE_REVIEW_NOTE = releasePolicy.paidAccessEnabled ? PAID_APP_PURPOSE_REVIEW_NOTE : FREE_APP_PURPOSE_REVIEW_NOTE;
RETIRED_PURPOSE_NOTES.push(PAID_APP_PURPOSE_REVIEW_NOTE, FREE_APP_PURPOSE_REVIEW_NOTE);

function mergeAppReviewNotes(existingNotes, additionalNotes = '') {
  const existing = typeof existingNotes === 'string' ? existingNotes.trim() : '';
  let notes = existing.split(APP_PURPOSE_REVIEW_NOTE).join('');
  for (const retired of RETIRED_PURPOSE_NOTES) notes = notes.split(retired).join('');
  notes = notes.trim();
  const addition = typeof additionalNotes === 'string' ? additionalNotes.trim() : '';
  const merged = [
    APP_PURPOSE_REVIEW_NOTE,
    addition && !notes.includes(addition) ? addition : '',
    notes,
  ]
    .filter(Boolean)
    .join('\n\n');
  if (merged.length > 4000) {
    throw new Error(
      'App review notes exceed 4000 characters; preserve reviewer instructions and shorten them before submission.'
    );
  }
  return merged;
}

async function updateAppReviewNotes(
  request,
  token,
  versionId,
  additionalNotes = process.env.IOS_APP_REVIEW_NOTE || ''
) {
  const response = await request(token, `/appStoreVersions/${versionId}/appStoreReviewDetail`);
  const detail = response.data;
  const notes = mergeAppReviewNotes(detail?.attributes?.notes, additionalNotes);
  if (detail?.id && notes === detail.attributes?.notes) return;
  await request(
    token,
    detail?.id ? `/appStoreReviewDetails/${detail.id}` : '/appStoreReviewDetails',
    {
      method: detail?.id ? 'PATCH' : 'POST',
      body: JSON.stringify({
        data: {
          type: 'appStoreReviewDetails',
          ...(detail?.id ? { id: detail.id } : {}),
          attributes: { notes },
          ...(!detail?.id
            ? {
                relationships: {
                  appStoreVersion: { data: { type: 'appStoreVersions', id: versionId } },
                },
              }
            : {}),
        },
      }),
    }
  );
}

module.exports = { APP_PURPOSE_REVIEW_NOTE, mergeAppReviewNotes, updateAppReviewNotes };
