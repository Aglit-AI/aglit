import { HomeHeroInstallCommand, SetupDownloadLink } from '../components/HomeHeroActions';
import { cliSetup } from '../content/marketingSeo';
import { useTypedTranslation } from '../i18n';
import { HomeHeroTerrain } from './HomeHeroTerrain';
import './HomeLowerSections.css';

export function HomeClosing({ onRequestDemo }: { onRequestDemo: () => void }) {
  const { t } = useTypedTranslation();
  return (
    <section id="try-aglit" className="home-lower home-closing" aria-labelledby="try-aglit-intro">
      <p id="try-aglit-intro">{t('webApp.homeClosing.intro')}</p>
      <HomeHeroInstallCommand />
      <SetupDownloadLink surface="home_closing" />
      <a href={cliSetup.href}>{t('webApp.homeClosing.guide')}</a>
      <div id="request-a-demo" className="home-closing-demo">
        <h3 id="enterprise-solutions">{t('webApp.homeClosing.demoTitle')}</h3>
        <p>{t('webApp.homeClosing.demoBody')}</p>
        <button type="button" className="home-hero-action-button" onClick={onRequestDemo}>{t('webApp.homeClosing.demoAction')}</button>
      </div>
      <HomeHeroTerrain />
    </section>
  );
}
