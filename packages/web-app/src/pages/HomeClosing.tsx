import { useRef } from 'react';

import { useTypedTranslation } from '../i18n';
import { useHomeArrival } from './HomeArrival';
import { HomeHeroTerrain } from './HomeHeroTerrain';
import './HomeLowerSections.css';

/** The demo request, over the hero's terrain. The install command stays in the hero only. */
export function HomeClosing({ onRequestDemo }: { onRequestDemo: () => void }) {
  const { t } = useTypedTranslation();
  const section = useRef<HTMLElement>(null);
  useHomeArrival(section);
  return (
    <section ref={section} id="request-a-demo" className="home-lower home-closing" aria-labelledby="enterprise-solutions">
      <div className="home-closing-demo" data-arrives>
        <h2 id="enterprise-solutions">{t('webApp.homeClosing.demoTitle')}</h2>
        <p>{t('webApp.homeClosing.demoBody')}</p>
        <button type="button" className="home-hero-action-button" onClick={onRequestDemo}>{t('webApp.homeClosing.demoAction')}</button>
      </div>
      <HomeHeroTerrain />
    </section>
  );
}
