type OpenFirstSearchProfile = () => Promise<unknown>;

export const runOpenProfileAction = async (
  shouldSearchOpen: boolean,
  openFirstSearchProfile: OpenFirstSearchProfile
) => {
  if (!shouldSearchOpen) return undefined;
  return openFirstSearchProfile();
};
