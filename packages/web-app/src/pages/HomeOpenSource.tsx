import { Link } from 'react-router-dom';
import { AGLIT_SOURCE_REPO_URL } from '@aglit-ai/types';

import { SocialBrandIcon } from '../components/Footer';
import { showOpenSource } from '../content/openSource';
import { useTypedTranslation } from '../i18n';

const card = 'flex min-w-0 flex-col items-start gap-2 rounded-2xl border border-black/10 bg-white p-6';
const textLink = 'text-sm font-semibold underline underline-offset-4';
const licenseUrl = (path: string) => `${AGLIT_SOURCE_REPO_URL}/blob/master/${path}`;

/** What is open, under which license, and how to run it yourself. Matches the README license table. */
export function HomeOpenSource() {
  const { t } = useTypedTranslation();
  if (!showOpenSource) return null;
  const licenses = [
    { name: 'Aglit License', path: 'LICENSE', title: t('webApp.openSource.coreTitle'), body: t('webApp.openSource.coreBody') },
    { name: 'Apache-2.0', path: 'packages/cli/LICENSE', title: t('webApp.openSource.clientsTitle'), body: t('webApp.openSource.clientsBody') },
    { name: 'Aglit Enterprise License', path: 'ee/LICENSE', title: t('webApp.openSource.teamTitle'), body: t('webApp.openSource.teamBody') },
  ];
  return (
    <section id="open-source" aria-labelledby="open-source-title" className="w-full max-w-6xl px-4 pb-10 pt-10 sm:px-6">
      <h2 id="open-source-title" className="home-try-title">{t('webApp.openSource.title')}</h2>
      <p className="mb-7 mt-3 max-w-xl text-neutral-600">{t('webApp.openSource.intro')}</p>
      <div className="grid gap-4 md:grid-cols-3">
        {licenses.map(license => (
          <div key={license.path} className={card}>
            <h3 className="text-xl font-semibold tracking-tight">{license.title}</h3>
            <p className="text-neutral-600">{license.body}</p>
            <a href={licenseUrl(license.path)} target="_blank" rel="noopener noreferrer" className={`mt-auto pt-2 ${textLink}`}>{license.name}</a>
          </div>
        ))}
        <div className={`${card} md:col-span-3 md:p-8`}>
          <h3 className="text-2xl font-semibold tracking-tight">{t('webApp.openSource.selfHostTitle')}</h3>
          <p className="max-w-3xl text-neutral-600">{t('webApp.openSource.selfHostBody')}</p>
          <p id="open-source-pricing" className="max-w-3xl text-neutral-600">{t('webApp.openSource.pricing')}</p>
          <div className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-3">
            <a href={AGLIT_SOURCE_REPO_URL} target="_blank" rel="noopener noreferrer" className="home-hero-action-button">
              <SocialBrandIcon linkKey="github" />
              {t('webApp.openSource.viewSource')}
            </a>
            <Link to="/docs/#self-host-on-your-tailnet" className={textLink}>{t('webApp.openSource.selfHostLink')}</Link>
          </div>
        </div>
      </div>
    </section>
  );
}
