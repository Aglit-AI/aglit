/**
 * Approximate client location from Cloudflare's edge geolocation (`request.cf`), which every
 * Worker request carries for free. The device shows it on sign-in approvals ("Near Cupertino,
 * CA"), so the Worker signs it with the relay identity key: a client reaching the device's
 * tunnel directly cannot supply a location of its own.
 */

export const CLIENT_LOCATION_HEADER = 'x-aglit-worker-client-location';
export const CLIENT_LOCATION_SIGNATURE_HEADER = 'x-aglit-worker-client-location-signature';

type EdgeCf = {
  city?: unknown; region?: unknown; regionCode?: unknown; country?: unknown;
  latitude?: unknown; longitude?: unknown; timezone?: unknown; asOrganization?: unknown;
  asn?: unknown; colo?: unknown; postalCode?: unknown;
};

// Miniflare (the device-hosted Staging engine, wrangler dev) has no edge geolocation and fills
// request.cf with a fixed sample: Austin, Texas (AS395747, DFW, 78701). It is not the client.
const isLocalRuntimePlaceholder = (cf: EdgeCf): boolean =>
  cf.asn === 395747 && cf.colo === 'DFW' && cf.postalCode === '78701';

// Requests the device channel rebuilds have no `cf`; they inherit the socket's location.
const carried = new WeakMap<Request, string>();

const text = (value: unknown, max: number): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return trimmed ? Array.from(trimmed).slice(0, max).join('') : undefined;
};
// City-centroid precision (~1 km) is all the prompt needs.
const coordinate = (value: unknown, limit: number): number | undefined => {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  return Number.isFinite(parsed) && Math.abs(parsed) <= limit ? Math.round(parsed * 100) / 100 : undefined;
};

const toBase64Url = (value: string): string => {
  const bytes = new TextEncoder().encode(value);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

/** The request's edge location as compact base64url JSON, or null when Cloudflare has none. */
export const encodeClientEdgeLocation = (request: Request): string | null => {
  const edgeCf = (request as Request & { cf?: EdgeCf }).cf;
  if (!edgeCf) return carried.get(request) ?? null;
  // Behind the Cloudflare tunnel, the edge still sets the real country header for Miniflare.
  const cf: EdgeCf = isLocalRuntimePlaceholder(edgeCf)
    ? { country: request.headers.get('cf-ipcountry') ?? undefined }
    : edgeCf;
  const country = text(cf.country, 2)?.toUpperCase();
  const location = {
    city: text(cf.city, 80),
    region: text(cf.region, 80),
    regionCode: text(cf.regionCode, 8),
    country: country && /^[A-Z]{2}$/.test(country) && country !== 'XX' && country !== 'T1' ? country : undefined,
    latitude: coordinate(cf.latitude, 90),
    longitude: coordinate(cf.longitude, 180),
    timezone: text(cf.timezone, 64),
    network: text(cf.asOrganization, 80),
  };
  if (!location.city && !location.region && !location.country) return null;
  return toBase64Url(JSON.stringify(location));
};

export const carryClientEdgeLocation = (from: Request, to: Request): void => {
  const location = encodeClientEdgeLocation(from);
  if (location) carried.set(to, location);
};

export const buildClientLocationPayload = (input: {
  version: string; location: string; timestamp: string; nonce: string;
}): string =>
  [
    `version=${input.version}`,
    'purpose=client-location',
    `location=${input.location}`,
    `timestamp=${input.timestamp}`,
    `nonce=${input.nonce}`,
  ].join('\n');
