import { useEffect } from 'react';
import { Link } from 'react-router-dom';

export function SecurityOverviewPage(): React.JSX.Element {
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
            <span aria-hidden="true">←</span> Back to Aglit
          </Link>
          <h1 className="mt-6 text-4xl font-semibold tracking-tight text-white sm:text-5xl">
            Security at Aglit AI
          </h1>
          <p className="mt-4 max-w-3xl text-lg text-blue-200/80">
            Let your computer work for you while staying in control. Aglit AI is built with
            approval-driven workflows, scoped access, and auditable actions.
          </p>
        </header>

        <main className="space-y-8 rounded-3xl border border-blue-400/20 bg-slate-900/60 p-6 shadow-[0_0_80px_rgba(59,130,246,0.12)] backdrop-blur">
          <section className="space-y-3" data-analytics-section="approval_first_execution">
            <h2 className="text-2xl font-semibold text-white">Approval-first execution</h2>
            <p className="text-blue-200/80">
              Sensitive operations can be gated behind explicit approval prompts so users can review
              intent before execution.
            </p>
            <ul className="ml-4 list-disc space-y-2 text-blue-100/85">
              <li>Approval gates for high-impact actions</li>
              <li>Clear context before confirming execution</li>
              <li>User override and cancellation controls</li>
            </ul>
          </section>

          <section className="space-y-3" data-analytics-section="scoped_access_boundaries">
            <h2 className="text-2xl font-semibold text-white">Scoped access boundaries</h2>
            <p className="text-blue-200/80">
              Agents should only receive the access required for the task they are performing. Scope
              boundaries reduce blast radius and support safer automation.
            </p>
            <ul className="ml-4 list-disc space-y-2 text-blue-100/85">
              <li>Per-tool permission design</li>
              <li>Session-level context isolation</li>
              <li>Profile-specific browser and shell controls</li>
            </ul>
          </section>

          <section className="space-y-3" data-analytics-section="observability_and_review">
            <h2 className="text-2xl font-semibold text-white">Observability and review</h2>
            <p className="text-blue-200/80">
              Action history and operational telemetry help teams review behavior, troubleshoot
              issues, and maintain accountability across automated workflows.
            </p>
          </section>

          <section
            className="space-y-4 border-t border-blue-400/20 pt-8"
            data-analytics-section="recommended_next_reads"
          >
            <h2 className="text-2xl font-semibold text-white">Recommended next reads</h2>
            <div className="grid gap-3 sm:grid-cols-2">
              <Link
                to="/blog/topic/secure-computer-agent"
                className="rounded-xl border border-blue-300/20 bg-slate-900/70 p-4 transition-colors hover:border-cyan-300/40 hover:bg-slate-800/70"
              >
                <h3 className="text-sm font-semibold text-cyan-200">Secure Computer Agent</h3>
                <p className="mt-2 text-sm text-blue-200/80">
                  Security-first rollout patterns and controls.
                </p>
              </Link>
              <Link
                to="/blog/topic/browser-automation-security"
                className="rounded-xl border border-blue-300/20 bg-slate-900/70 p-4 transition-colors hover:border-cyan-300/40 hover:bg-slate-800/70"
              >
                <h3 className="text-sm font-semibold text-cyan-200">Automation Guardrails</h3>
                <p className="mt-2 text-sm text-blue-200/80">
                  Browser and terminal checklists for production safety.
                </p>
              </Link>
            </div>
          </section>
        </main>
      </div>
    </div>
  );
}
