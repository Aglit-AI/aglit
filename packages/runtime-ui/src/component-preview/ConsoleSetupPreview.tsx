import { ConsoleFirstComputerSetup } from '../components/ConsoleEmployeeOnboarding';

/** The empty Console's first-computer steps, on a computer and at phone width. */
export default function ConsoleSetupPreview() {
  const phone = new URLSearchParams(window.location.search).get('variant') === 'phone';
  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-5 bg-[var(--aglit-color-canvas)] p-4 text-center text-[var(--aglit-color-text)]">
      <ConsoleFirstComputerSetup account="sample@example.com" onPhone={phone} autoCheck checking={false} onCheck={() => undefined} />
    </main>
  );
}
