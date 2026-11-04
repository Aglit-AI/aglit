import { SharedSubscriptionSettings } from './SharedSubscriptionSettings';

/** All surfaces share the same plan and checkout view. */
export function SubscriptionIntroduction(props: Parameters<typeof SharedSubscriptionSettings>[0]) {
  return <SharedSubscriptionSettings {...props} />;
}
