import { useEffect } from 'react';
import { Link, useLocation } from 'react-router-dom';

import aglitLicense from '../../../../LICENSE?raw';

import { useTypedTranslation } from '../i18n';

const termsVersion = '2026-12-14';

export function TermsOfServicePage(): React.JSX.Element {
  const { t } = useTypedTranslation();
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
                <span aria-hidden="true">←</span> {t('webApp.legal.terms.backToAglit')}
              </Link>
            )}
            <p className="text-sm text-[var(--aglit-color-secondary)]">
              {t('webApp.legal.terms.lastUpdated', { date: termsVersion })}
            </p>
          </div>
          <h1 className="mt-6 text-4xl font-semibold tracking-tight text-[var(--aglit-color-text)] sm:text-5xl">
            {t('webApp.legal.terms.title')}
          </h1>
          <p className="mt-4 max-w-3xl text-lg text-[var(--aglit-color-secondary)]">
            {t('webApp.legal.terms.subtitle')}
          </p>
        </header>

        <main className="space-y-10 border-t border-[var(--aglit-color-border)] pt-8">
          <section className="space-y-4">
            <h2 className="text-2xl font-semibold text-[var(--aglit-color-text)]">
              {t('webApp.legal.terms.sections.acceptance.title')}
            </h2>
            <p className="text-[var(--aglit-color-secondary)]">{t('webApp.legal.terms.sections.acceptance.body')}</p>
            <p lang="en" className="text-[var(--aglit-color-secondary)]">
              Aglit is not directed to children. You must be at least 13 and meet the minimum age
              required where you live, including 16 where required in the EU. If you are under the
              age of majority, you must have permission from a parent or legal guardian.
            </p>
            <p lang="en" className="text-[var(--aglit-color-secondary)]">
              To report an underage account, request its deletion or request a copy of your data,
              email <a className="underline" href="mailto:legal@aglit.ai">legal@aglit.ai</a>.
              Identify the account and your request. Do not send passwords, dates of birth or identity documents.
            </p>
          </section>

          {(['license', 'billing', 'automation'] as const).map(section => (
            <section key={section} id={section === 'license' ? 'aglit-license' : section} className="space-y-4">
              <h2 className="text-2xl font-semibold text-[var(--aglit-color-text)]">
                {t(`webApp.legal.terms.sections.${section}.title`)}
              </h2>
              <p className="text-[var(--aglit-color-secondary)]">{t(`webApp.legal.terms.sections.${section}.body`)}</p>
              {section === 'automation' && (
                <p lang="en" className="text-[var(--aglit-color-secondary)]">
                  When directing an agent to use a third-party site or app, follow its terms and
                  automation rules. Use only accounts and data you have permission to access.
                  Do not use agents to bypass access controls, impersonate others, send spam
                  or collect personal information unlawfully. Review actions that make purchases,
                  send messages or change another person’s data before authorizing them.
                  References to third-party products do not imply endorsement.
                </p>
              )}
              {section === 'license' && (
                <details>
                  <summary className="cursor-pointer font-semibold">
                    {t('webApp.legal.terms.sections.license.fullText')}
                  </summary>
                  <div lang="en" className="mt-4 whitespace-pre-line text-[var(--aglit-color-secondary)]">
                    {aglitLicense}
                  </div>
                </details>
              )}
            </section>
          ))}

          <section className="space-y-4 rounded-2xl border border-[var(--aglit-color-border)] bg-[var(--aglit-color-raised)] p-6">
            <h2 className="text-2xl font-semibold text-[var(--aglit-color-text)]">
              {t('webApp.legal.terms.sections.criticalWarnings.title')}
            </h2>
            <p className="text-[var(--aglit-color-text)]">
              {t('webApp.legal.terms.sections.criticalWarnings.intro')}
            </p>
            <ul className="ml-4 list-disc space-y-2 text-[var(--aglit-color-secondary)]">
              <li>
                {t('webApp.legal.terms.sections.criticalWarnings.items.unintendedConsequences')}
              </li>
              <li>{t('webApp.legal.terms.sections.criticalWarnings.items.modelProviderUsage')}</li>
              <li>{t('webApp.legal.terms.sections.criticalWarnings.items.systemAccess')}</li>
              <li>
                {t('webApp.legal.terms.sections.criticalWarnings.items.unpredictableOutputs')}
              </li>
              <li>{t('webApp.legal.terms.sections.criticalWarnings.items.assumeRisk')}</li>
              <li>{t('webApp.legal.terms.sections.criticalWarnings.items.noGuarantee')}</li>
            </ul>
          </section>

          <section className="space-y-4">
            <h2 className="text-2xl font-semibold text-[var(--aglit-color-text)]">
              {t('webApp.legal.terms.sections.disclaimer.title')}
            </h2>
            <p className="text-[var(--aglit-color-secondary)]">{t('webApp.legal.terms.sections.disclaimer.body')}</p>
          </section>

          <section className="space-y-4">
            <h2 className="text-2xl font-semibold text-[var(--aglit-color-text)]">
              {t('webApp.legal.terms.sections.limitation.title')}
            </h2>
            <p className="text-[var(--aglit-color-secondary)]">{t('webApp.legal.terms.sections.limitation.body')}</p>
            <p className="text-[var(--aglit-color-secondary)]">{t('webApp.legal.terms.sections.limitation.excludedDamages')}</p>
            <p className="text-[var(--aglit-color-secondary)]">{t('webApp.legal.terms.sections.limitation.aggregateLimit')}</p>
            <p className="text-[var(--aglit-color-secondary)]">{t('webApp.legal.terms.sections.limitation.applicability')}</p>
            <h3 className="text-lg font-semibold text-[var(--aglit-color-text)]">
              {t('webApp.legal.terms.sections.mandatoryRights.title')}
            </h3>
            <p className="text-[var(--aglit-color-secondary)]">{t('webApp.legal.terms.sections.mandatoryRights.body')}</p>
          </section>

          <section className="space-y-4">
            <h2 className="text-2xl font-semibold text-[var(--aglit-color-text)]">
              {t('webApp.legal.terms.sections.responsibilities.title')}
            </h2>
            <p className="text-[var(--aglit-color-secondary)]">
              {t('webApp.legal.terms.sections.responsibilities.intro')}
            </p>
            <ul className="ml-4 list-disc space-y-2 text-[var(--aglit-color-secondary)]">
              <li>{t('webApp.legal.terms.sections.responsibilities.items.backups')}</li>
              <li>{t('webApp.legal.terms.sections.responsibilities.items.monitorActions')}</li>
              <li>{t('webApp.legal.terms.sections.responsibilities.items.providerCredits')}</li>
              <li>{t('webApp.legal.terms.sections.responsibilities.items.safeguardSecrets')}</li>
              <li>{t('webApp.legal.terms.sections.responsibilities.items.complyLaws')}</li>
            </ul>
          </section>

          <section className="space-y-4">
            <h2 className="text-2xl font-semibold text-[var(--aglit-color-text)]">
              {t('webApp.legal.terms.sections.indemnification.title')}
            </h2>
            <p className="text-[var(--aglit-color-secondary)]">
              {t('webApp.legal.terms.sections.indemnification.body')}
            </p>
          </section>

          <section className="space-y-4">
            <h2 className="text-2xl font-semibold text-[var(--aglit-color-text)]">
              {t('webApp.legal.terms.sections.termination.title')}
            </h2>
            <p className="text-[var(--aglit-color-secondary)]">{t('webApp.legal.terms.sections.termination.body')}</p>
          </section>

          <section className="space-y-4">
            <h2 className="text-2xl font-semibold text-[var(--aglit-color-text)]">
              {t('webApp.legal.terms.sections.changes.title')}
            </h2>
            <p className="text-[var(--aglit-color-secondary)]">{t('webApp.legal.terms.sections.changes.body')}</p>
          </section>

          <section className="space-y-4">
            <h2 className="text-2xl font-semibold text-[var(--aglit-color-text)]">
              {t('webApp.legal.terms.sections.dataUsage.title')}
            </h2>
            <p lang="en" className="text-[var(--aglit-color-secondary)]">
              When you use a model provider, the service sends it the instructions and context
              needed to process your request. The provider’s terms and the settings of the account
              used for the request can affect retention and training. Check those settings before
              sharing sensitive information.
            </p>
            <p lang="en" className="text-[var(--aglit-color-secondary)]">
              For questions about data use or to object to processing, contact{' '}
              <a className="underline" href="mailto:legal@aglit.ai">legal@aglit.ai</a>.
              A request to Aglit does not change settings on a separate provider account.
            </p>
          </section>

          <section className="space-y-4">
            <h2 className="text-2xl font-semibold text-[var(--aglit-color-text)]">
              {t('webApp.legal.terms.sections.governingLaw.title')}
            </h2>
            <p className="text-[var(--aglit-color-secondary)]">{t('webApp.legal.terms.sections.governingLaw.body')}</p>
          </section>

          <section className="space-y-4">
            <h2 className="text-2xl font-semibold text-[var(--aglit-color-text)]">
              {t('webApp.legal.terms.sections.contact.title')}
            </h2>
            <p className="text-[var(--aglit-color-secondary)]">
              {t('webApp.legal.terms.sections.contact.prefix')}{' '}
              <a
                href="mailto:legal@aglit.ai"
                className="font-semibold text-[var(--aglit-color-text)] underline underline-offset-4 hover:text-[var(--aglit-color-secondary)]"
              >
                legal@aglit.ai
              </a>
              {t('webApp.legal.terms.sections.contact.suffix')}
            </p>
          </section>
        </main>
      </div>
    </div>
  );
}
