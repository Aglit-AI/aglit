type BuildTargetUrl = (propertyId?: string) => string;

export const resolveTargetUrl = (propertyId: string | undefined, buildTargetUrl: BuildTargetUrl) =>
  buildTargetUrl(propertyId);
