import { useEffect } from 'react';
import { Link, useLocation } from 'react-router-dom';

export function TermsOfServicePage(): React.JSX.Element {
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
                <span aria-hidden="true">←</span> Back to Aglit
              </Link>
            )}
            <p className="text-sm text-blue-200/60">Last Updated: {lastUpdated}</p>
          </div>
          <h1 className="mt-6 text-4xl font-semibold tracking-tight text-white sm:text-5xl">
            Terms of Service
          </h1>
          <p className="mt-4 max-w-3xl text-lg text-blue-200/80">
            By using Aglit AI you agree to these terms, which are designed to set expectations and
            protect the safety of your systems when working with powerful AI agents.
          </p>
        </header>

        <main className="space-y-10 rounded-3xl border border-blue-400/20 bg-slate-900/60 p-6 shadow-[0_0_80px_rgba(59,130,246,0.12)] backdrop-blur">
          <section className="space-y-4">
            <h2 className="text-2xl font-semibold text-white">1. Acceptance of Terms</h2>
            <p className="text-blue-200/80">
              By downloading, installing, or using Aglit AI you agree to be bound by these Terms of
              Service. If you do not agree, you must not use the software.
            </p>
          </section>

          <section className="space-y-4 rounded-2xl border border-red-400/30 bg-red-500/10 p-6">
            <h2 className="text-2xl font-semibold text-red-200">⚠️ Critical Warnings</h2>
            <p className="text-blue-100/90">
              AI agents can automate powerful actions on your behalf. By using Aglit AI you
              acknowledge:
            </p>
            <ul className="ml-4 list-disc space-y-2 text-blue-100/80">
              <li>
                Agents may cause unintended consequences, including data loss or system
                misconfiguration.
              </li>
              <li>
                Agent executions run against your configured model provider and will consume that
                provider&apos;s LLM credits or usage quotas.
              </li>
              <li>
                Agents may read files, execute commands, access credentials, and modify your
                environment.
              </li>
              <li>AI outputs can be unpredictable or incorrect.</li>
              <li>You assume all risks associated with granting agents access to your systems.</li>
              <li>We do not guarantee the accuracy, reliability, or success of agent actions.</li>
            </ul>
          </section>

          <section className="space-y-4">
            <h2 className="text-2xl font-semibold text-white">2. Disclaimer of Warranties</h2>
            <p className="text-blue-200/80">
              Aglit AI is provided “as is” without warranties of any kind, including implied
              warranties of merchantability, fitness for a particular purpose, or non-infringement.
              We do not warrant that the software will be error-free or uninterrupted.
            </p>
          </section>

          <section className="space-y-4">
            <h2 className="text-2xl font-semibold text-white">3. Limitation of Liability</h2>
            <p className="text-blue-200/80">
              To the full extent permitted by law, Aglit AI Inc. is not liable for any direct,
              indirect, incidental, special, consequential, or exemplary damages arising from the
              use of the software. Our total liability is limited to fees paid in the preceding 12
              months.
            </p>
          </section>

          <section className="space-y-4">
            <h2 className="text-2xl font-semibold text-white">4. User Responsibilities</h2>
            <p className="text-blue-200/80">You agree to:</p>
            <ul className="ml-4 list-disc space-y-2 text-blue-100/80">
              <li>Maintain recent backups of important data.</li>
              <li>Review and monitor agent actions, especially those that affect your systems.</li>
              <li>
                Monitor usage with your LLM provider and ensure sufficient credits for agent
                activity.
              </li>
              <li>Safeguard credentials, API keys, and sensitive information.</li>
              <li>Use the software responsibly and in compliance with applicable laws.</li>
            </ul>
          </section>

          <section className="space-y-4">
            <h2 className="text-2xl font-semibold text-white">5. Indemnification</h2>
            <p className="text-blue-200/80">
              You agree to indemnify and hold harmless Aglit AI Inc., its officers, employees, and
              partners from any claims, losses, or damages arising out of your use of the software
              or the actions of agents you configure.
            </p>
          </section>

          <section className="space-y-4">
            <h2 className="text-2xl font-semibold text-white">6. Termination</h2>
            <p className="text-blue-200/80">
              We may suspend or terminate access to Aglit AI at any time if you violate these terms
              or misuse the platform.
            </p>
          </section>

          <section className="space-y-4">
            <h2 className="text-2xl font-semibold text-white">7. Changes to Terms</h2>
            <p className="text-blue-200/80">
              We may update these terms periodically. Continued use after changes take effect
              constitutes acceptance of the revised terms.
            </p>
          </section>

          <section className="space-y-4">
            <h2 className="text-2xl font-semibold text-white">
              8. Data Usage and Service Improvement
            </h2>
            <p className="text-blue-200/80">
              To improve our services and enhance agent capabilities, we may:
            </p>
            <ul className="ml-4 list-disc space-y-2 text-blue-100/80">
              <li>
                Send anonymized or aggregated usage data to third-party LLM providers to optimize
                response quality and reduce latency.
              </li>
              <li>
                Use interaction patterns and agent performance metrics to train and improve our
                agent systems.
              </li>
              <li>
                Process conversation data to enhance model fine-tuning, prompt optimization, and
                overall system performance.
              </li>
            </ul>
            <p className="mt-4 text-blue-200/80">
              You may opt out of certain data collection for training purposes in your account
              settings. Note that opting out may limit some personalization features.
            </p>
          </section>

          <section className="space-y-4">
            <h2 className="text-2xl font-semibold text-white">9. Governing Law</h2>
            <p className="text-blue-200/80">
              These terms are governed by the laws of the State of California, USA, without regard
              to conflict-of-law principles.
            </p>
          </section>

          <section className="space-y-4">
            <h2 className="text-2xl font-semibold text-white">10. Contact</h2>
            <p className="text-blue-200/80">
              Questions about these terms? Reach us at{' '}
              <a
                href="mailto:legal@aglit.ai"
                className="font-semibold text-cyan-300 hover:text-cyan-200"
              >
                legal@aglit.ai
              </a>
              .
            </p>
          </section>
        </main>
      </div>
    </div>
  );
}
