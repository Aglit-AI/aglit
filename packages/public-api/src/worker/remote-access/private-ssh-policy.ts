export const isPrivateSshStream = (path: string) => {
  const normalized = path.split('?')[0].toLowerCase().replace(/\/+$/, '');
  return normalized === '/ssh/stream' || normalized === '/remote-access/api/ssh/stream';
};

export const isPrivateSshOperation = (path: string) =>
  /^\/(?:remote-access\/api\/)?ssh\/(?:open|close|stream|access)$/i.test(path.split('?')[0].toLowerCase().replace(/\/+$/, ''));
