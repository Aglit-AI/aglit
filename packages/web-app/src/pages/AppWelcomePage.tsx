import { useEffect } from 'react';
import { ProductIntroduction, productIntroductionButton } from '../../../host-setup-shared/src/ui/ProductIntroduction';
import { HomeHeroDepth } from './HomeHeroDepth';
import '../../../host-setup-shared/src/ui/product-introduction.css';

type WelcomeMessage = { type: 'aglit:welcome-ready' | 'aglit:view-plans' | 'aglit:continue-setup' };
function send(message: WelcomeMessage) {
  const native = (window as Window & { ReactNativeWebView?: { postMessage(value: string): void } }).ReactNativeWebView;
  if (native) native.postMessage(JSON.stringify(message));
  // These fixed public presentation intents carry no credentials, URLs or purchase data.
  else if (window.parent !== window) window.parent.postMessage(message, '*');
}

/** Deliberately does not mount HomePage's account, OAuth or checkout hooks. */
export default function AppWelcomePage() {
  const query = new URLSearchParams(window.location.search);
  const platform = query.get('platform');
  const setup = query.get('intent') === 'setup';
  const allowed = (platform === 'mobile' || platform === 'desktop') && (!setup || platform === 'desktop');
  useEffect(() => { if (allowed) send({ type: 'aglit:welcome-ready' }); }, [allowed]);
  if (!allowed) return <main className="min-h-screen bg-white p-8 text-neutral-950"><h1 className="text-2xl font-semibold">Open Aglit to get started</h1></main>;
  return <main className="home-page home-redesign min-h-screen overflow-x-hidden bg-white text-neutral-950">
    <ProductIntroduction preview={<HomeHeroDepth />} actions={<button type="button" className={productIntroductionButton} onClick={() => send({ type: setup ? 'aglit:continue-setup' : 'aglit:view-plans' })}>{setup ? 'Continue setup' : 'View plans'}</button>} />
  </main>;
}
