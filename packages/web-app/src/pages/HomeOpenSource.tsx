import { Link } from 'react-router-dom';
import { AGLIT_SOURCE_REPO_URL } from '@aglit-ai/types';

import { SocialBrandIcon } from '../components/Footer';
import { showOpenSource } from '../content/openSource';
import { useTypedTranslation } from '../i18n';
import './HomeLowerSections.css';

const licenseUrl = (path: string) => `${AGLIT_SOURCE_REPO_URL}/blob/master/${path}`;

/** What is open, under which license, and how to run it yourself. Matches the README license table. */
export function HomeOpenSource() {
  const { t } = useTypedTranslation();
  if (!showOpenSource) return null;
  const licenses = [
    { name: 'AGPL-3.0-only', path: 'LICENSE', folders: 'packages/', title: t('webApp.openSource.coreTitle'), body: t('webApp.openSource.coreBody') },
    { name: 'Apache-2.0', path: 'packages/cli/LICENSE', folders: 'packages/{cli, sdk, types, crypto, public-api-client}', title: t('webApp.openSource.clientsTitle'), body: t('webApp.openSource.clientsBody') },
    { name: 'Aglit Enterprise License', path: 'ee/LICENSE', folders: 'ee/', title: t('webApp.openSource.teamTitle'), body: t('webApp.openSource.teamBody') },
  ];
  return (
    <section id="open-source" className="home-lower home-source" aria-labelledby="open-source-title">
      <header className="home-lower-heading">
        <h2 id="open-source-title">{t('webApp.openSource.title')}</h2>
        <p>{t('webApp.openSource.intro')}</p>
        <a href={AGLIT_SOURCE_REPO_URL} target="_blank" rel="noopener noreferrer" className="home-hero-action-button">
          <SocialBrandIcon linkKey="github" />
          {t('webApp.openSource.viewSource')}
        </a>
      </header>
      <ul className="home-source-licenses">
        {licenses.map(license => (
          <li key={license.path}>
            <h3>{license.title}</h3>
            <code>{license.folders}</code>
            <p>{license.body}</p>
            <a href={licenseUrl(license.path)} target="_blank" rel="noopener noreferrer">{license.name}</a>
          </li>
        ))}
      </ul>
      <div className="home-source-host">
        <div>
          <h3>{t('webApp.openSource.selfHostTitle')}</h3>
          <p>{t('webApp.openSource.selfHostBody')}</p>
          <p>{t('webApp.homeSelfHostPreview')}</p>
          <Link to="/docs/#self-host-on-your-tailnet">{t('webApp.openSource.selfHostLink')}</Link>
        </div>
        <pre tabIndex={0} role="region" aria-label={t('webApp.homeSelfHostCommands')}><code>{'aglit server init local\naglit server validate local\naglit server start local'}</code></pre>
      </div>
    </section>
  );
}
