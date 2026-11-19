import { DownloadPlatformLinks } from '../components/HomeHeroActions';
import { downloadMarketing } from '../content/marketingSeo';

export function DownloadPage() {
  return (
    <main className="min-h-screen bg-[#f3f4f7] px-6 py-14 text-slate-950">
      <div className="mx-auto max-w-md">
        <a href="/" className="text-sm underline">Back to Aglit</a>
        <h1 className="mt-6 text-3xl font-semibold">Download Aglit</h1>
        <p className="mt-3 text-slate-700">{downloadMarketing.description}</p>
        <nav aria-label="Download for your platform" className="mt-6 grid gap-2 [&_a]:flex [&_a]:min-h-11 [&_a]:items-center [&_a]:gap-3 [&_a]:rounded-lg [&_a]:border [&_a]:border-slate-300 [&_a]:bg-white [&_a]:px-4 [&_a:hover]:bg-slate-100">
          <DownloadPlatformLinks />
        </nav>
        <a href="/docs" className="mt-6 inline-block text-sm underline">Read the setup guide</a>
      </div>
    </main>
  );
}
