export function verifiedStreamOrigin(hint: unknown, nonce: string,
  verify: (key: string, data: string, signature: string) => boolean): Promise<string>;
export function describeSshAccess(devices?: unknown[]): {
  action: 'get_ssh_access'; success: boolean; protocol: string; public_ssh_ingress: boolean;
  transports: { development: string; production: string }; setup: string; connect: string;
  fingerprint: string; requirements: string[]; mobile: string; inventory_status: string;
  devices: { device_id: string; name: string; platform: string; ssh_opt_in: string }[]; inventory_hint: string;
};
