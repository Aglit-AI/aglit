import { ComputerEmployeeOptions, type ComputerEmployeeSource } from '../components/aglit/ComputerEmployeeOptions';
import { EmployeeStreamThumbnail } from '../components/aglit/EmployeeStreamThumbnail';

const sampleImage = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="160" height="120"><rect width="160" height="120" fill="#334155"/><rect x="16" y="16" width="128" height="72" rx="5" fill="#94a3b8"/><path d="M64 100h32" stroke="#94a3b8" stroke-width="8"/></svg>')}`;
const brokenImage = 'data:image/jpeg;base64,AA==';
const nativeSource: ComputerEmployeeSource = {
  label: 'Native computer rows',
  list: async () => ({ computers: [
    { id: 'without-preview', name: 'No preview' },
    { id: 'loaded', name: 'Sample preview', preview: sampleImage },
    { id: 'decode-error', name: 'Image decode error', preview: brokenImage },
  ] }),
  select: async () => undefined,
};

export default function EmployeePreviewsPreview() {
  return <main className="min-h-screen bg-white p-6 text-neutral-950">
    <h1 className="mb-2 text-xl font-semibold">Employee thumbnail fallbacks</h1>
    <p className="mb-6 text-sm text-neutral-600">Sample images only. No device connectivity or online status is simulated.</p>
    <div className="mb-6 flex gap-6">
      <div><p className="mb-2 text-sm">No preview</p><EmployeeStreamThumbnail platform="mac" /></div>
      <div><p className="mb-2 text-sm">Sample preview</p><EmployeeStreamThumbnail src={sampleImage} platform="win" /></div>
      <div><p className="mb-2 text-sm">Image decode error</p><EmployeeStreamThumbnail src={brokenImage} platform="mac" /></div>
    </div>
    <div className="max-w-sm"><ComputerEmployeeOptions source={nativeSource} onClose={() => undefined} /></div>
  </main>;
}
