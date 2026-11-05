// Never publish configured hostnames or wildcards as credential targets.
export function resolveLocalSdkHttpBaseUrl(port: number, host = process.env.SERVER_HOST): string {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid local SDK HTTP port');
  return `http://${host?.trim() === '::1' ? '[::1]' : '127.0.0.1'}:${port}`;
}
