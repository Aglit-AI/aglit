import type { ReactNode } from 'react';
import productIntro from './product-intro-copy.json';
import productCopy from '../../../types/src/product-copy.json';
import { productIntroHero } from './product-intro-assets';
import releasePolicy from '../billing/release-policy.json';

type Props = {
  variant?: 'marketing' | 'app';
  actions: ReactNode;
  preview?: ReactNode;
  details?: boolean;
};

/** Public product presentation only: no authentication, billing or native calls. */
export function ProductIntroduction({ variant = 'app', actions, preview, details = true }: Props) {
  return <div className="aglit-product-introduction">
    <section className="aglit-intro-hero" aria-label="About Aglit mini computers">
      <div className="aglit-intro-copy">
        {variant === 'marketing' ? <div className="aglit-intro-kicker">AGLIT / MINI COMPUTERS FOR AGENTS</div> : null}
        <h1 className="aglit-intro-title">
          {productCopy.headline.split(' ').slice(0, 2).join(' ')}{' '}
          <span>{productCopy.headline.split(' ').slice(2).join(' ')}</span>
        </h1>
        <p className="aglit-intro-description">{productIntro.description}</p>
        <div className="aglit-intro-actions">{actions}</div>
        {variant !== 'marketing' ? <div className="aglit-intro-personal"><p>{releasePolicy.paidAccessEnabled ? productIntro.personalPlanNotice : productIntro.freeReleaseNotice}</p><p>{productIntro.enterpriseLabel} <a href={`mailto:${productIntro.enterpriseEmail}`}>{productIntro.enterpriseEmail}</a>.</p></div> : null}
      </div>
      <div className="aglit-intro-visual">
        {preview ?? <figure className="aglit-intro-preview">
          <img src={productIntroHero.src} alt={productIntroHero.alt} width={productIntroHero.width} height={productIntroHero.height} className="aglit-intro-image" />
        </figure>}
      </div>
    </section>
    {details ? <div className="aglit-intro-details">
      <section className="aglit-intro-features" aria-label="What you can do">
        <article><h2>An agent with its own mini computer</h2><p>Open the desktop stream, follow the work, and take over when you need to.</p></article>
        <article><h2>Files you can open and use</h2><p>Open and edit the documents, code and data your assistant creates.</p></article>
        <article><h2>Your assistant in your pocket</h2><p>Switch computers, follow live work, reply and open results from mobile.</p></article>
      </section>
      <section className="aglit-intro-platforms" aria-label="Supported computers">
        <h2>{productIntro.platformTitle}</h2>
        <p>{productIntro.platformDescription}</p>
      </section>
    </div> : null}
  </div>;
}

export const productIntroductionButton = 'aglit-intro-button';
