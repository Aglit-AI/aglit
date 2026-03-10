type VerificationSummary = {
  authWallDetected?: boolean;
  hasVisibleContent?: boolean;
  looksErrorPage?: boolean;
  foundExpectedText?: boolean;
  [key: string]: unknown;
};

type VerifyDeployment = (windowId: string, expectedText?: string) => Promise<VerificationSummary>;

export const runVerifyDeploymentAction = async (
  windowId: string,
  expectedText: string | undefined,
  verifyDeployment: VerifyDeployment
) => verifyDeployment(windowId, expectedText);
