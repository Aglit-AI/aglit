export interface RemoteDeviceAuthQueryOptions {
  deviceId?: string | null;
  loginToken?: string | null;
}

export const buildRemoteDeviceAuthQuery = ({
  deviceId,
  loginToken,
}: RemoteDeviceAuthQueryOptions): Record<string, string> => {
  const query: Record<string, string> = {};

  if (typeof deviceId === 'string' && deviceId.trim().length > 0) {
    query.deviceId = deviceId.trim();
  }
  if (typeof loginToken === 'string' && loginToken.trim().length > 0) {
    query.loginToken = loginToken.trim();
  }

  return query;
};
