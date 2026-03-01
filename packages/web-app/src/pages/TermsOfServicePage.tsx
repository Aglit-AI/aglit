import { useEffect } from 'react';
import { Link, useLocation } from 'react-router-dom';

import { useTypedTranslation } from '../i18n';

export function TermsOfServicePage(): React.JSX.Element {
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
    <div className="min-h-screen overflow-y-auto bg-slate-950 bg-gradient-to-br from-slate-950 via-slate-900/70 to-slate-950 text-blue-100">
      <div className="mx-auto flex min-h-screen w-full max-w-5xl flex-col px-4 py-10 sm:px-6 lg:px-8">
        <header className="mb-10">
          <div className="flex flex-wrap items-center justify-between gap-4">
            {!isMobileClient && (
              <Link
                to="/"
                className="inline-flex items-center gap-2 text-sm font-semibold text-blue-300/80 transition-colors hover:text-cyan-300"
              >
                <span aria-hidden="true">←</span> {t('webApp.legal.terms.backToAglit')}
              </Link>
            )}
            <p className="text-sm text-blue-200/60">
              {t('webApp.legal.terms.lastUpdated', { date: lastUpdated })}
            </p>
          </div>
          <h1 className="mt-6 text-4xl font-semibold tracking-tight text-white sm:text-5xl">
            {t('webApp.legal.terms.title')}
          </h1>
          <p className="mt-4 max-w-3xl text-lg text-blue-200/80">
            {t('webApp.legal.terms.subtitle')}
          </p>
        </header>

        <main className="space-y-10 rounded-3xl border border-blue-400/20 bg-slate-900/60 p-6 shadow-[0_0_80px_rgba(59,130,246,0.12)] backdrop-blur">
          <section className="space-y-4">
            <h2 className="text-2xl font-semibold text-white">
              {t('webApp.legal.terms.sections.acceptance.title')}
            </h2>
            <p className="text-blue-200/80">{t('webApp.legal.terms.sections.acceptance.body')}</p>
          </section>

          <section className="space-y-4 rounded-2xl border border-red-400/30 bg-red-500/10 p-6">
            <h2 className="text-2xl font-semibold text-red-200">
              {t('webApp.legal.terms.sections.criticalWarnings.title')}
            </h2>
            <p className="text-blue-100/90">
              {t('webApp.legal.terms.sections.criticalWarnings.intro')}
            </p>
            <ul className="ml-4 list-disc space-y-2 text-blue-100/80">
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
            <h2 className="text-2xl font-semibold text-white">
              {t('webApp.legal.terms.sections.disclaimer.title')}
            </h2>
            <p className="text-blue-200/80">{t('webApp.legal.terms.sections.disclaimer.body')}</p>
          </section>

          <section className="space-y-4">
            <h2 className="text-2xl font-semibold text-white">
              {t('webApp.legal.terms.sections.limitation.title')}
            </h2>
            <p className="text-blue-200/80">{t('webApp.legal.terms.sections.limitation.body')}</p>
          </section>

          <section className="space-y-4">
            <h2 className="text-2xl font-semibold text-white">
              {t('webApp.legal.terms.sections.responsibilities.title')}
            </h2>
            <p className="text-blue-200/80">
              {t('webApp.legal.terms.sections.responsibilities.intro')}
            </p>
            <ul className="ml-4 list-disc space-y-2 text-blue-100/80">
              <li>{t('webApp.legal.terms.sections.responsibilities.items.backups')}</li>
              <li>{t('webApp.legal.terms.sections.responsibilities.items.monitorActions')}</li>
              <li>{t('webApp.legal.terms.sections.responsibilities.items.providerCredits')}</li>
              <li>{t('webApp.legal.terms.sections.responsibilities.items.safeguardSecrets')}</li>
              <li>{t('webApp.legal.terms.sections.responsibilities.items.complyLaws')}</li>
            </ul>
          </section>

          <section className="space-y-4">
            <h2 className="text-2xl font-semibold text-white">
              {t('webApp.legal.terms.sections.indemnification.title')}
            </h2>
            <p className="text-blue-200/80">
              {t('webApp.legal.terms.sections.indemnification.body')}
            </p>
          </section>

          <section className="space-y-4">
            <h2 className="text-2xl font-semibold text-white">
              {t('webApp.legal.terms.sections.termination.title')}
            </h2>
            <p className="text-blue-200/80">{t('webApp.legal.terms.sections.termination.body')}</p>
          </section>

          <section className="space-y-4">
            <h2 className="text-2xl font-semibold text-white">
              {t('webApp.legal.terms.sections.changes.title')}
            </h2>
            <p className="text-blue-200/80">{t('webApp.legal.terms.sections.changes.body')}</p>
          </section>

          <section className="space-y-4">
            <h2 className="text-2xl font-semibold text-white">
              {t('webApp.legal.terms.sections.dataUsage.title')}
            </h2>
            <p className="text-blue-200/80">{t('webApp.legal.terms.sections.dataUsage.intro')}</p>
            <ul className="ml-4 list-disc space-y-2 text-blue-100/80">
              <li>{t('webApp.legal.terms.sections.dataUsage.items.anonymizedData')}</li>
              <li>{t('webApp.legal.terms.sections.dataUsage.items.patterns')}</li>
              <li>{t('webApp.legal.terms.sections.dataUsage.items.conversationProcessing')}</li>
            </ul>
            <p className="mt-4 text-blue-200/80">
              {t('webApp.legal.terms.sections.dataUsage.optOut')}
            </p>
          </section>

          <section className="space-y-4">
            <h2 className="text-2xl font-semibold text-white">
              {t('webApp.legal.terms.sections.governingLaw.title')}
            </h2>
            <p className="text-blue-200/80">{t('webApp.legal.terms.sections.governingLaw.body')}</p>
          </section>

          <section className="space-y-4">
            <h2 className="text-2xl font-semibold text-white">
              {t('webApp.legal.terms.sections.contact.title')}
            </h2>
            <p className="text-blue-200/80">
              {t('webApp.legal.terms.sections.contact.prefix')}{' '}
              <a
                href="mailto:legal@aglit.ai"
                className="font-semibold text-cyan-300 hover:text-cyan-200"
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
