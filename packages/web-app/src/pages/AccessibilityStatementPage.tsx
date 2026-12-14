import { useEffect } from 'react';
import { Link, useLocation } from 'react-router-dom';

// Plain-language statement linked from the site footer. Keep every claim here
// true of the shipped product; counsel reviews changes to this text.
const STATEMENT_UPDATED = 'December 14, 2026';
const CONTACT_EMAIL = 'legal@aglit.ai';

export function AccessibilityStatementPage(): React.JSX.Element {
  const location = useLocation();
  const isMobileClient = new URLSearchParams(location.search).get('client') === 'mobile';

  // Enable body scrolling for this page (overrides global overflow:hidden)
  useEffect(() => {
    document.body.style.overflow = 'auto';
    return () => {
      document.body.style.overflow = '';
    };
  }, []);

  useEffect(() => {
    document.title = 'Accessibility · Aglit AI';
  }, []);

  const sectionTitle = 'text-2xl font-semibold text-[var(--aglit-color-text)]';
  const body = 'text-[var(--aglit-color-secondary)]';
  const link = 'font-semibold text-[var(--aglit-color-text)] underline underline-offset-2';

  return (
    <div className="min-h-screen overflow-y-auto bg-[var(--aglit-color-canvas)] font-sans text-[var(--aglit-color-text)]">
      <div className="mx-auto flex min-h-screen w-full max-w-3xl flex-col px-4 py-10 sm:px-6 lg:px-8">
        <header className="mb-10">
          <div className="flex flex-wrap items-center justify-between gap-4">
            {!isMobileClient && (
              <Link
                to="/"
                className="inline-flex min-h-6 items-center gap-2 text-sm font-semibold text-[var(--aglit-color-text)]"
              >
                <span aria-hidden="true">←</span> Back to Aglit
              </Link>
            )}
            <p className="text-sm text-[var(--aglit-color-secondary)]">Last updated {STATEMENT_UPDATED}</p>
          </div>
          <h1 className="mt-6 text-4xl font-semibold tracking-tight text-[var(--aglit-color-text)] sm:text-5xl">
            Accessibility
          </h1>
          <p className="mt-4 max-w-3xl text-lg text-[var(--aglit-color-secondary)]">
            We want everyone to be able to use Aglit AI, including people who use screen readers, keyboards,
            magnification or other assistive technology.
          </p>
        </header>

        <main className="space-y-10 border-t border-[var(--aglit-color-border)] pt-8">
          <section className="space-y-4">
            <h2 className={sectionTitle}>Our goal</h2>
            <p className={body}>
              We are working to make this website, the Aglit Console and our desktop and mobile apps meet the Web
              Content Accessibility Guidelines (WCAG) 2.2 at level AA. We review accessibility as part of our
              regular development work and fix problems as we find them.
            </p>
          </section>

          <section className="space-y-4">
            <h2 className={sectionTitle}>What we support</h2>
            <ul className="ml-4 list-disc space-y-2 text-[var(--aglit-color-secondary)]">
              <li>Keyboard navigation with a visible focus indicator, and a skip link on our home page.</li>
              <li>Labels for buttons, links and form fields so screen readers can announce them.</li>
              <li>Spoken announcements for pop-up notifications and errors.</li>
              <li>Reduced animation when your device asks for reduced motion.</li>
              <li>Pinch zoom and text resizing on phones and tablets.</li>
            </ul>
          </section>

          <section className="space-y-4">
            <h2 className={sectionTitle}>Known limitations</h2>
            <p className={body}>Some parts of Aglit AI are not yet fully accessible:</p>
            <ul className="ml-4 list-disc space-y-2 text-[var(--aglit-color-secondary)]">
              <li>
                Live views of a remote computer or phone are video. A screen reader cannot read the contents of that
                video; use the chat and task views for a text record of the same work.
              </li>
              <li>Terminal output is shown as it arrives and may be hard to follow with a screen reader.</li>
              <li>Websites, apps and files that you or your agents open come from other parties, and we cannot fix them.</li>
            </ul>
          </section>

          <section className="space-y-4">
            <h2 className={sectionTitle}>Report a barrier</h2>
            <p className={body}>
              If something on our site or in our apps is hard or impossible for you to use, please tell us. Email{' '}
              <a href={`mailto:${CONTACT_EMAIL}?subject=Accessibility`} className={link}>
                {CONTACT_EMAIL}
              </a>{' '}
              with the subject line “Accessibility”. Tell us the page or screen, what you were trying to do and the
              assistive technology you use, if any. We aim to reply within five business days, and we can help you
              get the information or complete the task another way while we work on a fix.
            </p>
          </section>
        </main>
      </div>
    </div>
  );
}
