import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { API_BASE_URL } from "../config";
import {
  customerReleaseUrl,
  readCustomerInstaller,
  type CustomerInstaller,
} from "../lib/customerInstaller";

type DownloadState =
  | { kind: "loading" | "signed-out" | "unavailable" | "error" }
  | { kind: "ready"; installer: CustomerInstaller };

export function DownloadPage() {
  const [state, setState] = useState<DownloadState>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 15000);
    let active = true;
    const load = async () => {
      setState({ kind: "loading" });
      const request = (url: string) =>
        fetch(url, {
          credentials: "include",
          cache: "no-store",
          signal: controller.signal,
        });
      try {
        const metadataResponse = await request(
          customerReleaseUrl(API_BASE_URL),
        );
        if (
          metadataResponse.status === 401 ||
          metadataResponse.status === 403
        ) {
          if (active) setState({ kind: "signed-out" });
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
              asset?.name === "customer-installer.json",
          )
        ) {
          if (active) setState({ kind: "unavailable" });
          return;
        }
        const manifestResponse = await request(
          customerReleaseUrl(API_BASE_URL, "customer-installer.json", metadata.tagName),
        );
        if (
          manifestResponse.status === 401 ||
          manifestResponse.status === 403
        ) {
          if (active) setState({ kind: "signed-out" });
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
  }, [attempt]);

  const returnTo =
    typeof window === "undefined"
      ? "https://aglit.ai/download"
      : new URL("/download", window.location.origin).href;
  const signIn = "/?login=1&redirectTo=" + encodeURIComponent(returnTo);
  return (
    <main className="min-h-screen px-6 py-16 text-slate-900 bg-white">
      <div className="mx-auto max-w-2xl">
        <Link to="/" className="text-sm underline">
          Aglit AI
        </Link>
        <h1 className="mt-10 text-4xl font-semibold">Download Aglit</h1>
        <p className="mt-4 text-lg">
          Run Aglit on your own Mac. Guest setup requires your permission, and
          Anywhere Access starts off.
        </p>
        <section
          className="mt-10 rounded-xl border border-slate-200 p-6"
          aria-labelledby="mac-download"
        >
          <h2 id="mac-download" className="text-xl font-semibold">
            macOS · Apple silicon
          </h2>
          <div aria-live="polite">
            {state.kind === "loading" && (
              <p className="mt-4">Checking the latest customer installer…</p>
            )}
            {state.kind === "signed-out" && (
              <>
                <p className="mt-4">
                  Sign in to check availability and download.
                </p>
                <a
                  href={signIn}
                  className="mt-5 inline-block rounded bg-black px-5 py-3 text-white"
                >
                  Sign in
                </a>
              </>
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
                  )}
                  className="mt-5 inline-block rounded bg-black px-5 py-3 text-white"
                >
                  Download for Mac
                </a>
                <p className="mt-5">
                  Open the downloaded disk image, then drag Aglit to
                  Applications.
                </p>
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
        <p className="mt-6 text-sm text-slate-600">
          Windows and Intel Mac installers are not available on this page yet.
        </p>
      </div>
    </main>
  );
}
