import {customerGuestAppInstallSteps,customerGuestAppInstallStepMessage} from '../contracts/customer-guest-app-install-failure';
import { parseCustomerWindowsSetupSaveFailureMessage, type CustomerWindowsSetupSaveFailure, type CustomerWindowsSetupSaveStage } from '../contracts/customer-windows-setup-save-failure';
type WindowsSaveFailureCode = `SETUP_WINDOWS_SAVE_${Uppercase<CustomerWindowsSetupSaveStage>}_${Uppercase<CustomerWindowsSetupSaveFailure['errorClass']>}_${CustomerWindowsSetupSaveFailure['nativeCode']}`;
const publicMessages = {
  SETUP_MACOS_HOST_REQUIRED: 'This mini computer needs macOS 26 or later on your Mac.',
  SETUP_MACOS_COMPATIBILITY_CHECK_FAILED: 'Aglit couldn’t check macOS compatibility. Reopen Aglit and try again. Your mini computer is preserved.',
  SETUP_STORAGE_REQUIRED: 'Your Mac needs more free storage to prepare your mini computer. Free up space, then try again.',
  SETUP_STORAGE_CHECK_FAILED: 'Aglit couldn’t check storage for your mini computer. Reopen Aglit and try again. Your mini computer is preserved.',
  SETUP_GUEST_STARTUP_FAILED: 'Aglit couldn’t connect to your mini computer’s setup service. Retry setup to reconnect. Your mini computer is preserved.',
  SETUP_GUEST_ISOLATION_CHECK_FAILED: 'Aglit couldn’t verify your mini computer’s private connection. Retry setup to reconnect. Your mini computer is preserved.',
  SETUP_GUEST_MICROPHONE_APPROVAL_REQUIRED: 'Approve the BlackHole microphone installer inside your mini computer, then retry setup. Your mini computer and accounts are preserved.',
  SETUP_GUEST_MICROPHONE_UNAVAILABLE: 'The microphone cable is not ready in your mini computer. Restart your mini computer, then retry setup. Your mini computer and accounts are preserved.',
  SETUP_GUEST_PREREQUISITES_FAILED: 'Aglit couldn’t finish preparing apps and permissions in your mini computer. Retry setup to continue. Your mini computer and accounts are preserved.',
  SETUP_GUEST_POWER_SETUP_FAILED: 'Aglit couldn’t prepare your mini computer to stay running. Your mini computer and accounts are preserved.',
  SETUP_GUEST_INSTALLATION_FAILED: 'Aglit couldn’t verify or install its app in your mini computer. Your mini computer and accounts are preserved.',
  SETUP_GUEST_LOGIN_LOCKED: 'Your mini computer’s desktop is locked. Aglit could not finish its automatic login recovery. Your mini computer and accounts are preserved.',
  SETUP_GUEST_STORAGE_REQUIRED: 'Your mini computer’s disk needs more free space to install its apps. This is separate from free space on your Mac. Your mini computer and accounts are preserved.',
  SETUP_GUEST_DISK_PREPARATION_FAILED: 'Aglit couldn’t prepare the new mini computer’s disk. Retry setup to try again. Existing mini computers are preserved.',
  SETUP_GUEST_BROWSER_SETUP_FAILED: 'Aglit couldn’t connect to the browser in your mini computer. Retry setup. Your mini computer and accounts are preserved.',
  SETUP_GUEST_CONFIGURATION_FAILED: 'Aglit couldn’t finish configuring your AI. Retry setup. Your mini computer and accounts are preserved.',
  SETUP_GUEST_EMPLOYEE_UNAVAILABLE: 'Aglit couldn’t open your saved agent. Reopen Aglit to reconnect. Your mini computer and accounts are preserved.',
  SETUP_GUEST_MODEL_UNRESPONSIVE: 'Your mini computer’s AI model isn’t responding. Sign in to your AI account again or choose another model, then try again. Your mini computer is preserved.',
  SETUP_GUEST_MODEL_SERVICE_UNAVAILABLE: 'Aglit couldn’t start your AI in the mini computer. Retry setup to reconnect. Your mini computer and accounts are preserved.',
  SETUP_VALIDATION_FAILED: 'Aglit couldn’t verify the setup details. Reopen Aglit and retry setup. Your mini computer is preserved.',
  SETUP_ENROLLMENT_RECOVERY_REQUIRED: 'Aglit couldn’t recover the original setup record. Your mini computer is preserved. Keep it and contact support to continue setup.',
  SETUP_MACOS_DOWNLOAD_INTERRUPTED: 'The macOS download was interrupted. Retry setup to resume.',
  SETUP_MACOS_PREPARATION_INTERRUPTED: 'macOS image preparation was stopped. Retry setup to resume. Your downloaded image is preserved.',
  SETUP_WINDOWS_DOWNLOAD_REQUIRED: 'Microsoft needs confirmation before downloading Windows. Continue with Microsoft inside Aglit, or choose Use downloaded Windows.',
  SETUP_TERMS_REQUIRED: 'Review and accept the software license terms for this mini computer, then try again.',
  SETUP_MEMORY_REQUIRED: 'Not enough memory to start this mini computer. Shut down or reduce another mini computer first.',
  SETUP_MEMORY_CHECK_FAILED: 'Couldn’t check available memory. Try again after other mini computers finish starting.',
  SETUP_CODEX_REQUIRED: 'Install the official Codex app in Applications before signing in',
  SETUP_PROVIDER_SIGN_IN_INCOMPLETE: 'Sign-in didn’t finish. Complete your provider login, then try connecting again.',
  SETUP_MOBILE_ACCOUNT_CHECK_FAILED: 'Aglit couldn’t check your connected account. Try Continue again.',
  SETUP_MOBILE_MODEL_UNAVAILABLE: 'This account no longer offers the selected model. Go back and choose an available model.',
  SETUP_MOBILE_SAVE_FAILED: 'Aglit couldn’t save your AI settings on this phone. Try Continue again.',
  SETUP_MOBILE_OPEN_FAILED: 'Your AI settings were saved. Aglit couldn’t open the mini computer yet. Try Continue again.',
  SETUP_PROVIDER_CONNECTION_CANCELLED: 'Account connection was cancelled. Your existing login is unchanged.',
  SETUP_PROVIDER_REFRESH_FAILED: 'Aglit couldn’t refresh its ChatGPT login. Sign in with ChatGPT again before setting up your mini computer.',
  SETUP_PROVIDER_SESSION_PRESERVED: 'Your mini computer keeps its existing account session. Continue setup there; Aglit won’t refresh or replace it from this Mac.',
  SETUP_PROVIDER_HANDOFF_UNCERTAIN: 'The account handoff was interrupted. Your mini computer and its login are preserved. Retry setup to verify the original handoff. If the same problem remains, contact support.',
  SETUP_PUBLISHER_VERIFICATION_FAILED: 'Aglit couldn’t verify the mini computer software. Install the latest official Aglit release, then try again.',
  SETUP_SIGNATURE_CHECK_FAILED: 'Aglit couldn’t verify its app signature. Install the latest official Aglit release, then try again.',
  SETUP_MACOS_SECURITY_CHECK_FAILED: 'Aglit couldn’t complete the macOS security check. Install the latest official Aglit release, then try again.',
  SETUP_GUEST_DOWNLOAD_RECORD_UNAVAILABLE: 'Aglit found a previous app download but couldn’t verify its saved setup record. Your mini computer and downloaded files are preserved.',
  SETUP_GUEST_ARCHIVE_CHANGED: 'The mini computer download changed during setup. Try again to get a verified copy.',
  SETUP_NATIVE_OWNER_CHANGED: 'Setup lost its connection to this Mac. Reopen Aglit and try again. Your mini computer is preserved.',
  SETUP_NATIVE_OPERATION_UNSETTLED: 'A setup verification step hasn’t finished closing. Keep Aglit open and wait before trying again.',
  SETUP_LOCAL_APP_REQUIRED: 'Local setup is unavailable. Open the installed Aglit app.',
  SETUP_STATE_UNAVAILABLE: 'Aglit couldn’t load setup. Try again.',
  SETUP_ACCOUNT_CHECK_FAILED: 'We couldn’t check your AI accounts. You can still set up your mini computer and check again later.',
  SETUP_PROGRESS_UNAVAILABLE: 'Progress could not be refreshed. Reopen local setup to reconnect.',
  SETUP_STOP_FAILED: 'Your mini computer could not stop. Reopen setup and try again.',
  ENOENT: 'A file or program needed for setup couldn’t be found. Install the latest official Aglit release, then try again.',
  local_customer_guest_required: "Aglit couldn’t verify this mini computer’s local setup connection. Reopen setup and try again.",
  invalid_guest_configuration: "Choose an available model and check your AI’s setup details, then try again.",
  guest_owner_login_required: "Sign in inside your mini computer to finish connecting its owner, then retry setup.",
  guest_configuration_owner_changed: "Aglit couldn’t verify the original owner of this mini computer. Reopen setup to reconnect. Your mini computer and accounts are preserved.",
  guest_browser_extension_disabled: "Enable the Aglit browser extension inside your mini computer, then retry setup.",
  guest_browser_file_access_required: "Inside your mini computer, open Chrome’s extensions page (chrome://extensions), select Details for ChatGPT, and enable Allow access to file URLs. Then retry setup. This allows the browser tool to select local files for uploads.",
  guest_browser_setup_failed: "Aglit couldn’t finish preparing the browser inside your mini computer. Retry setup. Your mini computer and accounts are preserved.",
  guest_automation_preparation_failed: "Aglit couldn’t prepare control of other apps inside your mini computer. Retry setup. Your mini computer and accounts are preserved.",
  guest_configuration_pending: "Another AI setup step is still running. Wait for it to finish, then try again.",
  guest_configuration_grant_unavailable: "The permission to apply your AI’s setup expired. Retry setup to reconnect.",
  guest_default_tools_unavailable: "Aglit couldn’t load the built-in tools for your AI. Reopen setup and try again.",
  preserved_root_configuration_mismatch: "Your saved AI settings differ from this mini computer’s existing settings. Reconnect using its existing settings.",
  guest_configuration_unavailable: "Aglit couldn’t finish configuring your AI inside the mini computer. Retry setup. Your mini computer and accounts are preserved.",
  unavailable: "Aglit couldn’t read the mini computer’s setup response. Retry setup to reconnect.",
  SETUP_UNKNOWN: 'Setup couldn’t finish. Try again.',
} as const;

