import { useEffect } from 'react';
import { Link, useLocation } from 'react-router-dom';

import { useTypedTranslation } from '../i18n';

export function PrivacyPolicyPage(): React.JSX.Element {
  const { t } = useTypedTranslation();
  const lastUpdated = new Date().toLocaleDateString();
  const location = useLocation();
  const params = new URLSearchParams(location.search);
  const isMobileClient = params.get('client') === 'mobile';

  // Enable body scrolling for this page (overrides global overflow:hidden)
  useEffect(() => {
    document.body.style.overflow = 'auto';
    return () => {
      document.body.style.overflow = '';
    };
  }, []);

  return (
    <div className="min-h-screen overflow-y-auto bg-[var(--aglit-color-canvas)] font-sans text-[var(--aglit-color-text)]">
      <div className="mx-auto flex min-h-screen w-full max-w-3xl flex-col px-4 py-10 sm:px-6 lg:px-8">
        <header className="mb-10">
          <div className="flex flex-wrap items-center justify-between gap-4">
            {!isMobileClient && (
              <Link
                to="/"
                className="inline-flex items-center gap-2 text-sm font-semibold text-[var(--aglit-color-text)] transition-colors hover:text-[var(--aglit-color-text)]"
              >
                <span aria-hidden="true">←</span> {t('webApp.legal.privacy.backToAglit')}
              </Link>
            )}
            <p className="text-sm text-[var(--aglit-color-secondary)]">
              {t('webApp.legal.privacy.lastUpdated', { date: lastUpdated })}
            </p>
          </div>
          <h1 className="mt-6 text-4xl font-semibold tracking-tight text-[var(--aglit-color-text)] sm:text-5xl">
            {t('webApp.legal.privacy.title')}
          </h1>
          <p className="mt-4 max-w-3xl text-lg text-[var(--aglit-color-secondary)]">
            {t('webApp.legal.privacy.subtitle')}
          </p>
        </header>

        <main className="space-y-10 border-t border-[var(--aglit-color-border)] pt-8">
          <section className="space-y-4" data-analytics-section="information_we_collect">
            <h2 className="text-2xl font-semibold text-[var(--aglit-color-text)]">
              {t('webApp.legal.privacy.sections.collect.title')}
            </h2>
            <p className="text-[var(--aglit-color-secondary)]">{t('webApp.legal.privacy.sections.collect.intro')}</p>
            <ul className="ml-4 list-disc space-y-2 text-[var(--aglit-color-secondary)]">
              <li>{t('webApp.legal.privacy.sections.collect.items.usageData')}</li>
              <li>{t('webApp.legal.privacy.sections.collect.items.systemInfo')}</li>
              <li>{t('webApp.legal.privacy.sections.collect.items.agentActivities')}</li>
              <li>{t('webApp.legal.privacy.sections.collect.items.browserData')}</li>
              <li>{t('webApp.legal.privacy.sections.collect.items.errorReports')}</li>
            </ul>
          </section>

          <section className="space-y-4" data-analytics-section="how_we_use_data">
            <h2 className="text-2xl font-semibold text-[var(--aglit-color-text)]">
              {t('webApp.legal.privacy.sections.useData.title')}
            </h2>
            <p className="text-[var(--aglit-color-secondary)]">{t('webApp.legal.privacy.sections.useData.intro')}</p>
            <ul className="ml-4 list-disc space-y-2 text-[var(--aglit-color-secondary)]">
              <li>{t('webApp.legal.privacy.sections.useData.items.reliability')}</li>
              <li>{t('webApp.legal.privacy.sections.useData.items.trainAgents')}</li>
              <li>{t('webApp.legal.privacy.sections.useData.items.personalize')}</li>
              <li>{t('webApp.legal.privacy.sections.useData.items.security')}</li>
              <li>{t('webApp.legal.privacy.sections.useData.items.communications')}</li>
            </ul>
          </section>

          <section className="space-y-4" data-analytics-section="data_sharing">
            <h2 className="text-2xl font-semibold text-[var(--aglit-color-text)]">
              {t('webApp.legal.privacy.sections.sharing.title')}
            </h2>
            <p className="text-[var(--aglit-color-secondary)]">{t('webApp.legal.privacy.sections.sharing.intro')}</p>
            <ul className="ml-4 list-disc space-y-2 text-[var(--aglit-color-secondary)]">
              <li>{t('webApp.legal.privacy.sections.sharing.items.modelProviders')}</li>
              <li>{t('webApp.legal.privacy.sections.sharing.items.vendors')}</li>
              <li>{t('webApp.legal.privacy.sections.sharing.items.lawEnforcement')}</li>
              <li>{t('webApp.legal.privacy.sections.sharing.items.consent')}</li>
            </ul>
          </section>

          <section className="space-y-4" data-analytics-section="analytics_and_cookies">
            <h2 className="text-2xl font-semibold text-[var(--aglit-color-text)]">
              {t('webApp.legal.privacy.sections.analytics.title')}
            </h2>
            <p className="text-[var(--aglit-color-secondary)]">{t('webApp.legal.privacy.sections.analytics.intro')}</p>

            <div className="mt-4 space-y-4">
              <div>
                <h3 className="text-lg font-medium text-[var(--aglit-color-text)]">
                  {t('webApp.legal.privacy.sections.analytics.googleTitle')}
                </h3>
                <p className="mt-1 text-[var(--aglit-color-secondary)]">
                  {t('webApp.legal.privacy.sections.analytics.googleBody')}
                </p>
                <p className="mt-2 text-[var(--aglit-color-secondary)]">
                  {t('webApp.legal.privacy.sections.analytics.learnMorePrefix')}{' '}
                  <a
                    href="https://policies.google.com/privacy"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="font-semibold text-[var(--aglit-color-text)] underline underline-offset-4 hover:text-[var(--aglit-color-secondary)]"
                  >
                    {t('webApp.legal.privacy.sections.analytics.googlePolicy')}
                  </a>
                  {t('webApp.legal.privacy.sections.analytics.learnMoreMiddle')}{' '}
                  <a
                    href="https://tools.google.com/dlpage/gaoptout"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="font-semibold text-[var(--aglit-color-text)] underline underline-offset-4 hover:text-[var(--aglit-color-secondary)]"
                  >
                    {t('webApp.legal.privacy.sections.analytics.optOutAddon')}
                  </a>
                  {t('webApp.legal.privacy.sections.analytics.learnMoreSuffix')}
                </p>
              </div>
            </div>

            <p className="mt-4 text-[var(--aglit-color-secondary)]">
              <strong className="text-[var(--aglit-color-text)]">
                {t('webApp.legal.privacy.sections.analytics.identityHandlingLabel')}
              </strong>{' '}
              {t('webApp.legal.privacy.sections.analytics.identityHandlingBody')}
            </p>

            <p className="mt-4 text-[var(--aglit-color-secondary)]">
              <strong className="text-[var(--aglit-color-text)]">
                {t('webApp.legal.privacy.sections.analytics.yourConsentLabel')}
              </strong>
            </p>
            <ul className="ml-4 list-disc space-y-2 text-[var(--aglit-color-secondary)]">
              <li>
                <strong className="text-[var(--aglit-color-text)]">
                  {t('webApp.legal.privacy.sections.analytics.websiteLabel')}
                </strong>{' '}
                {t('webApp.legal.privacy.sections.analytics.websiteBody')}
              </li>
              <li>
                <strong className="text-[var(--aglit-color-text)]">
                  {t('webApp.legal.privacy.sections.analytics.desktopLabel')}
                </strong>{' '}
                {t('webApp.legal.privacy.sections.analytics.desktopBody')}
              </li>
            </ul>
            <p className="mt-2 text-[var(--aglit-color-secondary)]">
              {t('webApp.legal.privacy.sections.analytics.preferencesBody')}
            </p>
          </section>

          <section className="space-y-4" data-analytics-section="choices_and_rights">
            <h2 className="text-2xl font-semibold text-[var(--aglit-color-text)]">
              {t('webApp.legal.privacy.sections.rights.title')}
            </h2>
            <p className="text-[var(--aglit-color-secondary)]">{t('webApp.legal.privacy.sections.rights.intro')}</p>
            <ul className="ml-4 list-disc space-y-2 text-[var(--aglit-color-secondary)]">
              <li>
                <strong className="text-[var(--aglit-color-text)]">
                  {t('webApp.legal.privacy.sections.rights.items.accessLabel')}
                </strong>{' '}
                {t('webApp.legal.privacy.sections.rights.items.accessBody')}
              </li>
              <li>
                <strong className="text-[var(--aglit-color-text)]">
                  {t('webApp.legal.privacy.sections.rights.items.rectificationLabel')}
                </strong>{' '}
                {t('webApp.legal.privacy.sections.rights.items.rectificationBody')}
              </li>
              <li>
                <strong className="text-[var(--aglit-color-text)]">
                  {t('webApp.legal.privacy.sections.rights.items.erasureLabel')}
                </strong>{' '}
                {t('webApp.legal.privacy.sections.rights.items.erasureBody')}
              </li>
              <li>
                <strong className="text-[var(--aglit-color-text)]">
                  {t('webApp.legal.privacy.sections.rights.items.restrictLabel')}
                </strong>{' '}
                {t('webApp.legal.privacy.sections.rights.items.restrictBody')}
              </li>
              <li>
                <strong className="text-[var(--aglit-color-text)]">
                  {t('webApp.legal.privacy.sections.rights.items.portabilityLabel')}
                </strong>{' '}
                {t('webApp.legal.privacy.sections.rights.items.portabilityBody')}
              </li>
              <li>
                <strong className="text-[var(--aglit-color-text)]">
                  {t('webApp.legal.privacy.sections.rights.items.objectLabel')}
                </strong>{' '}
                {t('webApp.legal.privacy.sections.rights.items.objectBody')}
              </li>
              <li>
                <strong className="text-[var(--aglit-color-text)]">
                  {t('webApp.legal.privacy.sections.rights.items.withdrawLabel')}
                </strong>{' '}
                {t('webApp.legal.privacy.sections.rights.items.withdrawBody')}
              </li>
            </ul>
            <p className="mt-4 text-[var(--aglit-color-secondary)]">
              {t('webApp.legal.privacy.sections.rights.contactPrefix')}{' '}
              <a
                href="mailto:legal@aglit.ai"
                className="font-semibold text-[var(--aglit-color-text)] underline underline-offset-4 hover:text-[var(--aglit-color-secondary)]"
              >
                legal@aglit.ai
              </a>
              {t('webApp.legal.privacy.sections.rights.contactSuffix')}
            </p>
          </section>

          <section className="space-y-4" data-analytics-section="data_security">
            <h2 className="text-2xl font-semibold text-[var(--aglit-color-text)]">
              {t('webApp.legal.privacy.sections.security.title')}
            </h2>
            <p className="text-[var(--aglit-color-secondary)]">{t('webApp.legal.privacy.sections.security.body')}</p>
          </section>

          <section className="space-y-4" data-analytics-section="data_retention">
            <h2 className="text-2xl font-semibold text-[var(--aglit-color-text)]">
              {t('webApp.legal.privacy.sections.retention.title')}
            </h2>
            <p className="text-[var(--aglit-color-secondary)]">{t('webApp.legal.privacy.sections.retention.body')}</p>
          </section>

          <section className="space-y-4" data-analytics-section="policy_changes">
            <h2 className="text-2xl font-semibold text-[var(--aglit-color-text)]">
              {t('webApp.legal.privacy.sections.changes.title')}
            </h2>
            <p className="text-[var(--aglit-color-secondary)]">{t('webApp.legal.privacy.sections.changes.body')}</p>
          </section>

          <section className="space-y-4" data-analytics-section="contact_us">
            <h2 className="text-2xl font-semibold text-[var(--aglit-color-text)]">
              {t('webApp.legal.privacy.sections.contact.title')}
            </h2>
            <p className="text-[var(--aglit-color-secondary)]">
              {t('webApp.legal.privacy.sections.contact.prefix')}{' '}
              <a
                href="mailto:legal@aglit.ai"
                className="font-semibold text-[var(--aglit-color-text)] underline underline-offset-4 hover:text-[var(--aglit-color-secondary)]"
              >
                legal@aglit.ai
              </a>
              {t('webApp.legal.privacy.sections.contact.suffix')}
            </p>
          </section>
        </main>
      </div>
    </div>
  );
}
