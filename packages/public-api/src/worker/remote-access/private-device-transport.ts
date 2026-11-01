/** Private routing is transport only; callers must authorize the device first. */
export type PrivateDeviceTransportEnv = {
  ENVIRONMENT?: string;
  AGLIT_DEVICE_TRANSPORT?: string;
  /** Deployment-owned ports, never caller-provided destinations. */
  AGLIT_PRIVATE_DEVICE_PORTS?: Record<string, number>;
};

export const privateDeviceBindingName = (deviceId: string): string => {
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(deviceId)) {
    throw new Error('Invalid private device identity');
  }
  return `DEVICE_VPC_${deviceId.toUpperCase().replace(/-/g, '_')}`;
};

export const usesPrivateDeviceTransport = (env: PrivateDeviceTransportEnv): boolean => {
  const mode = env.AGLIT_DEVICE_TRANSPORT;
  if (mode && mode !== 'private' && mode !== 'public') {
    throw new Error('Invalid device transport configuration');
  }
  if (env.ENVIRONMENT === 'production' && mode === 'public') {
    throw new Error('Public device transport is disabled in production');
  }
  return mode === 'private' || (!mode && env.ENVIRONMENT === 'production');
};

export const privateDevicePort = (env: PrivateDeviceTransportEnv, deviceId: string): number => {
  const name = privateDeviceBindingName(deviceId);
  const binding = (env as Record<string, unknown>)[name] as { fetch?: unknown } | undefined;
  const ports = env.AGLIT_PRIVATE_DEVICE_PORTS;
  const port = ports && Object.prototype.hasOwnProperty.call(ports, deviceId) ? ports[deviceId] : undefined;
  if (typeof binding?.fetch !== 'function' || !Number.isInteger(port) || port! < 1 || port! > 65535) {
    throw new Error('Private device transport is not configured');
  }
  return port!;
};

/** No public fallback or redirects: a private routing failure stays a failure. */
export const fetchDeviceRequest = async (
  env: PrivateDeviceTransportEnv,
  deviceId: string,
  request: Request,
  options?: RequestInit
): Promise<Response> => {
  if (!usesPrivateDeviceTransport(env)) return fetch(request, options);
  const bindingName = privateDeviceBindingName(deviceId);
  const bindings = env as PrivateDeviceTransportEnv & Record<string, unknown>;
  const binding = bindings[bindingName] as { fetch?: typeof fetch } | undefined;
  const port = privateDevicePort(env, deviceId);
  const destination = new URL(request.url);
  destination.protocol = 'http:';
  destination.hostname = '127.0.0.1';
  destination.port = String(port);
  destination.username = '';
  destination.password = '';
  // Preserve the signed path, body, upgrade headers and cancellation signal.
  const upstream = new Request(destination, new Request(request, options));
  const headers = new Headers(upstream.headers);
  headers.delete('host');
  return binding!.fetch!(new Request(upstream, { headers, redirect: 'manual' }));
};