export type CustomerSetupFailureDetails = Readonly<{ code: string; message: string }>;

/** Only exact known causes cross the renderer boundary, including Electron's wrapper. */
export function customerSetupFailureDetails(failure: unknown): CustomerSetupFailureDetails {
  const message = failure instanceof Error && typeof failure.message === 'string' ? failure.message : '';
  const installStep=customerGuestAppInstallSteps.find(step=>message==='Customer guest app install failed: '+step||message.endsWith(': Customer guest app install failed: '+step));
  if(installStep)return{code:'SETUP_GUEST_INSTALLATION_FAILED',message:customerGuestAppInstallStepMessage(installStep)};
  const windowsSave = parseCustomerWindowsSetupSaveFailureMessage(message);
  if (windowsSave) {
    const messages = {
      state: 'Aglit couldn’t read this mini computer’s setup. Retry setup. Your mini computer is preserved.',
      models: 'Aglit couldn’t check your connected account’s model choices. Try again.',
      owner: 'Aglit couldn’t verify this setup window. Reopen setup and try again.',
      selection: 'Choose an available model from your connected account, then try again.',
      preferences: 'Aglit couldn’t read your saved AI choices. Your existing choices are preserved.',
      apply: 'Aglit couldn’t apply your AI choices. Retry setup. Your mini computer is preserved.',
      persist: 'Aglit couldn’t finish saving your AI choices. Reopen setup and check them before continuing.',
    } as const;
    return { code: `SETUP_WINDOWS_SAVE_${windowsSave.stage.toUpperCase()}_${windowsSave.errorClass.toUpperCase()}_${windowsSave.nativeCode}` as WindowsSaveFailureCode,
      message: messages[windowsSave.stage] };
  }
  const matches = (expected: string) => message === expected || message.endsWith(`: ${expected}`);
  const causes: ReadonlyArray<readonly [keyof typeof publicMessages, readonly string[]]> = [
    ['SETUP_MACOS_HOST_REQUIRED', ['This macOS image requires macOS 26 or later on your Mac']],
    ['SETUP_MACOS_COMPATIBILITY_CHECK_FAILED', ['Mini computer macOS compatibility check failed']],
    ['SETUP_MACOS_PREPARATION_INTERRUPTED', ['macOS image preparation was stopped. Retry setup to resume.']],
    ['SETUP_STORAGE_REQUIRED', ['More Mac storage is needed to download and prepare this mini computer', 'More Mac storage is needed to continue setup','Mac disk space is insufficient for installation']],
    ['SETUP_STORAGE_CHECK_FAILED', ['Mini computer storage check failed']],
    ['SETUP_GUEST_LOGIN_LOCKED', ['Mini computer desktop is still locked after setup recovery']],
    ['SETUP_GUEST_STARTUP_FAILED', ['Mini computer guest startup did not complete', 'Private native mini computer bootstrap did not complete', 'Guest API did not become healthy', 'Guest health timed out', 'Mini computer setup restart did not complete', 'Original mini computer boot unavailable']],
    ['SETUP_GUEST_ISOLATION_CHECK_FAILED', ['Guest is not an isolated, remote-disabled local guest', 'Guest remote publishing is enabled', 'Guest has a remote access device identity', 'Guest inherited managed device identity']],
    ['SETUP_GUEST_MICROPHONE_APPROVAL_REQUIRED', ['Approve the BlackHole microphone installer inside your mini computer, then retry setup.']],
    ['SETUP_GUEST_MICROPHONE_UNAVAILABLE', ['The BlackHole microphone cable is installed but its recording and playback endpoints are unavailable. Restart your mini computer, then retry setup.', 'The microphone cable is still unavailable after restarting your mini computer. Retry setup after checking its audio devices.', 'Mini computer microphone setup restart did not complete']],
    ['SETUP_GUEST_PREREQUISITES_FAILED', ['Guest native prerequisite installation failed; review the VM vendor installer and retry']],
    ['SETUP_GUEST_POWER_SETUP_FAILED', ['Customer guest command failed: keepawake']],
    ['SETUP_GUEST_INSTALLATION_FAILED', ['Customer guest command failed: prepare-install','Customer guest command failed: install','Guest app transfer failed','Original admitted incremental guest repair unavailable']],
    ['SETUP_GUEST_STORAGE_REQUIRED', ['Mini computer disk space is insufficient for installation']],
    ['SETUP_GUEST_DISK_PREPARATION_FAILED', ['Mini computer disk expansion failed; original setup is preserved']],
    ['SETUP_GUEST_BROWSER_SETUP_FAILED', ['Guest browser setup verification failed']],
    ['SETUP_GUEST_CONFIGURATION_FAILED', ['Guest employee configuration failed']],
    ['SETUP_GUEST_EMPLOYEE_UNAVAILABLE', ['Original configured employee is unavailable; reconnect this mini computer.']],
    ['SETUP_GUEST_MODEL_UNRESPONSIVE', ['Guest model health check failed']],
    ['SETUP_GUEST_MODEL_SERVICE_UNAVAILABLE', ['Guest model setup unavailable', 'Guest model selection unavailable']],
    ['SETUP_VALIDATION_FAILED', ['Closed source-bound Mac factory contract required', 'Original sandboxed mini computer required', 'Mini computer enrollment receipt does not match its original identity', 'Customer guest install requires its original enrolled SSH transport']],
    ['SETUP_ENROLLMENT_RECOVERY_REQUIRED', ['Mini computer enrollment receipt is unavailable; original setup is preserved']],
    ['SETUP_MACOS_DOWNLOAD_INTERRUPTED', [publicMessages.SETUP_MACOS_DOWNLOAD_INTERRUPTED]],
    ['SETUP_WINDOWS_DOWNLOAD_REQUIRED', [publicMessages.SETUP_WINDOWS_DOWNLOAD_REQUIRED]],
    ['SETUP_TERMS_REQUIRED', ['Current computer setup license acceptance required', 'Accept the computer setup license terms first']],
    ['SETUP_MEMORY_REQUIRED', [publicMessages.SETUP_MEMORY_REQUIRED]],
    ['SETUP_MEMORY_CHECK_FAILED', ['Unable to check mini computer memory use', 'Unable to check a running mini computer’s memory use']],
    ['SETUP_CODEX_REQUIRED', [publicMessages.SETUP_CODEX_REQUIRED]],
    ['SETUP_PROVIDER_SIGN_IN_INCOMPLETE', ['Provider sign-in did not complete','OAuth sign-in did not complete. Try again.','Sign-in cancelled','Connect the provider with OAuth before continuing','Connect OpenAI before choosing a model']],
    ['SETUP_PROVIDER_CONNECTION_CANCELLED', ['Codex sign-in cancelled','Provider sign-in cancelled','Provider login cancelled','Account copy cancelled']],
    ['SETUP_PROVIDER_REFRESH_FAILED', ['Aglit ChatGPT login could not be refreshed']],
    ['SETUP_PROVIDER_SESSION_PRESERVED', ['The mini computer keeps its existing provider session']],
    ['SETUP_PROVIDER_HANDOFF_UNCERTAIN', ['The original Codex account copy is uncertain; its guest login was preserved','The original provider session handoff is uncertain; its guest login was preserved']],
    ['SETUP_PUBLISHER_VERIFICATION_FAILED', ['Installed app changed or publisher admission unavailable; restart setup', 'Installed native guest publisher admission failed', 'VM publisher build differs from the installed app', 'Guest release signature rejected', 'Pinned bundled native guest archive required','Customer guest archive identity unavailable']],
    ['SETUP_SIGNATURE_CHECK_FAILED', ['Customer setup command failed: codesign']],
    ['SETUP_MACOS_SECURITY_CHECK_FAILED', ['Customer setup command failed: spctl']],
    ['SETUP_GUEST_DOWNLOAD_RECORD_UNAVAILABLE', ['Original guest artifact admission is incomplete; existing files are preserved']],
    ['SETUP_GUEST_ARCHIVE_CHANGED', ['Publisher archive changed', 'Original vendor publisher artifact changed', 'Original factory publisher artifact changed', 'Customer VM publisher artifact changed', 'Bundled native guest archive changed']],
    ['SETUP_NATIVE_OWNER_CHANGED', ['Owned native guest publisher required', 'Native guest publisher directory changed', 'Original Mac owner required', 'Original setup owner required', 'Original native process owner required']],
    ['SETUP_NATIVE_OPERATION_UNSETTLED', ['Native guest publisher command did not settle', 'Owned native publisher command needs cleanup']],
    ...(['SETUP_LOCAL_APP_REQUIRED', 'SETUP_STATE_UNAVAILABLE', 'SETUP_ACCOUNT_CHECK_FAILED', 'SETUP_PROGRESS_UNAVAILABLE', 'SETUP_STOP_FAILED'] as const).map(code => [code, [publicMessages[code]]] as const),
  ];
  const knownCause = causes.find(([, reasons]) => reasons.some(matches))?.[0];
  // Electron drops native Error.code; accept only its exact first-party wrapper.
  const nativeCode = failure instanceof Error ? Object.getOwnPropertyDescriptor(failure, 'code')?.value : undefined;
  const missingFile = nativeCode === 'ENOENT' || /^Error invoking remote method 'customer-first-party-setup': Error: ENOENT(?:: |$)/.test(message);
  // Preserve only a bounded display code, never arbitrary exception text or stacks.
  // Electron serializes the message but drops custom native Error fields.
  const unwrapped = message.replace(/^Error invoking remote method 'customer-first-party-setup': Error: /, '');
  const configurationCode = /^(?:Guest employee configuration failed|Guest browser setup verification failed): ([a-z][a-z0-9_]{0,95})$/.exec(unwrapped)?.[1];
  const displayCode = configurationCode ?? (typeof nativeCode === 'string' && /^[A-Za-z][A-Za-z0-9_.-]{0,95}$/.test(nativeCode) ? nativeCode :
    /^[A-Za-z][A-Za-z0-9_.-]{0,95}$/.test(unwrapped) ? unwrapped : undefined);
  if (!knownCause && displayCode) return { code: displayCode, message: Object.prototype.hasOwnProperty.call(publicMessages, displayCode)
    ? publicMessages[displayCode as keyof typeof publicMessages] : displayCode };
  const code = knownCause ?? (missingFile ? 'ENOENT' : 'SETUP_UNKNOWN');
  return { code, message: publicMessages[code] };
}

/** Retain the existing message-only API for callers that do not display a code. */
export function customerSetupFailureMessage(failure: unknown): string {
  return customerSetupFailureDetails(failure).message;
}
