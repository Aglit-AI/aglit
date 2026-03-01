import { useEffect } from 'react';
import { Link } from 'react-router-dom';

import { useTypedTranslation } from '../i18n';

export function SecurityOverviewPage(): React.JSX.Element {
  const { t } = useTypedTranslation();
  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'auto';
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, []);

  return (
    <div className="min-h-screen overflow-y-auto bg-slate-950 bg-gradient-to-br from-slate-950 via-slate-900/70 to-slate-950 text-blue-100">
      <div className="mx-auto flex w-full max-w-5xl flex-col px-4 py-10 sm:px-6 lg:px-8">
        <header className="mb-10">
          <Link
            to="/"
            className="inline-flex items-center gap-2 text-sm font-semibold text-blue-300/80 transition-colors hover:text-cyan-300"
          >
            <span aria-hidden="true">←</span> {t('webApp.securityOverview.backToAglit')}
          </Link>
          <h1 className="mt-6 text-4xl font-semibold tracking-tight text-white sm:text-5xl">
            {t('webApp.securityOverview.title')}
          </h1>
          <p className="mt-4 max-w-3xl text-lg text-blue-200/80">
            {t('webApp.securityOverview.subtitle')}
          </p>
        </header>

        <main className="space-y-8 rounded-3xl border border-blue-400/20 bg-slate-900/60 p-6 shadow-[0_0_80px_rgba(59,130,246,0.12)] backdrop-blur">
          <section className="space-y-3" data-analytics-section="approval_first_execution">
            <h2 className="text-2xl font-semibold text-white">
              {t('webApp.securityOverview.sections.approvalFirst.title')}
            </h2>
            <p className="text-blue-200/80">
              {t('webApp.securityOverview.sections.approvalFirst.body')}
            </p>
            <ul className="ml-4 list-disc space-y-2 text-blue-100/85">
              <li>{t('webApp.securityOverview.sections.approvalFirst.items.highImpact')}</li>
              <li>{t('webApp.securityOverview.sections.approvalFirst.items.clearContext')}</li>
              <li>{t('webApp.securityOverview.sections.approvalFirst.items.overrideControls')}</li>
            </ul>
          </section>

          <section className="space-y-3" data-analytics-section="scoped_access_boundaries">
            <h2 className="text-2xl font-semibold text-white">
              {t('webApp.securityOverview.sections.scopedAccess.title')}
            </h2>
            <p className="text-blue-200/80">
              {t('webApp.securityOverview.sections.scopedAccess.body')}
            </p>
            <ul className="ml-4 list-disc space-y-2 text-blue-100/85">
              <li>{t('webApp.securityOverview.sections.scopedAccess.items.perTool')}</li>
              <li>{t('webApp.securityOverview.sections.scopedAccess.items.sessionIsolation')}</li>
              <li>{t('webApp.securityOverview.sections.scopedAccess.items.profileControls')}</li>
            </ul>
          </section>

          <section className="space-y-3" data-analytics-section="observability_and_review">
            <h2 className="text-2xl font-semibold text-white">
              {t('webApp.securityOverview.sections.observability.title')}
            </h2>
            <p className="text-blue-200/80">
              {t('webApp.securityOverview.sections.observability.body')}
            </p>
          </section>

          <section
            className="space-y-4 border-t border-blue-400/20 pt-8"
            data-analytics-section="recommended_next_reads"
          >
            <h2 className="text-2xl font-semibold text-white">
              {t('webApp.securityOverview.sections.nextReads.title')}
            </h2>
            <div className="grid gap-3 sm:grid-cols-2">
              <Link
                to="/blog/topic/secure-computer-agent"
                className="rounded-xl border border-blue-300/20 bg-slate-900/70 p-4 transition-colors hover:border-cyan-300/40 hover:bg-slate-800/70"
              >
                <h3 className="text-sm font-semibold text-cyan-200">
                  {t('webApp.securityOverview.sections.nextReads.cards.secureComputerAgent.title')}
                </h3>
                <p className="mt-2 text-sm text-blue-200/80">
                  {t('webApp.securityOverview.sections.nextReads.cards.secureComputerAgent.body')}
                </p>
              </Link>
              <Link
                to="/blog/topic/browser-automation-security"
                className="rounded-xl border border-blue-300/20 bg-slate-900/70 p-4 transition-colors hover:border-cyan-300/40 hover:bg-slate-800/70"
              >
                <h3 className="text-sm font-semibold text-cyan-200">
                  {t('webApp.securityOverview.sections.nextReads.cards.automationGuardrails.title')}
                </h3>
                <p className="mt-2 text-sm text-blue-200/80">
                  {t('webApp.securityOverview.sections.nextReads.cards.automationGuardrails.body')}
                </p>
              </Link>
            </div>
          </section>
        </main>
      </div>
    </div>
  );
}
