import { useCallback, useRef, useState } from 'react';
import { ProductIntroduction, productIntroductionButton } from '../../../../host-setup-shared/src/ui/ProductIntroduction';
import { SharedSubscriptionSettings } from './SharedSubscriptionSettings';
import { ProPlanOverview } from './ProPlanOverview';
import '../../../../host-setup-shared/src/ui/product-introduction.css';
import './subscription-introduction.css';
import subscriptionCopy from '../../../../host-setup-shared/src/ui/subscription-copy.json';
import releasePolicy from '../../../../host-setup-shared/src/billing/release-policy.json';

/** The existing Settings dialog remains the owner of workspace dismissal. */
export function SubscriptionIntroduction(props: Parameters<typeof SharedSubscriptionSettings>[0]) {
  return <div className="space-y-5">
    <ProPlanOverview />
    {releasePolicy.paidAccessEnabled ? <PaidSubscriptionIntroduction {...props} /> : <SharedSubscriptionSettings {...props} />}
  </div>;
}

function PaidSubscriptionIntroduction(props: Parameters<typeof SharedSubscriptionSettings>[0]) {
  const [showPlans, setShowPlans] = useState(false);
  const [openedPlans, setOpenedPlans] = useState(false);
  // Back invalidates consent to start a store sheet synchronously, even if a
  // previous access refresh resolves before React commits the hidden view.
  // Keeping the coordinator mounted lets an already-started transaction finish
  // server verification under its unchanged account scope.
  const navigation = useRef({ visible: false, generation: 0 });
  const checkoutIntent = useCallback(() => navigation.current.visible ? navigation.current.generation : null, []);
  const openPlans = () => {
    navigation.current = { visible: true, generation: navigation.current.generation + 1 };
    setOpenedPlans(true); setShowPlans(true);
  };
  const backToWelcome = () => {
    navigation.current = { visible: false, generation: navigation.current.generation + 1 };
    setShowPlans(false);
  };
  return <div className="aglit-subscription-introduction">
    <div hidden={showPlans} aria-hidden={showPlans}>
      <ProductIntroduction actions={<div className="space-y-3"><button type="button" className={productIntroductionButton} onClick={openPlans}>View Pro plans</button><p className="max-w-prose text-xs leading-5 text-neutral-600">{subscriptionCopy.requiredAccess}</p></div>} />
    </div>
    {openedPlans ? <div hidden={!showPlans} aria-hidden={!showPlans}>
      <div className="space-y-4">
        <div className="sticky top-0 z-10 bg-white py-1"><button type="button" aria-label="Back to Pro overview" className="inline-flex h-11 w-11 items-center justify-center rounded-full text-2xl text-neutral-800 hover:bg-neutral-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-neutral-950" onClick={backToWelcome}><span aria-hidden="true">‹</span></button></div>
        <SharedSubscriptionSettings {...props} checkoutIntent={checkoutIntent} />
      </div>
    </div> : null}
  </div>;
}
