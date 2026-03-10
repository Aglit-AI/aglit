type OpenFirstSearchProfile = () => Promise<unknown>;

export const runOpenProfileAction = async (
  shouldOpenFirstProfile: boolean,
  openFirstSearchProfile: OpenFirstSearchProfile
) => {
  if (!shouldOpenFirstProfile) return { opened: false, reason: 'openFirstProfile_disabled' };
  return openFirstSearchProfile();
};
