import { useState } from 'react';
import { MapPin, Network } from 'lucide-react';
import type { RemoteSessionLocation } from '@aglit-ai/types';

const TILE = 256;
const ZOOM = 10;

const countryName = (code?: string | null) => {
  if (!code) return null;
  try { return new Intl.DisplayNames(undefined, { type: 'region' }).of(code) ?? code; } catch { return code; }
};

/** "Near Cupertino, California, United States" — approximate, like macOS sign-in prompts. */
export function formatSignInLocation(location?: RemoteSessionLocation | null): string | null {
  if (!location) return null;
  const parts = [location.city, location.region, countryName(location.country)]
    .map(part => part?.trim()).filter((part): part is string => Boolean(part));
  const unique = parts.filter((part, index) => parts.indexOf(part) === index);
  return unique.length ? `Near ${unique.join(', ')}` : null;
}

/** OpenStreetMap tiles around the point, centred on it, with an approximate-area halo. */
function LocationMap({ latitude, longitude }: { latitude: number; longitude: number }) {
  const [failed, setFailed] = useState(false);
  const [creditOpen, setCreditOpen] = useState(false);
  if (failed) return null;
  const scale = 2 ** ZOOM;
  const lat = Math.max(-85, Math.min(85, latitude)) * Math.PI / 180;
  const x = (longitude + 180) / 360 * scale;
  const y = (1 - Math.log(Math.tan(lat) + 1 / Math.cos(lat)) / Math.PI) / 2 * scale;
  const tiles: { tx: number; ty: number }[] = [];
  for (let dy = -1; dy <= 1; dy += 1)
    for (let dx = -1; dx <= 1; dx += 1) {
      const ty = Math.floor(y) + dy;
      if (ty >= 0 && ty < scale) tiles.push({ tx: Math.floor(x) + dx, ty });
    }
  return (
    <div className="relative h-32 overflow-hidden bg-[var(--aglit-color-surface)]">
      {/* OpenStreetMap tiles are light only: in dark mode invert them, keeping hues, so the map matches the window. */}
      <style>{'html.dark .aglit-sign-in-map-tile{filter:invert(1) hue-rotate(180deg) brightness(.9) contrast(.9) saturate(.7)}'}</style>
      {tiles.map(({ tx, ty }) => (
        <img key={`${tx}:${ty}`} alt="" draggable={false} referrerPolicy="strict-origin-when-cross-origin"
          src={`https://tile.openstreetmap.org/${ZOOM}/${((tx % scale) + scale) % scale}/${ty}.png`}
          onError={() => setFailed(true)}
          className="aglit-sign-in-map-tile pointer-events-none absolute max-w-none select-none"
          style={{ width: TILE, height: TILE, left: `calc(50% + ${(tx - x) * TILE}px)`, top: `calc(50% + ${(ty - y) * TILE}px)` }} />
      ))}
      <span className="absolute left-1/2 top-1/2 h-20 w-20 -translate-x-1/2 -translate-y-1/2 rounded-full border border-[#0a84ff]/40 bg-[#0a84ff]/15" />
      <span className="absolute left-1/2 top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-[#0a84ff] shadow" />
      {/* OpenStreetMap requires visible credit; keep it to a small ⓘ that names it on hover or tap. */}
      <button type="button" aria-label="Map data © OpenStreetMap contributors" aria-expanded={creditOpen}
        onClick={() => setCreditOpen(open => !open)}
        className="group absolute bottom-1 right-1 flex items-center">
        <span className={`mr-1 whitespace-nowrap rounded bg-[var(--aglit-color-surface)]/85 px-1 text-[9px] leading-4 text-[var(--aglit-color-secondary)] ${creditOpen ? 'inline' : 'hidden group-hover:inline group-focus-visible:inline'}`}>
          © OpenStreetMap contributors
        </span>
        <span className="flex h-3.5 w-3.5 items-center justify-center rounded-full bg-[var(--aglit-color-surface)]/70 text-[9px] font-semibold leading-none text-[var(--aglit-color-secondary)]">i</span>
      </button>
    </div>
  );
}

export function SignInLocationMap({ location }: { location?: RemoteSessionLocation | null }) {
  const { latitude, longitude } = location ?? {};
  return typeof latitude === 'number' && typeof longitude === 'number'
    ? <LocationMap latitude={latitude} longitude={longitude} /> : null;
}

export function SignInLocationLine({ location }: { location?: RemoteSessionLocation | null }) {
  const label = formatSignInLocation(location);
  const device = location?.tailnetDevice;
  if (!label && !device) return null;
  return (
    <>
      {device && (
        <p className="mt-2 flex items-start gap-1.5 text-sm text-[var(--aglit-color-text)]"
          title="Named by Tailscale on this computer from the address the request came from.">
          <Network className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--aglit-color-secondary)]" />
          <span className="min-w-0 break-words">
            On {device.name}
            <span className="text-[var(--aglit-color-secondary)]">
              {' · Tailscale'}{device.owner ? ` · ${device.owner}` : ''}
            </span>
          </span>
        </p>
      )}
      {label && (
        <p className="mt-2 flex items-start gap-1.5 text-sm text-[var(--aglit-color-text)]"
          title="Approximate location based on the network address. A VPN or private relay can show a different place.">
          <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--aglit-color-secondary)]" />
          <span className="min-w-0 break-words">
            {label}
            {location?.network && <span className="text-[var(--aglit-color-secondary)]"> · {location.network}</span>}
          </span>
        </p>
      )}
    </>
  );
}
