const GEMINI_VERIFY_ACCOUNT_FURTHER_ACTION = 'further action is required to use this service';
const GEMINI_VERIFY_ACCOUNT_OPTION = 'verify your account';
const GEMINI_CHANGE_AUTH_OPTION = 'change authentication';
const GEMINI_VERIFY_ACCOUNT_SUPPORT_LINK = 'support.google.com/accounts?p=al_alert';

export const isGeminiAccountVerificationPrompt = (text: string | null | undefined): boolean => {
  if (!text) {
    return false;
  }
  const lower = text.toLowerCase();
  const hasFurtherAction = lower.includes(GEMINI_VERIFY_ACCOUNT_FURTHER_ACTION);
  const hasVerifyOption = lower.includes(GEMINI_VERIFY_ACCOUNT_OPTION);
  const hasChangeAuthOption = lower.includes(GEMINI_CHANGE_AUTH_OPTION);
  const hasAlertLink = lower.includes(GEMINI_VERIFY_ACCOUNT_SUPPORT_LINK);

  return (
    (hasFurtherAction && hasVerifyOption) ||
    (hasVerifyOption && hasChangeAuthOption) ||
    (hasFurtherAction && hasAlertLink)
  );
};
