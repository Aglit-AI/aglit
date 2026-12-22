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

// Tailscale assigns 100.64.0.0/10 and fd7a:115c:a1e0::/48. Staging is reached over the tailnet
// (MagicDNS points staging.aglit.ai at the Staging host), where the device can name the sender.
const tailnetAddress = (value: string | null | undefined): string | undefined => {
  const candidate = value?.trim().toLowerCase();
  if (!candidate) return undefined;
  const v4 = /^100\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(candidate);
  if (v4) return Number(v4[1]) >= 64 && Number(v4[1]) <= 127 && Number(v4[2]) <= 255 && Number(v4[3]) <= 255 ? candidate : undefined;
  return /^fd7a:115c:a1e0:[0-9a-f:]+$/.test(candidate) && candidate.length <= 39 ? candidate : undefined;
};

/**
 * Staging only (Miniflare): where the request came from without edge geolocation.
 * - Through Cloudflare, the zone's "Add visitor location headers" transform supplies cf-ip*.
 * - Over the tailnet, the Staging host's proxy appends the sender to X-Forwarded-For; the last
 *   entry is the one it added. The approving device resolves that address with `tailscale whois`.
 * Both arrive as headers the Staging gateway forwards, so they are display hints for the internal
 * Staging team, never an access decision.
 */
const localRuntimeOrigin = (request: Request): EdgeCf & { tailnetAddress?: string } => {
  const header = (name: string) => request.headers.get(name) ?? undefined;
  const forwarded = request.headers.get('x-forwarded-for')?.split(',');
  return {
    city: header('cf-ipcity'),
    region: header('cf-region'),
    regionCode: header('cf-region-code'),
    country: header('cf-ipcountry'),
    latitude: header('cf-iplatitude'),
    longitude: header('cf-iplongitude'),
    timezone: header('cf-timezone'),
    tailnetAddress: tailnetAddress(forwarded?.[forwarded.length - 1]),
  };
};

/** The request's edge location as compact base64url JSON, or null when there is none. */
export const encodeClientEdgeLocation = (request: Request): string | null => {
  const edgeCf = (request as Request & { cf?: EdgeCf }).cf;
  if (!edgeCf) return carried.get(request) ?? null;
  const cf: EdgeCf & { tailnetAddress?: string } =
    isLocalRuntimePlaceholder(edgeCf) ? localRuntimeOrigin(request) : edgeCf;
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
    tailnetAddress: cf.tailnetAddress,
  };
  if (!location.city && !location.region && !location.country && !location.tailnetAddress) return null;
  return toBase64Url(JSON.stringify(location));
};

export const carryClientEdgeLocation = (from: Request, to: Request): void => {
  const location = encodeClientEdgeLocation(from);
  if (location) carried.set(to, location);
};

export function summarizeClientEdgeLocation(request: Request): string | undefined {
  const encoded = encodeClientEdgeLocation(request);
  if (!encoded) return undefined;
  const location = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as {
    city?: string; region?: string; regionCode?: string; country?: string;
  };
  return [location.city, location.regionCode || location.region, location.country].filter(Boolean).join(', ') || undefined;
}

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
