import { useState } from 'react';
import { SecureImage, SecureVideo } from './SecureMedia';
import { useProofAssetUrl } from './useProofAssetUrl';

/** Direct asset navigation uses the same authorized device transport as review cards. */
export default function SessionAssetViewer() {
  const [retry, setRetry] = useState(0);
  const asset = window.location.pathname + window.location.search;
  const { uri, failed } = useProofAssetUrl(asset, {}, retry);
  const unavailable = <div role="status" className="space-y-3 p-4">
    <p>Proof image is unavailable. Its computer may be offline.</p>
    <button type="button" className="min-h-11 rounded border px-4" onClick={() => setRetry(value => value + 1)}>Retry</button>
    <p><a className="underline" href="/chats">Open Console to sign in or read the text proof.</a></p>
  </div>;
  return <main className="flex min-h-screen flex-col items-center justify-center bg-slate-950 p-3 text-slate-100">
    {failed ? unavailable : !uri ? <p role="status">Loading proof…</p> :
      /\.(?:mp4|webm|mov)(?:[?#]|$)/i.test(uri) ?
        <SecureVideo key={retry} src={uri} controls playsInline className="max-h-[95vh] max-w-full" /> :
        <SecureImage key={retry} src={uri} alt="Completion proof" errorFallback={unavailable}
          className="max-h-[95vh] max-w-full object-contain" />}
  </main>;
}
