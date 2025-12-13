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
            <h2 className="text-2xl font-semibold text-white">4. Analytics &amp; Cookies</h2>
            <p className="text-blue-200/80">
              We use the following analytics services to understand how visitors interact with our
              website:
            </p>

            <div className="mt-4 space-y-4">
              <div>
                <h3 className="text-lg font-medium text-white">Google Analytics</h3>
                <p className="mt-1 text-blue-200/80">
                  Google Analytics collects information such as pages visited, time on page,
                  geographic location (country/city level), device type, browser, operating system,
                  and referring websites. Google Analytics may set cookies to distinguish unique
                  users and sessions.
                </p>
                <p className="mt-2 text-blue-200/80">
                  For more information, visit{' '}
                  <a
                    href="https://policies.google.com/privacy"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="font-semibold text-cyan-300 hover:text-cyan-200"
                  >
                    Google&apos;s Privacy Policy
                  </a>
                  . You can opt out using the{' '}
                  <a
                    href="https://tools.google.com/dlpage/gaoptout"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="font-semibold text-cyan-300 hover:text-cyan-200"
                  >
                    Google Analytics Opt-out Browser Add-on
                  </a>
                  .
                </p>
              </div>

              <div>
                <h3 className="text-lg font-medium text-white">Cloudflare Web Analytics</h3>
                <p className="mt-1 text-blue-200/80">
                  Cloudflare Web Analytics is a privacy-focused analytics service that collects
                  aggregate data about page views, performance metrics, and visitor patterns.
                  Cloudflare does not use cookies or track users across websites. IP addresses are
                  anonymized.
                </p>
                <p className="mt-2 text-blue-200/80">
                  For more information, visit{' '}
                  <a
                    href="https://www.cloudflare.com/privacypolicy/"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="font-semibold text-cyan-300 hover:text-cyan-200"
                  >
                    Cloudflare&apos;s Privacy Policy
                  </a>
                  .
                </p>
              </div>
            </div>

            <p className="mt-4 text-blue-200/80">
              <strong className="text-white">Your Consent:</strong>
            </p>
            <ul className="ml-4 list-disc space-y-2 text-blue-100/80">
              <li>
                <strong className="text-white">Website:</strong> Analytics is disabled by default
                on our website. We only enable tracking after you explicitly opt in via our cookie
                consent dialog in compliance with GDPR.
              </li>
              <li>
                <strong className="text-white">Desktop App:</strong> By downloading and installing
                the Aglit AI desktop application, you consent to analytics tracking as stated in
                the download notice. The desktop app collects usage analytics to help us improve
                the product.
              </li>
            </ul>
            <p className="mt-2 text-blue-200/80">
              You can change your website preference at any time by clearing your browser&apos;s
              local storage. For the desktop app, you can disable analytics in the application
              settings or contact us.
            </p>
          </section>

          <section className="space-y-4">
            <h2 className="text-2xl font-semibold text-white">5. Your Choices &amp; Rights</h2>
            <p className="text-blue-200/80">
              Under GDPR and similar privacy regulations, you have specific rights regarding your
              personal data:
            </p>
            <ul className="ml-4 list-disc space-y-2 text-blue-100/80">
              <li>
                <strong className="text-white">Right to Access:</strong> Request a copy of the
                personal data we hold about you
              </li>
              <li>
                <strong className="text-white">Right to Rectification:</strong> Request correction
                of inaccurate personal data
              </li>
              <li>
                <strong className="text-white">Right to Erasure:</strong> Request deletion of your
                personal data ("right to be forgotten")
              </li>
              <li>
                <strong className="text-white">Right to Restrict Processing:</strong> Request
                limitation of how we use your data
              </li>
              <li>
                <strong className="text-white">Right to Data Portability:</strong> Receive your
                data in a structured, machine-readable format
              </li>
              <li>
                <strong className="text-white">Right to Object:</strong> Object to processing of
                your data for certain purposes, including AI model training
              </li>
              <li>
                <strong className="text-white">Right to Withdraw Consent:</strong> Withdraw your
                consent for analytics tracking at any time by clearing your browser&apos;s local
                storage
              </li>
            </ul>
            <p className="mt-4 text-blue-200/80">
              To exercise any of these rights, contact us at{' '}
              <a
                href="mailto:legal@aglit.ai"
                className="font-semibold text-cyan-300 hover:text-cyan-200"
              >
                legal@aglit.ai
              </a>
              . We will respond to your request within 30 days.
            </p>
          </section>

          <section className="space-y-4">
            <h2 className="text-2xl font-semibold text-white">6. Data Security</h2>
            <p className="text-blue-200/80">
              We employ industry-standard security controls, encryption, and monitoring. No system
              is infallible, and we encourage you to keep your devices secure and credentials
              private.
            </p>
          </section>

          <section className="space-y-4">
            <h2 className="text-2xl font-semibold text-white">7. Data Retention</h2>
            <p className="text-blue-200/80">
              We retain data only for as long as necessary to provide the service, comply with legal
              obligations, or resolve disputes. You can request deletion of your account data at any
              time.
            </p>
          </section>

          <section className="space-y-4">
            <h2 className="text-2xl font-semibold text-white">8. Changes to this Policy</h2>
            <p className="text-blue-200/80">
              We may update this policy to reflect product changes or regulatory requirements. We
              will post updates on this page and revise the “Last Updated” date above.
            </p>
          </section>

          <section className="space-y-4">
            <h2 className="text-2xl font-semibold text-white">9. Contact Us</h2>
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
