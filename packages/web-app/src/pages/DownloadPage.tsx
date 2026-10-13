import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { API_BASE_URL } from "../config";
import { detectCustomerDownloadPlatform, type CustomerDownloadPlatform } from "../lib/customerPlatform";
import {
  customerReleaseUrl,
  readCustomerInstaller,
  type CustomerInstaller,
} from "../lib/customerInstaller";

type DownloadState =
  | { kind: "loading" | "unavailable" | "error" }
  | { kind: "ready"; installer: CustomerInstaller };

export function DownloadPage() {
  const [state, setState] = useState<DownloadState>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [platform, setPlatform] = useState<CustomerDownloadPlatform | null>(null);
  useEffect(() => {
    let active = true;
    void detectCustomerDownloadPlatform().then(result => { if (active) setPlatform(result); });
    return () => { active = false; };
  }, []);
  useEffect(() => {
    if (platform !== 'mac-arm64' && platform !== 'windows') return;
    const target = platform === 'windows' ? 'windows' : 'mac';
    const manifestName = target === 'windows' ? 'customer-installer-windows.json' : 'customer-installer.json';
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 15000);
    let active = true;
    const load = async () => {
      setState({ kind: "loading" });
      const request = (url: string) =>
        fetch(url, {
          credentials: "omit",
          cache: "no-store",
          signal: controller.signal,
        });
      try {
        const metadataResponse = await request(
          customerReleaseUrl(API_BASE_URL, undefined, undefined, target),
        );
        if (
          metadataResponse.status === 401 ||
          metadataResponse.status === 403
        ) {
          if (active) setState({ kind: "error" });
          return;
        }
        if (metadataResponse.status === 404) {
          if (active) setState({ kind: "unavailable" });
          return;
        }
        if (!metadataResponse.ok) throw new Error("release unavailable");
        const metadata = await metadataResponse.json();
        if (
          !Array.isArray(metadata.assets) ||
          !metadata.assets.some(
            (asset: { name?: string }) =>
              asset?.name === manifestName,
          )
        ) {
          if (active) setState({ kind: "unavailable" });
          return;
        }
        const manifestResponse = await request(
          customerReleaseUrl(API_BASE_URL, manifestName, metadata.tagName, target),
        );
        if (
          manifestResponse.status === 401 ||
          manifestResponse.status === 403
        ) {
          if (active) setState({ kind: "error" });
          return;
        }
        if (manifestResponse.status === 404) {
          if (active) setState({ kind: "unavailable" });
          return;
        }
        if (!manifestResponse.ok) throw new Error("manifest unavailable");
        const installer = readCustomerInstaller(
          await manifestResponse.json(),
          metadata,
          target,
        );
        if (active)
          setState(
            installer ? { kind: "ready", installer } : { kind: "unavailable" },
          );
      } catch {
        if (active) setState({ kind: "error" });
      } finally {
        window.clearTimeout(timeout);
      }
    };
    void load();
    return () => {
      active = false;
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [attempt, platform]);

  return (
    <main className="min-h-screen px-6 py-16 text-slate-900 bg-white">
      <div className="mx-auto max-w-2xl">
        <Link to="/" className="text-sm underline">
          Aglit AI
        </Link>
        <h1 className="mt-10 text-4xl font-semibold">Download Aglit</h1>
        <p className="mt-4 text-lg">
          Give your AI employee its own virtual machine. Download without an
          account, then follow setup to create your VM and reuse your existing
          model accounts. Sign in later if you want Anywhere Access or your other devices.
          Your employee works inside the VM.
        </p>
        {platform === null && <p className="mt-8" role="status">Checking your operating system…</p>}
        {platform === 'unsupported' && <section className="mt-10 rounded-xl border border-slate-200 p-6">
          <h2 className="text-xl font-semibold">Unavailable for this operating system</h2>
          <p className="mt-3">Mini computer setup requires an Apple silicon Mac or Windows 11 on Intel or AMD. Linux, Intel Macs, Windows 10, and ARM Windows PCs are unsupported.</p>
        </section>}
        {platform === 'mac-unconfirmed' && <section className="mt-10 rounded-xl border border-slate-200 p-6">
          <h2 className="text-xl font-semibold">Check your Mac’s chip</h2>
          <p className="mt-3">Your browser cannot identify your Mac’s chip. Check Apple menu → About This Mac. VM setup requires Apple silicon; Intel Macs are unsupported.</p>
          <button className="mt-5 rounded bg-black px-5 py-3 text-white" onClick={() => setPlatform('mac-arm64')}>My Mac has Apple silicon</button>
          <button className="ml-4 mt-5 underline" onClick={() => setPlatform('unsupported')}>My Mac has an Intel chip</button>
        </section>}
        {platform === 'windows-unconfirmed' && <section className="mt-10 rounded-xl border border-slate-200 p-6">
          <h2 className="text-xl font-semibold">Check your Windows PC</h2>
          <p className="mt-3">Your browser cannot confirm your Windows version or processor. Check Settings → System → About for Windows 11 and an x64-based Intel or AMD processor. Windows 10 and ARM PCs are unsupported.</p>
          <button className="mt-5 rounded bg-black px-5 py-3 text-white" onClick={() => setPlatform('windows')}>My PC runs Windows 11 on Intel / AMD</button>
          <button className="ml-4 mt-5 underline" onClick={() => setPlatform('unsupported')}>My PC isn’t supported</button>
        </section>}
        {(platform === 'mac-arm64' || platform === 'windows') && <>
        <section
          className="mt-10 rounded-xl border border-slate-200 p-6"
          aria-labelledby="mac-download"
        >
          <h2 id="mac-download" className="text-xl font-semibold">
            {platform === 'windows' ? 'Windows 11 · Intel / AMD' : 'macOS · Apple silicon'}
          </h2>
          <div aria-live="polite">
            {state.kind === "loading" && (
              <p className="mt-4">Checking the latest customer installer…</p>
            )}
            {state.kind === "unavailable" && (
              <p className="mt-4">
                The customer installer is not available yet. Please check again
                soon.
              </p>
            )}
            {state.kind === "error" && (
              <p className="mt-4" role="alert">
                We couldn’t check the download. Please try again.
              </p>
            )}
            {state.kind === "ready" && (
              <>
                <p className="mt-4">
                  Version {state.installer.version} ·{" "}
                  {Math.ceil(state.installer.size / 1024 / 1024)} MB
                </p>
                <a
                  href={customerReleaseUrl(
                    API_BASE_URL,
                    state.installer.fileName,
                    "v" + state.installer.version,
                    platform === 'windows' ? 'windows' : 'mac',
                  )}
                  className="mt-5 inline-block rounded bg-black px-5 py-3 text-white"
                >
                  Download for {platform === 'windows' ? 'Windows' : 'Mac'}
                </a>
                <ol className="mt-5 list-decimal space-y-2 pl-5">
                  <li>{platform === 'windows' ? 'Open the download and follow the installer.' : 'Open the download and drag Aglit AI to Applications.'}</li>
                  <li>Open Aglit AI and follow the setup steps. No sign-in is required.</li>
                  <li>Set up your mini computer, then choose your AI accounts.</li>
                  <li>Optionally sign in afterward for remote access and your other devices.</li>
                </ol>
                {platform === 'windows' && <p className="mt-4 text-sm">Supports Windows 11 Home and Pro on Intel or AMD computers with virtualization enabled. Windows Hypervisor Platform and the free VirtualBox base package are required. Your mini computer needs its own Windows license. This installer is unsigned.</p>}
                <details className="mt-5">
                  <summary>Verify your download</summary>
                  <p className="mt-2 text-sm">SHA-256</p>
                  <code className="block break-all text-sm">
                    {state.installer.sha256}
                  </code>
                </details>
              </>
            )}
          </div>
          {state.kind !== "loading" && (
            <button
              type="button"
              className="mt-5 block text-sm underline"
              onClick={() => setAttempt((value) => value + 1)}
            >
              Check again
            </button>
          )}
        </section>
        <p className="mt-6 text-sm text-slate-600">Mac setup requires Apple silicon. Windows setup requires Windows 11 on Intel or AMD. Linux and Intel Macs are unsupported.</p>
        </>}
      </div>
    </main>
  );
}
