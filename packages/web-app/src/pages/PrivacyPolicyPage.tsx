import { useEffect } from 'react';
import { Link, useLocation } from 'react-router-dom';

export function PrivacyPolicyPage(): React.JSX.Element {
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
            Privacy Policy
          </h1>
          <p className="mt-4 max-w-3xl text-lg text-blue-200/80">
            We are committed to safeguarding your information while delivering a powerful AI agent
            experience. This policy explains what we collect, how it is used, and the choices you
            have.
          </p>
        </header>

        <main className="space-y-10 rounded-3xl border border-blue-400/20 bg-slate-900/60 p-6 shadow-[0_0_80px_rgba(59,130,246,0.12)] backdrop-blur">
          <section className="space-y-4">
            <h2 className="text-2xl font-semibold text-white">1. Information We Collect</h2>
            <p className="text-blue-200/80">
              We collect the minimum data necessary to operate and continually improve Aglit AI:
            </p>
            <ul className="ml-4 list-disc space-y-2 text-blue-100/80">
              <li>Usage data and interactions with AI agents</li>
              <li>System information and performance metrics</li>
              <li>Agent activities, commands, and results</li>
              <li>Browser data and automation logs</li>
              <li>Error reports and diagnostic information</li>
            </ul>
          </section>

          <section className="space-y-4">
            <h2 className="text-2xl font-semibold text-white">2. How We Use Your Data</h2>
            <p className="text-blue-200/80">We use collected information to:</p>
            <ul className="ml-4 list-disc space-y-2 text-blue-100/80">
              <li>Improve reliability and performance of Aglit AI</li>
              <li>Train and refine agent capabilities</li>
              <li>Personalize features and recommendations</li>
              <li>Maintain platform security and detect abuse</li>
              <li>Communicate updates, security notices, and support messages</li>
            </ul>
          </section>

          <section className="space-y-4">
            <h2 className="text-2xl font-semibold text-white">3. Data Sharing</h2>
            <p className="text-blue-200/80">
              We share data only with trusted partners when necessary:
            </p>
            <ul className="ml-4 list-disc space-y-2 text-blue-100/80">
              <li>AI model providers who process agent workloads</li>
              <li>Vetted service vendors that support our operations</li>
              <li>Law enforcement or regulators when legally required</li>
              <li>Other parties with your explicit consent</li>
            </ul>
          </section>

          <section className="space-y-4">
            <h2 className="text-2xl font-semibold text-white">4. Your Choices &amp; Rights</h2>
            <p className="text-blue-200/80">Depending on your jurisdiction, you may be able to:</p>
            <ul className="ml-4 list-disc space-y-2 text-blue-100/80">
              <li>Access or export personal data associated with your account</li>
              <li>Request deletion of stored data</li>
              <li>Opt out of data being used to train AI models</li>
              <li>Object to automated decision-making</li>
            </ul>
          </section>

          <section className="space-y-4">
            <h2 className="text-2xl font-semibold text-white">5. Data Security</h2>
            <p className="text-blue-200/80">
              We employ industry-standard security controls, encryption, and monitoring. No system
              is infallible, and we encourage you to keep your devices secure and credentials
              private.
            </p>
          </section>

          <section className="space-y-4">
            <h2 className="text-2xl font-semibold text-white">6. Data Retention</h2>
            <p className="text-blue-200/80">
              We retain data only for as long as necessary to provide the service, comply with legal
              obligations, or resolve disputes. You can request deletion of your account data at any
              time.
            </p>
          </section>

          <section className="space-y-4">
            <h2 className="text-2xl font-semibold text-white">7. Changes to this Policy</h2>
            <p className="text-blue-200/80">
              We may update this policy to reflect product changes or regulatory requirements. We
              will post updates on this page and revise the “Last Updated” date above.
            </p>
          </section>

          <section className="space-y-4">
            <h2 className="text-2xl font-semibold text-white">8. Contact Us</h2>
            <p className="text-blue-200/80">
              Have questions or requests? Reach our team at{' '}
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
