type OpenActionArgs = {
  wasRunning: boolean;
};

export const runOpenAction = async ({
  wasRunning,
}: OpenActionArgs): Promise<Record<string, unknown>> => {
  return {
    opened: true,
    method: 'native-app',
    wasAlreadyRunning: wasRunning,
  };
};
